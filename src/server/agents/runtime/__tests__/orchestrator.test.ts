// src/server/agents/runtime/__tests__/orchestrator.test.ts
import { describe, expect, it, vi } from 'vitest';
import { buildFanoutInput, runPipeline, WriterConflictError } from '../orchestrator';
import { findBareCalloutViolations } from '@/server/wiki/bare-callout';
import { BudgetExceededError, createBudgetTracker } from '../budget';
import { AgentCancelled } from '../agent-loop';
import type { AgentContext, SkillTemplate, StoredChunk, IngestCheckpoint } from '../../types';
import type { ChangesetEntry } from '@/lib/contracts';

const mockRun = vi.fn();
const mockRunPageVerification = vi.fn();

vi.mock('../agent-loop', () => ({
  runAgentLoop: (opts: { skill: { id: string }; input: unknown }) => mockRun(opts),
  AgentCancelled: class extends Error {},
}));

vi.mock('../verify-page', () => ({
  runPageVerification: (o: unknown) => mockRunPageVerification(o),
}));

const mockRunPageSupplement = vi.fn();
vi.mock('../supplement-page', () => ({
  runPageSupplement: (o: unknown) => mockRunPageSupplement(o),
}));

function ctxStub(chunks: StoredChunk[] = [], checkpoint?: IngestCheckpoint): AgentContext {
  const chunkStore = new Map<string, StoredChunk>();
  for (const c of chunks) chunkStore.set(`${c.sourceId}:${c.id}`, c);
  return {
    job: { id: 'j' } as AgentContext['job'],
    subject: { slug: 'general' } as AgentContext['subject'],
    emit: vi.fn(),
    // 真实 tracker（而非纯 mock）：orchestrator 的 fanout 分支现在会 reserve/settle，
    // 用真实实现才能验证并发排队/释放语义不被 mock 掩盖。
    budget: createBudgetTracker({ maxSteps: 25, maxTokensPerJob: 500_000, maxParallelSubAgents: 2 }),
    overlay: { snapshot: vi.fn(() => ({ snapshot: () => ({}), readPage: vi.fn(), search: vi.fn(), putEntries: vi.fn() })), readPage: vi.fn(), search: vi.fn(), putEntries: vi.fn() } as unknown as AgentContext['overlay'],
    toolRegistry: { register: vi.fn(), resolve: vi.fn(() => []), get: vi.fn() },
    skillRegistry: { get: vi.fn(), list: vi.fn(() => []), degraded: vi.fn(() => []) },
    rootRunId: 'r0',
    parentRunId: null,
    cancelled: () => false,
    committed: { value: false },
    pending: { entries: [] },
    chunkStore,
    budgetSnapshot: { maxSteps: 25, maxTokensPerJob: 500_000, maxParallelSubAgents: 2 },
    checkpoint,
  } as AgentContext;
}

const stubSkill = (id: string): SkillTemplate => ({
  id, name: id, description: '', version: 1, tools: [], canDispatch: [], systemPrompt: '',
});

function fakeCheckpoint(seed?: {
  summaries?: Record<string, string>;
  plan?: unknown;
  pages?: Record<string, ChangesetEntry>;
}): IngestCheckpoint & { _spies: { putSummary: ReturnType<typeof vi.fn>; putPlan: ReturnType<typeof vi.fn>; putPage: ReturnType<typeof vi.fn>; deleteStagePage: ReturnType<typeof vi.fn> } } {
  const summaries = new Map(Object.entries(seed?.summaries ?? {}));
  const pages = new Map(Object.entries(seed?.pages ?? {}));
  const enricherPages = new Map<string, ChangesetEntry>();
  const verifierPages = new Map<string, ChangesetEntry>();
  const supplementPages = new Map<string, ChangesetEntry>();
  let citedSources: import('../../types').CitedSource[] = [];
  let plan = seed?.plan;
  const putSummary = vi.fn((k: string, s: string) => { summaries.set(k, s); });
  const putPlan = vi.fn((o: unknown) => { plan = o; });
  const putPage = vi.fn((slug: string, e: ChangesetEntry) => { pages.set(slug, e); });
  const deleteStagePage = vi.fn((kind: 'writer-page' | 'enricher-page' | 'verifier-page' | 'supplement-page', slug: string) => {
    if (kind === 'writer-page') pages.delete(slug);
    else if (kind === 'enricher-page') enricherPages.delete(slug);
    else if (kind === 'verifier-page') verifierPages.delete(slug);
    else if (kind === 'supplement-page') supplementPages.delete(slug);
  });
  return {
    getChunkSummary: (k) => summaries.get(k),
    putChunkSummary: putSummary,
    getPlan: () => plan,
    putPlan,
    getWriterPage: (slug) => pages.get(slug),
    putWriterPage: putPage,
    getWriterOutline: () => undefined,
    putWriterOutline: () => {},
    deleteWriterOutline: () => {},
    getWriterSection: () => undefined,
    putWriterSection: () => {},
    deleteWriterStage: () => {},
    getEnricherPage: (slug) => enricherPages.get(slug),
    putEnricherPage: (slug, entry) => { enricherPages.set(slug, entry); },
    getVerifierPage: (slug) => verifierPages.get(slug),
    putVerifierPage: (slug, entry) => { verifierPages.set(slug, entry); },
    getSupplementPage: (slug) => supplementPages.get(slug),
    putSupplementPage: (slug, entry) => { supplementPages.set(slug, entry); },
    deleteStagePage,
    getCitedSources: () => citedSources,
    putCitedSources: (list) => { citedSources = list; },
    hasAny: () => summaries.size > 0 || plan !== undefined || pages.size > 0 || enricherPages.size > 0 || verifierPages.size > 0 || supplementPages.size > 0 || citedSources.length > 0,
    progress: () => ({ plan: plan !== undefined, chunkSummaries: summaries.size, writerPages: pages.size, totalPages: null }),
    clear: vi.fn(),
    _spies: { putSummary, putPlan, putPage, deleteStagePage },
  };
}

const chunk = (sourceId: string, id: string, text: string): StoredChunk =>
  ({ sourceId, id, heading: '', text });

describe('orchestrator.runPipeline: sequence', () => {
  it('顺序执行并传递输出', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({ runId: '1', output: { plan: { pages: [] } }, tokensUsed: 0, stepCount: 1 })
      .mockResolvedValueOnce({ runId: '2', output: { final: 'ok' }, tokensUsed: 0, stepCount: 1 });
    const result = await runPipeline({
      steps: [{ kind: 'sequence', skillId: 'planner' }, { kind: 'sequence', skillId: 'reviewer' }],
      resolveSkill: stubSkill,
      ctx: ctxStub(),
      initialInput: { sources: [] },
    });
    expect(result).toEqual({ final: 'ok' });
  });

  it('carryThrough 把指定 key 从前一 carry 透传到新 carry', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({ runId: '1', output: { plan: { pages: [] } }, tokensUsed: 0, stepCount: 1 })
      .mockResolvedValueOnce({ runId: '2', output: { final: 'ok' }, tokensUsed: 0, stepCount: 1 });
    await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug', 'chunkRefs'] },
        { kind: 'sequence', skillId: 'reviewer' },
      ],
      resolveSkill: stubSkill,
      ctx: ctxStub(),
      initialInput: { subjectSlug: 'general', chunkRefs: [{ key: 'k' }], other: 'dropped' },
    });
    // reviewer 的输入 = carryThrough keys + planner 输出
    expect(mockRun.mock.calls[1][0].input).toEqual({
      subjectSlug: 'general',
      chunkRefs: [{ key: 'k' }],
      plan: { pages: [] },
    });
  });

  it('omitFromInput 从该步输入中剔除指定 key', async () => {
    mockRun.mockReset();
    mockRun.mockResolvedValueOnce({ runId: '1', output: { done: true }, tokensUsed: 0, stepCount: 1 });
    await runPipeline({
      steps: [{ kind: 'sequence', skillId: 'reviewer', omitFromInput: ['chunkRefs', 'outline'] }],
      resolveSkill: stubSkill,
      ctx: ctxStub(),
      initialInput: { chunkRefs: [{ key: 'k' }], outline: '- x', plan: { pages: [] } },
    });
    expect(mockRun.mock.calls[0][0].input).toEqual({ plan: { pages: [] } });
  });
});

