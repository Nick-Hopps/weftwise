import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Subject } from '@/lib/contracts';
import { runSemanticChecksForSubject } from '../lint-semantic';

const stubs = vi.hoisted(() => ({
  pages: [] as Array<{ slug: string; title: string; content: string }>,
  generate: vi.fn(),
  route: vi.fn(),
}));
vi.mock('../../db/repos/pages-repo', () => ({
  getAllPages: () => stubs.pages,
  getTitleToSlugMap: () => new Map([['Legacy', 'target']]),
}));
vi.mock('../../db/repos/settings-repo', () => ({ getWikiLanguage: () => 'Chinese' }));
vi.mock('../../wiki/wiki-store', () => ({ scanWikiPages: () => stubs.pages }));
vi.mock('../../llm/provider-registry', () => ({ generateStructuredOutput: stubs.generate }));
vi.mock('../../llm/task-router', () => ({ resolveTask: stubs.route }));

const subject = { slug: 'general', id: 'g', name: '我的主题', description: '' } as Subject;
const filler = '本段介绍归档过程。\n\n'.repeat(5700);
const add = (slug: string, content: string) => stubs.pages.push({ slug, title: slug, content });
beforeEach(() => {
  stubs.pages.length = 0;
  stubs.generate.mockReset().mockResolvedValue({ findings: [] });
  stubs.route.mockReset().mockReturnValue({ contextWindow: 128_000, maxTokens: 4096 });
});

