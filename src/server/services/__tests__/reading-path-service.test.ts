import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangesetEntry, Subject } from '@/lib/contracts';
import type { AgentContext } from '../../agents/types';
import { createIngestSummaries, refreshPendingPathSummaries } from '../reading-path-pending';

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
    const assertCanDispatch = vi.fn();
    retrieval.hybridRankSlugs.mockResolvedValue(['p3']);
    llm.generateStructuredOutput.mockImplementation(async (_task, _schema, _sys, user: string) => {
      expect(user).toContain('- p3 | P3');
      expect(user).toContain('- p999 | P999');
      expect(user).not.toContain('- p500 | P500');
      return { placements: [{ slug: 'new', after: 'p3' }] };
    });
    const result = await computeReadingPath({
      subject, language: 'zh', pages: [...old, page('new')], previousOrder: old.map((p) => p.slug), newSlugs: ['new'], assertCanDispatch,
    });
    expect(result.mode).toBe('retrieval');
    expect(result.order.indexOf('new')).toBe(result.order.indexOf('p3') + 1);
    expect(result.order).toHaveLength(1001);
    expect(retrieval.hybridRankSlugs).toHaveBeenCalledWith('s1', expect.stringContaining('NEW'), expect.any(Number), assertCanDispatch);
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

describe('采集定稿页提前准备学习路线摘要', () => {
  function setup(count: number) {
    const entries: ChangesetEntry[] = Array.from({ length: count }, (_, i) => ({
      action: i === 1 ? 'update' : 'create',
      path: 'wiki/music/p' + i + '.md',
      content: '---\ntitle: P' + i + '\npathSummary: 旧摘要\n---\n\n定稿 ' + i,
    }));
    const ctx = { subject, pending: { entries }, emit: vi.fn(), cancelled: () => false } as unknown as AgentContext;
    const language = vi.fn(() => 'zh');
    const early = createIngestSummaries(ctx, language);
    const finish = () => refreshPendingPathSummaries(ctx, early.language(), 'ingest:warn', early);
    return { entries, ctx, early, language, finish };
  }

  it('空位给已就绪页，收尾补到原上限 4，单页失败沿用旧摘要且每页只请求一次', async () => {
    const { entries, ctx, early, language, finish } = setup(9);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const seen: number[] = [];
    let active = 0;
    let peak = 0;
    llm.generateStructuredOutput.mockImplementation(async (_task, _schema, _system, user: string) => {
      const i = Number(user.match(/定稿 (\d+)/)?.[1]);
      seen.push(i);
      peak = Math.max(++active, peak);
      await gate;
      active--;
      if (i === 1) throw new Error('单页失败');
      return { pathSummary: '新摘要 ' + i };
    });
    for (const i of [4, 1, 3, 2]) early.onFinalPage(entries[i], 0, vi.fn());
    expect(seen).toEqual([]);
    early.onFinalPage(entries[0], 1, vi.fn());
    expect(seen).toEqual([4]);
    early.onFinalPage(entries[5], 2, vi.fn());
    expect(seen).toEqual([4, 1]);
    early.onFinalPage(entries[6], 3, vi.fn());
    early.onFinalPage(entries[7], 4, vi.fn());
    const result = finish();
    expect(seen).toEqual([4, 1, 3, 2]);
    expect(entries[4].content).toContain('旧摘要');
    release();
    const { summaries, createdSlugs } = await result;
    expect(peak).toBe(4);
    expect(seen.sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(language).toHaveBeenCalledTimes(1);
    expect(createdSlugs).toEqual(['p0', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8']);
    expect(summaries.get('p1')).toBe('旧摘要');
    expect(entries[4].content).toContain('pathSummary: 新摘要 4');
    expect(ctx.emit).toHaveBeenCalledWith('ingest:warn', expect.stringContaining('p1'));
  });

  it.each(['cancel', 'writer-error'])('%s 只等待在途，不再取下一页，不改正文', async cause => {
    const { entries, ctx, early, finish } = setup(4);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    llm.generateStructuredOutput.mockImplementation(async () => {
      await gate;
      return { pathSummary: '迟到' };
    });
    let aborted = false;
    const check = () => { if (aborted) throw new Error('writer-error'); };
    early.onFinalPage(entries[0], 0, check);
    early.onFinalPage(entries[1], 1, check);
    early.onFinalPage(entries[2], 1, check);
    expect(llm.generateStructuredOutput).toHaveBeenCalledTimes(1);
    if (cause === 'cancel') ctx.cancelled = () => true;
    else aborted = true;
    release();
    await new Promise(resolve => setImmediate(resolve));
    await expect(finish()).rejects.toThrow(cause === 'cancel' ? 'Agent cancelled' : 'writer-error');
    await early.drain();
    expect(llm.generateStructuredOutput).toHaveBeenCalledTimes(1);
    expect(entries.every(entry => entry.content?.includes('旧摘要'))).toBe(true);
  });
});

describe('generatePathSummaries', () => {
  it('写摘要断点时已失去执行权，向上抛出控制流错误', async () => {
    const { AgentCancelled } = await import('../../agents/runtime/errors');
    const expired = new AgentCancelled();
    const warn = vi.fn();
    llm.generateStructuredOutput.mockResolvedValue({ pathSummary: '新摘要' });
    await expect(generatePathSummaries(subject, [{ slug: 'a', title: 'A', body: '正文' }], {
      language: 'zh', onWarning: warn,
      checkpoint: { get: () => undefined, put: () => { throw expired; } },
    })).rejects.toBe(expired);
    expect(warn).not.toHaveBeenCalled();
  });

  it('续传只复用同一输入的成功摘要，全文、标题、主题说明或语言变动时重做', async () => {
    const saved = new Map<string, string>();
    const checkpoint = {
      get: (slug: string, hash: string) => saved.get(slug + hash),
      put: (slug: string, hash: string, summary: string) => { saved.set(slug + hash, summary); },
    };
    const item = { slug: 'a', title: '主题', body: '文'.repeat(12001) };
    const run = (page = item, language = 'Chinese', topic = subject) =>
      generatePathSummaries(topic, [page], { language, checkpoint });
    llm.generateStructuredOutput.mockRejectedValueOnce(new Error('busy')).mockResolvedValue({ pathSummary: '路线' });
    expect((await run()).size).toBe(0);
    expect((await run()).get('a')).toBe('路线');
    expect((await run()).get('a')).toBe('路线');
    expect(llm.generateStructuredOutput).toHaveBeenCalledTimes(2);
    await run({ ...item, body: item.body + '末' });
    await run({ ...item, title: '新标题' });
    await run(item, 'English');
    await run(item, 'Chinese', { ...subject, description: '新的简介' });
    expect(llm.generateStructuredOutput).toHaveBeenCalledTimes(6);
  });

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
