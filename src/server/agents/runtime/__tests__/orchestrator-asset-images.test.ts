import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runPipeline, type PipelineStep } from '../orchestrator';
import { createBudgetTracker } from '../budget';
import type { AgentContext, SkillTemplate } from '../../types';

/**
 * 图片行守卫接进 enricher 与核查步骤的接线（spec 2026-12-02-asset-image-line-guard）。
 * 还原本体由 asset-image-lines.test.ts 锁；这里只锁「开关打开时，暂存与检查点里的内容已还原」。
 */

const mockRun = vi.fn();
const mockVerify = vi.fn();

vi.mock('../agent-loop', () => ({
  runAgentLoop: (opts: unknown) => mockRun(opts),
  AgentCancelled: class extends Error {},
}));
vi.mock('../verify-page', () => ({
  runPageVerification: (opts: unknown) => mockVerify(opts),
}));
const mockResolve = vi.fn();
vi.mock('../figure-slot-resolver', () => ({
  resolveFigureSlotsForPage: (opts: { draft: string }) => mockResolve(opts),
}));

const URL = '/api/assets/music/a.webp';
const IMG = `> ![图。](${URL})`;
const DRAFT = `导语。\n\n> [!diagram] 📊 图。\n${IMG}\n\n结尾。\n`;
const MANGLED = DRAFT.replace(IMG, `> [${URL}]`);
const PATH = 'wiki/music/fretboard.md';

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
const initialInput = {
  plan: { pages: [{ slug: 'fretboard', title: 'T' }] },
  writerOutputs: [{ action: 'create', path: PATH, content: DRAFT }],
  subjectSlug: 'music',
  existingPages: [],
};
const mangledResult = { runId: 'r', output: { action: 'create', path: PATH, content: MANGLED }, tokensUsed: 0, stepCount: 1, cacheHitTokens: 0 };
const pendingContent = (ctx: AgentContext) => ctx.pending.entries.find((e) => e.path === PATH)?.content;
const warned = (ctx: AgentContext) => vi.mocked(ctx.emit).mock.calls.some(([type, , data]) => (
  type === 'ingest:warn' && Array.isArray((data as { repaired?: unknown })?.repaired)
));

beforeEach(() => {
  mockRun.mockReset().mockResolvedValue(mangledResult);
  mockVerify.mockReset().mockResolvedValue(mangledResult);
  mockResolve.mockReset().mockImplementation(async ({ draft }: { draft: string }) => draft);
});

describe('辅助阶段的来源边界', () => {
  it.each(['ingest-enricher', 'reenrich-supplement'])('%s 保留原出处，拒绝无依据的新增正文链接', async skillId => {
    const original = '---\ntitle: 指板\nsources: [original]\n---\n\n' + DRAFT;
    const seed = { ...initialInput, writerOutputs: [{ action: 'update', path: PATH, content: original }] };
    const step: PipelineStep = skillId === 'ingest-enricher'
      ? { kind: 'fanout', skillId, fromOutput: 'plan.pages', injectPriorPageAs: 'draftContent' }
      : { kind: 'supplement', skillId, fromOutput: 'plan.pages', injectPriorPageAs: 'draftContent' };
    for (const link of ['', '[杜撰](https://example.org/made-up)']) {
      const ctx = ctxStub();
      // 补讲已有页头保真检查，单独复现正文里伪造引用的路径。
      const base = skillId === 'ingest-enricher' ? original.replace('[original]', '[added]') : original;
      const revised = base + '补充解释。' + link;
      mockRun.mockResolvedValue({ ...mangledResult, output: { ...mangledResult.output, content: revised } });
      await runPipeline({ steps: [step], resolveSkill: skill, ctx, initialInput: seed });
      expect(pendingContent(ctx)).toBe(link ? original : original + '补充解释。');
    }
  });
});

