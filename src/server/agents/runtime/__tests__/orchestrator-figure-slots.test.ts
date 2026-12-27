import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runPipeline, type PipelineStep } from '../orchestrator';
import { createBudgetTracker } from '../budget';
import type { AgentContext, SkillTemplate } from '../../types';

/**
 * 填图接进 fanout 步骤的接线（spec 2026-12-01-figure-slots「填图」）。
 * 填图本体由 figure-slot-resolver.test.ts 锁；这里只锁「开关打开时，skill 拿到的是填好的正文」。
 */

const mockRun = vi.fn();
const mockResolve = vi.fn();

vi.mock('../agent-loop', () => ({
  runAgentLoop: (opts: { skill: { id: string }; input: unknown }) => mockRun(opts),
  AgentCancelled: class extends Error {},
}));
vi.mock('../figure-slot-resolver', () => ({
  resolveFigureSlotsForPage: (opts: unknown) => mockResolve(opts),
}));

function ctxStub(): AgentContext {
  return {
    job: { id: 'j' },
    subject: { id: 's1', slug: 'music' },
    emit: vi.fn(),
    budget: createBudgetTracker({ maxSteps: 25, maxTokensPerJob: 500_000, maxParallelSubAgents: 2 }),
    overlay: { snapshot: vi.fn(() => ({ snapshot: () => ({}), readPage: vi.fn(), search: vi.fn(), putEntries: vi.fn() })), readPage: vi.fn(), search: vi.fn(), putEntries: vi.fn() },
    toolRegistry: { register: vi.fn(), resolve: vi.fn(() => []), get: vi.fn() },
    skillRegistry: { get: vi.fn(), list: vi.fn(() => []), degraded: vi.fn(() => []) },
    rootRunId: 'r0',
    parentRunId: null,
    cancelled: () => false,
    committed: { value: false },
    pending: { entries: [] },
    chunkStore: new Map(),
    budgetSnapshot: { maxSteps: 25, maxTokensPerJob: 500_000, maxParallelSubAgents: 2 },
  } as unknown as AgentContext;
}

const skill = (id: string): SkillTemplate => ({ id, name: id, description: '', version: 1, tools: [], canDispatch: [], systemPrompt: '' });
const PATH = 'wiki/music/fretboard.md';
const initialInput = {
  plan: { pages: [{ slug: 'fretboard', title: 'T' }] },
  writerOutputs: [{ action: 'create', path: PATH, content: 'DRAFT with slot' }],
  subjectSlug: 'music',
  existingPages: [],
};
const enricherStep = (extra: Partial<Extract<PipelineStep, { kind: 'fanout' }>> = {}): PipelineStep => ({
  kind: 'fanout', skillId: 'ingest-enricher', fromOutput: 'plan.pages', injectPriorPageAs: 'draftContent', ...extra,
});

beforeEach(() => {
  mockRun.mockReset();
  mockResolve.mockReset();
  mockRun.mockImplementation(async ({ input }: { input: { draftContent: string } }) => ({
    runId: 'r', output: { action: 'create', path: PATH, content: `${input.draftContent} + callouts` }, tokensUsed: 0, stepCount: 1, cacheHitTokens: 0,
  }));
  mockResolve.mockResolvedValue('DRAFT with figure');
});

describe('fanout 步骤的 resolveFigureSlots 开关', () => {
  it.each(['填图', '增强工具'])('%s 生成已用完本页额度时，图片核查不能再发送请求', async mode => {
    const ctx = ctxStub();
    ctx.job.type = 'ingest';
    const check = vi.fn();
    const issueImage = ({ ctx: child }: { ctx: AgentContext }) => {
      child.assertCanDispatch!();
      child.budget.chargeTokens(500_000);
      child.assertCanDispatch!();
      check();
      return mode === '填图' ? 'DRAFT with figure' : { output: { action: 'create', path: PATH, content: 'Done' } };
    };
    if (mode === '填图') mockResolve.mockImplementation(issueImage);
    else mockRun.mockImplementation(issueImage);
    await expect(runPipeline({
      steps: [enricherStep({ resolveFigureSlots: true })], resolveSkill: skill, ctx, initialInput,
    })).rejects.toMatchObject({ name: 'BudgetExceededError' });
    expect(ctx.budget.tokensUsed).toBe(500_000);
    expect(check).not.toHaveBeenCalled();
  });

  it('另一页失败后本页填图才完成，不能再启动增强', async () => {
    const failure = new Error('page failed');
    const ctx = ctxStub();
    const other = { slug: 'other', title: 'Other' };
    mockResolve.mockImplementation(async ({ slug }) => {
      if (slug === 'other') throw failure;
      await new Promise(resolve => setTimeout(resolve, 15));
      return 'DRAFT with figure';
    });
    await expect(runPipeline({
      steps: [enricherStep({ resolveFigureSlots: true })], resolveSkill: skill, ctx,
      initialInput: {
        ...initialInput, plan: { pages: [...initialInput.plan.pages, other] },
        writerOutputs: [...initialInput.writerOutputs, { path: 'wiki/music/other.md', content: 'draft' }],
      },
    })).rejects.toBe(failure);
    expect(mockResolve).toHaveBeenCalledTimes(2);
    expect(mockRun).not.toHaveBeenCalled();
  });

  it('打开时：skill 收到的是填图后的正文', async () => {
    const ctx = ctxStub();
    await runPipeline({ steps: [enricherStep({ resolveFigureSlots: true })], resolveSkill: skill, ctx, initialInput });

    expect(mockResolve).toHaveBeenCalledTimes(1);
    expect(mockResolve.mock.calls[0][0]).toMatchObject({ slug: 'fretboard', draft: 'DRAFT with slot' });
    expect(mockRun.mock.calls[0][0].input.draftContent).toBe('DRAFT with figure');
    expect(ctx.pending.entries.find((e) => e.path === PATH)?.content).toBe('DRAFT with figure + callouts');
  });

  it('没打开时：不调用填图，正文原样交给 skill', async () => {
    await runPipeline({ steps: [enricherStep()], resolveSkill: skill, ctx: ctxStub(), initialInput });
    expect(mockResolve).not.toHaveBeenCalled();
    expect(mockRun.mock.calls[0][0].input.draftContent).toBe('DRAFT with slot');
  });

  it('流水线开始时补上任务级的生图额度，并交给填图', async () => {
    const ctx = ctxStub();
    expect(ctx.figureBudget).toBeUndefined();
    await runPipeline({ steps: [enricherStep({ resolveFigureSlots: true })], resolveSkill: skill, ctx, initialInput });
    expect(ctx.figureBudget?.limit).toBe(30);
    expect(mockResolve.mock.calls[0][0].ctx.figureBudget).toBe(ctx.figureBudget);
  });

  it('调用方已注入额度时不覆盖', async () => {
    const ctx = ctxStub();
    const mine = { tryConsume: () => false, used: 0, limit: 5 };
    ctx.figureBudget = mine;
    await runPipeline({ steps: [enricherStep({ resolveFigureSlots: true })], resolveSkill: skill, ctx, initialInput });
    expect(ctx.figureBudget).toBe(mine);
  });
});
