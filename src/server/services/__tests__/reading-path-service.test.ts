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

describe('computeReadingPath 评审修正（I2 / I3 / M2 / M5）', () => {
  it('I2：预算算出为零（maxTokens 挤占整个窗口）→ 不调 LLM，新页按标题追加末尾并告警', async () => {
    router.resolveTask.mockReturnValue({ maxTokens: 40_000 });
    const result = await computeReadingPath({
      subject, language: 'zh', pages: [page('a'), page('c'), page('b')], previousOrder: ['a'], newSlugs: ['c', 'b'],
    });
    expect(llm.generateStructuredOutput).not.toHaveBeenCalled();
    expect(result.order).toEqual(['a', 'b', 'c']);
    expect(result.mode).toBe('fallback');
    expect(result.warnings.join('\n')).toMatch(/contextWindow|maxTokens/);
  });

  it('I3：全部是新页且超过 n → 先对前 n 篇整体重排播种，其余分批插入，结果完整', async () => {
    router.resolveTask.mockReturnValue({ maxTokens: 8192, fullRerankLimit: 3 });
    const all = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'];
    llm.generateStructuredOutput.mockImplementation(async (_t, _schema, system: string, user: string) => {
      if (system.includes('maintain the recommended reading order')) {
        const seeded = all.filter((s) => user.includes(`- ${s} [NEW]`));
        return { order: [...seeded].reverse() };
      }
      const fresh = all.filter((s) => user.includes(`- ${s} | ${s.toUpperCase()} |`));
      return { placements: fresh.map((slug) => ({ slug, after: null })) };
    });
    const result = await computeReadingPath({
      subject, language: 'zh', pages: all.map((s) => page(s)), previousOrder: [], newSlugs: all,
    });
    const firstUser = llm.generateStructuredOutput.mock.calls[0][3] as string;
    expect(firstUser.match(/\[NEW\]/g)).toHaveLength(3);
    expect(llm.generateStructuredOutput.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(new Set(result.order)).toEqual(new Set(all));
    expect(result.order).toHaveLength(7);
  });

  it('I3：新页的 token 开销计入预算，一次放不下时分批，每批 prompt 不超出输入预算', async () => {
    router.resolveTask.mockReturnValue({ maxTokens: 500, contextWindow: 2500, fullRerankLimit: 1 });
    const old = Array.from({ length: 5 }, (_, i) => page(`o${i}`));
    const fresh = Array.from({ length: 30 }, (_, i) => page(`n${i}`, `新页 ${i} 讲一个依赖前面内容的概念，为后续章节铺路`));
    llm.generateStructuredOutput.mockImplementation(async (_t, _s, _sys, user: string) => ({
      placements: fresh.filter((p) => user.includes(`- ${p.slug} |`)).map((p) => ({ slug: p.slug, after: 'o0' })),
    }));
    const result = await computeReadingPath({
      subject, language: 'zh', pages: [...old, ...fresh], previousOrder: old.map((p) => p.slug), newSlugs: fresh.map((p) => p.slug),
    });
    const { countTokens } = await import('@/server/sources/source-chunker');
    expect(llm.generateStructuredOutput.mock.calls.length).toBeGreaterThan(1);
    for (const call of llm.generateStructuredOutput.mock.calls) {
      expect(countTokens(call[2] as string) + countTokens(call[3] as string)).toBeLessThanOrEqual(2500 - 500);
    }
    expect(result.order).toHaveLength(35);
  });

  it('M2：模型回显展示格式（"c [NEW]"）时按真实 slug 识别，不当未知丢弃', async () => {
    llm.generateStructuredOutput.mockResolvedValue({ order: ['c [NEW]', ' a ', 'b'] });
    const result = await computeReadingPath({
      subject, language: 'zh', pages: [page('a'), page('b'), page('c')], previousOrder: ['a', 'b'], newSlugs: ['c'],
    });
    expect(result.order).toEqual(['c', 'a', 'b']);
  });

  it('M2：整体重排修复了大量缺失时给出告警', async () => {
    llm.generateStructuredOutput.mockResolvedValue({ order: ['x', 'y'] });
    const result = await computeReadingPath({
      subject, language: 'zh', pages: [page('a'), page('b'), page('c')], previousOrder: ['a', 'b'], newSlugs: ['c'],
    });
    expect(result.order).toEqual(['a', 'b', 'c']);
    expect(result.warnings.join('\n')).toMatch(/repaired/);
  });

  it('思考耗尽 maxTokens（finishReason=length 且输出几乎全是 reasoning）→ 抛出可操作的明确错误', async () => {
    const { NoObjectGeneratedError } = await import('ai');
    llm.generateStructuredOutput.mockRejectedValue(new NoObjectGeneratedError({
      message: 'No object generated: could not parse the response.',
      text: '',
      response: { id: 'r1', timestamp: new Date(), modelId: 'deepseek-flash' },
      usage: { inputTokens: 1171, outputTokens: 8192, totalTokens: 9363, reasoningTokens: 8192 },
      finishReason: 'length',
    }));
    await expect(computeReadingPath({
      subject, language: 'zh', pages: [page('a'), page('b')], previousOrder: ['a'], newSlugs: ['b'],
    })).rejects.toThrow(/8192\/8192 output tokens on reasoning.*raise maxTokens of reading-path:order/);
  });

  it('其他失败原样上抛，不被改写', async () => {
    const original = new Error('network down');
    llm.generateStructuredOutput.mockRejectedValue(original);
    await expect(computeReadingPath({
      subject, language: 'zh', pages: [page('a'), page('b')], previousOrder: ['a'], newSlugs: ['b'],
    })).rejects.toBe(original);
  });

  it('M5：只有一篇页面时不调 LLM', async () => {
    const result = await computeReadingPath({
      subject, language: 'zh', pages: [page('only')], previousOrder: [], newSlugs: ['only'],
    });
    expect(result.order).toEqual(['only']);
    expect(llm.generateStructuredOutput).not.toHaveBeenCalled();
  });
});

describe('generatePathSummaries', () => {
  it('中途取消后不启动排队的摘要，等待在途调用退出', async () => {
    const controller = new AbortController();
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const requests: number[] = [];
    llm.generateStructuredOutput.mockImplementation(async () => {
      requests.push(requests.length);
      if (requests.length === 1) {
        await Promise.resolve();
        controller.abort();
        throw new Error('aborted');
      }
      await wait;
      return { pathSummary: '迟到的摘要' };
    });
    let finished = false;
    const result = generatePathSummaries(subject,
      Array.from({ length: 8 }, (_, i) => ({ slug: String(i), title: String(i), body: 'page' })),
      { language: 'zh', abortSignal: controller.signal },
    ).catch(error => { finished = true; return error; });
    await new Promise(resolve => setImmediate(resolve));
    expect.soft(finished).toBe(false);
    release();
    expect(await result).toMatchObject({ message: 'aborted' });
    await new Promise(resolve => setImmediate(resolve));
    expect(requests).toHaveLength(4);
  });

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

  it('摘要里的 [[wikilink]] 确定性还原为纯文本（实测模型会从正文抄链接进来）', async () => {
    llm.generateStructuredOutput.mockResolvedValue({
      pathSummary: '依托 [[major-scales|大调音阶]] 与 [[triads]]，为 [[other:transposition]] 打基础。',
    });
    const out = await generatePathSummaries(subject, [{ slug: 'a', title: 'A', body: 'x' }], { language: 'zh' });
    expect(out.get('a')).toBe('依托 大调音阶 与 triads，为 transposition 打基础。');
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
