import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentContext } from '../../agents/types';
import { countTokens } from '../../sources/source-chunker';
import { estimateIngestCost, estimatePerPageTokens } from '../ingest-prep';

let mockMaxTokens = 3_000_000;
const mockStart = vi.hoisted(() => vi.fn<() => string | undefined>());
let mockDescription = '';
let mockGenerated = false;
let mockMarkdown = '# Small page\n\nBody.';

vi.mock('../../db/repos/subjects-repo', () => ({
  getById: () => ({
    id: 'subject-1',
    slug: 'general',
    name: 'General',
    description: mockDescription,
    descriptionGenerated: mockGenerated,
    augmentationLevel: 'standard',
    createdAt: '',
    updatedAt: '',
  }),
}));

vi.mock('../../db/repos/pages-repo', () => ({
  getPageBySlug: () => ({ slug: 'small-page', title: 'Small page', summary: 'Summary' }),
}));

vi.mock('../../db/repos/profiles-repo', () => ({
  getTeachingStart: mockStart,
  getProfileOrDefault: () => ({
    backgroundSummary: '个人背景',
    stylePrefs: { readingLevel: 'intermediate', verbosity: 'balanced', exampleDensity: 'some' },
  }),
}));

vi.mock('../../db/repos/settings-repo', () => ({
  getAgentMaxSteps: () => 50,
  getAgentMaxTokensPerJob: () => mockMaxTokens,
  getAgentMaxParallelSubAgents: () => 5,
  getWikiLanguage: () => 'Chinese',
}));

vi.mock('../../jobs/queue', () => ({
  isCancelRequested: () => false,
}));

const handlers = new Map<string, (job: unknown, emit: unknown) => Promise<unknown>>();
vi.mock('../../jobs/worker', () => ({
  registerHandler: (type: string, handler: (job: unknown, emit: unknown) => Promise<unknown>) => {
    handlers.set(type, handler);
  },
}));

const mockRunPipeline = vi.fn(async (_opts: { ctx: AgentContext }) => undefined);
vi.mock('../../agents/runtime/orchestrator', () => ({
  runPipeline: (opts: { ctx: AgentContext }) => mockRunPipeline(opts),
}));

vi.mock('../../agents/runtime/overlay-vault', () => ({
  createOverlayVault: () => ({
    readPage: async () => ({ markdown: mockMarkdown }),
    search: async () => [],
    putEntries: () => {},
    snapshot: () => ({}),
  }),
}));

const mockCheckpointClear = vi.fn();
vi.mock('../../agents/runtime/checkpoint', () => ({
  loadCheckpoint: () => ({
    getCitedSources: () => [],
    clear: () => mockCheckpointClear(),
  }),
}));

const mockCommitPending = vi.fn<(ctx: AgentContext, supplied: unknown[]) => Promise<{
  pagesCreated: string[]; pagesUpdated: string[]; linksAdded: number; commitSha: string;
}>>(async () => ({
  pagesCreated: [],
  pagesUpdated: ['small-page'],
  linksAdded: 0,
  commitSha: 'sha-1',
}));
vi.mock('../../agents/runtime/commit-pending', () => ({
  commitPending: (ctx: AgentContext, supplied: unknown[]) => mockCommitPending(ctx, supplied),
}));

const mockGeneratePathSummaries = vi.hoisted(() => vi.fn(async () => new Map<string, string>()));
vi.mock('../reading-path-service', () => ({
  generatePathSummaries: mockGeneratePathSummaries,
}));

vi.mock('../../worker-runtime', () => ({
  getRuntimeRegistries: () => ({
    skillRegistry: {
      get: (id: string) => ({ id, name: id, description: '', version: 10, tools: [], canDispatch: [], systemPrompt: '' }),
      list: () => [],
      degraded: () => [],
    },
    toolRegistry: { register: vi.fn(), resolve: vi.fn(() => []), get: vi.fn() },
  }),
}));

vi.mock('../embedding-service', () => ({
  enqueueEmbedIndex: vi.fn(),
}));

function makeJob() {
  return {
    id: 'job-1',
    type: 're-enrich',
    status: 'running',
    subjectId: 'subject-1',
    paramsJson: JSON.stringify({ slug: 'small-page', subjectId: 'subject-1' }),
    resultJson: null,
    createdAt: '',
    startedAt: null,
    completedAt: null,
    leaseExpiresAt: null,
    heartbeatAt: null,
    attemptCount: 1,
  };
}

