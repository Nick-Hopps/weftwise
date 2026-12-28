import { z } from 'zod';

export type SubjectId = string;

/** 每个 subject 独立的增益强度（ingest/re-enrich 读取）。`off` = 退回纯忠实层。 */
export type AugmentationLevel = 'off' | 'light' | 'standard' | 'deep';
export const DEFAULT_AUGMENTATION_LEVEL: AugmentationLevel = 'standard';

export const SubjectAppearanceSchema = z.object({
  icon: z.enum(['brain', 'orbit', 'shapes', 'book', 'feather', 'music', 'globe', 'leaf']),
  color: z.enum(['indigo', 'teal', 'amber', 'violet', 'rose', 'blue']),
});
export type SubjectAppearance = z.infer<typeof SubjectAppearanceSchema>;
export const DEFAULT_SUBJECT_APPEARANCE: SubjectAppearance = { icon: 'book', color: 'indigo' };

export interface Subject extends Partial<SubjectAppearance> {
  id: SubjectId;
  slug: string;
  name: string;
  description: string;
  descriptionGenerated?: boolean;
  augmentationLevel: AugmentationLevel;
  createdAt: string;
  updatedAt: string;
}

/** `GET /api/subjects` 列表项：Subject 摘要 + 页面计数 */
export interface SubjectListEntry extends Partial<SubjectAppearance> {
  sourceCount?: number;
  id: SubjectId;
  slug: string;
  name: string;
  description: string;
  descriptionGenerated?: boolean;
  augmentationLevel: AugmentationLevel;
  pageCount: number;
}

/** `subject.list` 模型工具返回项；pageCount 只统计非 meta 页面。 */
export interface SubjectToolListEntry {
  id: SubjectId;
  slug: string;
  name: string;
  description: string;
  pageCount: number;
}

export interface SubjectToolListResult {
  subjects: SubjectToolListEntry[];
}

export interface CrossSubjectSearchInput {
  query: string;
  subjectSlugs: string[];
  limit?: number;
}

export interface CrossSubjectSearchResult {
  hits: Array<{
    subjectSlug: string;
    slug: string;
    title: string;
    summary: string;
  }>;
}

export interface CrossSubjectReadInput {
  subjectSlug: string;
  slug: string;
}

export interface CrossSubjectReadResult {
  found: boolean;
  subjectSlug: string;
  slug: string;
  title: string | null;
  body: string | null;
}

/** Wiki 页面 YAML frontmatter（解析/序列化单一真实源在 server/wiki/frontmatter.ts） */
export interface WikiFrontmatter {
  title: string;
  created: string;
  updated: string;
  tags: string[];
  sources: string[];
  summary?: string;
  aliases?: string[];
  /** 学习路线排序摘要：由最终正文生成，只供排序、不渲染 */
  pathSummary?: string;
}

/** 从 markdown 中提取出的一条 wikilink（提取逻辑单一真实源在 server/wiki/wikilinks.ts） */
export interface ExtractedLink {
  /** The full raw token including brackets, e.g. `[[Page Name|Alias]]` */
  raw: string;
  /** The page-name portion of the inner content, after stripping subject/alias/section. */
  rawTitle: string;
  /** The resolved target slug (page name only, normalized) */
  target: string;
  /**
   * Subject slug the link resolves into. Equals the explicit `subject:` prefix
   * when present; otherwise falls back to the caller-provided
   * `currentSubjectSlug`. May be the empty string when no current subject is
   * supplied — callers should treat that as "use today's subject context".
   */
  targetSubjectSlug: string;
  /** Display alias if present (`[[Target|Alias]]`), otherwise null */
  alias: string | null;
  /** Byte offsets of the `[[…]]` token in the original markdown string */
  position: { start: number; end: number };
}

/**
 * 把页面标题解析为 canonical slug。
 *
 * `targetSubjectSlug` 是 wikilink 在拆除显式 `subject:` 前缀后确定的目标
 * Subject；resolver 必须据此隔离同名页面。参数保持可选，以兼容只处理单一
 * Subject 的旧调用方。
 */
export type TitleResolver = (
  title: string,
  targetSubjectSlug?: string,
) => string | undefined;

/** frontmatter + body + links 的组合解析结果 */
export interface WikiDocument {
  frontmatter: WikiFrontmatter;
  body: string;
  links: ExtractedLink[];
}

/** 正文进度独立于 page_evidence。短访不移动上次位置，完整阅读沿用既有可见停留和到底阈值。 */
export const READING_MIN_VISIT_MS = 2_500;
export const READ_DWELL_MS = 30_000;
export const READ_PROGRESS_THRESHOLD = 98;

export const ReadingLocationSchema = z
  .object({
    ratio: z.number().min(0).max(1),
    headingId: z.string().min(1).max(512).nullable(),
    block: z
      .object({
        start: z.number().int().nonnegative().safe(),
        signature: z.string().regex(/^[a-f0-9]{8}$/),
        offset: z.number().min(0).max(1),
      })
      .strict()
      .nullable(),
  })
  .strict();

export type ReadingLocation = z.infer<typeof ReadingLocationSchema>;

const readingWriteBase = z.object({
  slug: z.string().min(1).max(1024),
  bodyVersion: z.string().regex(/^[a-f0-9]{64}$/),
  revision: z.string().uuid().nullable(),
});
export const ReadingWriteSchema = z.discriminatedUnion('action', [
  readingWriteBase
    .extend({
      action: z.literal('save'),
      visibleMs: z.number().int().min(READING_MIN_VISIT_MS).safe(),
      peak: z.number().min(0).max(100),
      location: ReadingLocationSchema,
    })
    .strict(),
  readingWriteBase.extend({ action: z.literal('acknowledge'), revision: z.string().uuid() }).strict(),
]);
export type ReadingWrite = z.infer<typeof ReadingWriteSchema>;

export interface ReadingSummary {
  slug: string;
  /** 100 仅表示已读。向前回看不降低最远进度。 */
  furthest: number;
  updatedAt: string;
  hasUpdate: boolean;
}

export interface ReadingList {
  items: ReadingSummary[];
  continuing: ReadingSummary[];
}

export interface ReadingRecord extends ReadingSummary {
  revision: string;
  location: ReadingLocation;
  locationVersion: string;
}

export interface ReadingScope {
  subjectId: string;
  bodyVersion: string;
  resume: boolean;
}

export interface ReadingDetail {
  bodyVersion: string;
  record: ReadingRecord | null;
  /** 按需请求，仅含上次确认的版本和当前版本之间的正文差异。 */
  diff?: string;
}

export type ReadingDestination = Pick<WikiPage, 'slug' | 'title'>;

/** 换题只提交服务端可重新定位的原题位置。 */
export interface QuizBlockLocation {
  blockStart: number;
  blockEnd: number;
  fingerprint: string;
}

export interface QuizVariant {
  question: string;
  answer: string;
}

export interface ReadingConnectionsData {
  prerequisites: ReadingDestination[];
  background: ReadingDestination[];
  applications: ReadingDestination[];
  previous?: ReadingDestination;
  next?: ReadingDestination;
}

export interface ReadingFooterData {
  previous?: ReadingDestination;
  next?: ReadingDestination & { summary: string; minutes?: number };
  related: Array<
    ReadingDestination & {
      kind: 'application' | 'outgoing' | 'incoming';
      subjectSlug: string;
      subjectName: string;
      summary: string;
    }
  >;
}

