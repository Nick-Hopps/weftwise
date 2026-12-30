import type {
  CrossSubjectReadInput,
  CrossSubjectReadResult,
  CrossSubjectSearchInput,
  CrossSubjectSearchResult,
  HistoryDiffInput,
  HistoryDiffResult,
  HistoryListInput,
  HistoryListResult,
  InspectSection,
  LinkEnsureInput,
  LinkEnsureResult,
  MetadataPatchInput,
  MetadataPatchResult,
  PageListInput,
  PageListResult,
  SourceReadInput,
  SourceReadResult,
  SourceSearchInput,
  SourceSearchResult,
  Subject,
  SubjectToolListResult,
  WikiInspection,
  PendingActionView,
  PreviewChangeInput,
  WorkflowStatusResult,
} from '@/lib/contracts';
import type { AgentContext } from '../types';
import { parseFrontmatter } from '@/server/wiki/frontmatter';
import { readCommittedPage, withCommittedPages } from '@/server/wiki/committed-pages';
import { isCanonicalPageSlug } from '@/server/wiki/page-identity';
import { createSubjectEvidenceReader } from './evidence-reader';
import type { ImageGenerateInput } from './builtin/image-generate';
import type { FigureToolInput } from '@/lib/contracts';
import type { FigureToolOutput } from './builtin/image-generate';
import {
  createCheckedFigureDeps,
  createFigureAttemptBudget,
  generateCheckedFigure,
} from './builtin/checked-figure';

/**
 * 工具执行上下文（DI 接缝）：工具只声明 schema + 记录访问，数据源由 ctx 注入。
 * ingest 提供 overlay-backed 实现；query 提供已提交+混合检索实现（见 query-tools.ts）。
 */