describe('re-enrich service 预算', () => {
  beforeAll(async () => {
    await import('../reenrich-service');
  });

  beforeEach(() => {
    mockStart.mockReset();
    mockDescription = '';
    mockGenerated = false;
    mockMaxTokens = 3_000_000;
    mockMarkdown = '# Small page\n\nBody.';
    mockRunPipeline.mockClear();
    mockCheckpointClear.mockClear();
  });

  it.each([false, true])('没有起点时补讲仅回退个人背景，描述自动生成 %s', async generated => {
    mockDescription = '主题简介';
    mockGenerated = generated;
    await handlers.get('re-enrich')!(makeJob(), vi.fn());
    const [opts] = mockRunPipeline.mock.calls[0] as unknown as [{ initialInput: { profileHint: string } }];
    expect(opts.initialInput.profileHint).toContain('个人背景');
    expect(opts.initialInput.profileHint).not.toContain(mockDescription);
  });

  it('补讲用更具体的主题背景定位难点', async () => {
    mockDescription = '手填简介';
    mockStart.mockReturnValue('了解概念但缺乏实操');
    await handlers.get('re-enrich')!(makeJob(), vi.fn());
    const [opts] = mockRunPipeline.mock.calls[0] as unknown as [{ initialInput: { profileHint: string } }];
    expect(mockStart).toHaveBeenCalledWith('local', 'subject-1');
    expect(opts.initialInput.profileHint).toContain('了解概念但缺乏实操');
    expect(opts.initialInput.profileHint).not.toContain(mockDescription);
    expect(opts.initialInput.profileHint).not.toContain('个人背景');
    expect(opts.initialInput.profileHint).toContain('neutral');
  });

  it('按页面成本注入阶段预扣，不把完整 job 预算预扣给单页每个阶段', async () => {
    // 模拟真实 supplement → enricher → verify 的连续预算周期。若 service 未注入估算，
    // 回退值会是完整 3M，第二轮将精确复现 `3M + 第一轮 actual` 的伪超限。
    mockRunPipeline.mockImplementationOnce(async (opts: { ctx: AgentContext }) => {
      for (const actual of [20_762, 15_000, 10_000]) {
        const estimated = opts.ctx.estimateFanoutReserve?.(1)
          ?? opts.ctx.budgetSnapshot.maxTokensPerJob;
        const reservation = await opts.ctx.budget.reserve(estimated);
        opts.ctx.budget.chargeTokens(actual);
        opts.ctx.budget.settle(reservation, actual);
      }
    });
    const emit = vi.fn();
    await handlers.get('re-enrich')!(makeJob(), emit);

    const opts = (mockRunPipeline.mock.calls[0] as unknown as [
      { ctx: AgentContext },
    ])[0];
    const pageTokens = countTokens(mockMarkdown);
    const estimatedCost = estimateIngestCost(pageTokens, 1, true);
    const expectedReserve = estimatePerPageTokens(estimatedCost, 1);

    expect(opts.ctx.estimateFanoutReserve?.(1)).toBe(expectedReserve);
    expect(expectedReserve).toBeLessThan(mockMaxTokens);
    expect(emit).toHaveBeenCalledWith(
      'reenrich:budget',
      expect.stringContaining(String(estimatedCost)),
      { slug: 'small-page', pageTokens, estimatedCost },
    );
  });

  it('提交前为被改写页重新生成 pathSummary；不触发学习路线重排', async () => {
    const page = ['---', 'title: Small page', 'pathSummary: 旧摘要', 'tags: []', '---', '', '改写后的正文', ''].join('\n');
    mockRunPipeline.mockImplementationOnce(async (opts: { ctx: AgentContext }) => {
      opts.ctx.pending.entries.push({ action: 'update', path: 'wiki/general/small-page.md', content: page });
      return undefined;
    });
    mockGeneratePathSummaries.mockResolvedValueOnce(new Map([['small-page', '新的路线摘要']]));
    mockCommitPending.mockClear();

    await handlers.get('re-enrich')!(makeJob(), vi.fn());

    expect(mockGeneratePathSummaries).toHaveBeenCalledWith(
      expect.anything(),
      [{ slug: 'small-page', title: 'Small page', body: expect.stringContaining('改写后的正文') }],
      expect.objectContaining({ language: expect.any(String) }),
    );
    const [ctx, supplied] = mockCommitPending.mock.calls[0];
    expect(ctx.pending.entries[0].content).toContain('pathSummary: 新的路线摘要');
    expect(ctx.pending.entries[0].content).not.toContain('旧摘要');
    expect(supplied).toEqual([]);
  });

  it('估算总成本超过 job 预算时在流水线启动前失败', async () => {
    mockMaxTokens = 10_000;

    await expect(handlers.get('re-enrich')!(makeJob(), vi.fn()))
      .rejects.toThrow(/Estimated re-enrich cost.*agentMaxTokensPerJob=10000/);
    expect(mockRunPipeline).not.toHaveBeenCalled();
  });
});