describe('orchestrator.runPipeline: map', () => {
  it('逐块只注入本块全文（不广播全文 outline，避免 O(N²) token），把 summary 写回 content', async () => {
    mockRun.mockReset();
    mockRun.mockImplementation(async (opts: { input: { id: string } }) => ({
      runId: `m-${opts.input.id}`,
      output: { summary: `摘要:${opts.input.id}` },
      tokensUsed: 0,
      stepCount: 1,
    }));
    const ctx = ctxStub([chunk('s1', 'c0', '全文零'), chunk('s1', 'c1', '全文一')]);
    const result = await runPipeline({
      steps: [{ kind: 'map', skillId: 'summarizer', fromOutput: 'chunkRefs', intoOutput: 'chunkRefs' }],
      resolveSkill: stubSkill,
      ctx,
      initialInput: {
        outline: '- [s1:c0] x\n- [s1:c1] y',
        chunkRefs: [
          { key: 's1:c0', sourceId: 's1', id: 'c0', heading: '', content: '' },
          { key: 's1:c1', sourceId: 's1', id: 'c1', heading: '', content: '' },
        ],
      },
    });
    // summarizer 收到本块全文，但绝不携带整份 outline（O(N²) 根因）
    expect(mockRun.mock.calls[0][0].input).toMatchObject({ text: '全文零' });
    expect((mockRun.mock.calls[0][0].input as Record<string, unknown>).outline).toBeUndefined();
    const r = result as { chunkRefs: Array<{ content: string }> };
    expect(r.chunkRefs.map((c) => c.content)).toEqual(['摘要:c0', '摘要:c1']);
  });

  it('chunkStore 缺失的块跳过并 emit warn，原 item 保留', async () => {
    mockRun.mockReset();
    const ctx = ctxStub([]); // 空 chunkStore
    const result = await runPipeline({
      steps: [{ kind: 'map', skillId: 'summarizer', fromOutput: 'chunkRefs', intoOutput: 'chunkRefs' }],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { chunkRefs: [{ key: 's1:c9', sourceId: 's1', id: 'c9', heading: '', content: '' }] },
    });
    expect(mockRun).not.toHaveBeenCalled();
    expect(ctx.emit).toHaveBeenCalledWith('ingest:warn', expect.stringContaining('s1:c9'), expect.anything());
    const r = result as { chunkRefs: Array<{ key: string }> };
    expect(r.chunkRefs[0].key).toBe('s1:c9');
  });

  it('summarizer 输出缺 summary 时原 item 保留并 emit warn', async () => {
    mockRun.mockReset();
    mockRun.mockResolvedValueOnce({ runId: 'm-c0', output: '纯文本', tokensUsed: 0, stepCount: 1 });
    const ctx = ctxStub([chunk('s1', 'c0', '全文零')]);
    const result = await runPipeline({
      steps: [{ kind: 'map', skillId: 'summarizer', fromOutput: 'chunkRefs', intoOutput: 'chunkRefs' }],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { chunkRefs: [{ key: 's1:c0', sourceId: 's1', id: 'c0', heading: '', content: '' }] },
    });
    expect(ctx.emit).toHaveBeenCalledWith('ingest:warn', expect.stringContaining('s1:c0'), expect.objectContaining({ skillId: 'summarizer' }));
    const r = result as { chunkRefs: Array<{ content: string }> };
    expect(r.chunkRefs[0].content).toBe('');
  });

  it('某块 summarizer 抛错时降级为空摘要、不中断全程、其余块照常处理', async () => {
    // map 是逐块独立摘要：单块失败不应拖垮整本书的 ingest（writer 用 chunkStore 全文，不依赖摘要）。
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({ runId: 'm-c0', output: { summary: '摘要:c0' }, tokensUsed: 0, stepCount: 1 })
      .mockRejectedValueOnce(new Error('LLM exploded'))
      .mockResolvedValueOnce({ runId: 'm-c2', output: { summary: '摘要:c2' }, tokensUsed: 0, stepCount: 1 });
    const ctx = ctxStub([chunk('s1', 'c0', '全文零'), chunk('s1', 'c1', '全文一'), chunk('s1', 'c2', '全文二')]);
    ctx.budgetSnapshot.maxParallelSubAgents = 1; // 串行使断言确定
    const result = await runPipeline({
      steps: [{ kind: 'map', skillId: 'summarizer', fromOutput: 'chunkRefs', intoOutput: 'chunkRefs' }],
      resolveSkill: stubSkill,
      ctx,
      initialInput: {
        chunkRefs: [
          { key: 's1:c0', sourceId: 's1', id: 'c0', heading: '', content: '' },
          { key: 's1:c1', sourceId: 's1', id: 'c1', heading: '', content: '' },
          { key: 's1:c2', sourceId: 's1', id: 'c2', heading: '', content: '' },
        ],
      },
    });
    expect(mockRun).toHaveBeenCalledTimes(3); // 失败块不阻止后续派发
    const r = result as { chunkRefs: Array<{ content: string }> };
    expect(r.chunkRefs.map((c) => c.content)).toEqual(['摘要:c0', '', '摘要:c2']); // 失败块降级为空
    expect(ctx.emit).toHaveBeenCalledWith('ingest:warn', expect.stringContaining('s1:c1'), expect.objectContaining({ skillId: 'summarizer' }));
  });

  it('summarizer 抛 BudgetExceededError 时仍中断全程（控制流异常不被吞）', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({ runId: 'm-c0', output: { summary: '摘要:c0' }, tokensUsed: 0, stepCount: 1 })
      .mockRejectedValueOnce(new BudgetExceededError('maxTokensPerJob', 600000, 500000));
    const ctx = ctxStub([chunk('s1', 'c0', '全文零'), chunk('s1', 'c1', '全文一')]);
    ctx.budgetSnapshot.maxParallelSubAgents = 1;
    await expect(runPipeline({
      steps: [{ kind: 'map', skillId: 'summarizer', fromOutput: 'chunkRefs', intoOutput: 'chunkRefs' }],
      resolveSkill: stubSkill,
      ctx,
      initialInput: {
        chunkRefs: [
          { key: 's1:c0', sourceId: 's1', id: 'c0', heading: '', content: '' },
          { key: 's1:c1', sourceId: 's1', id: 'c1', heading: '', content: '' },
        ],
      },
    })).rejects.toThrow(BudgetExceededError);
  });
});

describe('orchestrator.runPipeline: fanout', () => {
  it.each(['fanout', 'verify'] as const)('多来源同标题同分块 ID 按来源配对，缺块不移位（%s）', async kind => {
    const ctx = ctxStub([chunk('s1', 'c0', '10'), chunk('s2', 'c0', '14')]);
    const sources = [{ sourceId: 's1', filename: 'dispatch.md' }, { sourceId: 's2', filename: 'warehouse.md' }];
    const sourceRefs = [
      { sourceId: 's2', chunkIds: ['c0'] },
      { sourceId: 's1', chunkIds: ['missing', 'c0'] },
    ];
    const result = await buildFanoutInput({ sources }, { slug: 'b7', sourceRefs }, ctx, { kind });
    expect(result).toMatchObject({ relevantChunks: [
      { id: 'c0', text: '14', sourceId: 's2', filename: 'warehouse.md' },
      { id: 'c0', text: '10', sourceId: 's1', filename: 'dispatch.md' },
    ] });
  });

  it('按 sourceRefs 从 chunkStore 注入 relevantChunks（不透传 chunkRefs）', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({
        runId: 'p',
        output: { plan: { pages: [{ slug: 'a', sourceRefs: [{ sourceId: 's1', chunkIds: ['c0', 'c2'] }] }] } },
        tokensUsed: 0, stepCount: 1,
      })
      .mockResolvedValueOnce({ runId: 'w1', output: { action: 'create', path: 'wiki/general/a.md', content: '' }, tokensUsed: 0, stepCount: 1 });
    const ctx = ctxStub([chunk('s1', 'c0', '块零全文'), chunk('s1', 'c2', '块二全文')]);
    await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug', 'existingPages', 'chunkRefs'] },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages' },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', existingPages: [], chunkRefs: [{ key: 's1:c0' }] },
    });
    const writerInput = mockRun.mock.calls[1][0].input as Record<string, unknown>;
    expect(writerInput.relevantChunks).toEqual([
      { id: 'c0', heading: '', text: '块零全文' },
      { id: 'c2', heading: '', text: '块二全文' },
    ]);
    expect(writerInput.subjectSlug).toBe('general');
    expect(writerInput.chunkRefs).toBeUndefined();
    expect(writerInput.sources).toBeUndefined();
  });

  it('sourceRefs 引用缺失块时跳过 + emit warn', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({
        runId: 'p',
        output: { plan: { pages: [{ slug: 'a', sourceRefs: [{ sourceId: 's1', chunkIds: ['c404'] }] }] } },
        tokensUsed: 0, stepCount: 1,
      })
      .mockResolvedValueOnce({ runId: 'w1', output: { action: 'create', path: 'wiki/general/a.md', content: '' }, tokensUsed: 0, stepCount: 1 });
    const ctx = ctxStub([]);
    await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner' },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages' },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: {},
    });
    expect(ctx.emit).toHaveBeenCalledWith('ingest:warn', expect.stringContaining('c404'), expect.anything());
    const writerInput = mockRun.mock.calls[1][0].input as Record<string, unknown>;
    expect(writerInput.relevantChunks).toEqual([]);
  });

  it('sourceRefs 零匹配时 emit zero-chunks warn', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({
        runId: 'p',
        output: { plan: { pages: [{ slug: 'a', sourceRefs: [{ sourceId: 's1', chunkIds: ['c404'] }] }] } },
        tokensUsed: 0, stepCount: 1,
      })
      .mockResolvedValueOnce({ runId: 'w1', output: { action: 'create', path: 'wiki/general/a.md', content: '' }, tokensUsed: 0, stepCount: 1 });
    const ctx = ctxStub([]);
    await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner' },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages' },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: {},
    });
    expect(ctx.emit).toHaveBeenCalledWith(
      'ingest:warn',
      expect.stringContaining('zero relevant chunks'),
      expect.objectContaining({ slug: 'a' }),
    );
  });

  it('languageDirective 从 initialInput 透传到 writer input', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({
        runId: 'p',
        output: { plan: { pages: [{ slug: 'a', sourceRefs: [] }] } },
        tokensUsed: 0, stepCount: 1,
      })
      .mockResolvedValueOnce({ runId: 'w1', output: { action: 'create', path: 'wiki/general/a.md', content: '' }, tokensUsed: 0, stepCount: 1 });
    const ctx = ctxStub([]);
    await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug', 'existingPages', 'languageDirective'] },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages' },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', existingPages: [], languageDirective: 'LANG_DIRECTIVE' },
    });
    const writerInput = mockRun.mock.calls[1][0].input as Record<string, unknown>;
    expect(writerInput.languageDirective).toBe('LANG_DIRECTIVE');
  });

  it('languageDirective 透传到 summarizer (map) input', async () => {
    mockRun.mockReset();
    mockRun.mockImplementation(async (opts: { input: { id: string } }) => ({
      runId: `m-${opts.input.id}`,
      output: { summary: `摘要:${opts.input.id}` },
      tokensUsed: 0,
      stepCount: 1,
    }));
    const ctx = ctxStub([chunk('s1', 'c0', '全文零')]);
    await runPipeline({
      steps: [{ kind: 'map', skillId: 'summarizer', fromOutput: 'chunkRefs', intoOutput: 'chunkRefs' }],
      resolveSkill: stubSkill,
      ctx,
      initialInput: {
        outline: '',
        languageDirective: 'LANG_DIRECTIVE',
        chunkRefs: [{ key: 's1:c0', sourceId: 's1', id: 'c0', heading: '', content: '' }],
      },
    });
    expect(mockRun.mock.calls[0][0].input).toMatchObject({ languageDirective: 'LANG_DIRECTIVE' });
  });

  it('writer fanout 把共享上下文(plan/existingPages)排在 page 专属内容之前，构成可缓存公共前缀', async () => {
    // DeepSeek 自动前缀缓存仅在「从第 0 token 起完全一致」时命中。
    // 共享上下文须落在各 writer 序列化输入的公共前缀内，否则 fanout 无法复用缓存。
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({
        runId: 'p',
        output: { plan: { pages: [{ slug: 'page-a', sourceRefs: [] }, { slug: 'page-b', sourceRefs: [] }] } },
        tokensUsed: 0, stepCount: 1,
      })
      .mockResolvedValueOnce({ runId: 'wa', output: { action: 'create', path: 'wiki/general/page-a.md', content: '' }, tokensUsed: 0, stepCount: 1 })
      .mockResolvedValueOnce({ runId: 'wb', output: { action: 'create', path: 'wiki/general/page-b.md', content: '' }, tokensUsed: 0, stepCount: 1 });
    const ctx = ctxStub([]);
    ctx.budgetSnapshot.maxParallelSubAgents = 1; // 串行确保 call 顺序确定
    await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug', 'existingPages'] },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages' },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', existingPages: [{ slug: 'existing-a', title: 'A', summary: 's' }] },
    });
    const inA = JSON.stringify(mockRun.mock.calls[1][0].input);
    const inB = JSON.stringify(mockRun.mock.calls[2][0].input);
    let i = 0;
    while (i < inA.length && inA[i] === inB[i]) i++;
    const sharedPrefix = inA.slice(0, i); // 两个 writer 输入的公共前缀（DeepSeek 可缓存部分）
    expect(sharedPrefix).toContain('existingPages');
    expect(sharedPrefix).toContain('"plan"');
  });

  it('writer 扁平输出（无 entry 包装）合并到父 overlay 且暴露给 reviewer', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({ runId: 'p', output: { plan: { pages: [{ slug: 'a', sourceRefs: [] }] } }, tokensUsed: 0, stepCount: 1 })
      .mockResolvedValueOnce({ runId: 'w1', output: { action: 'create', path: 'wiki/general/a.md', content: '# A' }, tokensUsed: 0, stepCount: 1 });
    const ctx = ctxStub([]);
    const result = await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug', 'existingPages'] },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages' },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', existingPages: [] },
    });
    // 父 overlay 收到的就是扁平 ChangesetEntry（无 .entry 包装）
    expect(ctx.overlay.putEntries).toHaveBeenCalledWith([
      { action: 'create', path: 'wiki/general/a.md', content: '# A' },
    ]);
    // writerOutputs（传给 reviewer）也是扁平形状
    expect((result as { writerOutputs: unknown[] }).writerOutputs).toEqual([
      { action: 'create', path: 'wiki/general/a.md', content: '# A' },
    ]);
  });

  it('writer 扁平 entry 累积进 ctx.pending（供 commit 自动提交，reviewer 无需重发）', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({ runId: 'p', output: { plan: { pages: [{ slug: 'a', sourceRefs: [] }, { slug: 'b', sourceRefs: [] }] } }, tokensUsed: 0, stepCount: 1 })
      .mockResolvedValueOnce({ runId: 'w1', output: { action: 'create', path: 'wiki/general/a.md', content: '# A' }, tokensUsed: 0, stepCount: 1 })
      .mockResolvedValueOnce({ runId: 'w2', output: { action: 'create', path: 'wiki/general/b.md', content: '# B' }, tokensUsed: 0, stepCount: 1 });
    const ctx = ctxStub([]);
    ctx.budgetSnapshot.maxParallelSubAgents = 1; // 串行确保累积顺序确定
    await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug', 'existingPages'] },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages' },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', existingPages: [] },
    });
    expect(ctx.pending.entries).toEqual([
      { action: 'create', path: 'wiki/general/a.md', content: '# A' },
      { action: 'create', path: 'wiki/general/b.md', content: '# B' },
    ]);
  });

  it('writer 路径冲突仍抛 WriterConflictError', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({ runId: 'p', output: { plan: { pages: [{ slug: 'a' }, { slug: 'a' }] } }, tokensUsed: 0, stepCount: 1 })
      .mockResolvedValueOnce({ runId: 'w1', output: { action: 'create', path: 'wiki/general/a.md', content: '' }, tokensUsed: 0, stepCount: 1 })
      .mockResolvedValueOnce({ runId: 'w2', output: { action: 'create', path: 'wiki/general/a.md', content: '' }, tokensUsed: 0, stepCount: 1 });
    await expect(runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner' },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages' },
      ],
      resolveSkill: stubSkill,
      ctx: ctxStub(),
      initialInput: {},
    })).rejects.toThrow(WriterConflictError);
  });

  it('T1.6: 冲突检测提前到 checkpoint.put 之前，冲突页不残留可续传检查点', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({ runId: 'p', output: { plan: { pages: [{ slug: 'a' }, { slug: 'a' }] } }, tokensUsed: 0, stepCount: 1 })
      .mockResolvedValueOnce({ runId: 'w1', output: { action: 'create', path: 'wiki/general/a.md', content: '# first' }, tokensUsed: 0, stepCount: 1 })
      .mockResolvedValueOnce({ runId: 'w2', output: { action: 'create', path: 'wiki/general/a.md', content: '# second' }, tokensUsed: 0, stepCount: 1 });
    const ckpt = fakeCheckpoint();
    const ctx = ctxStub([], ckpt);
    ctx.budgetSnapshot.maxParallelSubAgents = 1; // 串行：first 先完成落盘，second 后到检测冲突
    await expect(runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner' },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages', checkpointAs: 'writer-page' },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: {},
    })).rejects.toThrow(WriterConflictError);
    // 冲突页（同 path 的两个 writer 共用 slug 'a'）不得残留检查点：
    // second 检测到 path 已被认领时，撤销 first 已落盘的条目、自己也不写入。
    expect(ckpt.getWriterPage('a')).toBeUndefined();
    expect(ckpt._spies.deleteStagePage).toHaveBeenCalledWith('writer-page', 'a');
  });
});

