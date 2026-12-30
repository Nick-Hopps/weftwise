import { createHash } from 'node:crypto';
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
vi.mock('../figure-slot-resolver', async importOriginal => ({
  ...await importOriginal<typeof import('../figure-slot-resolver')>(),
  resolveFigureSlotsForPage: (opts: { draft: string }) => mockResolve(opts),
}));

const URL = '/api/assets/music/a.webp';
const IMG = `> ![图。](${URL})`;
const DRAFT = `导语。\n\n> [!diagram] 📊 图。\n${IMG}\n\n结尾。\n`;
const MANGLED = DRAFT.replace(IMG, `> [${URL}]`);
const PATH = 'wiki/music/fretboard.md';

function ctxStub(): AgentContext {
  return {
    job: { id: 'j', type: 'ingest' },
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

describe('增量写作的本地图', () => {
  const writer: PipelineStep = {
    kind: 'fanout', skillId: 'ingest-writer', fromOutput: 'plan.pages',
    injectExistingPageForUpdate: true, assemblePageFromText: true, checkpointAs: 'writer-page',
  };
  const original = '---\ntitle: 既有标题\nsources: [old]\n---\n\n' + DRAFT;
  const start = async () => ({ markdown: original });
  const beginPages = () => ({ blocked: new Set<number>(), refresh: vi.fn(), wait: vi.fn(), start });
  const update = { ...initialInput, existingPages: [{ slug: 'fretboard' }] };
  const checkpoint = () => ({
    getWriterPage: vi.fn(), getEnricherPage: vi.fn(), getVerifierPage: vi.fn(),
    putWriterPage: vi.fn(), putEnricherPage: vi.fn(), putVerifierPage: vi.fn(),
    deleteStagePage: vi.fn(), deleteWriterStage: vi.fn(),
  });
  const enrich: PipelineStep = {
    kind: 'fanout', skillId: 'ingest-enricher', fromOutput: 'plan.pages', afterEachPage: true,
    protectAssetImages: true, injectPriorPageAs: 'draftContent', checkpointAs: 'enricher-page',
  };
  const verify: PipelineStep = {
    kind: 'verify', fromOutput: 'plan.pages', afterEachPage: true, protectAssetImages: true,
    injectPriorPageAs: 'content', checkpointAs: 'verifier-page',
  };

  it.each([false, true])('按等到写作时的原文修复，初稿落盘前生效，增强开启 %s', async enabled => {
    const ck = checkpoint();
    const ctx = Object.assign(ctxStub(), { checkpoint: ck });
    const next = MANGLED + '\n\n新知识。';
    mockRun.mockResolvedValueOnce({ ...mangledResult, output: next })
      .mockImplementationOnce(async ({ input }) => ({ ...mangledResult, output: { path: PATH, content: input.draftContent } }));
    mockVerify.mockImplementationOnce(async ({ input }) => ({ ...mangledResult, output: { path: PATH, content: input.content } }));
    // 规划时尚无旧页，排到这篇时已经有前一任务的正文。
    await runPipeline({ steps: enabled ? [writer, enrich, verify] : [writer], resolveSkill: skill, ctx, initialInput, beginPages });
    expect(ck.putWriterPage).toHaveBeenCalledWith('fretboard', expect.objectContaining({
      action: 'update', path: PATH, content: expect.stringContaining(IMG),
    }));
    expect(pendingContent(ctx)).toContain('新知识。');
    expect(pendingContent(ctx)).toContain('既有标题');
    expect(pendingContent(ctx)).toContain(IMG);
    expect(warned(ctx)).toBe(true);
    expect(mockRun).toHaveBeenCalledTimes(enabled ? 2 : 1);
    if (enabled) {
      expect(mockRun.mock.calls[1][0].input.draftContent).toContain(IMG);
      expect(mockVerify.mock.calls[0][0].input.content).toContain(IMG);
    }
  });

  it.each([true, false])('续传逐稿修好旧断点，保留附件与调用额度，按页衔接 %s', async afterEachPage => {
    const ck = checkpoint();
    const ctx = Object.assign(ctxStub(), { checkpoint: ck });
    const old = { action: 'update', path: PATH, content: MANGLED, attachments: [] };
    ck.getWriterPage.mockReturnValue(old);
    ck.getEnricherPage.mockReturnValue({ ...old, content: MANGLED + '增强。' });
    ck.getVerifierPage.mockReturnValue({ ...old, content: MANGLED + '核查。' });
    await runPipeline({
      steps: [writer, { ...enrich, afterEachPage }, { ...verify, afterEachPage }],
      resolveSkill: skill, ctx, initialInput: update, beginPages,
    });
    expect(pendingContent(ctx)).toBe(DRAFT + '核查。');
    for (const save of [ck.putWriterPage, ck.putEnricherPage, ck.putVerifierPage]) {
      expect(save).toHaveBeenCalledWith('fretboard', expect.objectContaining({ attachments: [], content: expect.stringContaining(IMG) }));
    }
    expect(mockRun).not.toHaveBeenCalled();
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it.each([true, false])('旧图占满额度，增强与核查断点不能重新带入超限的填图附件，按页衔接 %s', async afterEachPage => {
    const extra = Array.from({ length: 9 }, (_, i) => '![旧图](/api/assets/music/old-' + i + '.webp)').join('\n\n');
    const block = ['~~~figure', 'caption: 新图', 'fallback: 读图说明。', '---', '- 图示', '~~~'].join('\n');
    const draft = MANGLED + '\n' + extra + '\n\n' + block;
    const head = '> [!diagram] 📊 新图\n> ';
    const path = 'assets/music/added.webp';
    const filled = draft.replace(block, head + '![新图](/api/' + path + ')');
    const asset = { action: 'create', path, content: 'YWJj', contentEncoding: 'base64',
      auxiliary: true, auxiliaryKind: 'asset', assetFor: 'fretboard' } as const;
    const another = { ...asset, path: 'assets/music/b.webp' };
    const entry = { action: 'update', path: PATH, attachments: [asset, another] };
    const ck = Object.assign(checkpoint(), {
      getFigurePage: vi.fn().mockReturnValue({
        draftHash: createHash('sha256').update(draft).digest('hex'), content: filled, attachments: [asset],
      }), putFigurePage: vi.fn(),
    });
    ck.getWriterPage.mockReturnValue({ action: 'update', path: PATH, content: draft });
    ck.getEnricherPage.mockReturnValue({ ...entry, content: filled + '\n\n增强。' });
    ck.getVerifierPage.mockReturnValue({ ...entry, content: filled + '\n\n增强。核查。' });
    ck.putEnricherPage.mockImplementation((_, value) => ck.getEnricherPage.mockReturnValue(value));
    ck.putVerifierPage.mockImplementation((_, value) => ck.getVerifierPage.mockReturnValue(value));
    const ctx = Object.assign(ctxStub(), { checkpoint: ck });
    await runPipeline({
      steps: [writer, { ...enrich, afterEachPage }, { ...verify, afterEachPage }], resolveSkill: skill, ctx,
      initialInput: update, beginPages: () => ({ ...beginPages(), start: async () => ({ markdown: original + '\n' + extra }) }),
    });
    const fixed = DRAFT + '\n' + extra + '\n\n' + '> [!diagram] 📊\n> 读图说明。';
    expect(pendingContent(ctx)).toBe(fixed + '\n\n增强。核查。');
    expect(ctx.pending.entries.filter(e => e.auxiliaryKind === 'asset')).toEqual([another]);
    expect(ck.getEnricherPage()).toMatchObject({ content: fixed + '\n\n增强。', attachments: [another] });
    expect(ck.getVerifierPage()).toMatchObject({ content: fixed + '\n\n增强。核查。', attachments: [another] });
    expect(mockRun).not.toHaveBeenCalled();
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it('重写后仍比对原页，新页不凭其他页面的地址修图', async () => {
    const ctx = ctxStub();
    mockRun.mockResolvedValueOnce({ ...mangledResult, output: '太短。' })
      .mockResolvedValueOnce({ ...mangledResult, output: MANGLED + '补充材料。' });
    await runPipeline({ steps: [writer], resolveSkill: skill, ctx, initialInput: update, beginPages });
    expect(mockRun).toHaveBeenCalledTimes(2);
    expect(pendingContent(ctx)).toContain(IMG);
    const fresh = ctxStub();
    mockRun.mockResolvedValueOnce({ ...mangledResult, output: MANGLED });
    await runPipeline({ steps: [writer], resolveSkill: skill, ctx: fresh, initialInput });
    expect(pendingContent(fresh)).toContain(`> [${URL}]`);
    expect(warned(fresh)).toBe(false);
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
