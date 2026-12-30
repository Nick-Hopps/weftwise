import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AugmentationLevel, ChangesetEntry, IngestResult } from '@/lib/contracts';
import { LLMConfigError } from '../../llm/errors';
import { UrlAuthenticationRequiredError } from '../../sources/url-fetcher';
import { chunkVersion, fetchedTextHash } from '../../sources/preview-version';

const mockStart = vi.hoisted(() => vi.fn<() => string | undefined>());
vi.mock('../../db/repos/profiles-repo', () => ({ getTeachingStart: mockStart }));

const mockSubjectState = vi.hoisted(() => ({
  name: 'General', description: '', descriptionGenerated: false, augmentationLevel: 'standard' as AugmentationLevel,
}));
vi.mock('../../db/repos/subjects-repo', () => ({
  getById: () => ({ id: 's1', slug: 'general', ...mockSubjectState, createdAt: '', updatedAt: '' }),
}));

const pagesState = vi.hoisted(() => ({
  empty: false,
  extraAfterCommit: [] as Array<{ slug: string; title: string; summary: string; tags?: string[] }>,
  committed: false,
}));
vi.mock('../../db/repos/pages-repo', () => ({
  getAllPages: () => pagesState.empty ? [] : [
    { slug: 'existing-a', title: 'Existing A', summary: 'sum A' },
    ...(pagesState.committed ? pagesState.extraAfterCommit : []),
  ],
}));

const mockSnapshots = vi.hoisted(() => vi.fn());
vi.mock('../../db/repos/sources-repo', () => ({
  recordIngestChunkVersions: vi.fn(),
  recordIngestSnapshots: mockSnapshots,
  getSource: (id: string) => ({
    id,
    subjectId: 's1',
    filename: id === 'url-src' ? 'web-example.html' : 'doc.txt',
    contentHash: 'hash',
    parsedAt: null,
    metadataJson: id === 'url-src'
      ? JSON.stringify({ kind: 'url', originUrl: 'https://example.com/a' })
      : id === 'prompt-src'
        ? JSON.stringify({ kind: 'prompt', topic: 'Rust async' })
        : '{}',
  }),
}));

let mockCleanText = '这是一段短内容。';
vi.mock('../../sources/parser-registry', () => ({
  parseSourceAsync: async () => ({ title: 't', cleanText: mockCleanText, metadata: {} }),
  requiresBuffer: () => false,
}));

let mockLoadedKind: 'raw' | 'url' | 'prompt' = 'raw';
const mockUpdateSourcePresentation = vi.hoisted(() => vi.fn());
const mockUpdateUrlSourceReaderText = vi.hoisted(() => vi.fn());
const mockLoadSourceForIngest = vi.hoisted(() => vi.fn());
vi.mock('../../sources/source-loader', () => ({
  loadSourceForIngest: (...args: unknown[]) => mockLoadSourceForIngest(...args),
}));

const mockReadSourceAuthGrant = vi.hoisted(() => vi.fn());
const mockDeleteSourceAuthGrant = vi.hoisted(() => vi.fn());
vi.mock('../../sources/source-auth-grant', () => ({
  readSourceAuthGrant: (...args: unknown[]) => mockReadSourceAuthGrant(...args),
  deleteSourceAuthGrant: (...args: unknown[]) => mockDeleteSourceAuthGrant(...args),
}));

const mockRollback = vi.hoisted(() => vi.fn(async (_input: unknown) => true));
vi.mock('../../sources/source-rollback', () => ({
  rollbackUnfetchedUrlSource: (input: unknown) => mockRollback(input),
}));

const mockReaderText = vi.hoisted(() => vi.fn((_sourceId: string): { text?: string; truncated: boolean } => ({ truncated: false })));
vi.mock('../../sources/source-reader', () => ({
  readUrlSourceIngestText: (sourceId: string) => mockReaderText(sourceId).text,
}));

const mockUpdateSourceChunks = vi.hoisted(() => vi.fn());
vi.mock('../../sources/source-store', () => ({
  getRawSourceContent: () => 'raw content',
  getRawSourceBuffer: () => null,
  updateSourceChunks: (...args: unknown[]) => mockUpdateSourceChunks(...args),
  updateSourcePresentation: (...args: unknown[]) => mockUpdateSourcePresentation(...args),
  updateUrlSourceReaderText: (...args: unknown[]) => mockUpdateUrlSourceReaderText(...args),
  saveRawSource: vi.fn(() => ({ id: 'web-src-1', contentHash: 'abc' })),
}));

let mockMaxTokens = 100_000;
vi.mock('../../db/repos/settings-repo', () => ({
  getAgentMaxSteps: () => 5,
  getAgentMaxTokensPerJob: () => mockMaxTokens,
  getAgentMaxParallelSubAgents: () => 2,
  getAgentTaskRouterMode: () => 'frontmatter-override',
  getWikiLanguage: () => 'Chinese',
  getAgentAutoCurate: () => false,
}));

const mockUpsertPriors = vi.hoisted(() => vi.fn());
vi.mock('../../db/repos/difficulty-repo', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  upsertPriors: (...args: unknown[]) => mockUpsertPriors(...args),
}));

const mockWriteForAttempt = vi.hoisted(() => vi.fn((_id: string, _attempt: number, write: () => void) => {
  write();
  return true;
}));
vi.mock('../../db/repos/jobs-repo', () => ({ writeForAttempt: mockWriteForAttempt }));
vi.mock('../../jobs/queue', () => ({
  writeForAttempt: mockWriteForAttempt,
  enqueue: vi.fn(),
  isCancelRequested: () => false,
}));

// runPipeline 现在返回内容阶段的 carry（含 plan/subjectSlug/sources/languageDirective），
// 不再自带 commit —— commit 由 service 在 finalize（确定性渲染 index/log + commitPending）阶段完成。
const mockRunPipeline = vi.fn(async () => ({
  plan: { pages: [{ slug: 'a', title: 'A', summary: 'sum a' }] },
  subjectSlug: 'general',
  languageDirective: 'x',
  sources: [{ sourceId: 'src1', filename: 'doc.txt' }],
  writerOutputs: [],
}));
vi.mock('../../agents/runtime/orchestrator', () => ({
  runPipeline: (...args: unknown[]) => mockRunPipeline(...args as []),
  WriterConflictError: class extends Error {},
}));

const mockCommitPending = vi.fn(async (): Promise<IngestResult> => {
  pagesState.committed = true;
  return {
  pagesCreated: ['a', 'index', 'log'],
  pagesUpdated: [],
  linksAdded: 0,
  commitSha: 'sha-1',
  };
});
vi.mock('../../agents/runtime/commit-pending', () => ({
  commitPending: (...args: unknown[]) => mockCommitPending(...args as []),
}));

// overlay.readPage 会触碰 fs/vault —— finalize 读现有 index/log 时用，stub 成"不存在"。
const mockOverlayRead = vi.fn<(subject: string, slug: string) => Promise<{ markdown: string } | null>>(async () => null);
vi.mock('../../agents/runtime/overlay-vault', () => ({
  createOverlayVault: () => ({
    readPage: mockOverlayRead,
    search: async () => [],
    putEntries: () => {},
    snapshot: () => ({}),
  }),
}));

let mockCheckpointHasAny = false;
const mockPageStates = vi.hoisted(() => vi.fn(() => ({
  states: [] as { slug: string; data: string }[], legacy: [],
})));
vi.mock('../../db/repos/checkpoints-repo', () => ({ ingestPageStates: mockPageStates }));
vi.mock('../../db/repos/operations-repo', () => ({ pageReadVersion: () => '' }));
const mockReleaseVault = vi.hoisted(() => vi.fn());
const mockAcquireVault = vi.hoisted(() => vi.fn(async () => mockReleaseVault));
vi.mock('../../wiki/vault-mutex', () => ({ acquireVaultWriteLock: mockAcquireVault }));
vi.mock('../../wiki/wiki-store', () => ({ readPageRawInSubject: () => null }));
const mockCheckpointClear = vi.fn();
const mockCitedSources = vi.fn<() => import('../../agents/types').CitedSource[]>(() => []);
vi.mock('../../agents/runtime/checkpoint', () => ({
  loadCheckpoint: () => ({
    getChunkSummary: () => undefined,
    putChunkSummary: () => {},
    getPlan: () => undefined,
    putPlan: () => {},
    getWriterPage: () => undefined,
    putWriterPage: () => {},
    getCitedSources: mockCitedSources,
    putCitedSources: () => {},
    hasAny: () => mockCheckpointHasAny,
    progress: () => ({ plan: false, chunkSummaries: 0, writerPages: 0, totalPages: null }),
    clear: mockCheckpointClear,
  }),
}));