describe('orchestrator.runPipeline: resume 防御（检查点残留同 path 冲突）', () => {
  it('resume 命中检查点中残留的同 path 冲突条目时丢弃后到者、emit warn 并重新生成', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({
        runId: 'p',
        output: { plan: { pages: [{ slug: 'a', sourceRefs: [] }, { slug: 'b', sourceRefs: [] }] } },
        tokensUsed: 0, stepCount: 1, cacheHitTokens: 0,
      })
      .mockResolvedValueOnce({ runId: 'wb', output: { action: 'create', path: 'wiki/general/b.md', content: '# B regenerated' }, tokensUsed: 0, stepCount: 1, cacheHitTokens: 0 });
    // 模拟旧版本残留：两条检查点条目（slug 'a' / 'b'）指向同一 path（本不该发生，但需能自愈）。
    const ckpt = fakeCheckpoint({
      pages: {
        a: { action: 'create', path: 'wiki/general/x.md', content: '# A cached' },
        b: { action: 'create', path: 'wiki/general/x.md', content: '# B cached (stale conflict)' },
      },
    });
    const ctx = ctxStub([], ckpt);
    ctx.budgetSnapshot.maxParallelSubAgents = 1; // 串行：a 先认领 path，b 后到触发冲突处理
    const result = await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug', 'existingPages'] },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages', checkpointAs: 'writer-page' },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', existingPages: [] },
    });
    // a 命中缓存直接用；b 的缓存被判定冲突丢弃后重新走 LLM（只有 1 次额外调用：planner + b）
    expect(mockRun).toHaveBeenCalledTimes(2);
    expect(ctx.emit).toHaveBeenCalledWith(
      'ingest:warn',
      expect.stringContaining('Checkpoint conflict'),
      expect.objectContaining({ slug: 'b' }),
    );
    expect(ckpt._spies.deleteStagePage).toHaveBeenCalledWith('writer-page', 'b');
    // 重新生成后 b 的 path 与 a 不再冲突，流水线正常完成、两页都在 pending 里
    const paths = ctx.pending.entries.map((e) => e.path).sort();
    expect(paths).toEqual(['wiki/general/b.md', 'wiki/general/x.md']);
    expect((result as { writerOutputs: unknown[] }).writerOutputs).toHaveLength(2);
  });
});

describe('orchestrator.runPipeline: 断点续传 (checkpointAs)', () => {
  it('map: 命中缓存摘要跳过 summarizer，未命中跑后落盘', async () => {
    mockRun.mockReset();
    mockRun.mockImplementation(async (opts: { input: { id: string } }) => ({
      runId: `m-${opts.input.id}`, output: { summary: `新摘要:${opts.input.id}` }, tokensUsed: 0, stepCount: 1, cacheHitTokens: 0,
    }));
    const ckpt = fakeCheckpoint({ summaries: { 's1:c0': '缓存摘要c0' } });
    const ctx = ctxStub([chunk('s1', 'c0', '全文零'), chunk('s1', 'c1', '全文一')], ckpt);
    const result = await runPipeline({
      steps: [{ kind: 'map', skillId: 'summarizer', fromOutput: 'chunkRefs', intoOutput: 'chunkRefs', checkpointAs: 'chunk-summary' }],
      resolveSkill: stubSkill,
      ctx,
      initialInput: {
        chunkRefs: [
          { key: 's1:c0', sourceId: 's1', id: 'c0', heading: '', content: '' },
          { key: 's1:c1', sourceId: 's1', id: 'c1', heading: '', content: '' },
        ],
      },
    });
    expect(mockRun).toHaveBeenCalledTimes(1); // 只跑 c1
    expect(mockRun.mock.calls[0][0].input.id).toBe('c1');
    const r = result as { chunkRefs: Array<{ content: string }> };
    expect(r.chunkRefs.map((c) => c.content)).toEqual(['缓存摘要c0', '新摘要:c1']);
    expect(ckpt._spies.putSummary).toHaveBeenCalledWith('s1:c1', '新摘要:c1');
    expect(ckpt._spies.putSummary).not.toHaveBeenCalledWith('s1:c0', expect.anything());
  });

  it('planner: 命中缓存 plan 跳过 LLM，carry 结构与正常跑一致', async () => {
    mockRun.mockReset();
    mockRun.mockResolvedValueOnce({ runId: 'w', output: { action: 'create', path: 'wiki/general/a.md', content: '' }, tokensUsed: 0, stepCount: 1, cacheHitTokens: 0 });
    const cachedPlan = { plan: { pages: [{ slug: 'a', sourceRefs: [] }] } };
    const ckpt = fakeCheckpoint({ plan: cachedPlan });
    const ctx = ctxStub([], ckpt);
    await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug', 'existingPages'], checkpointAs: 'plan' },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages', checkpointAs: 'writer-page' },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', existingPages: [] },
    });
    // planner 未调 LLM：唯一的 mockRun 调用是 writer
    expect(mockRun).toHaveBeenCalledTimes(1);
    const writerInput = mockRun.mock.calls[0][0].input as Record<string, unknown>;
    expect(writerInput.slug).toBe('a');
    expect(ckpt._spies.putPlan).not.toHaveBeenCalled();
  });

  it('fanout: 命中已写页跳过 writer，未命中跑后即时落盘；pending 含全部页', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({ runId: 'p', output: { plan: { pages: [{ slug: 'a', sourceRefs: [] }, { slug: 'b', sourceRefs: [] }] } }, tokensUsed: 0, stepCount: 1, cacheHitTokens: 0 })
      .mockResolvedValueOnce({ runId: 'wb', output: { action: 'create', path: 'wiki/general/b.md', content: '# B' }, tokensUsed: 0, stepCount: 1, cacheHitTokens: 0 });
    const cachedA: ChangesetEntry = { action: 'create', path: 'wiki/general/a.md', content: '# A(cached)' };
    const ckpt = fakeCheckpoint({ pages: { a: cachedA } });
    const ctx = ctxStub([], ckpt);
    ctx.budgetSnapshot.maxParallelSubAgents = 1;
    await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug', 'existingPages'] },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages', checkpointAs: 'writer-page' },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', existingPages: [] },
    });
    // planner 跑 1 次 + 只有 b 跑 writer（a 命中缓存）
    expect(mockRun).toHaveBeenCalledTimes(2);
    expect(ckpt._spies.putPage).toHaveBeenCalledWith('b', { action: 'create', path: 'wiki/general/b.md', content: '# B' });
    expect(ckpt._spies.putPage).not.toHaveBeenCalledWith('a', expect.anything());
    // pending 含缓存 a + 新写 b（reviewer 据此提交全书）
    expect(ctx.pending.entries).toEqual([
      cachedA,
      { action: 'create', path: 'wiki/general/b.md', content: '# B' },
    ]);
  });

  it('fanout: 某页失败时已完成页已落盘（fail-fast 不丢已完成工作）', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({ runId: 'p', output: { plan: { pages: [{ slug: 'a', sourceRefs: [] }, { slug: 'b', sourceRefs: [] }] } }, tokensUsed: 0, stepCount: 1, cacheHitTokens: 0 })
      .mockResolvedValueOnce({ runId: 'wa', output: { action: 'create', path: 'wiki/general/a.md', content: '# A' }, tokensUsed: 0, stepCount: 1, cacheHitTokens: 0 })
      .mockRejectedValueOnce(new Error('writer b 爆炸'));
    const ckpt = fakeCheckpoint();
    const ctx = ctxStub([], ckpt);
    ctx.budgetSnapshot.maxParallelSubAgents = 1; // 串行：a 先完成并落盘，再轮到 b 抛错
    await expect(runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug', 'existingPages'] },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages', checkpointAs: 'writer-page' },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', existingPages: [] },
    })).rejects.toThrow('writer b 爆炸');
    // a 在抛错前已落盘 → 重试可跳过
    expect(ckpt._spies.putPage).toHaveBeenCalledWith('a', { action: 'create', path: 'wiki/general/a.md', content: '# A' });
    expect(ckpt._spies.putPage).not.toHaveBeenCalledWith('b', expect.anything());
  });

  it('回归：无 checkpoint（ctx.checkpoint=undefined）时 map/planner/fanout 行为不变', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({ runId: 'p', output: { plan: { pages: [{ slug: 'a', sourceRefs: [] }] } }, tokensUsed: 0, stepCount: 1, cacheHitTokens: 0 })
      .mockResolvedValueOnce({ runId: 'w', output: { action: 'create', path: 'wiki/general/a.md', content: '# A' }, tokensUsed: 0, stepCount: 1, cacheHitTokens: 0 });
    const ctx = ctxStub(); // 无 checkpoint
    await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug', 'existingPages'], checkpointAs: 'plan' },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages', checkpointAs: 'writer-page' },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', existingPages: [] },
    });
    expect(mockRun).toHaveBeenCalledTimes(2); // planner + writer 照常都跑
    expect(ctx.pending.entries).toEqual([{ action: 'create', path: 'wiki/general/a.md', content: '# A' }]);
  });
});