export interface ToolContext {
  subject: Subject;
  conversationId?: string;
  previewChange?(input: PreviewChangeInput): Promise<PendingActionView>;
  /** Query 专用：为 active Subject 的历史 operation 创建回滚审批。 */
  previewHistoryRevert?(operationId: string): Promise<PendingActionView>;
  /** Query 专用：为 re-enrich 工作流创建审批，不直接入队。 */
  previewWorkflowReenrich?(slug: string): Promise<PendingActionView>;
  /** Query 专用：为自由主题 Research 创建审批，不直接入队。 */
  previewWorkflowResearch?(topic: string): Promise<PendingActionView>;
  /** Query 专用：为 active Subject job 创建取消审批。 */
  previewWorkflowCancel?(jobId: string): Promise<PendingActionView>;
  /** Query 专用：为请求中可信 canonical 选区创建单图插入审批。 */
  previewImageInsert?(input: ImageGenerateInput): Promise<PendingActionView>;
  onPendingAction?(action: PendingActionView): void;
  readPage(slug: string): Promise<{ title: string; markdown: string } | null>;
  search(query: string, limit: number): Promise<Array<{ slug: string; title: string; summary: string }>>;
  inspectPage?(slug: string, include?: InspectSection[]): Promise<WikiInspection>;
  searchSources?(input: SourceSearchInput): Promise<SourceSearchResult>;
  readSource?(input: SourceReadInput): Promise<SourceReadResult>;
  listPages(
    input?: PageListInput,
    options?: { allowedPageSlugs?: ReadonlySet<string> },
  ): Promise<PageListResult>;
  /** Query 专用：列出可见 Subject 摘要，不改变 active Subject。 */
  listSubjects?(): Promise<SubjectToolListResult>;
  /** Query 专用：在显式指定的其他 Subject 中检索。 */
  searchCrossSubject?(input: CrossSubjectSearchInput): Promise<CrossSubjectSearchResult>;
  /** Query 专用：读取显式指定的其他 Subject 页面正文。 */
  readCrossSubjectPage?(input: CrossSubjectReadInput): Promise<CrossSubjectReadResult>;
  /** Query 专用：读取 active Subject 的 operation 时间线。 */
  listHistory?(input: HistoryListInput): Promise<HistoryListResult>;
  /** Query 专用：读取 active Subject 的单次 operation diff。 */
  readHistoryDiff?(input: HistoryDiffInput): Promise<HistoryDiffResult>;
  /** Query 专用：读取 active Subject job 的脱敏状态。 */
  readWorkflowStatus?(jobId: string): Promise<WorkflowStatusResult>;
  /** Query 累积访问页用于引用核查。采集规划器仅记录同主题成功读取的页面标识。 */
  onAccess?(page: { subjectSlug?: string; slug: string; title: string; body?: string }): void;
  /** 只记录来源标识，禁止把来源正文写入访问收集器。 */
  onSourceAccess?(access: { sourceId: string; chunkId?: string }): void;
  /** 可选 job 事件（ingest 经 agentCtx.emit）；query 不传（工具活动由流式响应携带）。 */
  emit?(type: string, message: string, data?: Record<string, unknown>): void;
  /** query 侧同步删除一页（Saga）；ingest 不传 → 工具在 ingest 中调用会优雅报错。 */
  deletePage?(slug: string): Promise<{ deletedSlug: string; brokenBacklinks: number }>;
  /** query 侧同步新建一页（Saga）；ingest 不传。 */
  createPage?(input: { title: string; body: string; summary?: string; tags?: string[] }):
    Promise<{ createdSlug: string }>;
  /** curate 侧合并两页（Saga）；仅 worker curate runner 注入。 */
  mergePages?(targetSlug: string, sourceSlug: string):
    Promise<{ mergedSlug: string; deletedSlug: string; referencesRepointed: number }>;
  /** curate 侧拆分一页（Saga）；仅 worker curate runner 注入。 */
  splitPage?(slug: string, hint?: string):
    Promise<{ primarySlug: string; pageSlugs: string[]; referencesRepointed: number }>;
  /** 更新一页（可选改标题+正文，Saga）；fix runner 与 query runner 均注入。 */
  updatePage?(input: { slug: string; title?: string; body: string; summary?: string; tags?: string[] }):
    Promise<{ updatedSlug: string; referencesUpdated: number }>;
  /** 局部更新一页正文（edits 精确唯一替换，Saga）；fix runner 与 query runner 均注入。 */
  patchPage?(input: { slug: string; edits: Array<{ oldString: string; newString: string }> }):
    Promise<{ updatedSlug: string; appliedEdits: number }>;
  /** Fix/Curate 侧元数据窄写；只改 title/summary/tags/aliases，不接收正文。 */
  metadataPatch?(input: MetadataPatchInput): Promise<MetadataPatchResult>;
  /** Fix/Curate 侧单链接窄写；target 仅验证，唯一写对象是 source page。 */
  linkEnsure?(input: LinkEnsureInput): Promise<LinkEnsureResult>;
  /** query 侧只读联网检索（当前搜索服务）；工具集只在 web search 已配置时才含 web.search，未配置时不会被调用。 */
  webSearch?(query: string): Promise<Array<{ title: string; url: string; snippet: string }>>;
  /**
   * ingest / re-enrich 的 enricher 专用生图能力：生成 → 核查 → 重画，通过的图暂存到当前 changeset。
   * 失败返回 `{ type: 'failed' }` 而不抛错。
   */
  generateImage?(input: FigureToolInput): Promise<FigureToolOutput>;
}

/** enricher 生图工具每页的调用上限，以及页面位图总数上限（spec 2026-12-01-figure-slots「安全上限」）。 */
export const ENRICHER_IMAGE_CALLS_PER_PAGE = 10;
export const PAGE_IMAGE_LIMIT = 10;