describe('runSemanticChecksForSubject', () => {
  it('不发送文件头，在同一批核对两篇长文后段的事实', async () => {
    const observe = '观测站的正式开放年份为 2021 年。';
    const record = '观测站的正式开放年份为 2022 年。';
    for (const [slug, quote] of [['source', observe], ['target', record]]) {
      add(slug, '---\nprivate: custom-value\n---\n\n' + filler + quote);
    }
    stubs.generate.mockResolvedValue({ findings: [{
      type: 'contradiction', severity: 'critical', pageSlug: 'source', targetSlug: null,
      evidence: [{ pageSlug: 'source', quote: observe }, { pageSlug: 'target', quote: record }],
      description: '开放年份不同', suggestedFix: null,
    }] });
    const findings = await runSemanticChecksForSubject(subject);
    expect(stubs.generate).toHaveBeenCalledOnce();
    const prompt = stubs.generate.mock.calls[0][3];
    expect(prompt).not.toContain('custom-value');
    expect(prompt).toContain(observe);
    expect(prompt).toContain(record);
    expect(findings).toHaveLength(1);
  });

  it('保留全文存在的链接判断，不能因截取片段误报缺链', async () => {
    add('source', '开头提及另一个目标。\n\n' + filler + '[[Legacy]]\n\n' + filler);
    add('target', '目标页。');
    stubs.generate.mockResolvedValue({ findings: [{
      type: 'missing-crossref', severity: 'warning', pageSlug: 'source', targetSlug: 'target',
      evidence: [{ pageSlug: 'source', quote: '开头提及另一个目标。' }],
      description: '建议关联', suggestedFix: null,
    }] });
    expect(await runSemanticChecksForSubject(subject)).toEqual([]);
  });

  it('空主题不调用模型，小上下文不合并超出可用预算的批次', async () => {
    expect(await runSemanticChecksForSubject(subject)).toEqual([]);
    expect(stubs.generate).not.toHaveBeenCalled();
    stubs.route.mockReturnValue({ contextWindow: 12_000, maxTokens: 4096 });
    for (const slug of ['source', 'target']) add(slug, filler);
    await runSemanticChecksForSubject(subject);
    expect(stubs.generate).toHaveBeenCalledTimes(2);
  });

  it('无有效字段的开头分隔线属于正文，合法头只保留原始换行的正文，坏头不外送', async () => {
    add('ordinary', '---\n# 这是文章\n\n分隔线后的结论。');
    add('crlf', '\uFEFF--- yaml\r\nlocal: hidden-A\r\n...\r\n正文甲\r\n正文乙');
    add('cr', '---\rlocal: hidden-B\r---\r正文丙\r正文丁');
    add('bad', '---\nlocal: [hidden-C\n# 文件头没有闭合。');
    await runSemanticChecksForSubject(subject);
    const prompt = stubs.generate.mock.calls[0][3];
    expect(prompt).toContain('分隔线后的结论。');
    expect(prompt).toContain('正文甲\r\n正文乙');
    expect(prompt).toContain('正文丙\r正文丁');
    expect(prompt).not.toContain('hidden-');
  });

  it('落单文章可与前批末页比较，既不重复采样也不增加请求', async () => {
    stubs.route.mockReturnValue({ contextWindow: 32000, maxTokens: 12000 });
    for (let i = 0; i < 4; i++) add('report-' + i, '报告 ' + i + '\n\n' + filler.slice(0, 33500));
    await runSemanticChecksForSubject(subject);
    const prompts = stubs.generate.mock.calls.map(call => call[3] as string);
    expect(prompts.length).toBeLessThanOrEqual(2);
    for (const prompt of prompts) expect(prompt.match(/\(slug: /g)!.length).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < 4; i++) expect(prompts.filter(p => p.includes('report-' + i))).toHaveLength(1);
  });

  it('全是边界不明的文件头时不单独发起模型请求', async () => {
    add('bad', '---\ntitle: test\nprivate: [secret\n');
    expect(await runSemanticChecksForSubject(subject)).toEqual([]);
    expect(stubs.generate).not.toHaveBeenCalled();
  });

  it.each(['---json', '--- json', '---\tjson '])('Wiki 中 %s 的自定义字段及来源参数不进体检请求', async marker => {
    const { parseFrontmatter, validateFrontmatter } = await import('@/server/wiki/frontmatter');
    const fields = {
      title: 'Doc', created: '2026-12-28', updated: '2026-12-28', tags: [],
      private: 'custom-private', sources: ['https://example.test/?key=secret'],
    };
    for (const [i, nl] of ['\n', '\r\n', '\r'].entries()) {
      const text = [marker, JSON.stringify(fields), '---', '正文甲' + i, '正文乙' + i].join(nl);
      if (nl !== '\r') {
        const original = parseFrontmatter(text);
        expect(validateFrontmatter({ ...original.data }).valid).toBe(true);
        expect(original.body).toBe('正文甲' + i + nl + '正文乙' + i);
      }
      add('safe-' + i, text);
    }
    await runSemanticChecksForSubject(subject);
    expect(stubs.generate).toHaveBeenCalledOnce();
    const prompt = stubs.generate.mock.calls[0][3];
    expect(prompt).not.toMatch(/custom-private|key=secret/);
    for (const [i, nl] of ['\n', '\r\n', '\r'].entries()) expect(prompt).toContain('正文甲' + i + nl + '正文乙' + i);
  });

  it.each([
    '---json\n{"private": "secret"}\n未闭合',
    '--- json\n{"private": }\n---\n正文', '---toml\nprivate = "secret"\n---\n正文',
    '--- unknown\nprivate: secret\n---\n正文',
  ])('体检跳过无法确认的显式页头 %j', async value => {
    add('bad', value);
    expect(await runSemanticChecksForSubject(subject)).toEqual([]);
    expect(stubs.generate).not.toHaveBeenCalled();
  });

  it.each(['---', '---yaml', '--- yaml', '--- yml'])('Wiki 的 %s 头在 YAML 文档结束后的本地备注仍不送检', async marker => {
    const { parseFrontmatter, validateFrontmatter } = await import('@/server/wiki/frontmatter');
    for (const [i, nl] of ['\n', '\r\n', '\r'].entries()) {
      const body = '正文甲' + i + nl + '正文乙' + i;
      const raw = [marker, 'title: Doc', 'created: 2026-12-28', 'updated: 2026-12-28',
        'tags: []', 'sources: []', '...', '# 编辑备注 https://example.org/?token=private', '', '---', body].join(nl);
      if (nl !== '\r') {
        const original = parseFrontmatter(raw);
        expect(validateFrontmatter({ ...original.data }).valid).toBe(true);
        expect(original.body).toEqual(body);
      }
      add('doc-' + i, raw);
    }
    await runSemanticChecksForSubject(subject);
    expect(stubs.generate).toHaveBeenCalledOnce();
    const prompt = stubs.generate.mock.calls[0][3];
    expect(prompt).not.toMatch(/编辑备注|token|private/);
    for (const [i, nl] of ['\n', '\r\n', '\r'].entries()) expect(prompt).toContain('正文甲' + i + nl + '正文乙' + i);
  });

  it.each(['\n', '\r\n', '\r'])('Wiki 体检保留单独以省略号结尾后的实际正文与普通分隔线 %j', async nl => {
    add('double', ['\uFEFF--- yaml', 'local: hidden', '... # 结束', '  # private', '', '# secret', '--- # note', '事实甲', '事实乙'].join(nl));
    add('single', ['---', 'local: hidden', '...', '# 正文标题', '可见正文。', '---', '下节。'].join(nl));
    add('normal', ['---', 'local: hidden', '---', '# 公开标题', '---', '结论。'].join(nl));
    await runSemanticChecksForSubject(subject);
    expect(stubs.generate).toHaveBeenCalledOnce();
    const prompt = stubs.generate.mock.calls[0][3];
    expect(prompt).not.toMatch(/hidden|结束|private|secret|note/);
    expect(prompt).toContain('事实甲' + nl + '事实乙');
    expect(prompt).toContain('# 正文标题' + nl + '可见正文。' + nl + '---' + nl + '下节。');
    expect(prompt).toContain('# 公开标题' + nl + '---' + nl + '结论。');
  });

  it('Wiki 只有文件头和结束后的 YAML 备注时不调用模型', async () => {
    add('closed', '---\ntitle: Doc\n...\n# 注释中有私有资料\n---\n');
    add('empty', '--- yaml\ntitle: Doc\n...\n# 编辑备注\n');
    expect(await runSemanticChecksForSubject(subject)).toEqual([]);
    expect(stubs.generate).not.toHaveBeenCalled();
  });

  it.each(['\u2028', '\u2029'])('体检不把 Wiki 备注中的 %j 当作文件头行界', async sep => {
    const { parseFrontmatter, validateFrontmatter } = await import('@/server/wiki/frontmatter');
    for (const nl of ['\n', '\r\n']) {
      for (const start of ['---', '--- yaml', '---yaml']) {
        for (const end of ['---', '...']) {
          const publicText = '公开正文 ' + stubs.pages.length + '。';
          const text = [start, 'title: Doc', 'created: 2026-01-01', 'updated: 2026-01-01', 'tags: []',
            '# 本地备注' + sep + end, 'sources: ["https://example.org/?token=private"]', 'local: private-note',
            '---', publicText].join(nl);
          const original = parseFrontmatter(text);
          expect(validateFrontmatter({ ...original.data }).valid).toBe(true);
          expect(original.data.sources).toEqual(['https://example.org/?token=private']);
          expect(original.body).toBe(publicText);
          add('page-' + stubs.pages.length, text);
        }
      }
    }
    await runSemanticChecksForSubject(subject);
    const prompt = stubs.generate.mock.calls.map(call => call[3]).join('\n');
    expect(prompt).not.toMatch(/本地备注|token=private|private-note/);
    for (const i of stubs.pages.keys()) expect(prompt).toContain('公开正文 ' + i + '。');
  });
});