describe('orchestrator.runPipeline: 多内容阶段（增益）', () => {
  it('enricher 阶段把上一阶段该页 content 按 path 注入为 draftContent', async () => {
    mockRun.mockReset();
    const captured: Record<string, unknown>[] = [];
    mockRun
      .mockImplementationOnce(async (opts: { input: unknown }) => {
        const input = opts.input as { slug: string };
        return { runId: 'w', output: { action: 'create', path: `wiki/general/${input.slug}.md`, content: `draft:${input.slug}` }, tokensUsed: 0, stepCount: 1 };
      })
      .mockImplementationOnce(async (opts: { input: unknown }) => {
        const input = opts.input as { slug: string; path?: string };
        captured.push(input as Record<string, unknown>);
        return { runId: 'e', output: { action: 'create', path: input.path ?? `wiki/general/${input.slug}.md`, content: `enriched:${input.slug}` }, tokensUsed: 0, stepCount: 1 };
      });
    const ctx = ctxStub();
    await runPipeline({
      steps: [
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages' },
        { kind: 'fanout', skillId: 'enricher', fromOutput: 'plan.pages', injectPriorPageAs: 'draftContent' },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', plan: { pages: [{ slug: 'a', sourceRefs: [] }] } },
    });
    expect(captured[0].draftContent).toBe('draft:a');
  });

  it('后阶段同 path 覆盖前阶段暂存（last-write-wins），pending 不重复', async () => {
    mockRun.mockReset();
    mockRun
      .mockImplementationOnce(async (opts: { input: unknown }) => {
        const input = opts.input as { slug: string };
        return { runId: 'w', output: { action: 'create', path: `wiki/general/${input.slug}.md`, content: 'draft' }, tokensUsed: 0, stepCount: 1 };
      })
      .mockImplementationOnce(async (opts: { input: unknown }) => {
        const input = opts.input as { slug: string };
        return { runId: 'e', output: { action: 'create', path: `wiki/general/${input.slug}.md`, content: 'enriched' }, tokensUsed: 0, stepCount: 1 };
      });
    const ctx = ctxStub();
    await runPipeline({
      steps: [
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages' },
        { kind: 'fanout', skillId: 'enricher', fromOutput: 'plan.pages', injectPriorPageAs: 'draftContent' },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', plan: { pages: [{ slug: 'a', sourceRefs: [] }] } },
    });
    const forA = ctx.pending.entries.filter((e) => e.path === 'wiki/general/a.md');
    expect(forA).toHaveLength(1);
    expect(forA[0].content).toBe('enriched');
  });

  it('writer 更新已有页（slug 命中 existingPages + flag）时注入 existingPageContent', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({ runId: 'p', output: { plan: { pages: [{ slug: 'existing-a', sourceRefs: [] }] } }, tokensUsed: 0, stepCount: 1 })
      // 保真通过（原样保留现有正文）——本用例只关心 existingPageContent 是否被注入，不涉及保真护栏。
      .mockResolvedValueOnce({ runId: 'w', output: { action: 'update', path: 'wiki/general/existing-a.md', content: 'EXISTING BODY' }, tokensUsed: 0, stepCount: 1 });
    const ctx = ctxStub([]);
    const readPage = vi.fn().mockResolvedValue({ markdown: 'EXISTING BODY' });
    ctx.overlay.readPage = readPage as unknown as AgentContext['overlay']['readPage'];
    await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug', 'existingPages'] },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages', injectExistingPageForUpdate: true },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', existingPages: [{ slug: 'existing-a', title: 'A', summary: 's' }] },
    });
    const writerInput = mockRun.mock.calls[1][0].input as Record<string, unknown>;
    expect(writerInput.existingPageContent).toBe('EXISTING BODY');
    expect(readPage).toHaveBeenCalledWith('general', 'existing-a');
  });

  it('writer 新建页（slug 不在 existingPages）不注入、也不读页', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({ runId: 'p', output: { plan: { pages: [{ slug: 'brand-new', sourceRefs: [] }] } }, tokensUsed: 0, stepCount: 1 })
      .mockResolvedValueOnce({ runId: 'w', output: { action: 'create', path: 'wiki/general/brand-new.md', content: '' }, tokensUsed: 0, stepCount: 1 });
    const ctx = ctxStub([]);
    const readPage = vi.fn().mockResolvedValue({ markdown: 'X' });
    ctx.overlay.readPage = readPage as unknown as AgentContext['overlay']['readPage'];
    await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug', 'existingPages'] },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages', injectExistingPageForUpdate: true },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', existingPages: [{ slug: 'existing-a', title: 'A', summary: 's' }] },
    });
    const writerInput = mockRun.mock.calls[1][0].input as Record<string, unknown>;
    expect(writerInput.existingPageContent).toBeUndefined();
    expect(readPage).not.toHaveBeenCalled();
  });

  it('未设 injectExistingPageForUpdate 时即使 slug 命中也不注入', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({ runId: 'p', output: { plan: { pages: [{ slug: 'existing-a', sourceRefs: [] }] } }, tokensUsed: 0, stepCount: 1 })
      .mockResolvedValueOnce({ runId: 'w', output: { action: 'update', path: 'wiki/general/existing-a.md', content: '' }, tokensUsed: 0, stepCount: 1 });
    const ctx = ctxStub([]);
    const readPage = vi.fn().mockResolvedValue({ markdown: 'EXISTING BODY' });
    ctx.overlay.readPage = readPage as unknown as AgentContext['overlay']['readPage'];
    await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug', 'existingPages'] },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages' },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', existingPages: [{ slug: 'existing-a', title: 'A', summary: 's' }] },
    });
    const writerInput = mockRun.mock.calls[1][0].input as Record<string, unknown>;
    expect(writerInput.existingPageContent).toBeUndefined();
    expect(readPage).not.toHaveBeenCalled();
  });

  it('强制规范 path：模型吐裸 slug 时 orchestrator 纠正为 wiki/<subject>/<slug>.md', async () => {
    mockRun.mockReset();
    mockRun.mockImplementationOnce(async (opts: { input: unknown }) => {
      const input = opts.input as { slug: string };
      // 模拟 verifier 吐裸 slug（坏 path）
      return { runId: 'v', output: { action: 'create', path: input.slug, content: 'x' }, tokensUsed: 0, stepCount: 1 };
    });
    const ctx = ctxStub();
    await runPipeline({
      steps: [{ kind: 'fanout', skillId: 'verifier', fromOutput: 'plan.pages' }],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', plan: { pages: [{ slug: 'quicksort', sourceRefs: [] }] } },
    });
    const paths = ctx.pending.entries.map((e) => e.path);
    expect(paths).toContain('wiki/general/quicksort.md');
    expect(paths).not.toContain('quicksort');
  });
});

describe('orchestrator.runPipeline: ingest merge-update 保真护栏（T1.4）', () => {
  const EXISTING = '## Intro\nSee [[Alpha]] for more context here, padding padding padding padding.\n';

  it('writer 首次违规（丢链接+丢标题）→ 重写一次 → 干净 → 采用重写结果，不回落', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({ runId: 'p', output: { plan: { pages: [{ slug: 'existing-a', sourceRefs: [] }] } }, tokensUsed: 0, stepCount: 1 })
      // 首次：丢了 heading 与 [[Alpha]] 链接，且明显缩水
      .mockResolvedValueOnce({ runId: 'w1', output: { action: 'update', path: 'wiki/general/existing-a.md', content: 'short.' }, tokensUsed: 0, stepCount: 1 })
      // 重写：保留 heading + 链接，长度达标
      .mockResolvedValueOnce({
        runId: 'w2',
        output: { action: 'update', path: 'wiki/general/existing-a.md', content: '## Intro\nSee [[Alpha]] for more context here, padding padding padding padding, plus new material.\n' },
        tokensUsed: 0, stepCount: 1,
      });
    const ctx = ctxStub([]);
    ctx.overlay.readPage = vi.fn().mockResolvedValue({ markdown: EXISTING }) as unknown as AgentContext['overlay']['readPage'];
    await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug', 'existingPages'] },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages', injectExistingPageForUpdate: true },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', existingPages: [{ slug: 'existing-a', title: 'A', summary: 's' }] },
    });
    expect(mockRun).toHaveBeenCalledTimes(3);
    // 重写调用收到了违规反馈
    const retryInput = mockRun.mock.calls[2][0].input as Record<string, unknown>;
    expect(retryInput.fidelityViolations).toBeDefined();
    const entry = ctx.pending.entries.find((e) => e.path === 'wiki/general/existing-a.md');
    expect(entry?.content).toContain('plus new material');
    expect(entry?.content).not.toContain('---'); // 未触发回落拼接
    const warnCalls = (ctx.emit as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[0] === 'ingest:warn');
    expect(warnCalls.some((c) => String(c[1]).includes('fidelity'))).toBe(false);
  });

  it('writer 重写一次后仍违规 → 保守回落：保留现有正文 + 追加新草稿 + emit ingest:warn', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({ runId: 'p', output: { plan: { pages: [{ slug: 'existing-a', sourceRefs: [] }] } }, tokensUsed: 0, stepCount: 1 })
      .mockResolvedValueOnce({ runId: 'w1', output: { action: 'update', path: 'wiki/general/existing-a.md', content: 'short.' }, tokensUsed: 0, stepCount: 1 })
      // 重写依然丢链接/丢标题/缩水
      .mockResolvedValueOnce({ runId: 'w2', output: { action: 'update', path: 'wiki/general/existing-a.md', content: 'still short, still bad.' }, tokensUsed: 0, stepCount: 1 });
    const ctx = ctxStub([]);
    ctx.overlay.readPage = vi.fn().mockResolvedValue({ markdown: EXISTING }) as unknown as AgentContext['overlay']['readPage'];
    await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug', 'existingPages'] },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages', injectExistingPageForUpdate: true },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', existingPages: [{ slug: 'existing-a', title: 'A', summary: 's' }] },
    });
    expect(mockRun).toHaveBeenCalledTimes(3);
    const entry = ctx.pending.entries.find((e) => e.path === 'wiki/general/existing-a.md');
    // 回落：现有正文逐字保留在前，新草稿拼接在后（不是整页覆盖）
    expect(entry?.content?.startsWith(EXISTING.trimEnd())).toBe(true);
    expect(entry?.content).toContain('still short, still bad.');
    const warnCalls = (ctx.emit as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[0] === 'ingest:warn');
    expect(warnCalls.some((c) => String(c[1]).includes('fidelity'))).toBe(true);
  });

  it('create 语义（无 existingPageContent）不触发保真护栏', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({ runId: 'p', output: { plan: { pages: [{ slug: 'brand-new', sourceRefs: [] }] } }, tokensUsed: 0, stepCount: 1 })
      .mockResolvedValueOnce({ runId: 'w', output: { action: 'create', path: 'wiki/general/brand-new.md', content: 'x' }, tokensUsed: 0, stepCount: 1 });
    const ctx = ctxStub([]);
    ctx.overlay.readPage = vi.fn().mockResolvedValue({ markdown: EXISTING }) as unknown as AgentContext['overlay']['readPage'];
    await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug', 'existingPages'] },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages', injectExistingPageForUpdate: true },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', existingPages: [{ slug: 'existing-a', title: 'A', summary: 's' }] },
    });
    // 只有 planner + 一次 writer，没有触发重写
    expect(mockRun).toHaveBeenCalledTimes(2);
    expect(ctx.pending.entries.find((e) => e.path === 'wiki/general/brand-new.md')?.content).toBe('x');
  });
});