describe('protectAssetImages 开关', () => {
  it('enricher 步骤打开：产物里被改坏的图片行换回原样，并告警', async () => {
    const ctx = ctxStub();
    const step: PipelineStep = { kind: 'fanout', skillId: 'ingest-enricher', fromOutput: 'plan.pages', injectPriorPageAs: 'draftContent', protectAssetImages: true };
    await runPipeline({ steps: [step], resolveSkill: skill, ctx, initialInput });
    expect(pendingContent(ctx)).toBe(DRAFT);
    expect(warned(ctx)).toBe(true);
  });

  it('核查步骤打开：同样还原', async () => {
    const ctx = ctxStub();
    const step: PipelineStep = { kind: 'verify', fromOutput: 'plan.pages', injectPriorPageAs: 'content', protectAssetImages: true };
    await runPipeline({ steps: [step], resolveSkill: skill, ctx, initialInput });
    expect(pendingContent(ctx)).toBe(DRAFT);
    expect(warned(ctx)).toBe(true);
  });

  it('还原后的内容才进检查点', async () => {
    const ctx = ctxStub();
    const put = vi.fn();
    (ctx as { checkpoint?: unknown }).checkpoint = {
      getEnricherPage: () => undefined, putEnricherPage: put, deleteStagePage: vi.fn(), deleteWriterStage: vi.fn(),
    };
    const step: PipelineStep = { kind: 'fanout', skillId: 'ingest-enricher', fromOutput: 'plan.pages', injectPriorPageAs: 'draftContent', checkpointAs: 'enricher-page', protectAssetImages: true };
    await runPipeline({ steps: [step], resolveSkill: skill, ctx, initialInput });
    expect(put).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(put.mock.calls[0])).toContain(JSON.stringify(IMG).slice(1, -1));
    expect(JSON.stringify(put.mock.calls[0])).not.toContain(`> [${URL}]`);
  });

  it('基准是填图之后的正文：本步骤刚填进去的图被改坏也能还原（评审 I4）', async () => {
    const ctx = ctxStub();
    mockResolve.mockResolvedValue(DRAFT);
    const step: PipelineStep = { kind: 'fanout', skillId: 'ingest-enricher', fromOutput: 'plan.pages', injectPriorPageAs: 'draftContent', resolveFigureSlots: true, protectAssetImages: true };
    await runPipeline({
      steps: [step], resolveSkill: skill, ctx,
      initialInput: { ...initialInput, writerOutputs: [{ action: 'create', path: PATH, content: '导语。\n\n（图位）\n\n结尾。\n' }] },
    });
    expect(pendingContent(ctx)).toBe(DRAFT);
  });

  it('排在 callout 护栏的重写之后：重写产物改坏图片行也能还原（评审 I4）', async () => {
    const ctx = ctxStub();
    const bare = { ...mangledResult, output: { ...mangledResult.output, content: `${DRAFT}\n[!pitfall] ⚠ 注意\n没有引用标记的 callout。\n` } };
    mockRun.mockReset().mockResolvedValueOnce(bare).mockResolvedValue(mangledResult);
    const step: PipelineStep = { kind: 'fanout', skillId: 'ingest-enricher', fromOutput: 'plan.pages', injectPriorPageAs: 'draftContent', calloutGuards: true, protectAssetImages: true };
    await runPipeline({ steps: [step], resolveSkill: skill, ctx, initialInput });
    expect(mockRun.mock.calls.length).toBeGreaterThan(1);
    expect(pendingContent(ctx)).toBe(DRAFT);
  });

  it('没打开：产物原样通过', async () => {
    const ctx = ctxStub();
    const step: PipelineStep = { kind: 'fanout', skillId: 'ingest-enricher', fromOutput: 'plan.pages', injectPriorPageAs: 'draftContent' };
    await runPipeline({ steps: [step], resolveSkill: skill, ctx, initialInput });
    expect(pendingContent(ctx)).toBe(MANGLED);
    expect(warned(ctx)).toBe(false);
  });
});