export interface WikiPage {
  slug: string;
  title: string;
  path: string;
  summary: string;
  contentHash: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  subjectId: SubjectId;
}

export interface EditorSnapshot {
  /** 同主题内访问该页的旧路径，供编辑器寻找本标签页中独立保存的草稿。 */
  previousSlugs?: string[];
  subjectId: SubjectId;
  slug: string;
  raw: string;
  title: string;
  version: string;
}

export interface WorkspaceSearchHit {
  appearance?: SubjectAppearance;
  page: Pick<WikiPage, 'subjectId' | 'slug' | 'title' | 'summary' | 'tags'>;
  /** 仅空输入的最近阅读带已保存进度，不影响搜索排序。 */
  furthest?: number;
  subjectSlug: string;
  subjectName: string;
  snippet: string;
  rank: number;
}

export interface SearchExcerpt {
  subjectId: string;
  slug: string;
  heading: string;
  excerpt: string;
}

export interface WikiLink {
  sourceSlug: string;
  targetSlug: string;
  context: string;
  subjectId: SubjectId;
  targetSubjectId: SubjectId;
}

export type MetadataPatchField = 'title' | 'summary' | 'tags' | 'aliases';

export interface MetadataPatchInput {
  slug: string;
  title?: string;
  summary?: string;
  tags?: string[];
  aliases?: string[];
}

export interface MetadataPatchResult {
  updatedSlug: string;
  referencesUpdated: number;
  changedFields: MetadataPatchField[];
}

export type LinkEnsureMode = 'link' | 'unlink' | 'retarget';

export interface LinkEnsureInput {
  sourceSlug: string;
  targetSubjectSlug?: string;
  targetSlug: string;
  oldString: string;
  displayText?: string;
  mode: LinkEnsureMode;
}

export interface LinkEnsureResult {
  updatedSlug: string;
  mode: LinkEnsureMode;
  targetSubjectSlug: string;
  targetSlug: string;
}

export type InspectSection = 'links' | 'backlinks' | 'sources' | 'health';

export interface WikiInspection {
  found: boolean;
  page: null | {
    slug: string;
    title: string;
    summary: string;
    tags: string[];
    updatedAt: string;
  };
  outgoing: Array<{
    subjectSlug: string;
    slug: string;
    title: string | null;
    context: string;
    resolved: boolean;
  }>;
  backlinks: Array<{
    subjectSlug: string;
    slug: string;
    title: string;
  }>;
  sources: Array<{
    id: string;
    filename: string;
    originUrl: string | null;
    parsedAt: string | null;
    stale: boolean;
  }>;
  health: {
    brokenLinks: number;
    inboundCount: number;
    outboundCount: number;
    sourceCount: number;
  };
}

export interface SourceSearchInput {
  query: string;
  pageSlug?: string;
  sourceIds?: string[];
  limit?: number;
}

export interface SourceSearchResult {
  hits: Array<{
    sourceId: string;
    filename: string;
    chunkId: string;
    heading: string;
    excerpt: string;
    score: number;
  }>;
}

export interface SourceReadInput {
  sourceId: string;
  chunkId?: string;
  offset?: number;
  limit?: number;
}

export interface SourceReadResult {
  sourceId: string;
  filename: string;
  chunkId: string | null;
  content: string;
  nextOffset: number | null;
  truncated: boolean;
}

export interface PageListInput {
  cursor?: string;
  limit?: number;
  tag?: string;
  sort?: 'title' | 'updated';
}

export interface PageListResult {
  pages: Array<{
    slug: string;
    title: string;
    summary: string;
    tags: string[];
    updatedAt: string;
  }>;
  nextCursor: string | null;
}

export interface Job {
  id: string;
  type: 'ingest' | 'lint' | 'save-to-wiki' | 'embed-index' | 'curate' | 're-enrich' | 'fix' | 'research' | 'research-import' | 'image-insert' | 'card-image' | 'reading-path' | 'subject-description';
  status: 'pending' | 'running' | 'completed' | 'failed';
  paramsJson: string;
  resultJson: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  leaseExpiresAt: string | null;
  heartbeatAt: string | null;
  attemptCount: number;
  subjectId: SubjectId | null;
}

/** 任务中心与导航只接收用于展示的字段，原始参数与结果不进入摘要缓存。 */
export type TaskStatus = Job['status'] | 'cancelled';
export const TaskFilterSchema = z.enum(['all', 'active', 'completed', 'failed', 'cancelled']);
export type TaskFilter = z.infer<typeof TaskFilterSchema>;
export interface TaskSummary extends Pick<
  Job,
  'id' | 'type' | 'subjectId' | 'createdAt' | 'startedAt' | 'completedAt' | 'attemptCount'
> {
  status: TaskStatus;
  subjectSlug: string | null;
  subjectName: string | null;
  label: string | null;
  requiresAuth: boolean;
  ingestProgress?: { written: number; total: number };
}

export interface IngestPreviewPage {
  slug: string;
  title: string;
  summary: string;
  update: boolean;
  stage: 'planned' | 'sections' | 'draft' | 'illustrated' | 'enriched' | 'reviewed' | 'published';
  saved: number;
  total: number;
}
export interface IngestPreview {
  status: Job['status'];
  attempt: number;
  pages: IngestPreviewPage[];
  selected: string | null;
  body: string;
  headings: string[];
  images: string[];
  sources: { name: string; text: string; matched: boolean; url?: string }[];
  links: { slug: string; title: string; subjectSlug: string }[];
}

/** 任务 SSE 中的单条记录。详情的批量回放与传统命名事件共用此结构。 */
export interface JobStreamEvent {
  type: string;
  data: Record<string, unknown>;
  id?: string;
}

export interface TaskOverview {
  active: TaskSummary[];
  recent: TaskSummary[];
  attention: TaskSummary[];
}
export interface TaskPage {
  items: TaskSummary[];
  selected: TaskSummary | null;
  next: string | null;
}

export interface JobEvent {
  id: string;
  jobId: string;
  type: string;
  message: string;
  dataJson: string | null;
  createdAt: string;
}

export interface WorkflowStatusInput {
  jobId: string;
}

export interface WorkflowStatusResult {
  found: boolean;
  job: null | {
    jobId: string;
    type: Job['type'];
    status: Job['status'];
    cancelled: boolean;
    createdAt: string;
    startedAt: string | null;
    completedAt: string | null;
    attemptCount: number;
  };
}

export interface WorkflowReenrichStartInput {
  slug: string;
}

export interface WorkflowResearchStartInput {
  topic: string;
  /** 用户确认过的简报；工具调用时缺省，预览阶段同步生成后写入 payload。 */
  brief?: string;
  /** 是否先联网检索候选；缺省 false（提示词采集）。 */
  webSearch?: boolean;
}

/** 批准研究卡片时允许携带的用户修改（只对 workflow-research-start 生效）。 */
export interface PendingActionResearchOverride {
  brief: string;
  webSearch: boolean;
}

export interface WorkflowCancelInput {
  jobId: string;
}

/** ingest 断点续传进度快照（API 响应 + 续传事件共用）。totalPages 仅在 plan 已缓存时可知。 */
export interface CheckpointProgress {
  plan: boolean;
  chunkSummaries: number;
  writerPages: number;
  totalPages: number | null;
}

