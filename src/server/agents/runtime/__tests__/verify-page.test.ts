import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const runAgentLoop = vi.fn();
const isWebSearchConfigured = vi.fn();
const webSearch = vi.fn();

vi.mock('../agent-loop', () => ({ runAgentLoop: (o: unknown) => runAgentLoop(o) }));
vi.mock('../../../search/web-search', () => ({
  isWebSearchConfigured: () => isWebSearchConfigured(),
  webSearch: (q: string) => webSearch(q),
}));

import { runPageVerification } from '../verify-page';
import type { AgentContext, CitedSource } from '../../types';
import { AgentCancelled } from '../errors';
import { BudgetExceededError } from '../budget';

const PAGE_MD = `---\ntitle: Quicksort\ncreated: '2026-01-01'\nupdated: '2026-01-01'\ntags: []\nsources: []\n---\n\nBody prose.\n\n> [!example] 例题\n> Quicksort was invented in 1959.\n`;

function baseInput(overrides: object = {}) {
  return {
    slug: 'quicksort',
    subjectSlug: 'general',
    content: PAGE_MD,
    existingPages: [{ slug: 'quicksort' }],
    relevantChunks: [],
    languageDirective: '',
    ...overrides,
  };
}

function makeCtx() {
  return {
    emit: vi.fn(),
    citedSources: new Map<string, CitedSource>(),
  } as unknown as AgentContext;
}

const resolveSkill = (id: string) => ({ id, name: id }) as never;

beforeEach(() => {
  runAgentLoop.mockReset();
  isWebSearchConfigured.mockReset();
  webSearch.mockReset();
});
afterEach(() => vi.clearAllMocks());