describe('orchestrator.runPipeline: callout 护栏组', () => {
  const SPOILED = '> [!quiz] 检验理解\n> 问：为什么？\n> 答：因为忽里勒台。\n';
  /** SPOILED 被确定性修复后的形态（标题逐字保留，只插入分隔符与空行） */
  const SPOILED_REPAIRED = '> [!quiz] 检验理解\n> 问：为什么？\n>\n> ---\n>\n> 答：因为忽里勒台。\n';
  const OK = '> [!quiz] ❓ 自测\n> 问：为什么？\n>\n> ---\n>\n> 答：因为忽里勒台。\n';

  async function runEnricher(guard: boolean, outputs: string[]): Promise<AgentContext> {
    mockRun.mockReset();
    mockRun.mockResolvedValueOnce({
      runId: 'p', output: { plan: { pages: [{ slug: 'a', sourceRefs: [] }] } }, tokensUsed: 0, stepCount: 1,
    });
    for (const content of outputs) {
      mockRun.mockResolvedValueOnce({
        runId: 'e', output: { action: 'update', path: 'wiki/general/a.md', content }, tokensUsed: 0, stepCount: 1,
      });
    }
    const ctx = ctxStub([]);
    await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug'] },
        { kind: 'fanout', skillId: 'enricher', fromOutput: 'plan.pages', calloutGuards: guard },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general' },
    });
    return ctx;
  }

  it('产物守约 → 不触发重写，内容逐字保留', async () => {
    const ctx = await runEnricher(true, [OK]);
    expect(mockRun).toHaveBeenCalledTimes(2);
    expect(ctx.pending.entries.find((e) => e.path === 'wiki/general/a.md')?.content).toBe(OK);
  });

  it('产物漏分隔符 → 重写一次 → 重写守约则采用重写结果，无 warn', async () => {
    const ctx = await runEnricher(true, [SPOILED, OK]);
    expect(mockRun).toHaveBeenCalledTimes(3);
    const retryInput = mockRun.mock.calls[2][0].input as Record<string, unknown>;
    expect(retryInput.quizSeparatorViolations).toBeDefined();
    expect(ctx.pending.entries.find((e) => e.path === 'wiki/general/a.md')?.content).toBe(OK);
    const warns = (ctx.emit as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[0] === 'ingest:warn');
    expect(warns.some((c) => String(c[1]).includes('Quiz answer separator'))).toBe(false);
  });

  it('重写后仍漏 → 确定性插入分隔符并 emit warn', async () => {
    const ctx = await runEnricher(true, [SPOILED, SPOILED]);
    expect(mockRun).toHaveBeenCalledTimes(3);
    expect(ctx.pending.entries.find((e) => e.path === 'wiki/general/a.md')?.content).toBe(SPOILED_REPAIRED);
    const warns = (ctx.emit as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[0] === 'ingest:warn');
    expect(warns.some((c) => String(c[1]).includes('Quiz answer separator'))).toBe(true);
  });

  it('未打开 flag 的 step（如 writer）不受护栏影响', async () => {
    const ctx = await runEnricher(false, [SPOILED]);
    expect(mockRun).toHaveBeenCalledTimes(2);
    expect(ctx.pending.entries.find((e) => e.path === 'wiki/general/a.md')?.content).toBe(SPOILED);
  });

  // 以下三条穿的是**真实 fanout**，不是护栏单体。C-1 那个 bug（第二道护栏的 rerun 把第一道的
  // 确定性修复整个换掉、且它对裸页判 0 违规当合规放行）之所以能逃过全量测试，正是因为此前
  // 这一组只喂已经合规的 blockquote 形态、且没有任何用例覆盖两道护栏的**串联**。
  const BARE = '[!quiz] 检验理解\n问：为什么？\n\n答：因为忽里勒台。\n';

  it('裸 callout 走完整条 fanout：落进 pending 的必须是合规 blockquote', async () => {
    const ctx = await runEnricher(true, [BARE, BARE, BARE, BARE]);
    const content = ctx.pending.entries.find((e) => e.path === 'wiki/general/a.md')?.content ?? '';
    expect(findBareCalloutViolations(content)).toEqual([]);
    expect(content.startsWith('> [!quiz]')).toBe(true);
  });

  it('C-1 回归：两道护栏串联后，第一道的修复不得被第二道丢弃', async () => {
    // 模型每次都吐同一份裸页：形状护栏修好 → 分隔符护栏发现缺 `---` 去重跑 → 又拿到裸页，
    // 而它对裸页判 0 违规、原样放行。没有收口的话，落库的就是这份全裸内容。
    const ctx = await runEnricher(true, [BARE, BARE, BARE, BARE]);
    const content = ctx.pending.entries.find((e) => e.path === 'wiki/general/a.md')?.content ?? '';
    expect(content).not.toContain('\n[!quiz]');
    expect(content).toContain('> ---');   // 答案已被折进去，不再剧透
  });

  it('形状违规时把 bareCalloutViolations 拼回重写输入', async () => {
    await runEnricher(true, [BARE, OK]);
    const retryInput = mockRun.mock.calls[2][0].input as Record<string, unknown>;
    expect(retryInput.bareCalloutViolations).toBeDefined();
  });
});

describe('orchestrator verify step', () => {
  it('routes verify-kind step to runPageVerification, not runAgentLoop', async () => {
    mockRun.mockReset();
    mockRunPageVerification.mockReset();
    mockRunPageVerification.mockResolvedValue({
      runId: 'v', output: { action: 'update', path: 'wiki/general/a.md', content: 'X' },
      tokensUsed: 1, stepCount: 1, cacheHitTokens: 0,
    });
    const steps: import('../orchestrator').PipelineStep[] = [
      { kind: 'verify', fromOutput: 'plan.pages', injectPriorPageAs: 'content', checkpointAs: 'verifier-page' },
    ];
    const ctx = ctxStub();
    await runPipeline({
      steps,
      resolveSkill: (id) => ({ id, name: id }) as never,
      ctx,
      initialInput: { subjectSlug: 'general', plan: { pages: [{ slug: 'a', title: 'A' }] } },
    });
    expect(mockRunPageVerification).toHaveBeenCalledTimes(1);
    expect(mockRun).not.toHaveBeenCalled();
    // entry 暂存进 pending（path 经规范化）
    expect(ctx.pending.entries[0]).toMatchObject({ path: 'wiki/general/a.md' });
  });
});

describe('orchestrator.runPipeline: supplement', () => {
  it('supplement step 逐页调 runPageSupplement，转发 profileHint，产物按 path 落 ctx.pending', async () => {
    mockRunPageSupplement.mockReset();
    mockRunPageSupplement.mockResolvedValue({
      runId: 's1', tokensUsed: 1, stepCount: 1,
      output: { action: 'update', path: 'wiki/general/qs.md', content: '# supplemented' },
    });
    const ctx = ctxStub();
    await runPipeline({
      steps: [{ kind: 'supplement', skillId: 'reenrich-supplement', fromOutput: 'plan.pages', injectPriorPageAs: 'draftContent', checkpointAs: 'supplement-page' }],
      resolveSkill: stubSkill,
      ctx,
      initialInput: {
        plan: { pages: [{ slug: 'qs', title: 'QS', summary: 's' }] },
        writerOutputs: [{ action: 'update', path: 'wiki/general/qs.md', content: '# original' }],
        subjectSlug: 'general',
        existingPages: [{ slug: 'qs' }],
        profileHint: 'reader is a beginner',
      },
    });
    expect(mockRunPageSupplement).toHaveBeenCalledTimes(1);
    // profileHint 随 buildFanoutInput 转发进入每页输入
    expect(mockRunPageSupplement.mock.calls[0][0].input.profileHint).toBe('reader is a beginner');
    // draftContent = seed 的现有正文（injectPriorPageAs 从 writerOutputs 按 path 取）
    expect(mockRunPageSupplement.mock.calls[0][0].input.draftContent).toBe('# original');
    expect(ctx.pending.entries.find((e) => e.path === 'wiki/general/qs.md')?.content).toBe('# supplemented');
  });
});