export interface Source {
  id: string;
  filename: string;
  contentHash: string;
  parsedAt: string | null;
  metadataJson: string;
  subjectId: SubjectId;
}

/** 信息栏只需要可读出处和对照入口。手写出处没有可验证的文档身份。 */
export type PageSourceInfo =
  | { kind: 'manual'; name: string }
  | { kind: 'file' | 'url' | 'snapshot' | 'prompt'; id: string; name: string; title?: string; urlLabel?: string };

export type PageSourceFormat = 'pdf' | 'markdown' | 'html' | 'text';

export type HtmlRisk = 'safe' | 'suspicious';

export interface HtmlSafety {
  risk: HtmlRisk;
  /** 命中的高危信号的中文人读说明；safe 时为空数组。 */
  signals: string[];
}

/**
 * A source document a page was written from, prepared for the split reading
 * view. Markdown/text ship their (capped) body in `text`; local pdf/html ship no
 * payload and are rendered via `/api/sources/{id}/raw`; URL Source 直接使用 sourceUrl。
 */
export interface PageSourceDoc {
  /** 原件存在但无法可靠解码。此时不显示旧分块，也不加载 HTML 预览。 */
  encodingError?: boolean;
  title?: string;
  id: string;
  name: string;
  format: PageSourceFormat;
  added: string;
  meta?: string;
  /** 仅 markdown/text 有意义：正文按 120K 截断时为 true。pdf/html 直出完整文件，不截断。 */
  truncated?: boolean;
  /** markdown/text 正文，或 URL Source 的本地阅读正文（均已按 120K 截断）。 */
  text?: string;
  /** 仅 html 有意义：服务端启发式扫描结论，驱动 iframe sandbox 决策与警告条。 */
  htmlSafety?: HtmlSafety;
  /** URL Source 的规范化原始链接；存在时 iframe 直接加载远程网页，不读取 local raw。 */
  sourceUrl?: string;
  /** URL Source 的阅读正文是否在持久化或响应阶段被截断。 */
  readerTextTruncated?: boolean;
}

/** 侧栏与来源目录共享的轻量条目，正文只在选择后单独读取。 */
export interface SourceListEntry {
  id: string;
  filename: string;
  format: 'PDF' | 'Markdown' | 'Text' | 'HTML' | 'Web';
  title: string;
  description?: string;
}

export interface SourceDetail {
  document: PageSourceDoc;
  pages: Pick<WikiPage, 'slug' | 'title'>[];
  unreferenced: boolean;
  activeTaskId?: string;
  isPromptSource: boolean;
}

export interface IngestResult {
  pagesCreated: string[];
  pagesUpdated: string[];
  linksAdded: number;
  commitSha: string;
  /** 多源 ingest：实际提交的页按 sourceId 归属（含 index/log 之外的内容页）；单源缺省。 */
  pagesBySource?: Record<string, string[]>;
}

export interface QueryResult {
  answer: string;
  citations: WikiCitation[];
  webCitations: WebCitation[];
  savedAsPage: string | null;
}

/** Ask AI 引用；旧消息没有 subjectSlug 时按会话所属 Subject 解释。 */
export interface WikiCitation {
  pageSlug: string;
  excerpt: string;
  subjectSlug?: string;
}

/**
 * Ask AI 的联网来源：本轮 `web.search` 真实返回、且答案里确实引用过的网页。
 * 标题取搜索结果的服务端记录，不取模型写的锚文本。刻意不带 excerpt——
 * 搜索引擎摘要不具备 wiki excerpt「恒为页面原文字面子串」的保证。
 */
export interface WebCitation {
  url: string;
  title: string;
}

/**
 * 一条回答的来源条目：wiki 页面或网页。两者存在同一个 `messages.citations_json`
 * 数组里（判别字段：wiki 有 `pageSlug`、web 有 `url`），故存量行无需迁移。
 */
export type AnswerCitation = WikiCitation | WebCitation;

/** 用户引用的身份由服务端在当前主题内核对。历史消息保留原有页面形态。 */
export type UserMessageReference = {
  subjectSlug: string;
  section: string | null;
  excerpt: string;
} & (
  | { pageSlug: string; pageTitle?: string }
  | { sourceId: string; sourceTitle: string }
);

/** research job 输出的单条候选：只发现不写入，批准后由 research-import 协调导入。 */
export interface ResearchCandidate {
  url: string;
  title: string;
  snippet: string;
  /** triage 评分 0-3；triage 降级时为 null（按搜索排名前 3 未评分）。 */
  score: number | null;
  reason: string | null;
}

export type ResearchRunOrigin = 'findings' | 'topic';
export type ResearchRunStatus =
  | 'awaiting-approval'
  /** 候选已取文完毕，等用户确认后入队一个多源 ingest job */
  | 'awaiting-ingest'
  | 'importing'
  | 'verifying'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'dismissed'
  | 'empty';
export type ResearchFindingVerificationStatus =
  | 'pending'
  | 'fixed'
  | 'residual'
  | 'unverifiable';
export type ResearchCandidateDecision = 'pending' | 'approved' | 'rejected';
export type ResearchCandidateIngestStatus =
  | 'pending'
  | 'fetching'
  /** 原文已取到并写入 reader text，等用户确认采集 */
  | 'fetched'
  /** 取文需要登录态，等用户授权后重取 */
  | 'auth-required'
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  /** 已取到但用户确认时未勾选 */
  | 'skipped';

/** Research provenance 仓储行契约；JSON 字段保持原始字符串，由 service 显式解析。 */
export interface ResearchRunRow {
  id: string;
  subjectId: SubjectId;
  researchJobId: string;
  origin: ResearchRunOrigin;
  lintJobId: string | null;
  topic: string | null;
  topicsJson: string;
  queriesJson: string;
  candidateSetHash: string;
  status: ResearchRunStatus;
  version: number;
  verificationLintJobId: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  errorJson: string | null;
}

export interface ResearchRunFindingRow {
  runId: string;
  findingId: string;
  snapshotJson: string;
  verificationStatus: ResearchFindingVerificationStatus;
  verifiedAt: string | null;
  verificationSnapshotJson: string | null;
}

export interface ResearchCandidateRow {
  id: string;
  runId: string;
  normalizedUrl: string;
  snapshotJson: string;
  rank: number;
  decision: ResearchCandidateDecision;
  approvalId: string | null;
  decidedAt: string | null;
}

export interface ResearchApprovalRow {
  id: string;
  runId: string;
  selectedCandidateIdsJson: string;
  payloadHash: string;
  idempotencyKey: string;
  coordinatorJobId: string;
  createdAt: string;
}

export interface ResearchCandidateIngestRow {
  approvalId: string;
  candidateId: string;
  runId: string;
  normalizedUrl: string;
  status: ResearchCandidateIngestStatus;
  sourceId: string | null;
  ingestJobId: string | null;
  operationIdsJson: string;
  touchedPagesJson: string;
  commitSha: string | null;
  claimToken: string | null;
  leaseExpiresAt: string | null;
  attemptCount: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  errorJson: string | null;
}

/** 持久化候选快照；ID 由 run 与规范化 URL 稳定派生。 */
export interface ResearchCandidateSnapshot extends ResearchCandidate {
  id: string;
  normalizedUrl: string;
  rank: number;
}