/** 从 AgentContext 构造流水线 ToolContext：读/搜走 overlay，生图仅在传入可信当前页时注入。 */
export function agentToolContext(
  agentCtx: AgentContext,
  currentPageSlug?: string,
  pageOpts: { existingRasterCount?: number } = {},
): ToolContext {
  const subjectSlug = agentCtx.subject.slug;
  const ingest = agentCtx.job?.type === 'ingest';
  const evidence = createSubjectEvidenceReader(agentCtx.subject);
  const context: ToolContext = {
    subject: agentCtx.subject,
    async readPage(slug) {
      if (ingest && !isCanonicalPageSlug(slug)) return null;
      const read = () => agentCtx.overlay.readPage(subjectSlug, slug);
      const res = ingest ? await readCommittedPage(agentCtx.subject, slug, read) : await read();
      if (!res) return null;
      const title = parseFrontmatter(res.markdown).data.title || slug;
      return { title, markdown: res.markdown };
    },
    async search(query, limit) {
      // 快照只隔离本任务的内存草稿，磁盘回退和整库扫描还要避开其他任务未提交的文件。
      const search = () => agentCtx.overlay.search(subjectSlug, query);
      const hits = ingest ? await withCommittedPages(search) : await search();
      return hits.slice(0, limit).map((h) => ({ slug: h.slug, title: h.title, summary: h.summary }));
    },
    async listPages(input, options) {
      const list = () => evidence.listPages(input, options);
      return ingest ? withCommittedPages(list) : list();
    },
    emit: (type, message, data) => agentCtx.emit(type, message, data),
  };
  if (currentPageSlug) {
    const pageSlug = currentPageSlug;
    let calls = 0;
    let rasterCount = pageOpts.existingRasterCount ?? 0;
    const budget = agentCtx.figureBudget ?? createFigureAttemptBudget();
    const deps = createCheckedFigureDeps({
      subjectId: agentCtx.subject.id,
      onImageUsage: (usage) => agentCtx.budget?.chargeTokens((usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)),
      onCheckUsage: (usage) => agentCtx.budget?.chargeTokens((usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)),
    });
    const emitFigure = (input: FigureToolInput, data: Record<string, unknown>) => {
      agentCtx.emit('ingest:figure', `Figure "${input.caption}" on "${pageSlug}" (enricher tool): ${String(data.outcome)}`, {
        slug: pageSlug,
        source: 'enricher-tool',
        caption: input.caption,
        style: input.style ?? 'diagram',
        items: input.items,
        ...data,
      });
    };
    context.generateImage = async (input) => {
      if (calls >= ENRICHER_IMAGE_CALLS_PER_PAGE) {
        emitFigure(input, { outcome: 'degraded', reason: 'page-call-limit', problems: [] });
        return { type: 'failed', reason: 'page-call-limit', problems: [] };
      }
      if (rasterCount >= PAGE_IMAGE_LIMIT) {
        emitFigure(input, { outcome: 'degraded', reason: 'page-image-limit', problems: [] });
        return { type: 'failed', reason: 'page-image-limit', problems: [] };
      }
      calls += 1;
      const result = await generateCheckedFigure({
        caption: input.caption,
        items: input.items,
        style: input.style,
        aspectRatio: input.aspectRatio,
        subjectSlug,
        budget,
        assertCanDispatch: agentCtx.assertCanDispatch,
        onEvent: (event) => {
          if (event.phase !== 'passed') emitFigure(input, { outcome: event.phase, generation: event.generation, problems: event.problems });
        },
      }, deps);
      if (!result.ok) {
        emitFigure(input, { outcome: 'degraded', reason: result.reason, problems: result.problems, generations: result.generations });
        return { type: 'failed', reason: result.reason, problems: result.problems };
      }
      rasterCount += 1;
      const assetEntry = {
        action: 'create' as const,
        path: result.asset.path,
        content: result.asset.content,
        contentEncoding: 'base64' as const,
        auxiliary: true as const,
        auxiliaryKind: 'asset' as const,
        assetFor: pageSlug,
      };
      const existing = agentCtx.pending.entries.findIndex((entry) => entry.path === assetEntry.path);
      if (existing >= 0) agentCtx.pending.entries[existing] = assetEntry;
      else agentCtx.pending.entries.push(assetEntry);
      emitFigure(input, { outcome: 'passed', generations: result.generations });
      return result.output;
    };
  }
  return context;
}