describe('assemblePageFromText（writer v7 文本产出组装 wiring，P1）', () => {
  it('fanout 开 flag 时文本产出被组装为 changeset entry 并入 pending/writerOutputs', async () => {
    mockRun.mockReset();
    mockRun
      .mockResolvedValueOnce({
        runId: 'p',
        output: { plan: { pages: [{ slug: 'a', title: '页 A', summary: '摘要', tags: ['t'] }] } },
        tokensUsed: 0, stepCount: 1,
      })
      .mockResolvedValueOnce({ runId: 'w1', output: '# 正文\n\n讲解内容。', tokensUsed: 0, stepCount: 1 });
    const ctx = ctxStub();
    const carry = await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug', 'existingPages'] },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages', assemblePageFromText: true },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', existingPages: [] },
    }) as { writerOutputs: Array<{ action: string; path: string; content: string }> };

    const entry = ctx.pending.entries.find((e) => e.path === 'wiki/general/a.md');
    expect(entry).toBeDefined();
    expect(entry!.action).toBe('create');
    expect(entry!.content).toContain('title: 页 A');
    expect(entry!.content).toContain('讲解内容');
    // 下一阶段（enricher injectPriorPageAs）消费的 writerOutputs 同为组装后 entry
    expect(carry.writerOutputs[0].path).toBe('wiki/general/a.md');
    expect(carry.writerOutputs[0].content).toContain('title: 页 A');
  });

  it('update 语义下 fidelity 护栏的 rerun/回落产物同样是组装后 entry（含 I-4：回落不泄第二段 frontmatter）', async () => {
    mockRun.mockReset();
    const existingContent = [
      '---', 'title: 旧标题', 'tags: []', 'sources: []', '---', '',
      '# 章节一', '', '既有正文带 [[must-keep]] 链接，长度要足够让缩水判定有意义。'.repeat(4),
    ].join('\n');
    // 首稿与重写稿都刻意违规（丢链接 + 严重缩水）→ 触发 rerun → 仍违规 → 保守回落拼接
    mockRun
      .mockResolvedValueOnce({
        runId: 'p',
        output: { plan: { pages: [{ slug: 'a', title: '新标题', summary: 's', tags: [] }] } },
        tokensUsed: 0, stepCount: 1,
      })
      .mockResolvedValueOnce({ runId: 'w1', output: '短稿。', tokensUsed: 0, stepCount: 1 })
      .mockResolvedValueOnce({ runId: 'w2', output: '短稿二。', tokensUsed: 0, stepCount: 1 });
    const ctx = ctxStub();
    // buildFanoutInput 经父 ctx.overlay.readPage 注入 existingPageContent（update 语义）
    (ctx.overlay.readPage as ReturnType<typeof vi.fn>).mockResolvedValue({ markdown: existingContent });
    await runPipeline({
      steps: [
        { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug', 'existingPages'] },
        { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages', assemblePageFromText: true, injectExistingPageForUpdate: true },
      ],
      resolveSkill: stubSkill,
      ctx,
      initialInput: { subjectSlug: 'general', existingPages: [{ slug: 'a', title: '旧标题', summary: '' }] },
    });

    expect(mockRun).toHaveBeenCalledTimes(3); // planner + 首稿 + fidelity rerun
    // rerun 输入携带 fidelityViolations（护栏重写反馈进 writer 输入）
    const rerunInput = mockRun.mock.calls[2][0].input as Record<string, unknown>;
    expect(rerunInput.fidelityViolations).toBeDefined();
    const entry = ctx.pending.entries.find((e) => e.path === 'wiki/general/a.md')!;
    expect(entry.action).toBe('update');
    // 保守回落：既有正文在前、重写稿剥 frontmatter 后追加，全文只允许一个 frontmatter 块
    expect(entry.content).toContain('[[must-keep]]');
    expect(entry.content).toContain('短稿二');
    expect((entry.content!.match(/^title:/gm) ?? []).length).toBe(1);
  });
});

describe('sectionedDeepDive（P4 逐节深挖档 wiring）', () => {
  const OUTLINE_OUT = {
    lead: '导语。',
    sections: [
      { heading: '一', brief: 'b1' }, { heading: '二', brief: 'b2' }, { heading: '三', brief: 'b3' },
    ],
    runningExample: null,
    terminology: [],
  };
  const DEEP_PAGE = {
    slug: 'a', title: '深页', summary: 's', tags: [],
    difficulties: [{ concept: 'x', difficulty: 'high', explainForms: [], note: null }],
  };

  function dispatchBySkill() {
    mockRun.mockReset();
    let section = 0;
    mockRun.mockImplementation(async (opts: { skill: { id: string } }) => {
      if (opts.skill.id === 'planner') {
        return { runId: 'p', output: { plan: { pages: [DEEP_PAGE] } }, tokensUsed: 5, stepCount: 1, cacheHitTokens: 0 };
      }
      if (opts.skill.id === 'ingest-writer-outline') {
        return { runId: 'o', output: OUTLINE_OUT, tokensUsed: 5, stepCount: 1, cacheHitTokens: 0 };
      }
      if (opts.skill.id === 'ingest-writer-section') {
        section += 1;
        return { runId: `s${section}`, output: `第${section}节正文。`, tokensUsed: 5, stepCount: 1, cacheHitTokens: 0 };
      }
      return { runId: 'w', output: '# 单发正文\n\n内容。', tokensUsed: 5, stepCount: 1, cacheHitTokens: 0 };
    });
  }

  const STEPS = [
    { kind: 'sequence', skillId: 'planner', carryThrough: ['subjectSlug', 'existingPages'] },
    { kind: 'fanout', skillId: 'writer', fromOutput: 'plan.pages', assemblePageFromText: true, injectExistingPageForUpdate: true, sectionedDeepDive: true },
  ] as Parameters<typeof runPipeline>[0]['steps'];

  it('deep create 页走大纲→逐节→拼装，entry 含全部节标题', async () => {
    dispatchBySkill();
    const ctx = ctxStub();
    await runPipeline({ steps: STEPS, resolveSkill: stubSkill, ctx, initialInput: { subjectSlug: 'general', existingPages: [] } });

    const skillIds = mockRun.mock.calls.map((c) => (c[0] as { skill: { id: string } }).skill.id);
    expect(skillIds).toEqual(['planner', 'ingest-writer-outline', 'ingest-writer-section', 'ingest-writer-section', 'ingest-writer-section']);
    const entry = ctx.pending.entries.find((e) => e.path === 'wiki/general/a.md')!;
    expect(entry.action).toBe('create');
    expect(entry.content).toContain('title: 深页');
    expect(entry.content).toContain('## 一');
    expect(entry.content).toContain('## 三');
    expect(entry.content).toContain('导语。');
  });

  it('非 deep 页照走单发（flag 开也不升级）', async () => {
    dispatchBySkill();
    const ctx = ctxStub();
    mockRun.mockImplementationOnce(async () => ({
      runId: 'p',
      output: { plan: { pages: [{ slug: 'a', title: '浅页', summary: 's', tags: [], difficulties: [{ concept: 'x', difficulty: 'medium' }] }] } },
      tokensUsed: 5, stepCount: 1, cacheHitTokens: 0,
    }));
    await runPipeline({ steps: STEPS, resolveSkill: stubSkill, ctx, initialInput: { subjectSlug: 'general', existingPages: [] } });
    const skillIds = mockRun.mock.calls.map((c) => (c[0] as { skill: { id: string } }).skill.id);
    expect(skillIds).toEqual(['planner', 'writer']);
  });

  it('deep 但 update 语义（命中 existingPages）走单发增量并入', async () => {
    dispatchBySkill();
    const ctx = ctxStub();
    const existing = ['---', 'title: 深页', 'tags: []', '---', '', '既有正文。'.repeat(50)].join('\n');
    (ctx.overlay.readPage as ReturnType<typeof vi.fn>).mockResolvedValue({ markdown: existing });
    mockRun.mockImplementationOnce(async () => ({
      runId: 'p', output: { plan: { pages: [DEEP_PAGE] } }, tokensUsed: 5, stepCount: 1, cacheHitTokens: 0,
    }));
    // 单发 writer 产出足量正文避免 fidelity 回落干扰断言
    mockRun.mockImplementation(async (opts: { skill: { id: string } }) => {
      if ((opts.skill.id) === 'writer') {
        return { runId: 'w', output: '既有正文。'.repeat(50) + '\n\n新增讲解。', tokensUsed: 5, stepCount: 1, cacheHitTokens: 0 };
      }
      return { runId: 'p', output: { plan: { pages: [DEEP_PAGE] } }, tokensUsed: 5, stepCount: 1, cacheHitTokens: 0 };
    });
    await runPipeline({ steps: STEPS, resolveSkill: stubSkill, ctx, initialInput: { subjectSlug: 'general', existingPages: [{ slug: 'a', title: '深页', summary: '' }] } });
    const skillIds = mockRun.mock.calls.map((c) => (c[0] as { skill: { id: string } }).skill.id);
    expect(skillIds).toEqual(['planner', 'writer']);
  });

  it('逐节混用模型时，大纲与后续各节共享本项预留，按实际消耗顺次结算', async () => {
    dispatchBySkill();
    const dispatch = mockRun.getMockImplementation()!;
    const ctx = ctxStub();
    ctx.budgetSnapshot.maxTokensPerJob = 35;
    ctx.budget = createBudgetTracker(ctx.budgetSnapshot);
    mockRun.mockImplementation(async (opts: { skill: { id: string }; ctx: AgentContext }) => {
      const budget = opts.ctx.budget;
      if (opts.skill.id === 'ingest-writer-outline') {
        // 常规 API / 核查调用只知道自己的实耗。
        budget.chargeTokens(14);
      } else if (opts.skill.id === 'ingest-writer-section') {
        budget.assertWithin();
        expect(budget.tokensUsed).toBe(ctx.budget.tokensUsed);
        budget.chargeTokens(5);
      }
      return dispatch(opts);
    });
    await runPipeline({ steps: STEPS, resolveSkill: stubSkill, ctx, initialInput: { subjectSlug: 'general', existingPages: [] } });
    expect(ctx.budget.tokensUsed).toBe(29);
    await expect(ctx.budget.reserve(6)).resolves.toBeDefined();
  });

  it('sectioned 项 fanout 预留按 SECTIONED_RESERVE_FACTOR 放大', async () => {
    dispatchBySkill();
    const ctx = ctxStub();
    const reserveSpy = vi.spyOn(ctx.budget, 'reserve');
    ctx.estimateFanoutReserve = () => 1000;
    await runPipeline({ steps: STEPS, resolveSkill: stubSkill, ctx, initialInput: { subjectSlug: 'general', existingPages: [] } });
    expect(reserveSpy).toHaveBeenCalledWith(3000);
  });
});

it('零召回的单页规划把已读页交给写作和增强，断点恢复时重新与当前目录求交', async () => {
  const checkpoint = fakeCheckpoint();
  const ctx = ctxStub([], checkpoint);
  ctx.job.type = 'ingest';
  ctx.subject.id = 'subject';
  ctx.retrieveRelevantPages = vi.fn().mockResolvedValue([]);
  const plan = { pages: [{ slug: 'parsing', rationale: '关联原有训练与解码设置。' }] };
  const entry = { action: 'create', path: 'wiki/general/parsing.md', content: '新稿' };
  mockRun.mockReset().mockResolvedValueOnce({
    output: { plan, plannerReadSlugs: ['forged'] }, plannerReadSlugs: ['training', 'deleted', 'index', 'log'],
  }).mockResolvedValue({ output: entry });
  const run = (slugs: string[]) => runPipeline({
    ctx, resolveSkill: stubSkill, initialInput: { subjectSlug: 'general', existingPages: slugs.map(slug => ({ slug })) },
    steps: [
      { kind: 'sequence', skillId: 'ingest-planner', checkpointAs: 'plan', carryThrough: ['subjectSlug', 'existingPages'] },
      { kind: 'fanout', skillId: 'ingest-writer', fromOutput: 'plan.pages' },
      { kind: 'fanout', skillId: 'ingest-enricher', fromOutput: 'plan.pages', injectPriorPageAs: 'draftContent' },
    ],
  });
  await run(['training', 'deleted', 'unread', 'forged', 'index', 'log']);
  expect(checkpoint.getPlan()).toEqual({ plan, plannerReadSlugs: ['training', 'deleted'] });
  await run(['training', 'unread', 'forged']);
  expect(mockRun.mock.calls.map(([{ input }]) => input.existingPages.map((p: { slug: string }) => p.slug)).slice(1))
    .toEqual([['training', 'deleted'], ['training', 'deleted'], ['training'], ['training']]);
  expect(checkpoint._spies.putPlan).toHaveBeenCalledOnce();
  for (const [{ input }] of mockRun.mock.calls.slice(1)) expect(input).not.toHaveProperty('plannerReadSlugs');
});