/** Ingest 终态物化的页面改动；系统页保留审计但不作为 finding 已修复证据。 */
export interface ResearchTouchedPage {
  slug: string;
  action: 'created' | 'updated';
  system: boolean;
}

export interface ResearchFindingView {
  findingId: string;
  finding: EnrichedLintFinding;
  verificationStatus: ResearchFindingVerificationStatus;
  verifiedAt: string | null;
  verificationFinding: EnrichedLintFinding | null;
}

export interface ResearchCandidateDeliveryView {
  status: ResearchCandidateIngestStatus;
  sourceId: string | null;
  ingestJobId: string | null;
  operationIds: string[];
  touchedPages: ResearchTouchedPage[];
  commitSha: string | null;
  attemptCount: number;
  completedAt: string | null;
  /** `auth-required` 时附带登录挑战：status 与 authOrigin，供前端拉起授权框。 */
  error: { code?: string; message: string; status?: 401 | 403; authOrigin?: string } | null;
}

export interface ResearchCandidateView extends ResearchCandidateSnapshot {
  decision: ResearchCandidateDecision;
  delivery: ResearchCandidateDeliveryView | null;
}

export interface ResearchApprovalView {
  id: string;
  selectedCandidateIds: string[];
  coordinatorJobId: string;
  createdAt: string;
}

export interface ResearchRunView {
  id: string;
  subjectId: SubjectId;
  researchJobId: string;
  origin: ResearchRunOrigin;
  lintJobId: string | null;
  topic: string | null;
  topics: string[];
  queries: string[];
  candidateSetHash: string;
  status: ResearchRunStatus;
  version: number;
  verificationLintJobId: string | null;
  findings: ResearchFindingView[];
  candidates: ResearchCandidateView[];
  approval: ResearchApprovalView | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  error: { code?: string; message: string } | null;
}

export type ResearchApiErrorCode =
  | 'RESEARCH_RUN_NOT_FOUND'
  | 'RESEARCH_RUN_STALE'
  | 'RESEARCH_ALREADY_APPROVED'
  | 'RESEARCH_IDEMPOTENCY_CONFLICT'
  | 'RESEARCH_SELECTION_INVALID'
  | 'RESEARCH_RUN_NOT_APPROVABLE'
  | 'RESEARCH_RUN_NOT_RETRYABLE';

export interface ResearchApiError {
  error: string;
  code: ResearchApiErrorCode;
  run?: ResearchRunView;
}

/** T3.2 待研究问题队列条目（Ask AI 未命中信号 + 手动添加）。 */
export interface ResearchBacklogEntry {
  id: string;
  subjectId: SubjectId;
  question: string;
  source: 'ask-ai' | 'manual';
  status: 'open' | 'researched' | 'dismissed';
  researchJobId: string | null;
  createdAt: string;
}

export interface LintFinding {
  type: 'broken-link' | 'orphan' | 'missing-frontmatter' | 'stale-source' | 'contradiction' | 'missing-crossref' | 'coverage-gap' | 'orphan-source' | 'thin-page' | 'malformed-math';
  severity: 'critical' | 'warning' | 'info';
  pageSlug: string;
  description: string;
  suggestedFix: string | null;
  /** 语义 finding 的规范目标；missing-crossref / coverage-gap 经服务端验证后必有。 */
  targetSlug?: string;
  /** 语义 finding 的逐页原文字面证据；旧快照可缺失。 */
  evidence?: LintFindingEvidence[];
  /** 来源相关 finding 可用：关联 source 的 DB id。 */
  sourceId?: string;
  /** 来源相关 finding 可用：source 文件名（pageSlug 为空时的展示替代）。 */
  sourceFilename?: string;
  /** orphan-source 专属：关联的 failed ingest job id；查无 job / job 非 failed 时为 null。 */
  failedJobId?: string | null;
}

export interface LintFindingEvidence {
  pageSlug: string;
  quote: string;
}

export interface EnrichedLintFinding extends LintFinding {
  id: string;
  subjectId: SubjectId;
  subjectSlug: string;
}

export interface LintLatestResult {
  jobId: string | null;
  ranAt: string | null;
  bySeverity: { critical: number; warning: number; info: number };
  findings: EnrichedLintFinding[];
}

export type RemediationStatus =
  | 'fixed'
  | 'queued'
  | 'awaiting-approval'
  | 'skipped'
  | 'failed';
export type RemediationWorkflow =
  | 'fix'
  | 'curate'
  | 'research'
  | 're-ingest'
  | 'source-review';
export type RemediationActionType =
  | 'fix'
  | 'curate'
  | 'research'
  | 're-ingest'
  | 'review-source';

export interface RemediationAction {
  type: RemediationActionType;
  label: string;
  destructive: false;
  href?: string;
}

export interface RemediationPlan {
  reasonCode?: LintFinding['type'] | 'missing-review-source' | 'missing-ingest-source';
  findingId: string;
  workflow: RemediationWorkflow;
  status: RemediationStatus;
  actions: RemediationAction[];
  reason: string;
  jobId?: string;
  /**
   * 关联 Research provenance run。只在服务端确实读到持久化 run 时出现，
   * 供 finding 行内审批入口直接取数，不必再经 `GET /api/jobs/:id` 拿 `result.runId`。
   */
  runId?: string;
}

export interface RemediationContext {
  lintJobId: string;
  findingIds: string[];
  action: Exclude<RemediationActionType, 'review-source'>;
}

/** 已从本次未解决列表移出的记录。仅供追溯，不参与任何操作或严重度计数。 */
export interface HandledFinding {
  finding: EnrichedLintFinding;
  outcome: 'fixed' | 'failed' | 'skipped';
  jobId: string;
}

export interface HealthSnapshot extends LintLatestResult {
  handledFindings?: HandledFinding[];
  remediations: Record<string, RemediationPlan>;
  recentOutcomes: Record<string, RemediationStatus>;
}

/** Fix / Curate 写后定向校验的实际 operation 范围。 */
export interface PostconditionScope {
  jobId: string;
  subjectId: SubjectId;
  createdSlugs: string[];
  updatedSlugs: string[];
  deletedSlugs: string[];
  touchedSlugs: string[];
  operationIds: string[];
}

export type PostconditionFindingType =
  | 'broken-link'
  | 'dangling-incoming-link'
  | 'orphan-page'
  | 'dangling-page-source'
  | 'contradiction'
  | 'missing-crossref'
  | 'verification-error';

export interface PostconditionFinding {
  type: PostconditionFindingType;
  severity: 'critical' | 'warning' | 'info';
  pageSlug: string | null;
  description: string;
  relatedSlugs?: string[];
}

export type PostconditionSemanticStatus =
  | 'not-needed'
  | 'clean'
  | 'residual'
  | 'failed';

/**
 * `PostconditionReport.verificationError` 里「固定文案」与「脱敏后的真实原因」的分隔标记。
 *
 * 放 lib 是因为写入侧（`server/services/fix-semantic-postcondition`）与展示侧
 * （`components/health/postcondition-summary`）必须共用同一把尺子：各写一份字面量，
 * 改了任一边都会让 UI 静默停止显示原因，且两边的测试都不会红。
 */
export const VERIFICATION_ERROR_REASON_MARKER = '原因：';