let mockSkillVersion = 9; // 流水线要求 ingest-enricher v9+（callout/配图锚定 difficulties 难点）
let mockBatchSkill = '';
vi.mock('../../worker-runtime', () => ({
  getRuntimeRegistries: () => ({
    skillRegistry: { get: (id: string) => ({ id, name: id, description: '', version: mockSkillVersion, tools: id === mockBatchSkill ? ['wiki.read'] : [], canDispatch: [], systemPrompt: '' }), list: () => [], degraded: () => [] },
    toolRegistry: { register: vi.fn(), resolve: vi.fn(() => []), get: vi.fn() },
  }),
}));

const handlers = new Map<string, (job: unknown, emit: unknown) => Promise<unknown>>();
// 只替换 registerHandler；重试判定（decideJobFailureAction / MAX_RETRIES）用真实实现，
// 否则「什么时候该回滚」这条边界会被 mock 掉。
vi.mock('../../jobs/worker', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  registerHandler: (type: string, h: (job: unknown, emit: unknown) => Promise<unknown>) => { handlers.set(type, h); },
}));

vi.mock('../embedding-service', () => ({
  enqueueEmbedIndex: vi.fn(),
}));

vi.mock('../../search/web-search', () => ({
  extractContent: vi.fn(async () => []),
  isWebSearchConfigured: vi.fn(() => false),
  webSearch: vi.fn(async () => []),
}));

// 学习路线：LLM 调用与 vault 清单读取全部替换，避免测试触发真实模型或读真实 vault。
const mockSummaryRequest = vi.hoisted(() => vi.fn());
const mockImageCheck = vi.hoisted(() => vi.fn(() => true));
vi.mock('../../llm/provider-registry', () => ({
  generateStructuredOutput: mockSummaryRequest,
  isImageCheckConfigured: mockImageCheck,
}));
const readingPath = vi.hoisted(() => ({
  generatePathSummaries: vi.fn(async () => new Map<string, string>()),
  computeReadingPath: vi.fn(async (input: { previousOrder: readonly string[] }) => ({
    order: [...input.previousOrder], mode: 'none', warnings: [] as string[],
  })),
  readReadingPath: vi.fn(() => ({ order: [] as string[], exists: false })),
}));
vi.mock('../reading-path-service', () => ({
  SUMMARY_CONCURRENCY: 4,
  generatePathSummaries: readingPath.generatePathSummaries,
  computeReadingPath: readingPath.computeReadingPath,
}));
const enqueueMocks = vi.hoisted(() => ({ tryEnqueueReadingPath: vi.fn() }));
vi.mock('../reading-path-enqueue', () => enqueueMocks);
vi.mock('../../reading-path/store', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readReadingPath: readingPath.readReadingPath,
}));

function makeJob() {
  return {
    id: 'j1',
    type: 'ingest',
    status: 'running',
    subjectId: 's1',
    paramsJson: JSON.stringify({ sourceId: 'src1', filename: 'doc.txt', subjectId: 's1' }),
    resultJson: null,
    createdAt: '', startedAt: null, completedAt: null,
    leaseExpiresAt: null, heartbeatAt: null, attemptCount: 0,
  };
}