it('采集的规划与页保存后通知前端刷新，不广播正文', async () => {
  const checkpoint = fakeCheckpoint();
  const ctx = ctxStub([], checkpoint);
  ctx.job.type = 'ingest';
  mockRun
    .mockReset()
    .mockResolvedValueOnce({ output: { plan: { pages: [{ slug: 'a' }] } } })
    .mockResolvedValueOnce({ output: { path: 'wiki/general/a.md', content: 'private draft', action: 'create' } });
  await runPipeline({
    ctx,
    resolveSkill: stubSkill,
    initialInput: {},
    steps: [
      { kind: 'sequence', skillId: 'ingest-planner', checkpointAs: 'plan' },
      { kind: 'fanout', skillId: 'ingest-writer', fromOutput: 'plan.pages', checkpointAs: 'writer-page' },
    ],
  });
  expect(ctx.emit).toHaveBeenCalledWith('ingest:planned', expect.any(String), { total: 1 });
  expect(ctx.emit).toHaveBeenCalledWith('ingest:saved', expect.any(String), { slug: 'a', stage: 'writer-page' });
});
it('长文通读只公开成功的分块数量，复用也计入当前总数', async () => {
  const ctx = ctxStub(
    [chunk('s', 'a', 'one'), chunk('s', 'b', 'two')],
    fakeCheckpoint({ summaries: { 's:a': 'secret' } }),
  );
  ctx.job.type = 'ingest';
  mockRun.mockReset().mockResolvedValueOnce({ output: { summary: 'private' } });
  await runPipeline({
    ctx,
    resolveSkill: stubSkill,
    initialInput: { chunkRefs: [{ key: 's:a' }, { key: 's:b' }] },
    steps: [
      {
        kind: 'map',
        skillId: 'ingest-chunk-summarizer',
        fromOutput: 'chunkRefs',
        intoOutput: 'chunkRefs',
        checkpointAs: 'chunk-summary',
      },
    ],
  });
  expect(ctx.emit).toHaveBeenCalledWith('ingest:summarized', expect.any(String), { saved: 2, total: 2 });
  expect(mockRun).toHaveBeenCalledTimes(1);
});

it('实际命中核查检查点时才声明复用，不重发推理或正文', async () => {
  const ck = fakeCheckpoint();
  ck.putVerifierPage('a', { action: 'create', path: 'wiki/general/a.md', content: 'private' });
  const ctx = ctxStub([], ck);
  ctx.job.type = 'ingest';
  await runPipeline({
    steps: [
      { kind: 'verify', fromOutput: 'plan.pages', injectPriorPageAs: 'content', checkpointAs: 'verifier-page' },
    ],
    ctx,
    resolveSkill: stubSkill,
    initialInput: { plan: { pages: [{ slug: 'a' }] } },
  });
  expect(ctx.emit).toHaveBeenCalledWith('ingest:reused', expect.any(String), {
    slug: 'a',
    stage: 'verifier-page',
  });
});