export interface PostconditionReport {
  status: 'clean' | 'residual';
  checkedAt: string;
  scope: PostconditionScope;
  residualFindings: PostconditionFinding[];
  semanticStatus: PostconditionSemanticStatus;
  /**
   * 复检**确定性判定为已解决**的 finding 稳定 ID（当前只有 missing-crossref 会进来）。
   * 逐 finding 归因优先采信它：判据验的是「问题现在还在不在」，与本轮是否写入、
   * 模型复检是否跑通都无关。
   *
   * 可选字段：早于本机制的历史 job result 没有它，读取侧必须容忍缺失。
   */
  resolvedFindingIds?: string[];
  verificationError: string | null;
}

export type ChangesetContentEncoding = 'utf8' | 'base64';

export interface ChangesetAssetEntry {
  action: 'create' | 'update' | 'delete';
  path: string;
  content: string | null;
  contentEncoding?: ChangesetContentEncoding;
  auxiliary: true;
  auxiliaryKind: 'asset';
  /** Page slug that references this asset; used for checkpoint recovery only. */
  assetFor: string;
}

export interface ChangesetEntry {
  action: 'create' | 'update' | 'delete';
  path: string;
  content: string | null;
  /** Binary vault assets are serialized as base64 in the changeset. */
  contentEncoding?: ChangesetContentEncoding;
  /** 新 canonical 页面由哪个旧路径迁移而来；仅允许出现在 wiki create entry。 */
  movedFromPath?: string;
  /** 受 Saga 管理但不属于页面索引的 vault 辅助文件（source sidecar / 资产 / 学习路线清单）。 */
  auxiliary?: boolean;
  auxiliaryKind?: 'source-sidecar' | 'asset' | 'reading-path';
  assetFor?: string;
  /** Enricher page checkpoint carries generated assets for crash recovery. */
  attachments?: ChangesetAssetEntry[];
}

export interface Changeset {
  id: string;
  jobId: string;
  subjectId: SubjectId;
  subjectSlug: string;
  /** 规划同步写时领取的 Subject 版本；worker 内部写可留空并依赖 active-job guard。 */
  mutationEpoch?: number | null;
  entries: ChangesetEntry[];
  preHead: string;
  postHead: string | null;
  status: 'pending' | 'applied' | 'rolled-back';
}

export interface HistoryAffectedPage {
  slug: string;
  action: 'create' | 'update' | 'delete';
}

export interface HistoryEntry {
  id: string;             // operation id
  sha: string | null;     // postHead
  date: string | null;    // commit ISO 时间；git 取不到则 null
  type: string;           // 'ingest'|'curate'|'save-to-wiki'|'edit'|'delete'（merge/split 现归 curate）
  message: string;        // commit message（含 [subject:<slug>] 前缀，原样）
  affectedPages: HistoryAffectedPage[];
  status: 'applied' | 'reverted';
}

export interface HistoryListInput {
  slug?: string;
  limit?: number;
}

export interface HistoryListResult {
  entries: HistoryEntry[];
}

export interface HistoryDiffInput {
  operationId: string;
}

export interface HistoryDiffResult {
  operationId: string;
  status: 'applied' | 'reverted';
  affectedPages: HistoryAffectedPage[];
  diff: string;
}

export interface HistoryRevertInput {
  operationId: string;
}

export interface Conversation {
  id: string;
  subjectId: SubjectId;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  references: UserMessageReference[] | null;
  /** wiki 与 web 条目混存；消费方用 `splitAnswerCitations` 拆开。 */
  citations: AnswerCitation[] | null;
  createdAt: string;
}

/** 阅读页选区绑定的顶层 Markdown 块范围；page/subject 由当前请求上下文注入。 */
export const SelectionVersionSchema = z.string().regex(/^[a-f0-9]{64}$/);

export interface SelectionAnchorInput {
  /** 原始 Markdown 正文指纹。块坐标受换行符影响，不做阅读进度的换行归一。 */
  sourceVersion?: string;
  quote: string;
  section: string | null;
  blockStart: number;
  blockEnd: number;
}

export const ImageGenerateInputSchema = z.object({
  prompt: z.string().trim().min(1).max(4_000),
  alt: z.string().trim().min(1).max(240),
  aspectRatio: z.enum(['1:1', '4:3', '3:4', '16:9', '9:16']).optional(),
  style: z.string().trim().max(240).optional(),
}).strict();

export type ImageGenerateInput = z.infer<typeof ImageGenerateInputSchema>;

/**
 * enricher 的 `image.generate` 工具入参：图注 + 逐项规格（spec 2026-12-01-figure-slots）。
 * 生成后由核查模型对照每一条判定，不合格重画；卡片例图、选区配图仍用 `ImageGenerateInputSchema`。
 */
export const FigureToolInputSchema = z.object({
  caption: z.string().trim().min(1).max(240),
  items: z.array(z.string().trim().min(1).max(600)).min(1).max(30),
  style: z.enum(['diagram', 'illustration']).optional(),
  aspectRatio: z.enum(['1:1', '4:3', '3:4', '16:9', '9:16']).optional(),
}).strict();

export type FigureToolInput = z.infer<typeof FigureToolInputSchema>;

/** 块锚点的字段形状；`.refine` 后的 schema 不可 extend，故基础 object 单列。 */
const markdownBlockAnchorFields = {
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  markdown: z.string().min(1),
  prefix: z.string(),
  suffix: z.string(),
  quote: z.string().trim().min(1),
  section: z.string().trim().min(1).nullable(),
} as const;

const endAfterStart = {
  message: 'anchor end must be after start',
  path: ['end'],
};

export const PersistedMarkdownBlockAnchorSchema = z
  .object(markdownBlockAnchorFields)
  .strict()
  .refine((anchor) => anchor.end > anchor.start, endAfterStart);

/** 审批与后台任务持久化的 canonical Markdown 块锚点。 */
export type PersistedMarkdownBlockAnchor = z.infer<typeof PersistedMarkdownBlockAnchorSchema>;

export type PendingActionOperation =
  | 'create'
  | 'update'
  | 'patch'
  | 'delete'
  | 'reenrich'
  | 'metadata-patch'
  | 'link-ensure'
  | 'history-revert'
  | 'workflow-reenrich-start'
  | 'workflow-research-start'
  | 'workflow-image-insert-start'
  | 'workflow-cancel'
  | 'move'
  | 'tag-batch';

export type TagBatchAction = 'rename' | 'merge' | 'delete';

export interface TagBatchInput {
  action: TagBatchAction;
  sourceTag: string;
  targetTag?: string;
}

export interface TagBatchResult extends TagBatchInput {
  updatedPages: string[];
}

export type PendingActionStatus =
  | 'pending'
  | 'approved'
  | 'executing'
  | 'applied'
  | 'rejected'
  | 'expired'
  | 'failed';

export type PreviewChangeInput =
  | {
      operation: 'create';
      payload: { title: string; body: string; summary?: string; tags?: string[] };
    }
  | {
      operation: 'update';
      payload: { slug: string; title?: string; body: string; summary?: string; tags?: string[] };
    }
  | {
      operation: 'patch';
      payload: { slug: string; edits: Array<{ oldString: string; newString: string }> };
    }
  | { operation: 'delete'; payload: { slug: string } }
  | { operation: 'reenrich'; payload: { slug: string } }
  | { operation: 'metadata-patch'; payload: MetadataPatchInput }
  | { operation: 'link-ensure'; payload: LinkEnsureInput }
  | { operation: 'move'; payload: MovePageInput };