describe('ingest-service', () => {
  beforeAll(async () => {
    await import('../ingest-service');
  });

  beforeEach(() => {
    mockStart.mockReset();
    mockSubjectState.description = '';
    mockSubjectState.descriptionGenerated = false;
    mockSubjectState.augmentationLevel = 'standard';
    mockImageCheck.mockReset().mockReturnValue(true);
    mockLoadedKind = 'raw';
    mockCheckpointHasAny = false;
    mockReleaseVault.mockClear();
    mockCheckpointClear.mockClear();
    mockUpdateSourceChunks.mockClear();
    mockUpdateSourcePresentation.mockClear();
    mockUpdateUrlSourceReaderText.mockClear();
    mockLoadSourceForIngest.mockReset().mockImplementation(async () => ({
      kind: mockLoadedKind,
      cleanText: mockCleanText,
      title: 'Remote title',
      description: 'Remote description',
    }));
    mockReadSourceAuthGrant.mockReset().mockReturnValue(null);
    mockDeleteSourceAuthGrant.mockReset();
    mockRollback.mockReset().mockResolvedValue(true);
    readingPath.generatePathSummaries.mockReset().mockResolvedValue(new Map());
    readingPath.computeReadingPath.mockReset().mockImplementation(async (input) => ({
      order: [...input.previousOrder], mode: 'none', warnings: [],
    }));
    readingPath.readReadingPath.mockReset().mockReturnValue({ order: [], exists: false });
  });

  it('运行期间项目被改名：收尾渲染 index/log 用 DB 当前名，而非 job 启动时的旧名', async () => {
    mockCleanText = '这是一段短内容。';
    mockMaxTokens = 100_000;
    mockSubjectState.name = '旧名';
    mockRunPipeline.mockImplementationOnce(async () => {
      mockSubjectState.name = '新名';
      return {
        plan: { pages: [{ slug: 'a', title: 'A', summary: 'sum a' }] },
        subjectSlug: 'general',
        languageDirective: 'x',
        sources: [{ sourceId: 'src1', filename: 'doc.txt' }],
        writerOutputs: [],
      };
    });
    mockCommitPending.mockClear();
    try {
      const signals = vi.fn();
      await handlers.get('ingest')!(makeJob(), signals);
      expect(signals).toHaveBeenCalledWith(
        'ingest:planning',
        expect.any(String),
        expect.objectContaining({ augment: true, attempt: 0 }),
      );
      expect(signals).toHaveBeenCalledWith('ingest:saving', expect.any(String));
    } finally {
      mockSubjectState.name = 'General';
    }

    const supplied = (mockCommitPending.mock.calls[0] as unknown as unknown[])[1] as Array<{ path: string; content: string }>;
    const index = supplied.find((e) => e.path === 'wiki/general/index.md')!.content;
    const log = supplied.find((e) => e.path === 'wiki/general/log.md')!.content;
    expect(index).toContain('title: 新名 — 索引');
    expect(index).toContain('新名 主题下的页面，按推荐学习顺序排列。');
    expect(log).toContain('title: 新名 — 变更日志');
  });

  describe('学习路线收尾', () => {
    const PAGE_A = ['---', 'title: A', 'summary: sum a', 'tags: []', '---', '', 'A 的正文', ''].join('\n');

    function pipelineWritingPageA(action: 'create' | 'update' = 'create') {
      mockRunPipeline.mockImplementationOnce((async (args: { ctx: { pending: { entries: unknown[] } } }) => {
        args.ctx.pending.entries.push({ action, path: 'wiki/general/a.md', content: PAGE_A });
        return {
          plan: { pages: [{ slug: 'a', title: 'A', summary: 'sum a' }] },
          subjectSlug: 'general',
          languageDirective: 'x',
          sources: [{ sourceId: 'src1', filename: 'doc.txt' }],
          writerOutputs: [],
        };
      }) as never);
    }

    beforeEach(() => {
      mockCleanText = '这是一段短内容。';
      mockMaxTokens = 100_000;
      mockCommitPending.mockClear();
      readingPath.generatePathSummaries.mockResolvedValue(new Map([['a', '讲 A 的路线摘要']]));
      readingPath.readReadingPath.mockReturnValue({ order: ['existing-a'], exists: true });
      pagesState.committed = false;
      pagesState.extraAfterCommit = [];
      enqueueMocks.tryEnqueueReadingPath.mockClear();
    });

    it('I1：并发 ingest 在本次读清单后提交了新页 → 提交后发现清单漏页，入队 reading-path 补排', async () => {
      readingPath.computeReadingPath.mockResolvedValue({ order: ['a', 'existing-a'], mode: 'full', warnings: [] });
      pagesState.extraAfterCommit = [{ slug: 'concurrent', title: 'Concurrent', summary: '' }];
      pipelineWritingPageA();
      await handlers.get('ingest')!(makeJob(), vi.fn());
      expect(enqueueMocks.tryEnqueueReadingPath).toHaveBeenCalledWith('s1');
    });

    it('I1：提交后页面集合与清单一致时不入队', async () => {
      readingPath.computeReadingPath.mockResolvedValue({ order: ['a', 'existing-a'], mode: 'full', warnings: [] });
      pipelineWritingPageA();
      await handlers.get('ingest')!(makeJob(), vi.fn());
      expect(enqueueMocks.tryEnqueueReadingPath).not.toHaveBeenCalled();
    });

    it.each([true, false])('旧页读取失败后只结算首批 4 个摘要，不再领取后 5 个（提前生成 %s）', async early => {
      const { generatePathSummaries } = await vi.importActual<typeof import('../reading-path-service')>('../reading-path-service');
      readingPath.generatePathSummaries.mockImplementation(generatePathSummaries as never);
      const failed = new Error('EACCES');
      mockOverlayRead.mockRejectedValueOnce(failed);
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const settled = vi.fn();
      mockSummaryRequest.mockReset().mockImplementation(async () => {
        await gate;
        settled();
        return { pathSummary: '摘要' };
      });
      mockRunPipeline.mockImplementationOnce((async (args: {
        ctx: { pending: { entries: ChangesetEntry[] } };
        onFinalPage: (entry: ChangesetEntry, spare: number, check: () => void) => void;
      }) => {
        const pages = Array.from({ length: 9 }, (_, i) => ({ slug: 'a' + i, title: 'A' + i, summary: '' }));
        for (const page of pages) {
          const entry: ChangesetEntry = { action: 'create', path: 'wiki/general/' + page.slug + '.md', content: PAGE_A };
          args.ctx.pending.entries.push(entry);
          if (early) args.onFinalPage(entry, 2, vi.fn());
        }
        return { plan: { pages }, sources: [{ sourceId: 'src1', filename: 'doc.txt' }] };
      }) as never);
      const result = handlers.get('ingest')!(makeJob(), vi.fn()).catch((err: unknown) => err);
      await new Promise(resolve => setImmediate(resolve));
      expect.soft(mockSummaryRequest).toHaveBeenCalledTimes(4);
      release();
      expect(await result).toBe(failed);
      expect(settled).toHaveBeenCalledTimes(4);
      expect(mockSummaryRequest).toHaveBeenCalledTimes(4);
      expect(readingPath.computeReadingPath).not.toHaveBeenCalled();
      expect(mockCommitPending).not.toHaveBeenCalled();
    });

    it('等待收尾锁时提前摘要的断点保存失败，不再发起 Tavily 取文', async () => {
      const { extractContent } = await import('../../search/web-search');
      vi.mocked(extractContent).mockClear();
      mockCitedSources.mockReturnValueOnce([{
        title: '引用', citedBy: ['a'], fallbackContent: '摘要', url: 'https://example.org/early',
      }]);
      const failure = new Error('SQLITE_BUSY');
      let rejectSummary!: (reason: Error) => void;
      readingPath.generatePathSummaries.mockImplementationOnce(() =>
        new Promise<never>((_, reject) => { rejectSummary = reject; }));
      mockRunPipeline.mockImplementationOnce((async (args: {
        ctx: { pending: { entries: ChangesetEntry[] } };
        onFinalPage: (entry: ChangesetEntry, spare: number, check: () => void) => void;
      }) => {
        const entry: ChangesetEntry = { action: 'create', path: 'wiki/general/a.md', content: PAGE_A };
        args.ctx.pending.entries.push(entry);
        args.onFinalPage(entry, 1, vi.fn());
        mockAcquireVault.mockImplementationOnce(async () => {
          rejectSummary(failure);
          await new Promise(resolve => setImmediate(resolve));
          return mockReleaseVault;
        });
        return { plan: { pages: [{ slug: 'a', title: 'A' }] } };
      }) as never);
      await expect(handlers.get('ingest')!(makeJob(), vi.fn())).rejects.toBe(failure);
      expect(extractContent).not.toHaveBeenCalled();
      expect(readingPath.computeReadingPath).not.toHaveBeenCalled();
      expect(mockCommitPending).not.toHaveBeenCalled();
    });

    it('排序摘要、旧页读取与引用抓取可以交叠，保存要等到它们全部完成', async () => {
      const { extractContent } = await import('../../search/web-search');
      const { saveRawSource } = await import('../../sources/source-store');
      const url = 'https://example.org/parallel';
      mockCitedSources.mockReturnValueOnce([{ title: '引用', citedBy: ['a'], fallbackContent: '摘要', url }]);
      vi.mocked(saveRawSource).mockClear();
      mockOverlayRead.mockClear();
      let releaseSummary!: () => void;
      let releaseFetch!: () => void;
      const summary = new Promise<void>(resolve => { releaseSummary = resolve; });
      const fetch = new Promise<void>(resolve => { releaseFetch = resolve; });
      const started: string[] = [];
      readingPath.generatePathSummaries.mockImplementationOnce(async () => {
        started.push('summary');
        await summary;
        return new Map([['a', '摘要']]);
      });
      vi.mocked(extractContent).mockImplementationOnce(async () => {
        started.push('fetch');
        await fetch;
        return [{ url, content: '引用全文' }];
      });
      pipelineWritingPageA();
      const pending = handlers.get('ingest')!(makeJob(), vi.fn());
      await new Promise(resolve => setImmediate(resolve));
      expect.soft(new Set(started)).toEqual(new Set(['summary', 'fetch']));
      expect.soft(mockOverlayRead).toHaveBeenCalledWith('general', 'existing-a');
      expect(mockOverlayRead).not.toHaveBeenCalledWith('general', 'a');
      expect(readingPath.computeReadingPath).not.toHaveBeenCalled();
      releaseSummary();
      await new Promise(resolve => setImmediate(resolve));
      expect(readingPath.computeReadingPath).toHaveBeenCalledTimes(1);
      expect(saveRawSource).not.toHaveBeenCalled();
      expect(mockCommitPending).not.toHaveBeenCalled();
      releaseFetch();
      await pending;
      expect(saveRawSource).toHaveBeenCalledTimes(1);
      expect(mockCommitPending).toHaveBeenCalledTimes(1);
    });

    it('M1：本批页摘要生成失败时，用 pending 内容里已有的 pathSummary 参与排序', async () => {
      readingPath.generatePathSummaries.mockResolvedValue(new Map());
      readingPath.computeReadingPath.mockResolvedValue({ order: ['a', 'existing-a'], mode: 'full', warnings: [] });
      mockRunPipeline.mockImplementationOnce((async (args: { ctx: { pending: { entries: unknown[] } } }) => {
        args.ctx.pending.entries.push({
          action: 'update', path: 'wiki/general/a.md', content: PAGE_A.replace('tags: []', 'tags: []\npathSummary: 旧摘要'),
        });
        return {
          plan: { pages: [{ slug: 'a', title: 'A', summary: 'sum a' }] },
          subjectSlug: 'general', languageDirective: 'x',
          sources: [{ sourceId: 'src1', filename: 'doc.txt' }], writerOutputs: [],
        };
      }) as never);
      await handlers.get('ingest')!(makeJob(), vi.fn());
      expect(readingPath.computeReadingPath).toHaveBeenCalledWith(expect.objectContaining({
        pages: expect.arrayContaining([expect.objectContaining({ slug: 'a', pathSummary: '旧摘要' })]),
      }));
    });

    it('为本批页生成 pathSummary 写回 frontmatter，按清单渲染 index，清单随同一 commit 提交', async () => {
      readingPath.computeReadingPath.mockResolvedValue({ order: ['a', 'existing-a'], mode: 'full', warnings: [] });
      pipelineWritingPageA();
      await handlers.get('ingest')!(makeJob(), vi.fn());

      expect(readingPath.generatePathSummaries).toHaveBeenCalledWith(
        expect.objectContaining({ id: 's1' }),
        [{ slug: 'a', title: 'A', body: expect.stringContaining('A 的正文') }],
        expect.objectContaining({ language: 'Chinese' }),
      );
      expect(readingPath.computeReadingPath).toHaveBeenCalledWith(expect.objectContaining({
        previousOrder: ['existing-a'],
        newSlugs: ['a'],
        pages: expect.arrayContaining([
          expect.objectContaining({ slug: 'a', pathSummary: '讲 A 的路线摘要' }),
          expect.objectContaining({ slug: 'existing-a' }),
        ]),
      }));

      const [ctx, supplied] = mockCommitPending.mock.calls[0] as unknown as [
        { pending: { entries: Array<{ path: string; content: string }> } },
        Array<{ path: string; content: string; auxiliaryKind?: string }>,
      ];
      const pageA = ctx.pending.entries.find((e) => e.path === 'wiki/general/a.md')!;
      expect(pageA.content).toContain('pathSummary: 讲 A 的路线摘要');
      expect(pageA.content).toContain('A 的正文');

      const index = supplied.find((e) => e.path === 'wiki/general/index.md')!.content;
      expect(index.indexOf('[[a|A]]')).toBeLessThan(index.indexOf('[[existing-a|Existing A]]'));
      const orderFile = supplied.find((e) => e.path === '.llm-wiki/reading-path/general/order.json')!;
      expect(orderFile.auxiliaryKind).toBe('reading-path');
      expect(JSON.parse(orderFile.content).order).toEqual(['a', 'existing-a']);
    });

    it('排序抛错时 ingest 照常提交：旧序保留、新页追加末尾、emit ingest:warn', async () => {
      readingPath.computeReadingPath.mockRejectedValue(new Error('order boom'));
      pipelineWritingPageA();
      const emit = vi.fn();
      await handlers.get('ingest')!(makeJob(), emit);

      expect(mockCommitPending).toHaveBeenCalledTimes(1);
      const supplied = (mockCommitPending.mock.calls[0] as unknown as unknown[])[1] as Array<{ path: string; content: string }>;
      const orderFile = supplied.find((e) => e.path === '.llm-wiki/reading-path/general/order.json')!;
      expect(JSON.parse(orderFile.content).order).toEqual(['existing-a', 'a']);
      expect(emit).toHaveBeenCalledWith('ingest:warn', expect.stringContaining('order boom'), expect.anything());
    });

    it.each(['none', 'full', 'fallback', 'throw'])('排序期间另一任务已重排，%s 保留新清单中已有页的相对顺序', async mode => {
      const update = mode === 'none';
      const previous = ['existing-a', 'existing-b', ...(update ? ['a'] : [])];
      const latest = ['existing-b', 'concurrent', ...(update ? ['a'] : []), 'existing-a'];
      pagesState.committed = true;
      pagesState.extraAfterCommit = previous.slice(1).map(slug => ({ slug, title: slug, summary: '' }));
      readingPath.readReadingPath.mockReturnValue({ order: previous, exists: true });
      readingPath.computeReadingPath.mockImplementationOnce(async () => {
        pagesState.extraAfterCommit.push({ slug: 'concurrent', title: 'Concurrent', summary: '' });
        readingPath.readReadingPath.mockReturnValue({ order: latest, exists: true });
        if (mode === 'throw') throw new Error('排序失败');
        const order = mode === 'full' ? ['existing-b', 'a', 'existing-a'] : update ? previous : [...previous, 'a'];
        return { mode, order, warnings: [] };
      });
      pipelineWritingPageA(update ? 'update' : 'create');
      await handlers.get('ingest')!(makeJob(), vi.fn());
      const supplied = (mockCommitPending.mock.calls[0] as unknown as unknown[])[1] as Array<{ path: string; content: string }>;
      const file = supplied.find(e => e.path.endsWith('/order.json'));
      const expected = update ? latest : mode === 'full'
        ? ['existing-b', 'a', 'concurrent', 'existing-a'] : [...latest, 'a'];
      if (update) expect(file).toBeUndefined();
      else expect(JSON.parse(file!.content).order).toEqual(expected);
      const index = supplied.find(e => e.path.endsWith('/index.md'))!.content;
      expect([...index.matchAll(/\[\[([^|]+)\|/g)].map(match => match[1])).toEqual(expected);
      expect(readingPath.computeReadingPath).toHaveBeenCalledTimes(1);
    });

    it('取消穿透：排序阶段抛 AgentCancelled 时不提交', async () => {
      const { AgentCancelled } = await import('../../agents/runtime/errors');
      readingPath.computeReadingPath.mockRejectedValue(new AgentCancelled());
      pipelineWritingPageA();
      await expect(handlers.get('ingest')!(makeJob(), vi.fn())).rejects.toThrow('Agent cancelled');
      expect(mockCommitPending).not.toHaveBeenCalled();
    });

    it('清单无变化时不提交清单文件', async () => {
      readingPath.readReadingPath.mockReturnValue({ order: ['a', 'existing-a'], exists: true });
      readingPath.computeReadingPath.mockResolvedValue({ order: ['a', 'existing-a'], mode: 'full', warnings: [] });
      pipelineWritingPageA();
      await handlers.get('ingest')!(makeJob(), vi.fn());
      const supplied = (mockCommitPending.mock.calls[0] as unknown as unknown[])[1] as Array<{ path: string }>;
      expect(supplied.some((e) => e.path.startsWith('.llm-wiki/reading-path/'))).toBe(false);
    });

    it('摘要生成的告警转发为 ingest:warn', async () => {
      readingPath.generatePathSummaries.mockImplementation((async (
        _s: unknown, _p: unknown, opts: { onWarning?: (m: string) => void },
      ) => {
        opts.onWarning?.('summary failed for a');
        return new Map();
      }) as never);
      readingPath.computeReadingPath.mockResolvedValue({ order: ['existing-a', 'a'], mode: 'full', warnings: ['w1'] });
      pipelineWritingPageA();
      const emit = vi.fn();
      await handlers.get('ingest')!(makeJob(), emit);
      expect(emit).toHaveBeenCalledWith('ingest:warn', 'summary failed for a');
      expect(emit).toHaveBeenCalledWith('ingest:warn', 'w1');
    });
  });

  it('取消或继续后旧轮次不能写回来源元数据与切块', async () => {
    mockWriteForAttempt.mockReturnValueOnce(false);
    mockLoadedKind = 'url';
    await expect(handlers.get('ingest')!(makeJob(), vi.fn())).rejects.toThrow('Agent cancelled');
    expect(mockUpdateSourceChunks).not.toHaveBeenCalled();
    expect(mockUpdateSourcePresentation).not.toHaveBeenCalled();
    expect(mockUpdateUrlSourceReaderText).not.toHaveBeenCalled();
  });

  it('plan 携带 difficulties 时 commit 后落难点先验并 emit ingest:difficulties（P1 T2 wiring）', async () => {
    mockCleanText = '这是一段短内容。';
    mockMaxTokens = 100_000;
    mockUpsertPriors.mockClear();
    mockRunPipeline.mockResolvedValueOnce({
      plan: {
        pages: [{
          slug: 'a', title: 'A', summary: 'sum a',
          difficulties: [{ concept: 'TBN 基', difficulty: 'high', explainForms: ['derivation'] }],
        }],
      },
      subjectSlug: 'general',
      languageDirective: 'x',
      sources: [{ sourceId: 'src1', filename: 'doc.txt' }],
      writerOutputs: [],
    } as never);
    const emit = vi.fn();
    await handlers.get('ingest')!(makeJob(), emit);

    expect(mockUpsertPriors).toHaveBeenCalledTimes(1);
    const [subjectId, rows] = mockUpsertPriors.mock.calls[0] as [string, Array<Record<string, unknown>>];
    expect(subjectId).toBe('s1');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ conceptKey: 'TBN 基', pageSlug: 'a', prior: 'high', explainForms: ['derivation'] });
    expect(emit).toHaveBeenCalledWith('ingest:difficulties', expect.stringContaining('1 concept'), { count: 1 });
  });

  it('难点先验落库失败是 best-effort：不影响已提交的 ingest 成功返回', async () => {
    mockCleanText = '这是一段短内容。';
    mockMaxTokens = 100_000;
    mockUpsertPriors.mockClear().mockImplementation(() => { throw new Error('db boom'); });
    mockRunPipeline.mockResolvedValueOnce({
      plan: { pages: [{ slug: 'a', title: 'A', summary: 'sum a', difficulties: [{ concept: 'x', difficulty: 'low', explainForms: [] }] }] },
      subjectSlug: 'general',
      languageDirective: 'x',
      sources: [{ sourceId: 'src1', filename: 'doc.txt' }],
      writerOutputs: [],
    } as never);
    const result = await handlers.get('ingest')!(makeJob(), vi.fn()) as IngestResult;
    expect(result.commitSha).toBe('sha-1');
    mockUpsertPriors.mockReset();
  });

  it('runs orchestrator pipeline and returns IngestResult', async () => {
    mockCleanText = '这是一段短内容。';
    mockMaxTokens = 100_000;
    const handler = handlers.get('ingest');
    expect(handler).toBeDefined();
    const job = {
      id: 'j1',
      type: 'ingest',
      status: 'running',
      subjectId: 's1',
      paramsJson: JSON.stringify({ sourceId: 'src-1', filename: 'src-1.md', subjectId: 's1' }),
      resultJson: null,
      createdAt: '', startedAt: null, completedAt: null,
      leaseExpiresAt: null, heartbeatAt: null, attemptCount: 0,
    };
    mockCommitPending.mockClear();
    const emit = vi.fn();
    const result = await handler!(job, emit) as IngestResult;
    expect(result.commitSha).toBe('sha-1');
    expect(mockRunPipeline).toHaveBeenCalled();
    const callArg = (mockRunPipeline.mock.calls[0] as unknown as unknown[])[0] as { steps: unknown[] };
    // 小文件走 inline：planner(sequence) + writer/enricher/verifier(fanout×3) = 4 步（reviewer 已移除）
    expect(callArg.steps).toHaveLength(4);

    // finalize（T2.1）：index/log 由确定性渲染产出（不再走 LLM），再用 commitPending 收口提交
    expect(mockCommitPending).toHaveBeenCalledTimes(1);
    const supplied = (mockCommitPending.mock.calls[0] as unknown as unknown[])[1] as Array<{ path: string; content: string }>;
    // 首次 ingest 尚无学习路线清单文件 → 与 index/log 同一次提交建立
    expect(supplied.map((e) => e.path).sort()).toEqual([
      '.llm-wiki/reading-path/general/order.json', 'wiki/general/index.md', 'wiki/general/log.md',
    ]);
    const indexEntry = supplied.find((e) => e.path === 'wiki/general/index.md')!;
    // 索引须覆盖「现有页 ∪ 本次 plan 页」的并集（不只本次新页）
    expect(indexEntry.content).toContain('[[a|A]]');
    expect(indexEntry.content).toContain('[[existing-a|Existing A]]');
    const logEntry = supplied.find((e) => e.path === 'wiki/general/log.md')!;
    expect(logEntry.content).toContain('ingested "doc.txt"');
  });

  it('核查网页返回时轮次已失效，不能保存快照或提交页面', async () => {
    const { saveRawSource } = await import('../../sources/source-store');
    const { extractContent } = await import('../../search/web-search');
    vi.mocked(saveRawSource).mockClear();
    mockCommitPending.mockClear();
    const url = 'https://example.org/late';
    mockCitedSources.mockReturnValueOnce([{ title: '引用', citedBy: ['a'], fallbackContent: '摘要', url }]);
    vi.mocked(extractContent).mockImplementationOnce(async () => {
      mockWriteForAttempt.mockReturnValueOnce(false);
      return [{ url, content: '迟到的网页内容' }];
    });
    await expect(handlers.get('ingest')!(makeJob(), vi.fn())).rejects.toThrow('Agent cancelled');
    expect(saveRawSource).not.toHaveBeenCalled();
    expect(mockCommitPending).not.toHaveBeenCalled();
  });

  it('本地原文排队后改变时停止该轮，并保留进度', async () => {
    const { SourceChangedError } = await import('../../sources/source-staleness');
    mockRunPipeline.mockClear();
    mockLoadSourceForIngest.mockRejectedValueOnce(new SourceChangedError());
    const job = makeJob();
    job.paramsJson = JSON.stringify({ ...JSON.parse(job.paramsJson), resumeContentHash: 'saved-hash' });
    await expect(handlers.get('ingest')!(job, vi.fn())).rejects.toThrow('Agent cancelled');
    expect(mockLoadSourceForIngest).toHaveBeenCalledWith(
      expect.anything(), 'general', expect.objectContaining({ expectedContentHash: 'saved-hash' }),
    );
    expect(mockUpdateSourceChunks).not.toHaveBeenCalled();
    expect(mockRunPipeline).not.toHaveBeenCalled();
    expect(mockCheckpointClear).not.toHaveBeenCalled();
  });

  it('多源任务排队后正文再次变化，Worker 停止本轮且不覆盖已保存的进度', async () => {
    mockCheckpointHasAny = true;
    mockRunPipeline.mockClear();
    mockReaderText.mockReturnValueOnce({ text: '排队后新写入的正文', truncated: false });
    const job = makeJob();
    job.paramsJson = JSON.stringify({
      subjectId: 's1', sources: [{ sourceId: 'm1', filename: 'a.html' }],
      resumeSourceVersions: { m1: 'old' }, pendingSourceCheck: true,
    });
    await expect(handlers.get('ingest')!(job, vi.fn())).rejects.toThrow('Agent cancelled');
    expect(mockUpdateSourceChunks).not.toHaveBeenCalled();
    expect(mockRunPipeline).not.toHaveBeenCalled();
    expect(mockCheckpointClear).not.toHaveBeenCalled();
  });

  it('混合断点仅提取旧版和 Tavily 搜索的引用，新增服务按原始链接和摘要保存', async () => {
    const { saveRawSource } = await import('../../sources/source-store');
    const { extractContent } = await import('../../search/web-search');
    const base = { title: '引用', citedBy: ['a'], fallbackContent: '网页摘要' };
    mockCitedSources.mockReturnValueOnce([
      { ...base, url: 'https://example.org/old' },
      { ...base, provider: 'deepseek', url: 'https://example.org/ds' },
      { ...base, provider: 'tavily', url: 'https://example.org/tv' },
    ]);
    vi.mocked(extractContent).mockResolvedValueOnce([{ url: 'https://example.org/old', content: '旧引用正文' }]);
    await handlers.get('ingest')!(makeJob(), vi.fn());
    expect(extractContent).toHaveBeenCalledWith(['https://example.org/old', 'https://example.org/tv']);
    expect(mockSnapshots).toHaveBeenCalledWith('j1', expect.arrayContaining([expect.objectContaining({ id: 'web-src-1' })]));
    for (const path of ['old', 'ds', 'tv']) {
      expect(saveRawSource).toHaveBeenCalledWith(expect.anything(), expect.any(String), expect.any(String),
        expect.objectContaining({ snapshotUrl: 'https://example.org/' + path }));
    }
    const snapshots = vi.mocked(saveRawSource).mock.calls.map(([, , body]) => body);
    expect(snapshots).toContain('# 引用\n\nSource: https://example.org/ds\n\n网页摘要');
    expect(snapshots).toContain('# 引用\n\nSource: https://example.org/old\n\n旧引用正文');
    expect(snapshots).toContain('# 引用\n\nSource: https://example.org/tv\n\n网页摘要');
  });

  it.each([true, false])('以完整主题清单判断空库 %s，不把开关传入提示', async empty => {
    mockCleanText = '一段正文。';
    mockRunPipeline.mockClear();
    pagesState.empty = empty;
    try {
      await handlers.get('ingest')!(makeJob(), vi.fn());
      const opts = (mockRunPipeline.mock.calls as unknown as Array<[unknown]>)[0][0];
      expect(opts).toMatchObject({ ctx: { emptySubjectAtIngest: empty } });
      expect(opts).not.toHaveProperty('initialInput.emptySubjectAtIngest');
    } finally {
      pagesState.empty = false;
    }
  });

  it.each(['ingest-enricher', 'ingest-verifier', 'ingest-verifier-apply', 'ingest-verifier-triage'])(
    '自定义 %s 需要读取其他页草稿时，仍按整批执行',
    async id => {
      mockBatchSkill = id;
      try {
        mockRunPipeline.mockClear();
        await handlers.get('ingest')!(makeJob(), vi.fn());
        const opts = (mockRunPipeline.mock.calls as unknown as [[{ steps: { afterEachPage?: boolean }[] }]])[0][0];
        expect(opts.steps.slice(-2).map(step => step.afterEachPage)).toEqual([false, false]);
      } finally {
        mockBatchSkill = '';
      }
    },
  );

  it('小文件走 inline：无 map 步，chunkRefs.content 已填全文，existingPages 实读', async () => {
    mockCleanText = '这是一段短内容。';
    mockMaxTokens = 100_000;
    mockRunPipeline.mockClear();
    const handler = handlers.get('ingest')!;
    await handler(makeJob(), vi.fn());

    const opts = (mockRunPipeline.mock.calls as unknown as Array<[unknown]>)[0][0] as {
      steps: Array<{ kind: string; skillId: string }>;
      initialInput: { chunkRefs: Array<{ content: string }>; existingPages: unknown[]; outline: string };
      ctx: { chunkStore: Map<string, unknown> };
    };
    // 小文件：planner(sequence) + writer/enricher(fanout×2) + verifier(verify) = 4 步
    expect(opts.steps.map((s) => s.kind)).toEqual(['sequence', 'fanout', 'fanout', 'verify']);
    expect(opts.initialInput.chunkRefs[0].content).toContain('短内容');
    expect(opts.initialInput.existingPages).toEqual([
      { slug: 'existing-a', title: 'Existing A', summary: 'sum A' },
    ]);
    expect(opts.ctx.chunkStore.size).toBeGreaterThan(0);
  });

  it('大文件插入 map 步且 chunkRefs.content 为空（待摘要回填）', async () => {
    // 50k word（约 60k+ token，远超 25k 阈值走大路径）；预算放宽到 1M 让预检通过，
    // 远高于大路径估算（~2.3× totalTokens），避免 chunker / 估算常数微调时用例无声变语义
    mockCleanText = `${'word '.repeat(50_000)}`;
    mockMaxTokens = 1_000_000;
    mockRunPipeline.mockClear();
    const handler = handlers.get('ingest')!;
    await handler(makeJob(), vi.fn());

    const opts = (mockRunPipeline.mock.calls as unknown as Array<[unknown]>)[0][0] as {
      steps: Array<{ kind: string; skillId: string }>;
      initialInput: { chunkRefs: Array<{ content: string }> };
    };
    expect(opts.steps[0]).toMatchObject({ kind: 'map', skillId: 'ingest-chunk-summarizer' });
    // 大文件：map + planner(sequence) + writer/enricher(fanout×2) + verifier(verify) = 5 步
    expect(opts.steps.map((s) => s.kind)).toEqual(['map', 'sequence', 'fanout', 'fanout', 'verify']);
    expect(opts.initialInput.chunkRefs[0].content).toBe('');
  });

  it('流水线不再含 reviewer 步：末步为 verifier fanout（commit 已移出 agent runtime）', async () => {
    mockCleanText = '短内容。';
    mockMaxTokens = 100_000;
    mockRunPipeline.mockClear();
    const handler = handlers.get('ingest')!;
    await handler(makeJob(), vi.fn());
    const opts = (mockRunPipeline.mock.calls as unknown as Array<[unknown]>)[0][0] as { steps: Array<Record<string, unknown>> };
    expect(opts.steps.some((s) => s.skillId === 'ingest-reviewer')).toBe(false);
    // ⑨：verifier 步已切换为 verify kind（双段式核查，无 skillId）
    expect(opts.steps[opts.steps.length - 1]).toMatchObject({ kind: 'verify' });
    expect(opts.steps[opts.steps.length - 1]).not.toMatchObject({ skillId: 'ingest-verifier' });
  });

  it('预检超预算：流水线启动前失败且不调 runPipeline', async () => {
    // 40k word：大路径估算（~2.3× totalTokens）远超 100k 预算，预检 fail-fast
    mockCleanText = `${'word '.repeat(40_000)}`;
    mockMaxTokens = 100_000;
    mockRunPipeline.mockClear();
    const handler = handlers.get('ingest')!;
    await expect(handler(makeJob(), vi.fn())).rejects.toThrow(/agentMaxTokensPerJob/);
    expect(mockRunPipeline).not.toHaveBeenCalled();
  });

  it('skill 版本守卫：v1 skill 拒绝启动且不调 runPipeline', async () => {
    mockSkillVersion = 1;
    mockCleanText = '短内容。';
    mockMaxTokens = 100_000;
    mockRunPipeline.mockClear();
    const handler = handlers.get('ingest')!;
    await expect(handler(makeJob(), vi.fn())).rejects.toThrow(/requires v4/);
    expect(mockRunPipeline).not.toHaveBeenCalled();
    mockSkillVersion = 9; // 恢复
  });

  it.each(['熟悉基础，复习易混点', undefined])('规划和写作只取当前主题的讲解起点 %s', async start => {
    mockSubjectState.description = '手填内容简介';
    mockStart.mockReturnValue(start);
    mockSkillVersion = 9;
    mockCleanText = '短内容。';
    mockMaxTokens = 100_000;
    mockRunPipeline.mockClear();
    await handlers.get('ingest')!(makeJob(), vi.fn());
    const [opts] = mockRunPipeline.mock.calls[0] as unknown as [{
      initialInput: { readerContext?: string };
      steps: { kind: string; carryThrough?: string[] }[];
    }];
    const planner = opts.steps.find(step => step.kind === 'sequence');
    expect(opts.initialInput.readerContext).toBe(start);
    expect(mockStart).toHaveBeenCalledWith('local', 's1');
    expect(planner?.carryThrough).toContain('readerContext');
  });

  it('主题自动简介不作为读者自述传给采集流水线', async () => {
    mockSubjectState.description = '主题自动简介';
    mockSubjectState.descriptionGenerated = true;
    mockRunPipeline.mockClear();
    await handlers.get('ingest')!(makeJob(), vi.fn());
    const [opts] = mockRunPipeline.mock.calls[0] as unknown as [{ initialInput: object }];
    expect(opts.initialInput).not.toHaveProperty('readerContext');
  });

  it('initialInput 包含非空 languageDirective', async () => {
    mockSkillVersion = 9;
    mockCleanText = '短内容。';
    mockMaxTokens = 100_000;
    mockRunPipeline.mockClear();
    const handler = handlers.get('ingest')!;
    await handler(makeJob(), vi.fn());
    const opts = (mockRunPipeline.mock.calls as unknown as Array<[unknown]>)[0][0] as {
      initialInput: { languageDirective?: string };
    };
    expect(typeof opts.initialInput.languageDirective).toBe('string');
    expect(opts.initialInput.languageDirective!.length).toBeGreaterThan(0);
  });

  it.each([
    ['prompt', 'off', false, true],
    ['prompt', 'off', true, true],
    ['raw', 'off', false, false],
    ['raw', 'off', true, false],
    ['prompt', 'light', false, true],
    ['prompt', 'deep', true, false],
    ['raw', 'standard', false, true],
    ['raw', 'standard', true, false],
    ['raw', 'standard', null, true],
  ] as const)('采集无图说明：%s / %s，视觉核查配置为 %s', async (kind, level, configured, warn) => {
    mockLoadedKind = kind;
    mockSubjectState.augmentationLevel = level;
    const job = makeJob();
    if (kind === 'prompt') {
      job.paramsJson = JSON.stringify({ ...JSON.parse(job.paramsJson), sourceId: 'prompt-src' });
    }
    mockImageCheck.mockImplementationOnce(() => {
      if (configured === null) throw new LLMConfigError('配置暂缺');
      return configured;
    });
    mockRunPipeline.mockClear();
    await handlers.get('ingest')!(job, vi.fn());
    const [opts] = mockRunPipeline.mock.calls[0] as unknown as [{
      initialInput: { expositionDirective: string; sourceDirective?: string };
      steps: { resolveFigureSlots?: boolean }[];
    }];
    const { expositionDirective, sourceDirective } = opts.initialInput;
    expect(opts.steps.some(step => step.resolveFigureSlots)).toBe(level !== 'off');
    expect(mockImageCheck).toHaveBeenCalledTimes(level === 'off' ? 0 : 1);
    expect(expositionDirective.includes('FAITHFUL MODE')).toBe(level === 'off' && kind === 'raw');
    expect(expositionDirective.includes('SOURCE IS A BRIEF')).toBe(kind === 'prompt');
    if (kind === 'prompt') expect(sourceDirective).toContain('SOURCE IS A BRIEF');
    expect(expositionDirective.includes('Raster images are unavailable')).toBe(warn);
  });

  it('prompt Source：planner 收到 sourceDirective、writer 的 expositionDirective 换成简报展开指令；raw 源两者都没有', async () => {
    mockSkillVersion = 9;
    mockCleanText = '这是用户确认的简报。';
    mockMaxTokens = 100_000;
    const handler = handlers.get('ingest')!;

    mockRunPipeline.mockClear();
    await handler(makeJob(), vi.fn());
    const rawOpts = (mockRunPipeline.mock.calls as unknown as Array<[unknown]>)[0][0] as {
      initialInput: { sourceDirective?: string; expositionDirective: string };
    };
    expect(rawOpts.initialInput.sourceDirective).toBeUndefined();
    expect(rawOpts.initialInput.expositionDirective).not.toContain('BRIEF');

    mockLoadedKind = 'prompt';
    mockRunPipeline.mockClear();
    const emit = vi.fn();
    const promptJob = makeJob();
    promptJob.paramsJson = JSON.stringify({ ...JSON.parse(promptJob.paramsJson), sourceId: 'prompt-src' });
    await handler(promptJob, emit);
    const promptOpts = (mockRunPipeline.mock.calls as unknown as Array<[unknown]>)[0][0] as {
      initialInput: { sourceDirective?: string; expositionDirective: string };
    };
    expect(promptOpts.initialInput.sourceDirective).toContain('BRIEF');
    expect(promptOpts.initialInput.expositionDirective).toContain('BRIEF');
    expect(emit).toHaveBeenCalledWith('ingest:start', expect.any(String), expect.objectContaining({ sourceKind: 'prompt' }));
    // prompt 源没有 URL 展示元数据/阅读正文可写
    expect(mockUpdateSourcePresentation).not.toHaveBeenCalled();
    expect(mockUpdateUrlSourceReaderText).not.toHaveBeenCalled();
  });

  it.each([false, true])('多源 job：复用=%s，从 reader text 取正文、按 sourceRefs 归属', async (resume) => {
    mockCheckpointHasAny = resume;
    mockSkillVersion = 9;
    mockMaxTokens = 100_000;
    mockReaderText.mockImplementation((sourceId) => ({ text: `正文 ${sourceId}`, truncated: false }));
    mockRunPipeline.mockClear();
    mockCommitPending.mockClear();
    mockUpdateSourceChunks.mockClear();
    mockRunPipeline.mockResolvedValueOnce({
      plan: {
        pages: [
          { slug: 'a', title: 'A', summary: 'sum a', sourceRefs: [{ sourceId: 'm1', chunkIds: ['c0'] }] },
          { slug: 'b', title: 'B', summary: 'sum b', sourceRefs: [{ sourceId: 'm1', chunkIds: ['c0'] }, { sourceId: 'm2', chunkIds: ['c0'] }] },
        ],
      },
      subjectSlug: 'general',
      languageDirective: 'x',
      sources: [{ sourceId: 'm1', filename: 'a.html' }, { sourceId: 'm2', filename: 'b.html' }],
      writerOutputs: [],
    } as never);
    mockCommitPending.mockResolvedValueOnce({
      pagesCreated: ['a', 'b', 'index', 'log'],
      pagesUpdated: [],
      linksAdded: 0,
      commitSha: 'sha-multi',
    });

    const job = makeJob();
    job.paramsJson = JSON.stringify({
      subjectId: 's1',
      sources: [{ sourceId: 'm1', filename: 'a.html' }, { sourceId: 'm2', filename: 'b.html' }],
      ...(resume ? { resumeSourceVersions: {
        m1: chunkVersion([{ id: 'c0', text: '正文 m1' }]),
        m2: chunkVersion([{ id: 'c0', text: '正文 m2' }]),
      } } : { fetchedTextHashes: { m1: fetchedTextHash('正文 m1'), m2: fetchedTextHash('正文 m2') } }),
      researchProvenance: { runId: 'run-1', approvalId: 'approval-1', candidateIds: ['c1', 'c2'] },
    });
    const emit = vi.fn();
    const result = await handlers.get('ingest')!(job, emit) as {
      pagesBySource?: Record<string, string[]>;
      commitSha: string;
    };

    expect(mockLoadSourceForIngest).not.toHaveBeenCalled();
    expect(emit).toHaveBeenCalledWith(
      'ingest:chunking', expect.any(String), expect.objectContaining({ reuseSources: resume, attempt: job.attemptCount }),
    );
    expect(emit).toHaveBeenCalledWith('ingest:start', expect.any(String), expect.objectContaining({ sourceKind: 'multi', sourceCount: 2, attempt: job.attemptCount }));
    const opts = (mockRunPipeline.mock.calls as unknown as Array<[unknown]>)[0][0] as {
      initialInput: { sources: unknown[]; chunkRefs: Array<{ key: string; content: string }> };
    };
    expect(opts.initialInput.sources).toEqual([
      { sourceId: 'm1', filename: 'a.html' },
      { sourceId: 'm2', filename: 'b.html' },
    ]);
    const prefixes = new Set(opts.initialInput.chunkRefs.map((ref) => ref.key.split(':')[0]));
    expect(prefixes).toEqual(new Set(['m1', 'm2']));
    expect(opts.initialInput.chunkRefs.some((ref) => ref.content.includes('正文 m1'))).toBe(true);
    expect(mockUpdateSourceChunks.mock.calls.map((call) => call[0])).toEqual(['m1', 'm2']);

    // commitPending 第三参携带按 sourceRefs 归属的 page_sources 链接（不再按单 sourceId 全量挂）
    const commitArgs = mockCommitPending.mock.calls[0] as unknown as [unknown, unknown, { links: Array<{ sourceId: string; pageSlugs: string[] }> } | undefined];
    expect(commitArgs[2]?.links).toEqual(expect.arrayContaining([
      { sourceId: 'm1', pageSlugs: ['a', 'b'] },
      { sourceId: 'm2', pageSlugs: ['b'] },
    ]));
    expect(result.pagesBySource).toEqual({ m1: ['a', 'b'], m2: ['b'] });
    expect(result.commitSha).toBe('sha-multi');
  });

  it('多源 job：任一 source 缺 reader text → 启动前失败并指明 sourceId，不调流水线', async () => {
    mockSkillVersion = 9;
    mockMaxTokens = 100_000;
    mockReaderText.mockImplementation((sourceId) => sourceId === 'm1'
      ? { text: '正文 m1', truncated: false }
      : { truncated: false });
    mockRunPipeline.mockClear();
    const job = makeJob();
    job.paramsJson = JSON.stringify({
      subjectId: 's1',
      sources: [{ sourceId: 'm1', filename: 'a.html' }, { sourceId: 'm2', filename: 'b.html' }],
    });
    await expect(handlers.get('ingest')!(job, vi.fn())).rejects.toThrow(/m2/);
    expect(mockRunPipeline).not.toHaveBeenCalled();
  });

  it('URL 自动重抓发现已写的页面消失，保留断点并在再次调用模型之前停止', async () => {
    mockLoadedKind = 'url';
    mockCheckpointHasAny = true;
    mockRunPipeline.mockClear();
    mockPageStates.mockReturnValueOnce({ states: [{ slug: 'one', data: '{"attempt":1,"base":"old"}' }], legacy: [] });
    const job = {
      ...makeJob(), attemptCount: 2,
      paramsJson: JSON.stringify({ sourceId: 'url-src', filename: 'web-example.html', subjectId: 's1' }),
    };
    await expect(handlers.get('ingest')!(job, vi.fn())).rejects.toMatchObject({ code: 'ingest-page-changed' });
    expect(mockReleaseVault).toHaveBeenCalledTimes(1);
    expect(mockRunPipeline).not.toHaveBeenCalled();
    expect(mockCheckpointClear).not.toHaveBeenCalled();
  });

  it('URL Source 每次重新抓取后清除旧 checkpoint，避免混用不同网页版本', async () => {
    mockLoadedKind = 'url';
    mockCheckpointHasAny = true;
    mockCleanText = '远程网页正文。';
    mockMaxTokens = 100_000;
    const handler = handlers.get('ingest')!;
    const job = {
      ...makeJob(),
      paramsJson: JSON.stringify({
        sourceId: 'url-src', filename: 'web-example.html', subjectId: 's1',
        resumeSourceVersions: { 'url-src': chunkVersion([{ id: 'c0', text: mockCleanText }]) },
      }),
    };
    const emit = vi.fn();

    await handler(job, emit);

    expect(emit).toHaveBeenCalledWith(
      'ingest:chunking',
      expect.any(String),
      expect.objectContaining({
        sourceVersions: { 'url-src': expect.stringMatching(/^[a-f0-9]{64}$/) },
      }),
    );
    expect(emit).toHaveBeenCalledWith('ingest:start', expect.any(String), expect.objectContaining({ attempt: job.attemptCount }));
    expect(mockUpdateSourcePresentation).toHaveBeenCalledWith('url-src', {
      title: 'Remote title',
      description: 'Remote description',
    });
    expect(mockUpdateUrlSourceReaderText).toHaveBeenCalledWith('url-src', '远程网页正文。');
    expect(mockCheckpointClear).toHaveBeenCalled();
    expect(emit).toHaveBeenCalledWith(
      'ingest:url-refreshed',
      expect.stringContaining('checkpoint'),
    );
    expect(emit).not.toHaveBeenCalledWith(
      'ingest:resuming',
      expect.anything(),
      expect.anything(),
    );
  });

  it('URL grant 按 job/source 绑定解密，提交成功后删除', async () => {
    mockLoadedKind = 'url';
    mockReadSourceAuthGrant.mockReturnValue({
      id: '11111111-1111-4111-8111-111111111111',
      authOrigin: 'https://example.com',
      cookie: 'session=secret',
      authorization: 'Bearer secret',
      expiresAt: '2026-07-20T02:00:00.000Z',
    });
    const handler = handlers.get('ingest')!;
    const job = {
      ...makeJob(),
      paramsJson: JSON.stringify({
        sourceId: 'url-src',
        filename: 'web-example.html',
        subjectId: 's1',
        sourceAuthGrantId: '11111111-1111-4111-8111-111111111111',
      }),
    };

    await handler(job, vi.fn());

    expect(mockReadSourceAuthGrant).toHaveBeenCalledWith(
      '11111111-1111-4111-8111-111111111111',
      { jobId: 'j1', sourceId: 'url-src' },
    );
    expect(mockLoadSourceForIngest).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'url-src' }),
      'general',
      {
        credentials: {
          origin: 'https://example.com',
          cookie: 'session=secret',
          authorization: 'Bearer secret',
        },
      },
    );
    expect(mockDeleteSourceAuthGrant).toHaveBeenCalledWith(
      '11111111-1111-4111-8111-111111111111',
    );
  });

  it('Wiki 已提交后 grant 清理失败不覆盖成功结果，交给 TTL 并发 warning', async () => {
    mockLoadedKind = 'url';
    mockReadSourceAuthGrant.mockReturnValue({
      id: '11111111-1111-4111-8111-111111111111',
      authOrigin: 'https://example.com',
      cookie: 'session=secret',
      expiresAt: '2026-07-20T02:00:00.000Z',
    });
    mockDeleteSourceAuthGrant.mockImplementationOnce(() => {
      throw new Error('/private/path must not leak');
    });
    const handler = handlers.get('ingest')!;
    const job = {
      ...makeJob(),
      paramsJson: JSON.stringify({
        sourceId: 'url-src',
        filename: 'web-example.html',
        subjectId: 's1',
        sourceAuthGrantId: '11111111-1111-4111-8111-111111111111',
      }),
    };
    const emit = vi.fn();

    await expect(handler(job, emit)).resolves.toMatchObject({ commitSha: 'sha-1' });
    expect(emit).toHaveBeenCalledWith(
      'ingest:warn',
      'Authentication grant cleanup failed; it will expire automatically',
    );
    expect(JSON.stringify(emit.mock.calls)).not.toContain('/private/path');
  });

  it('401/403 发结构化 auth-required 事件，且失败时保留 grant', async () => {
    mockReadSourceAuthGrant.mockReturnValue({
      id: '11111111-1111-4111-8111-111111111111',
      authOrigin: 'https://example.com',
      cookie: 'expired-session',
      expiresAt: '2026-07-20T02:00:00.000Z',
    });
    mockLoadSourceForIngest.mockRejectedValue(
      new UrlAuthenticationRequiredError(401, 'https://accounts.example.com'),
    );
    const handler = handlers.get('ingest')!;
    const job = {
      ...makeJob(),
      paramsJson: JSON.stringify({
        sourceId: 'url-src',
        filename: 'web-example.html',
        subjectId: 's1',
        sourceAuthGrantId: '11111111-1111-4111-8111-111111111111',
      }),
    };
    const emit = vi.fn();

    await expect(handler(job, emit)).rejects.toMatchObject({ code: 'url-auth-required' });
    expect(emit).toHaveBeenCalledWith(
      'ingest:auth-required',
      'Authentication required (HTTP 401)',
      {
        code: 'url-auth-required',
        status: 401,
        authOrigin: 'https://accounts.example.com',
        sourceId: 'url-src',
      },
    );
    expect(mockDeleteSourceAuthGrant).not.toHaveBeenCalled();
  });

  it('URL 抓取成功但下游失败时保留 grant，供同一 job 重试', async () => {
    mockLoadedKind = 'url';
    mockReadSourceAuthGrant.mockReturnValue({
      id: '11111111-1111-4111-8111-111111111111',
      authOrigin: 'https://example.com',
      cookie: 'session=secret',
      expiresAt: '2026-07-20T02:00:00.000Z',
    });
    mockRunPipeline.mockRejectedValueOnce(new Error('downstream failure'));
    const handler = handlers.get('ingest')!;
    const job = {
      ...makeJob(),
      paramsJson: JSON.stringify({
        sourceId: 'url-src',
        filename: 'web-example.html',
        subjectId: 's1',
        sourceAuthGrantId: '11111111-1111-4111-8111-111111111111',
      }),
    };

    await expect(handler(job, vi.fn())).rejects.toThrow('downstream failure');
    expect(mockDeleteSourceAuthGrant).not.toHaveBeenCalled();
  });
  // 取原文失败不落库：抓不到的 URL 不该在 sources 里留行（否则 Health 冒出孤立来源）。
  it('URL 取原文失败 → 回滚 source，并把标记带进抛出的错误', async () => {
    mockLoadSourceForIngest.mockRejectedValue(
      new Error('URL hostname did not resolve: nope.example.com'),
    );
    const handler = handlers.get('ingest')!;
    const job = {
      ...makeJob(),
      paramsJson: JSON.stringify({ sourceId: 'url-src', filename: 'web-example.html', subjectId: 's1' }),
    };
    const emit = vi.fn();

    await expect(handler(job, emit)).rejects.toMatchObject({
      message: expect.stringContaining('did not resolve'),
      sourceRolledBack: true,
    });
    expect(mockRollback).toHaveBeenCalledWith({
      subject: expect.objectContaining({ id: 's1', slug: 'general' }),
      source: expect.objectContaining({ id: 'url-src' }),
      jobId: 'j1',
      attempt: job.attemptCount,
    });
    expect(emit).toHaveBeenCalledWith(
      'ingest:source-rolled-back',
      expect.stringContaining('web-example.html'),
      { sourceId: 'url-src' },
    );
  });

  it('回滚被拒（已被页面引用 / 非 URL 型）时不标记，也不发事件', async () => {
    mockRollback.mockResolvedValue(false);
    mockLoadSourceForIngest.mockRejectedValue(
      new Error('URL hostname did not resolve: nope.example.com'),
    );
    const handler = handlers.get('ingest')!;
    const job = {
      ...makeJob(),
      paramsJson: JSON.stringify({ sourceId: 'url-src', filename: 'web-example.html', subjectId: 's1' }),
    };
    const emit = vi.fn();

    await expect(handler(job, emit)).rejects.not.toMatchObject({ sourceRolledBack: true });
    expect(emit).not.toHaveBeenCalledWith(
      'ingest:source-rolled-back',
      expect.anything(),
      expect.anything(),
    );
  });

  it('401/403 鉴权挑战不回滚：source 行要留着等用户补 cookie 重试', async () => {
    mockLoadSourceForIngest.mockRejectedValue(
      new UrlAuthenticationRequiredError(401, 'https://accounts.example.com'),
    );
    const handler = handlers.get('ingest')!;
    const job = {
      ...makeJob(),
      paramsJson: JSON.stringify({ sourceId: 'url-src', filename: 'web-example.html', subjectId: 's1' }),
    };

    await expect(handler(job, vi.fn())).rejects.toMatchObject({ code: 'url-auth-required' });
    expect(mockRollback).not.toHaveBeenCalled();
  });

  // Research child 的 sourceId 是 delivery lineage 的锚，回滚会与 provenance 状态机对不上。
  it('Research child 取原文失败不回滚，交给 provenance 状态机', async () => {
    mockLoadSourceForIngest.mockRejectedValue(
      new Error('URL hostname did not resolve: nope.example.com'),
    );
    const handler = handlers.get('ingest')!;
    const job = {
      ...makeJob(),
      paramsJson: JSON.stringify({
        sourceId: 'url-src',
        filename: 'web-example.html',
        subjectId: 's1',
        researchProvenance: { runId: 'r1', approvalId: 'a1', candidateId: 'c1' },
      }),
    };

    await expect(handler(job, vi.fn())).rejects.toThrow('did not resolve');
    expect(mockRollback).not.toHaveBeenCalled();
  });

  it('取原文成功、下游 LLM 阶段失败不回滚：原文已到手，重试不必重抓', async () => {
    mockLoadedKind = 'url';
    mockRunPipeline.mockRejectedValueOnce(new Error('downstream failure'));
    const handler = handlers.get('ingest')!;
    const job = {
      ...makeJob(),
      paramsJson: JSON.stringify({ sourceId: 'url-src', filename: 'web-example.html', subjectId: 's1' }),
    };

    await expect(handler(job, vi.fn())).rejects.toThrow('downstream failure');
    expect(mockRollback).not.toHaveBeenCalled();
  });
  // worker 对 `Fetch failed: HTTP 5xx` 一类判 retryable 并 requeue 同一 job；此刻若把 source 删了，
  // 下一次尝试会直接死在 handler 顶部的「Source not found」，还会覆盖掉回滚标记 → 手动重试只剩 409。
  it('还有自动重试额度的瞬时抓取错误不回滚', async () => {
    mockLoadSourceForIngest.mockRejectedValue(new Error('Fetch failed: HTTP 503'));
    const handler = handlers.get('ingest')!;
    const job = {
      ...makeJob(),
      attemptCount: 1,
      paramsJson: JSON.stringify({ sourceId: 'url-src', filename: 'web-example.html', subjectId: 's1' }),
    };

    await expect(handler(job, vi.fn())).rejects.toThrow('Fetch failed: HTTP 503');
    expect(mockRollback).not.toHaveBeenCalled();
  });

  it('同一瞬时错误在最后一次尝试上回滚（此时 worker 会落终态）', async () => {
    mockLoadSourceForIngest.mockRejectedValue(new Error('Fetch failed: HTTP 503'));
    const handler = handlers.get('ingest')!;
    const job = {
      ...makeJob(),
      attemptCount: 3, // > MAX_RETRIES(2) → decideJobFailureAction 判 fail
      paramsJson: JSON.stringify({ sourceId: 'url-src', filename: 'web-example.html', subjectId: 's1' }),
    };

    await expect(handler(job, vi.fn())).rejects.toMatchObject({ sourceRolledBack: true });
    expect(mockRollback).toHaveBeenCalled();
  });
});
