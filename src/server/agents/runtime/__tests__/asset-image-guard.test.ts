import { describe, expect, it, vi } from 'vitest';
import { restoreAssetImages } from '../asset-image-guard';
import type { AgentRunResult } from '../agent-loop';

const URL = '/api/assets/s/a.webp';
const BASE = `导语。\n\n> [!diagram] 📊 图。\n> ![图。](${URL})\n\n结尾。\n`;
const result = (content: unknown): AgentRunResult => ({
  runId: 'r', output: { action: 'update', path: 'wiki/s/p.md', content }, tokensUsed: 7, stepCount: 1, cacheHitTokens: 0,
});

describe('restoreAssetImages', () => {
  it('题框无法对应时退回底稿，保留用量并警告', () => {
    const baseline = '> [!quiz] 试题\n> 题干\n>\n> ---\n>\n> ![答案](' + URL + ')';
    const emit = vi.fn();
    const fixed = restoreAssetImages({ result: result('新正文。'), baseline, emit });
    expect(fixed).toMatchObject({ output: { content: baseline }, tokensUsed: 7 });
    expect(emit).toHaveBeenCalledWith('ingest:warn', expect.any(String), expect.objectContaining({ keptDraft: true }));
  });

  it('合规产物：原样返回同一个对象，不发事件', () => {
    const emit = vi.fn();
    const first = result(`${BASE}\n> [!quiz] ❓ 自测\n> 问题\n`);
    expect(restoreAssetImages({ result: first, baseline: BASE, emit, slug: 'p' })).toBe(first);
    expect(emit).not.toHaveBeenCalled();
  });

  it('图片行被改坏：返回换回原行的内容，其余字段不变，并告警', () => {
    const emit = vi.fn();
    const first = result(BASE.replace(`> ![图。](${URL})`, `> [${URL}]`));
    const fixed = restoreAssetImages({ result: first, baseline: BASE, emit, slug: 'p' });
    expect(fixed).not.toBe(first);
    expect(fixed).toMatchObject({ runId: 'r', tokensUsed: 7, output: { path: 'wiki/s/p.md', content: BASE } });
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][0]).toBe('ingest:warn');
    expect(emit.mock.calls[0][2]).toMatchObject({ slug: 'p', repaired: [URL], reinserted: [] });
  });

  it('图块被删：插回并在事件里记为 reinserted', () => {
    const emit = vi.fn();
    const fixed = restoreAssetImages({ result: result('导语。\n\n结尾。\n'), baseline: BASE, emit, slug: 'p' });
    expect((fixed.output as { content: string }).content).toContain(`> ![图。](${URL})`);
    expect(emit.mock.calls[0][2]).toMatchObject({ repaired: [], reinserted: [URL] });
  });

  it('产物没有字符串 content：原样返回', () => {
    const emit = vi.fn();
    const first = result(undefined);
    expect(restoreAssetImages({ result: first, baseline: BASE, emit })).toBe(first);
    expect(emit).not.toHaveBeenCalled();
  });
});
