import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Subject } from '@/lib/contracts';

const llm = vi.hoisted(() => ({ generateStructuredOutput: vi.fn() }));
vi.mock('@/server/llm/provider-registry', () => llm);

interface RouteStub { maxTokens: number; contextWindow?: number; fullRerankLimit?: number }
const router = vi.hoisted(() => ({
  resolveTask: vi.fn((): RouteStub => ({ maxTokens: 8192 })),
}));
vi.mock('@/server/llm/task-router', () => router);

const retrieval = vi.hoisted(() => ({ hybridRankSlugs: vi.fn(async () => [] as string[]) }));
vi.mock('@/server/search/hybrid-retrieval', () => retrieval);

import { computeReadingPath, generatePathSummaries } from '../reading-path-service';

const subject: Subject = {
  id: 's1', slug: 'music', name: '基础乐理', description: '', augmentationLevel: 'standard',
  createdAt: '', updatedAt: '',
};

function page(slug: string, pathSummary?: string) {
  return { slug, title: slug.toUpperCase(), summary: `${slug} summary`, ...(pathSummary ? { pathSummary } : {}) };
}

beforeEach(() => {
  vi.clearAllMocks();
  router.resolveTask.mockReturnValue({ maxTokens: 8192, contextWindow: undefined, fullRerankLimit: undefined });
  retrieval.hybridRankSlugs.mockResolvedValue([]);
});

describe('computeReadingPath', () => {
  it('无新页且无失效条目 → mode none、零 LLM 调用、返回旧序', async () => {
    const result = await computeReadingPath({
      subject, language: 'zh', pages: [page('a'), page('b')], previousOrder: ['b', 'a'], newSlugs: [],
    });
    expect(result).toEqual({ order: ['b', 'a'], mode: 'none', warnings: [] });
    expect(llm.generateStructuredOutput).not.toHaveBeenCalled();
  });

  it('不在旧清单中的页视为新页（非 ingest 路径建的页）', async () => {
    llm.generateStructuredOutput.mockResolvedValue({ order: ['a', 'c', 'b'] });
    const result = await computeReadingPath({
      subject, language: 'zh', pages: [page('a'), page('b'), page('c')], previousOrder: ['a', 'b'], newSlugs: [],
    });
    expect(result.mode).toBe('full');
    expect(result.order).toEqual(['a', 'c', 'b']);
  });

  it('页数 ≤ n → 整体重排，走 reading-path:order，非法输出被修复', async () => {
    llm.generateStructuredOutput.mockResolvedValue({ order: ['c', 'x', 'a', 'a'] });
    const result = await computeReadingPath({
      subject, language: 'zh', pages: [page('a'), page('b'), page('c')], previousOrder: ['a', 'b'], newSlugs: ['c'],
    });
    expect(result.mode).toBe('full');
    expect(llm.generateStructuredOutput.mock.calls[0][0]).toBe('reading-path:order');
    // 模型漏了 b：按旧序前驱 a 补回
    expect(result.order).toEqual(['c', 'a', 'b']);
  });

  it('缺 pathSummary 时用「标题 + 截断 summary」兜底进入 prompt', async () => {
    llm.generateStructuredOutput.mockResolvedValue({ order: ['a', 'b'] });
    await computeReadingPath({
      subject, language: 'zh', pages: [page('a', '有摘要'), page('b')], previousOrder: ['a'], newSlugs: ['b'],
    });
    const userPrompt = llm.generateStructuredOutput.mock.calls[0][3] as string;
    expect(userPrompt).toContain('有摘要');
    expect(userPrompt).toContain('b summary');
  });

  it('页数 > n 且旧页 ≤ nTitle → 标题全景锚点插入', async () => {
    router.resolveTask.mockReturnValue({ maxTokens: 8192, contextWindow: undefined, fullRerankLimit: 2 });
    llm.generateStructuredOutput.mockResolvedValue({ placements: [{ slug: 'c', after: 'a' }] });
    const result = await computeReadingPath({
      subject, language: 'zh', pages: [page('a'), page('b'), page('c')], previousOrder: ['a', 'b'], newSlugs: ['c'],
    });
    expect(result.mode).toBe('title');
    expect(result.order).toEqual(['a', 'c', 'b']);
    const userPrompt = llm.generateStructuredOutput.mock.calls[0][3] as string;
    expect(userPrompt).toContain('- a | A');
    expect(userPrompt).toContain('- b | B');
    expect(retrieval.hybridRankSlugs).not.toHaveBeenCalled();
  });

  it('标题全景也放不下 → 检索兜底；召回不足用旧序末尾补足', async () => {
    // 4k 窗口约容纳数百个标题条目，1000 篇必然超出标题全景
    router.resolveTask.mockReturnValue({ maxTokens: 100, contextWindow: 4000, fullRerankLimit: 1 });
    const old = Array.from({ length: 1000 }, (_, i) => page(`p${i}`));
    retrieval.hybridRankSlugs.mockResolvedValue(['p3']);
    llm.generateStructuredOutput.mockImplementation(async (_task, _schema, _sys, user: string) => {
      expect(user).toContain('- p3 | P3');
      expect(user).toContain('- p999 | P999');
      expect(user).not.toContain('- p500 | P500');
      return { placements: [{ slug: 'new', after: 'p3' }] };
    });
    const result = await computeReadingPath({
      subject, language: 'zh', pages: [...old, page('new')], previousOrder: old.map((p) => p.slug), newSlugs: ['new'],
    });
    expect(result.mode).toBe('retrieval');
    expect(result.order.indexOf('new')).toBe(result.order.indexOf('p3') + 1);
    expect(result.order).toHaveLength(1001);
    expect(retrieval.hybridRankSlugs).toHaveBeenCalledWith('s1', expect.stringContaining('NEW'), expect.any(Number));
  });

  it('LLM 抛错直接上抛（由调用方处置）', async () => {
    llm.generateStructuredOutput.mockRejectedValue(new Error('boom'));
    await expect(computeReadingPath({
      subject, language: 'zh', pages: [page('a'), page('b')], previousOrder: ['a'], newSlugs: ['b'],
    })).rejects.toThrow('boom');
  });
});

describe('generatePathSummaries', () => {
  it('逐页调用 reading-path:summary，单页失败跳过并告警', async () => {
    llm.generateStructuredOutput.mockImplementation(async (_t, _s, _sys, user: string) => {
      if (user.includes('BAD')) throw new Error('nope');
      return { pathSummary: '  讲音程  ' };
    });
    const warnings: string[] = [];
    const out = await generatePathSummaries(
      subject,
      [{ slug: 'a', title: 'A', body: 'ok' }, { slug: 'b', title: 'B', body: 'BAD' }],
      { language: 'zh', onWarning: (w) => warnings.push(w) },
    );
    expect(llm.generateStructuredOutput.mock.calls[0][0]).toBe('reading-path:summary');
    expect(out.get('a')).toBe('讲音程');
    expect(out.has('b')).toBe(false);
    expect(warnings).toHaveLength(1);
  });

  it('已中止时上抛而非吞掉', async () => {
    const controller = new AbortController();
    controller.abort();
    llm.generateStructuredOutput.mockRejectedValue(new Error('aborted'));
    await expect(generatePathSummaries(subject, [{ slug: 'a', title: 'A', body: 'x' }], {
      language: 'zh', abortSignal: controller.signal,
    })).rejects.toThrow();
  });
});