export type TagBatchPreviewInput = { operation: 'tag-batch'; payload: TagBatchInput };

export interface MovePageInput {
  slug: string;
  newSlug: string;
}

export type WorkflowPreviewInput =
  | { operation: 'workflow-reenrich-start'; payload: { slug: string } }
  | { operation: 'workflow-research-start'; payload: WorkflowResearchStartInput }
  | {
      operation: 'workflow-image-insert-start';
      payload: {
        slug: string;
        anchor: PersistedMarkdownBlockAnchor;
        request: ImageGenerateInput;
      };
    }
  | { operation: 'workflow-cancel'; payload: { jobId: string } };

export interface PendingActionPreview {
  kind: 'page-change' | 'workflow';
  preHead: string;
  summary: string;
  affectedPages: Array<{
    slug: string;
    action: 'create' | 'update' | 'delete';
  }>;
  diff: string | null;
  warnings: string[];
  imageInsert?: {
    selection: string;
    prompt: string;
    alt: string;
    aspectRatio?: string;
    style?: string;
  };
  /** workflow-research-start：卡片内嵌编辑的简报与联网选项；批准时可用 payloadOverride 覆盖。 */
  research?: {
    topic: string;
    brief: string;
    webSearch: boolean;
    webSearchConfigured: boolean;
  };
}

export interface PendingActionView extends PendingActionPreview {
  actionId: string;
  conversationId: string | null;
  operation: PendingActionOperation;
  status: PendingActionStatus;
  expiresAt: string;
  operationId: string | null;
  jobId: string | null;
  error: { code: string; message: string } | null;
}

export const AugmentationLevelSchema = z.enum(['off', 'light', 'standard', 'deep']);

export const DEFAULT_WIKI_LANGUAGE = 'English';