describe('采集多页流水线', () => {
  const planFor = (slugs: string[]) => ({ plan: { pages: slugs.map(slug => ({
    slug, title: slug, sourceRefs: [{ sourceId: 's', chunkIds: ['c0'] }],
  })) } });
  const page = (slug: string, content: string): ChangesetEntry => ({
    action: 'create', path: 'wiki/general/' + slug + '.md', content,
  });
  const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

  async function prepare(slugs: string[], limit = 2) {
    const { buildIngestSteps } = await import('../../../services/ingest-service');
    const checkpoint = fakeCheckpoint({ plan: planFor(slugs) });
    const ctx = ctxStub([chunk('s', 'c0', '原文')], checkpoint);
    ctx.job.type = 'ingest';
    ctx.subject.id = 's1';
    ctx.budgetSnapshot.maxParallelSubAgents = limit;
    ctx.estimateFanoutReserve = () => 100;
    const steps = buildIngestSteps({ inline: true, level: 'standard', carryKeys: ['subjectSlug', 'existingPages'] });
    const initialInput = { subjectSlug: 'general', existingPages: [{ slug: 'known' }, { slug: 'linked' }] };
    const onFinalPage = vi.fn();
    const run = () => runPipeline({ steps, ctx, resolveSkill: stubSkill, initialInput, onFinalPage });
    return { ctx, checkpoint, run, steps, onFinalPage };
  }

  it('拒绝新计划时保留已完成的分块摘要，允许手动重试规划', async () => {
    const { checkpoint, run } = await prepare([]);
    checkpoint.putPlan(undefined);
    checkpoint.putChunkSummary('s:c0', '已完成摘要');
    mockRun.mockReset().mockResolvedValueOnce({ output: planFor(['log']) });
    await expect(run()).rejects.toMatchObject({
      name: 'InvalidIngestPlanError', message: expect.stringContaining('已保留分块摘要'),
    });
    expect(checkpoint.getPlan()).toBeUndefined();
    expect(checkpoint.getChunkSummary('s:c0')).toBe('已完成摘要');
    expect(mockRun).toHaveBeenCalledTimes(1);
    mockRun.mockResolvedValueOnce({ output: planFor([]) });
    await run();
    expect(checkpoint.getPlan()).toEqual(planFor([]));
    expect(mockRun).toHaveBeenCalledTimes(2);
  });

  it('并发为 1 时，等待页解锁后在下一次分发时恢复写作优先级', async () => {
    const { ctx, steps } = await prepare(['held', 'free'], 1);
    const blocked = new Set([0]);
    const calls: string[] = [];
    const turns = {
      blocked,
      start: async () => null,
      refresh() { if (calls.length) blocked.clear(); },
      wait: async () => { blocked.clear(); },
    };
    mockRun.mockReset().mockImplementation(async ({ skill, input }) => {
      calls.push(skill.id + ':' + input.slug);
      return { output: skill.id === 'ingest-writer' ? '初稿' : page(input.slug, '增强') };
    });
    mockRunPageVerification.mockReset().mockImplementation(async ({ input }) => {
      calls.push('verify:' + input.slug);
      return { output: page(input.slug, '定稿') };
    });
    await runPipeline({
      ctx, steps, beginPages: () => turns, resolveSkill: stubSkill,
      initialInput: { subjectSlug: 'general', existingPages: [] },
    });
    expect(calls).toEqual([
      'ingest-writer:free', 'ingest-writer:held', 'ingest-enricher:held',
      'ingest-enricher:free', 'verify:held', 'verify:free',
    ]);
  });

  it('提前生成的摘要无法保存时，等待已发的写作结束，停止慢页的增强和核查', async () => {
    const { run, ctx, checkpoint, onFinalPage } = await prepare(['slow', 'fast']);
    const { createIngestSummaries } = await import('../../../services/reading-path-pending');
    const service = await import('../../../services/reading-path-service');
    const failure = new Error('SQLITE_BUSY');
    const summary = vi.spyOn(service, 'generatePathSummaries').mockRejectedValue(failure);
    const early = createIngestSummaries(ctx, () => 'zh');
    onFinalPage.mockImplementation(early.onFinalPage);
    const calls: string[] = [];
    mockRun.mockReset().mockImplementation(async ({ skill, input }) => {
      const { slug } = input;
      calls.push(skill.id + ':' + slug);
      if (skill.id === 'ingest-writer') {
        if (slug === 'slow') await new Promise(resolve => setImmediate(resolve));
        return { output: '草稿 ' + slug };
      }
      return { output: page(slug, '增强 ' + slug) };
    });
    mockRunPageVerification.mockReset().mockImplementation(async ({ input }) => ({
      output: page(input.slug, '终稿 ' + input.slug),
    }));
    try {
      const error = await run().catch(err => err);
      expect(summary).toHaveBeenCalledOnce();
      expect(calls).not.toContain('ingest-enricher:slow');
      expect(mockRunPageVerification).toHaveBeenCalledOnce();
      expect(checkpoint.getWriterPage('slow')?.content).toContain('草稿 slow');
      expect(error).toBe(failure);
    } finally {
      await early.drain();
      summary.mockRestore();
    }
  });

  it('慢页仍在写作时，快页可以完成增强和核查，最终按计划序汇总', async () => {
    const { ctx, checkpoint, run, onFinalPage } = await prepare(['slow', 'fast']);
    const reserve = vi.spyOn(ctx.budget, 'reserve');
    const settle = vi.spyOn(ctx.budget, 'settle');
    ctx.retrieveRelevantPages = vi.fn(async () => ['known']);
    const calls: string[] = [];
    mockRun.mockReset().mockImplementation(async ({ skill, input }) => {
      const { slug } = input;
      calls.push(skill.id + ':' + slug);
      expect(input.plan.pages).toHaveLength(2);
      expect(input.relevantChunks[0].text).toBe('原文');
      if (skill.id === 'ingest-writer') {
        await wait(slug === 'slow' ? 100 : 10);
        return { output: '草稿 ' + slug + ' [[linked]]' };
      }
      expect(input.draftContent).toContain('草稿 ' + slug);
      expect(input.existingPages).toEqual([{ slug: 'known' }, { slug: 'linked' }]);
      await wait(10);
      return { output: page(slug, '增强 ' + slug) };
    });
    mockRunPageVerification.mockReset().mockImplementation(async ({ input }) => {
      calls.push('verify:' + input.slug);
      expect(input.content).toContain('增强 ' + input.slug);
      expect(input.existingPages).toEqual([{ slug: 'known' }]);
      await wait(10);
      return { output: page(input.slug, '终稿 ' + input.slug) };
    });
    vi.useFakeTimers();
    try {
      const result = run();
      await vi.advanceTimersByTimeAsync(40);
      expect.soft(checkpoint.getVerifierPage('fast')?.content).toBe('终稿 fast');
      expect(onFinalPage).toHaveBeenCalledWith(page('fast', '终稿 fast'), 1, expect.any(Function), expect.any(Function));
      expect(checkpoint.getWriterPage('slow')).toBeUndefined();
      expect(ctx.overlay.putEntries).not.toHaveBeenCalled();
      await vi.runAllTimersAsync();
      const outputs = [page('slow', '终稿 slow'), page('fast', '终稿 fast')];
      expect(await result).toMatchObject({ writerOutputs: outputs });
      expect(ctx.pending.entries).toEqual(outputs);
      expect(onFinalPage).toHaveBeenCalledTimes(1);
      expect(calls).toHaveLength(6);
      expect(reserve).toHaveBeenCalledTimes(6);
      expect(settle).toHaveBeenCalledTimes(6);
      expect(ctx.retrieveRelevantPages).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('首错停止派发，先等另一篇在途初稿保存并结清预留，再向 Worker 返回原错', async () => {
    const { run, ctx, checkpoint } = await prepare(['bad', 'slow', 'queued']);
    const failed = new Error('writer failed');
    const settle = vi.spyOn(ctx.budget, 'settle');
    mockRun.mockReset().mockImplementation(async ({ input }) => {
      await wait(input.slug === 'bad' ? 5 : 30);
      if (input.slug === 'bad') throw failed;
      return { output: '在途稿' };
    });
    mockRunPageVerification.mockReset();
    vi.useFakeTimers();
    try {
      const finished = vi.fn();
      const result = run().catch(err => { finished(); return err; });
      await vi.advanceTimersByTimeAsync(10);
      expect.soft(finished).not.toHaveBeenCalled();
      await vi.runAllTimersAsync();
      expect(await result).toBe(failed);
      expect(settle).toHaveBeenCalledTimes(2);
      expect(checkpoint.getWriterPage('slow')?.content).toContain('在途稿');
      expect(mockRun).toHaveBeenCalledTimes(2);
      expect(mockRunPageVerification).not.toHaveBeenCalled();
      expect(ctx.pending.entries).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['大纲', '首节', '首节空稿', '增强护栏'])('另一页冲突后，晚返回的%s不触发后续付费请求', async mode => {
    const { ctx, checkpoint, steps } = await prepare(['held', 'free']);
    const plan = planFor(['held', 'free']);
    if (mode !== '增强护栏') Object.assign(plan.plan.pages[1], { difficulties: [{ concept: 'x', difficulty: 'high' }] });
    checkpoint.putPlan(plan);
    const saved = vi.spyOn(checkpoint, 'putWriterSection');
    const outline = vi.spyOn(checkpoint, 'putWriterOutline');
    const settled = vi.spyOn(ctx.budget, 'settle');
    const conflict = Object.assign(new Error('页面已更新'), { code: 'ingest-page-changed' });
    const blocked = new Set([0]);
    const turns = {
      blocked, refresh() {},
      async wait() { await wait(10); blocked.clear(); },
      async start(index: number) { if (!index) throw conflict; return null; },
    };
    mockRun.mockReset().mockImplementation(async ({ skill }) => {
      const id = skill.id;
      if (id === 'ingest-writer') return { output: '初稿' };
      if (id === 'ingest-writer-outline') {
        if (mode === '大纲') await wait(30);
        return { output: {
          lead: '导语', sections: ['一', '二', '三'].map(heading => ({ heading, brief: '解释' })),
          runningExample: null, terminology: [],
        } };
      }
      await wait(30);
      if (id === 'ingest-writer-section') return { output: mode === '首节空稿' ? '' : '正文' };
      return { output: page('free', '> [!quiz] 检验理解\n> 问：为什么？\n> 答：因为示例。\n') };
    });
    vi.useFakeTimers();
    try {
      const result = runPipeline({
        ctx, steps, beginPages: () => turns, resolveSkill: stubSkill,
        initialInput: { subjectSlug: 'general', existingPages: [] },
      }).catch(error => error);
      await vi.runAllTimersAsync();
      expect(await result).toBe(conflict);
      const calls = mode === '增强护栏' ? ['ingest-writer', 'ingest-enricher']
        : mode === '大纲' ? ['ingest-writer-outline'] : ['ingest-writer-outline', 'ingest-writer-section'];
      expect(mockRun.mock.calls.map(([args]) => args.skill.id)).toEqual(calls);
      expect(outline).toHaveBeenCalledTimes(mode === '增强护栏' ? 0 : 1);
      expect(saved).toHaveBeenCalledTimes(mode === '首节' ? 1 : 0);
      expect(settled).toHaveBeenCalledTimes(mode === '增强护栏' ? 2 : 1);
      expect(ctx.pending.entries).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('等待预算的页被失败页唤醒时不再调用模型，释放已经获得的额度', async () => {
    const { run, ctx } = await prepare(['bad', 'waiting']);
    ctx.estimateFanoutReserve = () => ctx.budgetSnapshot.maxTokensPerJob;
    const settle = vi.spyOn(ctx.budget, 'settle');
    mockRun.mockReset().mockRejectedValue(new Error('first failed'));
    await expect(run()).rejects.toThrow('first failed');
    expect(mockRun).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledTimes(2);
    const reservation = await ctx.budget.reserve(ctx.budgetSnapshot.maxTokensPerJob);
    ctx.budget.settle(reservation, 0);
  });

  it('串行上限优先保持原阶段次序，同一页检索失败后在下一稿重试', async () => {
    const { run, ctx, onFinalPage } = await prepare(['one', 'two'], 1);
    const retrieve = vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValue(['known']);
    ctx.retrieveRelevantPages = retrieve;
    const calls: string[] = [];
    mockRun.mockReset().mockImplementation(async ({ skill, input }) => {
      calls.push(skill.id + ':' + input.slug);
      if (skill.id === 'ingest-writer') return { output: '初稿' };
      expect(input.existingPages).toEqual([{ slug: 'known' }]);
      return { output: page(input.slug, '增强') };
    });
    mockRunPageVerification.mockReset().mockImplementation(async ({ input }) => {
      calls.push('verify:' + input.slug);
      return { output: page(input.slug, '核查') };
    });
    await run();
    expect(calls).toEqual([
      'ingest-writer:one', 'ingest-writer:two', 'ingest-enricher:one', 'ingest-enricher:two',
      'verify:one', 'verify:two',
    ]);
    expect(retrieve).toHaveBeenCalledTimes(3);
    expect(onFinalPage).toHaveBeenCalledWith(page('one', '核查'), 0, expect.any(Function), expect.any(Function));
  });

  it('按页续传只运行缺失步骤，恢复资产，拒绝混入其他页的错位断点', async () => {
    const { run, ctx, checkpoint } = await prepare(['a', 'b', 'c']);
    const asset = {
      action: 'create' as const, path: 'assets/general/a.webp', content: 'QUJD', auxiliary: true as const,
      contentEncoding: 'base64' as const, auxiliaryKind: 'asset' as const, assetFor: 'a',
    };
    checkpoint.putWriterPage('a', page('a', 'a1'));
    checkpoint.putEnricherPage('a', { ...page('a', 'a2'), attachments: [asset] });
    checkpoint.putVerifierPage('a', { ...page('a', 'a3'), attachments: [asset] });
    checkpoint.putWriterPage('b', page('b', 'b1'));
    checkpoint.putWriterPage('c', page('a', '串页'));
    checkpoint.putEnricherPage('c', page('c', '过期稿'));
    checkpoint.putVerifierPage('c', page('c', '过期核查'));
    mockRun.mockReset().mockImplementation(async ({ skill, input }) => {
      if (skill.id === 'ingest-writer') {
        expect(input.slug).toBe('c');
        return { output: 'c1' };
      }
      expect(input.draftContent).toContain(input.slug + '1');
      return { output: page(input.slug, input.slug + '2') };
    });
    mockRunPageVerification.mockReset().mockImplementation(async ({ input }) => {
      // c 的新初稿由 writer 确定性组装，增强保留它的 frontmatter。b 沿用旧断点的纯正文。
      expect(input.content).toBe(input.slug === 'c' ? "---\ntitle: c\nsummary: ''\ntags: []\n---\nc2" : 'b2');
      return { output: page(input.slug, input.slug + '3') };
    });
    await run();
    expect(mockRun).toHaveBeenCalledTimes(3);
    expect(mockRunPageVerification).toHaveBeenCalledTimes(2);
    expect(ctx.pending.entries.map(e => e.content)).toEqual(['QUJD', 'a3', 'b3', 'c3']);
    expect(ctx.emit).toHaveBeenCalledWith('ingest:reused', expect.any(String), { slug: 'a', stage: 'verifier-page' });
  });

  it.each(['错位初稿', '缺失初稿', '错位增强'] as const)('整批技能遇到%s时不复用旧核查稿及其独占引用', async kind => {
    const { buildIngestSteps } = await import('../../../services/ingest-service');
    const { ctx, checkpoint } = await prepare(['a', 'b']);
    const steps = buildIngestSteps({
      inline: true, level: 'standard', carryKeys: ['subjectSlug', 'existingPages'], needsBatchOverlay: true,
    });
    checkpoint.putWriterPage('a', page('a', '初稿 A'));
    checkpoint.putEnricherPage('a', page('a', '增强 A'));
    checkpoint.putVerifierPage('a', page('a', '核查 A'));
    if (kind !== '缺失初稿') checkpoint.putWriterPage('b', page(kind === '错位初稿' ? 'a' : 'b', '初稿 B'));
    checkpoint.putEnricherPage('b', page(kind === '错位增强' ? 'a' : 'b', '旧增强 B'));
    checkpoint.putVerifierPage('b', page('b', '旧核查 B'));
    const source = { url: 'https://example.org/1', citedBy: ['a', 'b'], title: 'shared', fallbackContent: '1' };
    ctx.citedSources = new Map([
      [source.url, source],
      ['https://example.org/2', { ...source, url: 'https://example.org/2', citedBy: ['b'] }],
    ]);
    checkpoint.putCitedSources([...ctx.citedSources.values()]);
    mockRun.mockReset().mockImplementation(async ({ skill, input }) => {
      expect(input.slug).toBe('b');
      if (skill.id === 'ingest-writer') return { output: '新初稿 B' };
      expect(input.draftContent).toContain(kind === '错位增强' ? '初稿 B' : '新初稿 B');
      return { output: page('b', '新增强 B') };
    });
    mockRunPageVerification.mockReset().mockImplementation(async ({ input }) => {
      expect(input.content).toContain('新增强 B');
      return { output: page('b', '新核查 B') };
    });
    await runPipeline({
      ctx, steps, resolveSkill: stubSkill, initialInput: { subjectSlug: 'general', existingPages: [] },
      beginPages: () => ({ blocked: new Set<number>(), start: async () => null, refresh: vi.fn(), wait: vi.fn() }),
    });
    expect(ctx.pending.entries.map(e => e.content)).toEqual(['核查 A', '新核查 B']);
    expect(mockRun).toHaveBeenCalledTimes(kind === '错位增强' ? 1 : 2);
    expect(mockRunPageVerification).toHaveBeenCalledTimes(1);
    expect(checkpoint.getCitedSources()).toEqual([{ ...source, citedBy: ['a'] }]);
    expect([...ctx.citedSources.values()]).toEqual(checkpoint.getCitedSources());
  });

  it('拒绝计划内重复路径，未启动正文或下游请求', async () => {
    const { run, ctx } = await prepare(['dup', 'dup']);
    mockRun.mockReset();
    await expect(run()).rejects.toThrow(WriterConflictError);
    expect(mockRun).not.toHaveBeenCalled();
    expect(ctx.pending.entries).toHaveLength(0);
  });

  it('模型返回前轮次已取消，不写本页断点、不启动后续阶段', async () => {
    const { run, ctx, checkpoint } = await prepare(['a', 'b'], 1);
    mockRun.mockReset().mockImplementation(async () => {
      ctx.cancelled = () => true;
      return { output: '取消前的模型结果' };
    });
    await expect(run()).rejects.toThrow(AgentCancelled);
    expect(mockRun).toHaveBeenCalledTimes(1);
    expect(checkpoint.getWriterPage('a')).toBeUndefined();
    expect(ctx.pending.entries).toHaveLength(0);
  });
});
