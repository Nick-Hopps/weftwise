import { describe, expect, it, vi } from 'vitest';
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