export const WikiLanguageSchema = z
  .string()
  .trim()
  .min(1, 'Wiki language must be a non-empty language name (e.g. "English", "Chinese", "日本語")')
  .max(64, 'Wiki language must be 64 characters or fewer')
  .regex(
    /^[^\n\r`*#\[\]<>]+$/,
    'Wiki language must not contain newlines or markdown control characters',
  );

/** 阅读偏好仅控制正文，显式保存的旧字号保持不变。 */
export const DEFAULT_BODY_FONT_SIZE = 18;
export const ReadingFontSchema = z.enum(['serif', 'sans', 'wenkai']);
export type ReadingFont = z.infer<typeof ReadingFontSchema>;
export const DEFAULT_READING_FONT: ReadingFont = 'serif';
export const BodyFontSizeSchema = z.number().int().min(14).max(22);

export const DEFAULT_READING_LINE_HEIGHT = 1.9;
export const DEFAULT_READING_WIDTH = 740;
export const ReadingLineHeightSchema = z.number().min(1.5).max(2.2).multipleOf(0.1);
export const ReadingWidthSchema = z.number().int().min(600).max(840).multipleOf(20);

export const DEFAULT_AGENT_MAX_STEPS = 25;
export const DEFAULT_AGENT_MAX_TOKENS_PER_JOB = 1_200_000;
export const DEFAULT_AGENT_MAX_PARALLEL_SUB_AGENTS = 3;
export const DEFAULT_AGENT_TASK_ROUTER_MODE = 'frontmatter-override' as const;
export const DEFAULT_AGENT_AUTO_CURATE = true;

// ── Ingest 并发（worker 每轮 tick 实时读取；1 = 行为等同串行现状）─────────
export const DEFAULT_INGEST_CONCURRENCY = 2;
export const IngestConcurrencySchema = z.number().int().min(1).max(4);

export const AgentTaskRouterModeSchema = z.enum(['task-router-only', 'frontmatter-override']);

export const AgentMaxStepsSchema = z.number().int().min(1).max(200);
export const AgentMaxTokensPerJobSchema = z.number().int().min(10_000).max(5_000_000);
export const AgentMaxParallelSubAgentsSchema = z.number().int().min(1).max(10);
export const AgentAutoCurateSchema = z.boolean();

export type AgentTaskRouterMode = z.infer<typeof AgentTaskRouterModeSchema>;

export const DEFAULT_WEB_SEARCH_PROVIDER = 'tavily' as const;
export const DEFAULT_WEB_SEARCH_API_KEY = '';
export const DEFAULT_WEB_SEARCH_MAX_RESULTS = 5;

export const WebSearchProviderSchema = z.enum([
  'tavily', 'deepseek', 'brave', 'exa', 'serper', 'bocha', 'zhipu',
]);
// 允许空串：空 = 未配置 / 关闭联网核查（优雅降级纯自检）
export const WebSearchApiKeySchema = z.string().trim().max(200);
export const WebSearchMaxResultsSchema = z.number().int().min(1).max(10);

export type WebSearchProvider = z.infer<typeof WebSearchProviderSchema>;

export interface ReadingPreferences {
  bodyFontSize: number;
  readingFont: ReadingFont;
  readingLineHeight: number;
  readingWidth: number;
}

export interface AppSettings extends ReadingPreferences {
  wikiLanguage: string;
  agentMaxSteps: number;
  agentMaxTokensPerJob: number;
  agentMaxParallelSubAgents: number;
  agentTaskRouterMode: AgentTaskRouterMode;
  agentAutoCurate: boolean;
  ingestConcurrency: number;
  webSearchProvider: WebSearchProvider;
  webSearchApiKey: string;
  webSearchMaxResults: number;
}

export const AppSettingsSchema = z.object({
  wikiLanguage: WikiLanguageSchema,
  bodyFontSize: BodyFontSizeSchema,
  readingFont: ReadingFontSchema,
  readingLineHeight: ReadingLineHeightSchema,
  readingWidth: ReadingWidthSchema,
  agentMaxSteps: AgentMaxStepsSchema,
  agentMaxTokensPerJob: AgentMaxTokensPerJobSchema,
  agentMaxParallelSubAgents: AgentMaxParallelSubAgentsSchema,
  agentTaskRouterMode: AgentTaskRouterModeSchema,
  agentAutoCurate: AgentAutoCurateSchema,
  ingestConcurrency: IngestConcurrencySchema,
  webSearchProvider: WebSearchProviderSchema,
  webSearchApiKey: WebSearchApiKeySchema,
  webSearchMaxResults: WebSearchMaxResultsSchema,
});

/** 仅写请求可提交手选账号。null 用于账号失效后显式切回独立密钥。 */
export const AppSettingsPatchSchema = AppSettingsSchema.partial().extend({
  webSearchModelProfile: z.string().min(1).nullable().optional(),
  // 工作台切换或编辑模型搜索服务时必须校验原版本，不写入手选绑定。
  webSearchAccountRevision: z.string().min(1).optional(),
});
export type AppSettingsPatch = z.infer<typeof AppSettingsPatchSchema>;

/** 工作台只接收状态和本机可见的连接标识，不接收凭据。 */
export const WorkspaceSettingsSchema = AppSettingsSchema.omit({ webSearchApiKey: true }).extend({
  webSearchConfigured: z.boolean(),
  webSearchConfiguredProviders: z.array(WebSearchProviderSchema).optional(),
  webSearchAccountRevisions: z.record(WebSearchProviderSchema, z.string()).optional(),
  webSearchModelAccounts: z.array(z.object({
    provider: WebSearchProviderSchema,
    profiles: z.array(z.string()).optional(),
    selected: z.string().optional(),
    missing: z.boolean(),
    hasIndependentKey: z.boolean(),
    canRemoveIndependentKey: z.boolean().optional(),
  })).optional(),
});
export type WorkspaceSettings = z.infer<typeof WorkspaceSettingsSchema>;

// ── 读者画像（StylePrefs 为历史列类型，学习/消费已随 reshape 退役）─────────────────────────────────
// 读者表达偏好（client 侧纯类型；server 侧 zod 真源在 server/profile/style.ts，
// 两处枚举字面量必须一致，由 style.ts 的编译期断言守卫防漂移）。
export type LensReadingLevel = 'beginner' | 'intermediate' | 'advanced';
export type LensVerbosity = 'terse' | 'balanced' | 'thorough';
export type LensExampleDensity = 'few' | 'some' | 'many';
export type LensFormality = 'casual' | 'neutral' | 'formal';

export interface StylePrefs {
  readingLevel: LensReadingLevel;
  verbosity: LensVerbosity;
  exampleDensity: LensExampleDensity;
  formality: LensFormality;
}

export interface UserProfileDTO {
  backgroundSummary: string;
  stylePrefs: StylePrefs;
  version: number;
  onboardedAt: string | null;
}

export const TeachingStartSchema = z.object({
  subjectId: z.string().min(1),
  startingPoint: z.string().max(2000).trim(),
});
export type TeachingStart = z.infer<typeof TeachingStartSchema>;

export interface ReaderSettings {
  profile: UserProfileDTO;
  onboarded: boolean;
  teachingStarts: Array<TeachingStart & Pick<Subject, 'name' | 'slug'>>;
}

// ── 逐页掌握度（证据流 + 读时派生）─────────────────────────────────
// 证据类型枚举是**单一真实源**：`page_evidence.kind` 的取值域、`POST /api/evidence` 的
// 校验依据、掌握度派生的权重表都从这里出发，任何一方不得各自扩充。
export type EvidencePolarity = 'positive' | 'negative' | 'exposure';
export type EvidenceStrength = 'strong' | 'weak';

export type EvidenceKind =
  | 'quiz-correct'      // 揭晓后判对 / 无答案自评答对
  | 'quiz-wrong'        // 判分或自评答错（两者同权）
  | 'selection-ask'     // 选区追问
  | 'self-report-hard'  // 原 too_hard：整页讲法太难
  | 'self-report-easy'  // 原 too_easy：整页讲法太浅
  | 'citation-hit'      // Ask AI 回答引用命中
  | 'deep-explain-request' // 选区「深入解释」点击（P2 卡片；难点表后验信号）
  | 'reshape-request'   // 重塑请求（已退役 kind：写入口随 reshape 移除，历史行保留，读侧仍需识别）
  | 'page-read'         // 滚动到底 + 停留 ≥30s
  | 'concept-unknown';  // 「这个我其实不懂」（已退役 kind：入口随 reshape 移除，历史行保留）

interface EvidenceKindMeta {
  polarity: EvidencePolarity;
  /** 缺省 strength；保守方向优先。 */
  strength: EvidenceStrength;
  /**
   * 是否允许调用方上调 strength。只有 `quiz-correct` 为 true：同一个交互，
   * 有客观参照的判分是 strong，无答案自评是 weak（决策 5 的刻意不对称）。
   * 负向证据一律不可被调用方降权。
   */
  strengthOverridable?: boolean;
}

export const EVIDENCE_KIND_META: Record<EvidenceKind, EvidenceKindMeta> = {
  'quiz-correct': { polarity: 'positive', strength: 'weak', strengthOverridable: true },
  'quiz-wrong': { polarity: 'negative', strength: 'strong' },
  'selection-ask': { polarity: 'negative', strength: 'strong' },
  // self-report-* 的写入口（LensFeedback）已随 reshape 退役，历史行保留。
  'self-report-hard': { polarity: 'negative', strength: 'strong' },
  'self-report-easy': { polarity: 'positive', strength: 'weak' },
  'citation-hit': { polarity: 'negative', strength: 'weak' },
  'deep-explain-request': { polarity: 'negative', strength: 'strong' },
  'reshape-request': { polarity: 'negative', strength: 'weak' },
  'page-read': { polarity: 'exposure', strength: 'weak' },
  'concept-unknown': { polarity: 'negative', strength: 'strong' },
};

export function isEvidenceKind(value: string): value is EvidenceKind {
  return Object.prototype.hasOwnProperty.call(EVIDENCE_KIND_META, value);
}

// ── 深入解释卡片（P2：选区定向深挖的暂存区，可编辑、可并入正文）────────────
export type ExplainCardStatus = 'generating' | 'ready' | 'failed';

export interface ExplainCardPatch {
  releaseGeneration?: string;
  contentMd?: string;
  collapsed?: boolean;
  /** 编辑开始时的状态和正文。收起与展开不改变编辑基准。 */
  base?: { pageSlug: string; status: 'ready' | 'failed'; contentMd: string };
}

export interface ExplainCard {
  id: string;
  subjectId: string;
  pageSlug: string;
  anchor: PersistedMarkdownBlockAnchor;
  quote: string;
  section: string | null;
  contentMd: string;
  status: ExplainCardStatus;
  /** 超过服务端等待期限才允许用户手动结束无本地流的旧生成。 */
  recoverable?: boolean;
  collapsed: boolean;
  createdAt: string;
  updatedAt: string;
}

// ── 选中文本高亮（四色，用户标记）────────────────────────────
// 与深入解释卡片同为「DB 主存、不进 vault、不过 Saga」的旁路实体，但更轻：
// 不写证据（C1：高亮是中性标记，不该抬难度也不该算掌握）、不触发任何 job。

/** 高亮文本上限：客户端据此禁用色点，服务端 zod 用同一个数，避免只在一端拦。 */
export const HIGHLIGHT_QUOTE_MAX = 4_000;

export const HighlightColorSchema = z.enum(['orange', 'yellow', 'blue', 'green']);
export type HighlightColor = z.infer<typeof HighlightColorSchema>;

/** 自动标题可能与正文重名。offset 按原始链接字面计，inset 是进入显示标题后的字符数。 */
const LinkPositionSchema = z.object({
  offset: z.number().int().nonnegative().safe(),
  inset: z.number().int().nonnegative().safe(),
}).strict();
// 最后一个已选字符同样需要定位，避免标题变短时从紧邻的正文补出同一引文。
export const LinkTextPointSchema = LinkPositionSchema.extend({ last: LinkPositionSchema.optional() });
export type LinkTextPoint = z.infer<typeof LinkTextPointSchema>;

/**
 * 高亮锚点：块级沿用 `PersistedMarkdownBlockAnchor`（原文/prefix/suffix 三级重定位），
 * 块内定位改用**渲染后纯文本**坐标——`quote` + 它在块渲染文本中的第 `occurrence`
 * 次出现（0 起）。刻意不反算 Markdown 源码 offset：`**`/链接/公式语法让源码与
 * 渲染文本长度不一致，反算既复杂又在页面重写后极易错位。
 */
export const PersistedTextRangeAnchorSchema = z
  .object({ ...markdownBlockAnchorFields, occurrence: z.number().int().nonnegative(), linkPoint: LinkTextPointSchema.optional() })
  .strict()
  .refine((anchor) => anchor.end > anchor.start, endAfterStart);

export type PersistedTextRangeAnchor = z.infer<typeof PersistedTextRangeAnchorSchema>;

export interface PageHighlight {
  id: string;
  subjectId: string;
  pageSlug: string;
  color: HighlightColor;
  /** `anchor.quote` 即高亮文本。 */
  anchor: PersistedTextRangeAnchor;
  createdAt: string;
  updatedAt: string;
}

/** 前端创建输入：选区块锚点 + 块内出现序号 + 颜色。 */
export interface HighlightCreateInput extends SelectionAnchorInput {
  occurrence: number;
  linkPoint?: LinkTextPoint;
  color: HighlightColor;
}

export type MasteryState = 'unknown' | 'exposed' | 'mastered' | 'struggling';
export type MasteryConfidence = 'none' | 'low' | 'high';

export interface EvidenceRow {
  /** 自评记录按需解析：单页掌握度回显与练习报告共用。缺失时不推断跨次复习。 */
  questionFingerprint?: string;
  kind: EvidenceKind;
  polarity: EvidencePolarity;
  strength: EvidenceStrength;
  anchor: string | null;
  createdAt: string;
}

/** 批量响应用；刻意不含 `recent`，否则响应体随使用量线性膨胀。 */
export interface MasteryVerdictLite {
  state: MasteryState;
  confidence: MasteryConfidence;
  evidenceCount: number;
  lastEvidenceAt: string | null;
  /**
   * 「该复习了」的时刻；仅 state==='mastered' 时非空。
   *
   * 与 `expiresAt` 是两个不同的量（决策 4 的两级语义）：到期该复习 ≠ 到期就当作不会了。
   * 它不参与四态判定，只供复习面消费。
   */
  dueAt: string | null;
  /** 仅 state==='mastered' 时非空；供审计面解释「何时会降级」。 */
  expiresAt: string | null;
}

export interface MasteryVerdict extends MasteryVerdictLite {
  /** 供审计面展示，按时间倒序有界截断。 */
  recent: EvidenceRow[];
}

/** 复习清单的一条：`GET /api/mastery?due=1`。 */
export interface MasteryDueEntry {
  slug: string;
  title: string;
  dueAt: string;
  expiresAt: string;
  confidence: MasteryConfidence;
}

export interface MasteryDueResult {
  entries: MasteryDueEntry[];
  /** 到期总数；`entries` 有上限截断，两者可能不等。 */
  total: number;
  limit: number;
}

// ---------------------------------------------------------------------------
// LLM 用量统计（设置页 Usage 面板）
// ---------------------------------------------------------------------------

/** today 从服务器本地零点起算，7d 和 30d 为滚动时间窗。 */
export type UsageWindow = 'today' | '7d' | '30d' | 'all';

export interface UsageTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
}

/** GET /api/usage 聚合行：按 (task, model) 分组。 */
export interface UsageSummaryRow extends UsageTotals {
  task: string;
  model: string;
}

export interface UsagePoint extends UsageTotals {
  /** 服务器本地时刻 HH:mm 或日期 YYYY-MM-DD，浏览器无需再换算时区。 */
  period: string;
}

export interface UsageReport {
  window: UsageWindow;
  subjectId: string | null;
  rows: UsageSummaryRow[];
  trend: UsagePoint[];
}

/** 只传递已安装工具的标识，不向前端暴露可执行文件路径或账号信息。 */
export const MODEL_CLI_IDS = ['codex', 'claude', 'agy', 'copilot', 'pi', 'kimi', 'vibe', 'qwen', 'opencode'] as const;
export type ModelCli = (typeof MODEL_CLI_IDS)[number];
export const ModelDiscoverySchema = z.object({ installed: z.array(z.enum(MODEL_CLI_IDS)) });
export type ModelDiscovery = z.infer<typeof ModelDiscoverySchema>;

/** 设置页面只显示连接类型，不向浏览器传递账号详情或凭据。 */
export type ModelConnection = 'missing' | 'error' | 'signedOut' | 'subscription' | 'api' | 'external' | 'connected';
export type ModelConnections = Record<'personal' | 'dedicated' | 'claude' | 'agy', ModelConnection>;
export type ModelAccount = keyof ModelConnections | 'copilot' | 'pi' | 'qwen' | 'opencode';
export type ModelLoginState = 'pending' | 'connected' | 'failed' | 'cancelled' | 'expired';
export type ModelLogin = { id: string; url: string };

export const MODEL_OAUTH_PROVIDERS = ['google-cloud-oauth', 'openrouter-oauth', 'huggingface-oauth'] as const;
export type ModelOAuthProvider = typeof MODEL_OAUTH_PROVIDERS[number];
export type ModelOAuthStatus = {
  state: 'unconfigured' | 'signedOut' | 'saved' | 'expired' | 'error';
  pending?: string;
  callback: string;
  stored: boolean;
};
export type ModelOAuthConnections = Record<ModelOAuthProvider, ModelOAuthStatus>;

export type ModelSelection = { profile: string; model: string };
export const MODEL_API_PROVIDERS = [
  'openai', 'anthropic', 'google', 'deepseek', 'mistral', 'xai', 'openai-compatible', 'ollama',
] as const;
export type ModelApiProvider = typeof MODEL_API_PROVIDERS[number];
export const ModelIdSchema = z.string().trim().min(1).max(256)
  .refine(name => !name.startsWith('-') && !/[\0\r\n]/.test(name));
export function requiresModelApiKey(provider: string) {
  return provider !== 'ollama' && provider !== 'openai-compatible';
}

export function modelApiBaseURL(provider: ModelApiProvider, value: string) {
  return value.trim() || (provider === 'ollama' ? 'http://localhost:11434' : undefined);
}

export function isModelApiURL(provider: ModelApiProvider, value: string) {
  if (!value) return provider !== 'openai-compatible';
  if (!/^https?:\/\//i.test(value) || /[\s\\?#]/.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password && (url.protocol === 'https:' ||
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
  } catch {
    return false;
  }
}

export const ModelApiEditSchema = z.object({
  action: z.enum(['createApi', 'editApi']),
  revision: z.string(),
  id: z.string().trim().min(1).max(80).regex(/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u)
    .refine(id => !Object.hasOwn(Object.prototype, id)),
  provider: z.enum(MODEL_API_PROVIDERS),
  baseURL: z.string().trim().max(2048),
  model: ModelIdSchema,
  apiKey: z.string().trim().min(1).max(8192).regex(/^[\x21-\x7e]+$/).optional(),
  makeDefault: z.boolean(),
}).strict();
export type ModelApiEdit = z.infer<typeof ModelApiEditSchema>;
export type ModelRouteView = ModelSelection & {
  task: string;
  locked: boolean;
  source: 'default' | 'inherit' | 'custom' | 'partial' | 'off';
};
export interface ModelProfileView {
  id: string;
  provider: string;
  connection?: ModelAccount;
  oauth?: ModelOAuthProvider;
  missingKey?: boolean;
  /** 仅页面管理的 API 提供可编辑字段，不包含任何密钥值。 */
  api?: { provider: ModelApiProvider; baseURL: string; model: string; hasKey: boolean };
  models: string[];
}
export interface ModelSettings {
  exists: boolean;
  revision: string;
  profiles: ModelProfileView[];
  routes: ModelRouteView[];
}
export type ModelEdit = { revision: string; task: string; selection: ModelSelection | null };