describe('runPageVerification', () => {
  it('not configured → runs self-check skill (ingest-verifier)', async () => {
    isWebSearchConfigured.mockReturnValue(false);
    runAgentLoop.mockResolvedValue({ runId: 'r', output: { action: 'update', path: 'p', content: 'self' }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 });
    const ctx = makeCtx();
    await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(runAgentLoop).toHaveBeenCalledTimes(1);
    expect(runAgentLoop.mock.calls[0][0].skill.id).toBe('ingest-verifier');
  });

  it('triage empty → passthrough, no search/apply', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop.mockResolvedValueOnce({ runId: 'r', output: { doubtfulClaims: [] }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 });
    const ctx = makeCtx();
    const r = await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(runAgentLoop).toHaveBeenCalledTimes(1); // triage only
    expect(webSearch).not.toHaveBeenCalled();
    const out = r.output as { action: string; path: string; content: string };
    expect(out.action).toBe('update'); // slug in existingPages
    expect(out.content).toBe(PAGE_MD); // passthrough
  });

  it('has evidence → apply, cited urls appended to frontmatter + recorded in ctx', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop
      .mockResolvedValueOnce({ runId: 'r1', output: { doubtfulClaims: [{ excerpt: 'invented in 1959', query: 'quicksort invented year', reason: 'date' }] }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 })
      .mockResolvedValueOnce({ runId: 'r2', output: { action: 'update', path: 'wiki/general/quicksort.md', content: PAGE_MD.replace('1959', '1959 (Hoare)'), citedSources: [{ url: 'https://en.wikipedia.org/wiki/Quicksort', title: 'Quicksort - Wikipedia' }] }, tokensUsed: 2, stepCount: 1, cacheHitTokens: 0 });
    webSearch.mockResolvedValue([{ title: 'Quicksort - Wikipedia', url: 'https://en.wikipedia.org/wiki/Quicksort', snippet: 'developed by Tony Hoare in 1959' }]);
    const ctx = makeCtx();
    const r = await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(runAgentLoop).toHaveBeenCalledTimes(2); // triage + apply
    expect(webSearch).toHaveBeenCalledTimes(1);
    const out = r.output as { content: string };
    expect(out.content).toContain('https://en.wikipedia.org/wiki/Quicksort'); // in frontmatter sources
    expect(ctx.citedSources!.get('https://en.wikipedia.org/wiki/Quicksort')).toMatchObject({
      title: 'Quicksort - Wikipedia',
      citedBy: ['quicksort'],
      fallbackContent: 'developed by Tony Hoare in 1959',
    });
  });

  it('has evidence → persists ctx.citedSources to checkpoint (⑨ 续传补源)', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop
      .mockResolvedValueOnce({ runId: 'r1', output: { doubtfulClaims: [{ excerpt: 'e', query: 'quicksort year', reason: 'date' }] }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 })
      .mockResolvedValueOnce({ runId: 'r2', output: { action: 'update', path: 'wiki/general/quicksort.md', content: PAGE_MD, citedSources: [{ url: 'https://en.wikipedia.org/wiki/Quicksort', title: 'Quicksort - Wikipedia' }] }, tokensUsed: 2, stepCount: 1, cacheHitTokens: 0 });
    webSearch.mockResolvedValue([{ title: 'Quicksort - Wikipedia', url: 'https://en.wikipedia.org/wiki/Quicksort', snippet: 'Tony Hoare 1959' }]);
    const putCitedSources = vi.fn();
    const ctx = {
      emit: vi.fn(),
      citedSources: new Map<string, CitedSource>(),
      checkpoint: { putCitedSources, getCitedSources: () => [] },
    } as unknown as AgentContext;
    await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(putCitedSources).toHaveBeenCalledTimes(1);
    const persisted = putCitedSources.mock.calls[0][0] as CitedSource[];
    expect(persisted).toEqual([...ctx.citedSources!.values()]);
    expect(persisted[0]).toMatchObject({ url: 'https://en.wikipedia.org/wiki/Quicksort', citedBy: ['quicksort'] });
  });

  it('triage empty → does NOT persist citedSources (no checkpoint write)', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop.mockResolvedValueOnce({ runId: 'r', output: { doubtfulClaims: [] }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 });
    const putCitedSources = vi.fn();
    const ctx = {
      emit: vi.fn(),
      citedSources: new Map<string, CitedSource>(),
      checkpoint: { putCitedSources, getCitedSources: () => [] },
    } as unknown as AgentContext;
    await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(putCitedSources).not.toHaveBeenCalled();
  });

  it('has doubtful but zero evidence → self-check', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop
      .mockResolvedValueOnce({ runId: 'r1', output: { doubtfulClaims: [{ excerpt: 'x', query: 'q', reason: 'r' }] }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 })
      .mockResolvedValueOnce({ runId: 'r2', output: { action: 'update', path: 'p', content: 'self' }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 });
    webSearch.mockResolvedValue([]); // zero results
    const ctx = makeCtx();
    await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(webSearch).toHaveBeenCalledTimes(1);
    expect(runAgentLoop).toHaveBeenCalledTimes(2);
    expect(runAgentLoop.mock.calls[1][0].skill.id).toBe('ingest-verifier'); // fell back to self-check
  });

  it('dedups queries and caps at 3 searches', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    const claims = [
      { excerpt: 'a', query: 'dup', reason: 'r' },
      { excerpt: 'b', query: 'dup', reason: 'r' },
      { excerpt: 'c', query: 'q2', reason: 'r' },
      { excerpt: 'd', query: 'q3', reason: 'r' },
      { excerpt: 'e', query: 'q4', reason: 'r' },
    ];
    runAgentLoop
      .mockResolvedValueOnce({ runId: 'r1', output: { doubtfulClaims: claims }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 })
      .mockResolvedValueOnce({ runId: 'r2', output: { action: 'update', path: 'p', content: PAGE_MD, citedSources: [] }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 });
    webSearch.mockResolvedValue([{ title: 't', url: 'https://x.com', snippet: 's' }]);
    const ctx = makeCtx();
    await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    // unique queries: dup,q2,q3,q4 → capped to 3
    expect(webSearch).toHaveBeenCalledTimes(3);
  });

  // --- triage 自身抛错的降级链（自检 → passthrough）---------------------------

  /** 取本次 run emit 过的 ingest:warn 事件消息。 */
  function warnMessages(ctx: AgentContext): string[] {
    const emit = ctx.emit as unknown as { mock: { calls: unknown[][] } };
    return emit.mock.calls.filter((c) => c[0] === 'ingest:warn').map((c) => String(c[1]));
  }

  it('triage 抛错 → 降级自检 skill（核查失败不该杀掉整个采集）', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop
      .mockRejectedValueOnce(new Error('No object generated: the model did not return a response.'))
      .mockResolvedValueOnce({ runId: 'r2', output: { action: 'update', path: 'p', content: 'self' }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 });
    const ctx = makeCtx();
    const r = await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(runAgentLoop).toHaveBeenCalledTimes(2); // triage(挂) + 自检
    expect(runAgentLoop.mock.calls[1][0].skill.id).toBe('ingest-verifier');
    expect(webSearch).not.toHaveBeenCalled(); // 没有 claims 可搜
    expect(r.output).toEqual({ action: 'update', path: 'p', content: 'self' });
    expect(warnMessages(ctx)).toHaveLength(1); // 「这页没走 triage」必须可见
  });

  it('triage 与自检都抛错 → 原样通过，内容逐字未变', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop.mockRejectedValue(new Error('boom'));
    const ctx = makeCtx();
    const r = await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(runAgentLoop).toHaveBeenCalledTimes(2); // 不再有第三次尝试
    const out = r.output as { action: string; path: string; content: string };
    expect(out.content).toBe(PAGE_MD); // 降级不得改写正文
    expect(out.action).toBe('update'); // slug 命中 existingPages
    expect(out.path).toBe('wiki/general/quicksort.md');
    expect(warnMessages(ctx)).toHaveLength(2); // triage 失败 + 自检失败各一条
  });

  it('triage 抛 AgentCancelled → 原样上抛（取消不是失败，不降级）', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop.mockRejectedValueOnce(new AgentCancelled());
    const ctx = makeCtx();
    await expect(runPageVerification({ resolveSkill, ctx, input: baseInput() })).rejects.toBeInstanceOf(AgentCancelled);
    expect(runAgentLoop).toHaveBeenCalledTimes(1); // 不跑自检
    expect(warnMessages(ctx)).toHaveLength(0);
  });

  it('自检阶段抛 AgentCancelled → 原样上抛（不兜成 passthrough）', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop
      .mockRejectedValueOnce(new Error('triage boom'))
      .mockRejectedValueOnce(new AgentCancelled());
    const ctx = makeCtx();
    await expect(runPageVerification({ resolveSkill, ctx, input: baseInput() })).rejects.toBeInstanceOf(AgentCancelled);
    expect(runAgentLoop).toHaveBeenCalledTimes(2);
  });

  it('apply 抛错 → 原样上抛（降级只包 triage/自检，不得包住 apply）', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop
      .mockResolvedValueOnce({ runId: 'r1', output: { doubtfulClaims: [{ excerpt: 'e', query: 'q', reason: 'r' }] }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 })
      .mockRejectedValueOnce(new Error('apply boom'));
    webSearch.mockResolvedValue([{ title: 't', url: 'https://x.com', snippet: 's' }]);
    const ctx = makeCtx();
    // apply 已经拿到证据，是真正的核查产出环节；静默 passthrough 会丢掉已付费的核查结果。
    await expect(runPageVerification({ resolveSkill, ctx, input: baseInput() })).rejects.toThrow('apply boom');
  });

  it('triage 抛 BudgetExceededError → 原样上抛（预算击穿是控制流，不降级）', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop.mockRejectedValueOnce(new BudgetExceededError('maxTokensPerJob', 10, 5));
    const ctx = makeCtx();
    await expect(runPageVerification({ resolveSkill, ctx, input: baseInput() })).rejects.toBeInstanceOf(BudgetExceededError);
    expect(runAgentLoop).toHaveBeenCalledTimes(1);
  });

  it('自检抛 BudgetExceededError → 原样上抛（不兜成 passthrough）', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop
      .mockRejectedValueOnce(new Error('triage boom'))
      .mockRejectedValueOnce(new BudgetExceededError('maxTokensPerJob', 10, 5));
    const ctx = makeCtx();
    await expect(runPageVerification({ resolveSkill, ctx, input: baseInput() })).rejects.toBeInstanceOf(BudgetExceededError);
    expect(runAgentLoop).toHaveBeenCalledTimes(2);
  });

  it('零证据 → 自检抛错 → 原样通过（三处「转自检」统一收口）', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop
      .mockResolvedValueOnce({ runId: 'r1', output: { doubtfulClaims: [{ excerpt: 'x', query: 'q', reason: 'r' }] }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 })
      .mockRejectedValueOnce(new Error('self-check boom'));
    webSearch.mockResolvedValue([]); // 零证据 → 转自检
    const ctx = makeCtx();
    const r = await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(runAgentLoop).toHaveBeenCalledTimes(2);
    expect((r.output as { content: string }).content).toBe(PAGE_MD);
    expect(warnMessages(ctx)).toHaveLength(1);
  });

  it('未配置 web 搜索 → 自检抛错 → 原样通过（同一处收口）', async () => {
    isWebSearchConfigured.mockReturnValue(false);
    runAgentLoop.mockRejectedValueOnce(new Error('self-check boom'));
    const ctx = makeCtx();
    const r = await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(runAgentLoop).toHaveBeenCalledTimes(1);
    expect((r.output as { content: string }).content).toBe(PAGE_MD);
    expect(warnMessages(ctx)).toHaveLength(1);
  });

  it('content 缺失时不 passthrough，抛原异常（宁可失败也不提交空页覆盖上一阶段产物）', async () => {
    isWebSearchConfigured.mockReturnValue(false);
    runAgentLoop.mockRejectedValueOnce(new Error('self-check boom'));
    const ctx = makeCtx();
    await expect(
      runPageVerification({ resolveSkill, ctx, input: baseInput({ content: undefined }) }),
    ).rejects.toThrow('self-check boom');
  });

  describe('搜索预算随难点档位缩放（P1 T5）', () => {
    const manyClaims = Array.from({ length: 8 }, (_, i) => ({
      excerpt: `claim ${i}`,
      query: `query ${i}`,
      reason: 'check',
    }));

    function runWithDifficulties(difficulties: unknown) {
      isWebSearchConfigured.mockReturnValue(true);
      runAgentLoop
        .mockResolvedValueOnce({ runId: 't', output: { doubtfulClaims: manyClaims }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 })
        .mockResolvedValueOnce({ runId: 'a', output: { action: 'update', path: 'p', content: PAGE_MD, citedSources: [] }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 });
      webSearch.mockResolvedValue([{ url: 'https://e.com', title: 't', snippet: 's' }]);
      return runPageVerification({ resolveSkill, ctx: makeCtx(), input: baseInput({ difficulties }) });
    }

    it('无难点/无 high → normal 档：搜索上限 3', async () => {
      await runWithDifficulties([{ concept: 'x', difficulty: 'medium' }]);
      expect(webSearch).toHaveBeenCalledTimes(3);
    });

    it('含 high 难点 → deep 档：搜索上限 6', async () => {
      await runWithDifficulties([
        { concept: 'x', difficulty: 'high' },
        { concept: 'y', difficulty: 'low' },
      ]);
      expect(webSearch).toHaveBeenCalledTimes(6);
    });

    it('difficulties 缺失时维持 normal 档', async () => {
      await runWithDifficulties(undefined);
      expect(webSearch).toHaveBeenCalledTimes(3);
    });
  });
});
