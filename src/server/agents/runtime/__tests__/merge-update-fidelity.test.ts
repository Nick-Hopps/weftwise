import { describe, expect, it, vi } from 'vitest';
import { createArticleParser } from '@/lib/article-toc';
import { assembleWriterPage } from '../assemble-writer-page';
import { reconcileMergeUpdateFidelity } from '../merge-update-fidelity';
import type { AgentRunResult } from '../agent-loop';

const EXISTING = [
  '---',
  'title: 旧标题',
  'tags: []',
  'sources: []',
  '---',
  '',
  '# 章节一',
  '',
  '既有正文带 [[must-keep]] 链接，长度要足够让缩水判定有意义。'.repeat(4),
].join('\n');

function run(output: unknown): AgentRunResult {
  return { runId: 'r', output, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 };
}

// 组装后的 writer 产物是完整文件（含 frontmatter），且刻意违规（丢链接/丢标题/严重缩水）。
const BAD_FULL_FILE = ['---', 'title: 新标题', 'tags: []', '---', '', '短稿。'].join('\n');

describe('reconcileMergeUpdateFidelity', () => {
  const parser = createArticleParser(true);
  const path = '/api/assets/s/img.webp';
  const image = '![题图](' + path + ')';
  const broken = '[' + path + ']';
  const quiz = '> [!quiz] 选择题\n> 问题。\n>\n> ---\n';
  async function append(old: string, draft: string) {
    const existingContent = EXISTING + '\n\n' + old;
    const first = run({ action: 'update', path: 'p', content: BAD_FULL_FILE + '\n\n' + draft });
    const rerun = vi.fn(async () => first);
    const result = await reconcileMergeUpdateFidelity({ existingContent, first, rerun, emit: vi.fn() });
    expect(rerun).toHaveBeenCalledOnce();
    const content = (result.output as { content: string }).content;
    const prefix = existingContent + '\n\n---\n\n短稿。\n\n';
    expect(content.startsWith(prefix)).toBe(true);
    const addition = content.slice(prefix.length);
    expect(addition).not.toContain(path);
    return addition;
  }

  it.each(['新答案。', '> 新答案。', '    新答案。'])('追加短稿时答案图去重保留折叠的续行 %s', async continuation => {
    const old = quiz + '> ' + image + '\n旧答案。';
    const addition = await append(old, quiz + '> ' + broken + '\n' + continuation);
    expect(parser.parse(addition).children).toMatchObject([{
      type: 'blockquote', children: [{ type: 'paragraph' }, { type: 'thematicBreak' },
        { type: 'paragraph', children: [{ type: 'text', value: '新答案。' }] }],
    }]);
  });

  it.each([
    ['- ', '\n    '], ['- ', '\n\n    '], ['1. ', '\n'], ['- [x] ', '\n    '], ['- ', '\n    ' + broken + '\n    '],
    ['- ', '\n\n    ' + broken + '\n    '], ['- [x] ', '\n\n    ' + broken + '\n    '],
  ])('列表首图去重时保留 %s 内的后文 %j', async (prefix, space) => {
    const addition = await append(image + '\n\n' + image, prefix + broken + space + '新增论点。');
    expect(parser.parse(addition).children).toMatchObject([{
      type: 'list', ordered: prefix === '1. ', children: [{ type: 'listItem', checked: prefix.includes('[x]') ? true : null,
        children: [{ type: 'paragraph', children: [{ type: 'text', value: '新增论点。' }] }] }],
    }]);
  });

  it.each(['\r', '\r\n', '\n'])('真实组装的短稿以 %j 分行，去重图片不丢前后新增文字', async eol => {
    const existingContent = EXISTING + '\n\n' + image;
    const bodyText = ['新增第一句。', '', broken, '', '新增第二句。'].join(eol);
    const first = run(assembleWriterPage({ item: { slug: 'short' }, bodyText, subjectSlug: 's', existingPageContent: existingContent }));
    const rerun = vi.fn(async () => first);
    const result = await reconcileMergeUpdateFidelity({ existingContent, first, rerun, emit: vi.fn() });
    expect(rerun).toHaveBeenCalledOnce();
    expect((result.output as { content: string }).content).toBe(existingContent + '\n\n---\n\n新增第一句。' + eol.repeat(3) + '新增第二句。');
  });

  it.each(['\r', '\r\n', '\n'])('保留 %j 分隔的列表和折叠答案的后文', async eol => {
    const formatted = quiz.replaceAll('\n', eol);
    const block = formatted + '> ' + broken + eol + '答案不能丢。';
    const addition = await append(quiz + '> ' + image, block);
    expect(addition).toBe(formatted + '> 答案不能丢。');
    expect(await append(image, '- ' + broken + eol + '  新增论点。')).toBe('- 新增论点。');
  });

  it('列表首图去重不能将整个嵌套列表提升到顶层', async () => {
    const addition = await append(image, '- ' + broken + '\n    - 新增论点。');
    expect(parser.parse(addition).children).toMatchObject([{
      type: 'list', children: [{ type: 'listItem', children: [{ type: 'list', children: [{ type: 'listItem' }] }] }],
    }]);
  });

  it('列表项开头的引用中只有图片时，下一段引用仍在列表内', async () => {
    const addition = await append(image, '- > ' + broken + '\n\n    > 新增论点。');
    expect(parser.parse(addition).children).toMatchObject([{
      type: 'list', children: [{ type: 'listItem', children: [{ type: 'blockquote', children: [{ type: 'paragraph' }] }] }],
    }]);
  });

  it('追加短稿时只去除本次恢复的重复图，保留新增材料、原有有效图片和代码', async () => {
    const url = '/api/assets/s/photo.webp';
    const old = EXISTING + '\n\n![照片](' + url + ')';
    const raw = '[' + url + ']';
    const addition = '新增文字。\n\n![新增图注](' + url + ')\n\n~~~md\n' + raw + '\n~~~';
    const oldTwice = old + '\n\n![照片](' + url + ')';
    const short = run({ action: 'update', path: 'p', content: BAD_FULL_FILE + '\n\n' + addition + '\n\n' + raw });
    const rerun = vi.fn(async () => short);
    const result = await reconcileMergeUpdateFidelity({ existingContent: oldTwice, first: short, rerun, emit: vi.fn() });
    expect(rerun).toHaveBeenCalledOnce();
    expect(result.output).toMatchObject({ content: oldTwice + '\n\n---\n\n短稿。\n\n' + addition });
  });

  it('两次违规且新增稿只剩修复过的旧图时，无须追加空分隔线', async () => {
    const url = '/api/assets/s/photo.webp';
    const old = EXISTING + '\n\n![照片](' + url + ')';
    const short = run({ action: 'update', path: 'p', content: '[' + url + ']' });
    const result = await reconcileMergeUpdateFidelity({ existingContent: old, first: short, rerun: async () => short, emit: vi.fn() });
    expect(result.output).toMatchObject({ content: old });
  });

  it('首稿合规时原样返回（对象本体不换）', async () => {
    const first = run({ action: 'update', path: 'p', content: `${EXISTING}\n\n新增一段。` });
    const rerun = vi.fn();
    const r = await reconcileMergeUpdateFidelity({ existingContent: EXISTING, first, rerun, emit: vi.fn() });
    expect(r).toBe(first);
    expect(rerun).not.toHaveBeenCalled();
  });

  it('两次违规走保守回落：拼接的重写草稿必须剥掉 frontmatter，不得泄入正文（评审 I-4）', async () => {
    const first = run({ action: 'update', path: 'p', content: BAD_FULL_FILE });
    const rerun = vi.fn(async () => run({ action: 'update', path: 'p', content: BAD_FULL_FILE }));
    const emit = vi.fn();
    const r = await reconcileMergeUpdateFidelity({ existingContent: EXISTING, first, rerun, emit, slug: 's' });

    const content = (r.output as { content: string }).content;
    // 既有正文逐字保留在前
    expect(content).toContain('[[must-keep]]');
    expect(content.startsWith('---\ntitle: 旧标题')).toBe(true);
    // 追加段不得再出现第二个 frontmatter 块
    expect(content.match(/^---$/gm)?.length ?? 0).toBeLessThanOrEqual(3); // 首块 2 条 + 分隔线 1 条
    expect(content).not.toContain('title: 新标题');
    expect(content).toContain('短稿。');
    expect(emit).toHaveBeenCalledWith('ingest:warn', expect.stringContaining('fidelity'), expect.anything());
  });
});
