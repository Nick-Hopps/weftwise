import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Source } from '@/lib/contracts';
import { fetchUrlSource } from '../url-fetcher';

const gbk = Buffer.from('d6d0cec4cab5d1e9cafdbedd2038342e32', 'hex');
let vault: string;
beforeEach(() => {
  vi.resetModules();
  vault = mkdtempSync(join(tmpdir(), 'weftwise-input-'));
  mkdirSync(join(vault, 'raw/general'), { recursive: true });
  vi.stubEnv('VAULT_PATH', vault);
  vi.stubEnv('DATABASE_PATH', join(vault, 'test.db'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(vault, { recursive: true, force: true });
});

function file(filename: string, data: Buffer): Source {
  writeFileSync(join(vault, 'raw/general', filename), data);
  return {
    id: 'evidence', filename, subjectId: 'general', parsedAt: null, metadataJson: '{}',
    contentHash: createHash('sha256').update(data).digest('hex').slice(0, 16),
  };
}

const utf16 = Buffer.from('\uFEFF单位 84.2 μs', 'utf16le');
it.each([
  ['中文.txt', utf16, '单位 84.2 μs'],
  ['正文.md', Buffer.from(utf16).swap16(), '单位 84.2 μs'],
  ['网页.HTM', Buffer.concat([Buffer.from('<meta charset="gbk"><p>'), gbk, Buffer.from('</p>')]), '中文实验数据 84.2'],
  ['网页.html', Buffer.concat([Buffer.from('<meta http-equiv="Content-Type" content="text/html; charset=gb2312"><p>'), gbk, Buffer.from('</p>')]), '中文实验数据 84.2'],
  ['普通.txt', Buffer.from('\uFEFF丙 84.2 μs'), '丙 84.2 μs'],
] as const)('%s 首次取文、按原件摘要继续和阅读一致，不改写原始字节', async (filename, bytes, expected) => {
  const { loadSourceForIngest } = await import('../source-loader');
  const { getRawSourceBuffer, getRawSourceContent } = await import('../source-store');
  const src = file(filename, bytes);
  const direct = await loadSourceForIngest(src, 'general');
  expect(direct.cleanText).toBe(expected);
  expect(await loadSourceForIngest(src, 'general', { expectedContentHash: src.contentHash })).toEqual(direct);
  expect(getRawSourceContent('general', filename)).toContain(expected);
  expect(getRawSourceBuffer('general', filename)).toEqual(bytes);
});

it.each([
  ['无编码声明', gbk],
  ['截断的 UTF-8', Buffer.from([65, 0xe5, 0xae])],
  ['截断的 UTF-16', Buffer.from([0xff, 0xfe, 0x30])],
  ['无 BOM 的 UTF-16', Buffer.from('ABC 84.2', 'utf16le')],
  ['UTF-32', Buffer.from([0xff, 0xfe, 0, 0, 65, 0, 0, 0])],
] as const)('%s 无法可靠解码时明确拒绝，首次与重试相同', async (_, bytes) => {
  const { loadSourceForIngest } = await import('../source-loader');
  const src = file('数字.txt', bytes);
  for (const expectedContentHash of [undefined, src.contentHash]) {
    await expect(loadSourceForIngest(src, 'general', { expectedContentHash })).rejects.toThrow(/UTF-8/);
  }
});

function request(body: Buffer, type: string, options: { length?: string; status?: number } = {}) {
  return fetchUrlSource('https://example.org/a', {
    resolver: async () => [{ address: '93.184.216.34', family: 4 }],
    transport: async () => ({
      status: options.status ?? 200,
      headers: { 'content-type': type, 'content-length': options.length ?? String(body.length) },
      body: (async function* () {
        yield body.subarray(0, 1);
        yield body.subarray(1);
      })(),
      close() {},
    }),
  });
}

it('对整个响应做严格解码，分段字符完整，BOM 优先于 HTTP，HTTP 优先于 HTML 声明', async () => {
  expect((await request(gbk, 'text/plain; charset="gbk"')).content).toBe('中文实验数据 84.2');
  expect((await request(utf16, 'text/plain; charset=utf-8')).content).toBe('单位 84.2 μs');
  const page = '<meta charset="GBK"><p>丙 84.2 μs</p>';
  expect((await request(Buffer.from(page), 'text/html; charset=utf-8')).content).toBe(page);
  const commented = '<!-- <meta charset="gbk"> --><p>丙 84.2 μs</p>';
  expect((await request(Buffer.from(commented), 'text/html')).content).toBe(commented);
  const article = '示例：<meta charset="gbk">';
  expect((await request(Buffer.from(article), 'text/plain')).content).toBe(article);
  for (const head of ['<head></head>示例：', '示例：', '<head></head>', '<body>']) {
    const body = head + '<meta charset="windows-1252">中文 72.1';
    expect((await request(Buffer.from(body), 'text/html')).content).toBe(body);
  }
});

it('未知字符集、分段未完和长度不符不能静默喂给模型', async () => {
  await expect(request(gbk, 'text/plain')).rejects.toThrow(/UTF-8/);
  await expect(request(gbk, 'text/html; charset=unknown-charset')).rejects.toThrow(/UTF-8/);
  await expect(request(gbk, 'text/plain; charset=gbk', { length: '91' })).rejects.toThrow(/完整|length/i);
  await expect(request(Buffer.from('partial'), 'text/plain', { status: 206 })).rejects.toThrow(/部分|206/);
});

it('没有内容类型的普通文本不按 HTML 吞掉尖括号内的术语', async () => {
  const plain = await request(Buffer.from('Value <value> 3 < 4 and 5 > 2'), '');
  expect(plain.filename.endsWith('.txt')).toBe(true);
  expect((await request(Buffer.from('<p>文章</p>'), '')).filename.endsWith('.html')).toBe(true);
});

it.each([
  ['<span hidden>72.9</span><span>72.1</span>', '72.1'],
  ['<a href="memo">参考</a>', '[参考](https://example.org/memo)'],
  ['<style>p { color: red }</style>', null],
  ['<!-- old result 72.9 -->\nCurrent value 72.1', 'Current value 72.1'],
  ['<!-- pending -->', null],
  ['<hr>', null],
  ['<hr />', null],
  ['<wbr>', null],
  ['<link rel="stylesheet" href="old.css">', null],
  ['<button hidden>旧值 72.9', null],
  ['<noscript>备选文案</noscript>', null],
] as const)('没有内容类型的网页片段仍按结构取文 %s', async (html, body) => {
  const { loadSourceForIngest } = await import('../source-loader');
  const ref = { ...file('web.html', Buffer.from('local')), metadataJson: JSON.stringify({
    kind: 'url', originUrl: 'https://example.org/a',
  }) };
  const loaded = loadSourceForIngest(ref, 'general', { fetchUrlSource: () => request(Buffer.from(html), '') });
  if (body === null) await expect(loaded).rejects.toThrow(/正文/);
  else expect((await loaded).cleanText).toBe(body);
});

it('拒绝空文件和只有脚本的网页，不让模型自行补全文本', async () => {
  const { loadSourceForIngest } = await import('../source-loader');
  const txt = file('blank.txt', Buffer.from(' \n\t'));
  await expect(loadSourceForIngest(txt, 'general')).rejects.toThrow(/正文/);
  await expect(loadSourceForIngest(file('dots.txt', Buffer.from('\u2800')), 'general')).rejects.toThrow(/正文/);
  const page = { ...txt, metadataJson: JSON.stringify({ kind: 'url', originUrl: 'https://example.org/' }) };
  await expect(loadSourceForIngest(page, 'general', {
    fetchUrlSource: async () => ({ filename: 'page.html', content: '<title>App</title><script>load()</script>' }),
  })).rejects.toThrow(/正文/);
});

it('元数据值中出现编码字段名时仍按原文解码', async () => {
  const { loadSourceForIngest } = await import('../source-loader');
  const src = file('prompt.md', Buffer.from('示例 153'));
  src.metadataJson = JSON.stringify({ kind: 'prompt', topic: 'textEncoding' });
  expect((await loadSourceForIngest(src, 'general')).cleanText).toBe('示例 153');
});

it.each(['data.txt', 'broken.md', 'form.html'])('阅读 %s 明确报告编码异常，不呈现空白或其他版本的正文', async filename => {
  const { readSourceDocuments } = await import('../source-reader');
  const src = file(filename, gbk);
  const [doc] = readSourceDocuments({ slug: 'general', id: 'general' }, [src]);
  expect(doc).toMatchObject({ encodingError: true });
  expect(doc).not.toHaveProperty('text');
  expect(doc).not.toHaveProperty('htmlSafety');
});
