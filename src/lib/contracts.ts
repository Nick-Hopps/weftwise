import { z } from 'zod';

export type SubjectId = string;

/** 每个 subject 独立的增益强度（ingest/re-enrich 读取）。`off` = 退回纯忠实层。 */
export type AugmentationLevel = 'off' | 'light' | 'standard' | 'deep';
export const DEFAULT_AUGMENTATION_LEVEL: AugmentationLevel = 'standard';

export interface Subject {
  id: SubjectId;
  slug: string;
  name: string;
  description: string;
  augmentationLevel: AugmentationLevel;
  createdAt: string;
  updatedAt: string;
}

/** `GET /api/subjects` 列表项：Subject 摘要 + 页面计数 */
export interface SubjectListEntry {
  id: SubjectId;
  slug: string;
  name: string;
  description: string;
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
  type: 'ingest' | 'lint' | 'save-to-wiki' | 'embed-index' | 'curate' | 're-enrich' | 'fix' | 'research' | 'research-import' | 'image-insert' | 'card-image';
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

export interface IngestResult {
  pagesCreated: string[];
  pagesUpdated: string[];
  linksAdded: number;
  commitSha: string;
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

/** 用户提问显式携带的正文引用；页面身份由服务端当前 Subject/page 补全。 */
export interface UserMessageReference {
  pageSlug: string;
  /** 发送时的页面标题快照；旧消息缺失时由客户端回退到 slug。 */
  pageTitle?: string;
  subjectSlug: string;
  section: string | null;
  excerpt: string;
}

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
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed';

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
  error: { code?: string; message: string } | null;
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
  type: 'broken-link' | 'orphan' | 'missing-frontmatter' | 'stale-source' | 'contradiction' | 'missing-crossref' | 'coverage-gap' | 'orphan-source' | 'thin-page';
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

/** Fix/Curate 完成后用于定向协调原 Health 快照的 lint 验证上下文。 */
export interface LintVerificationRequest {
  baselineLintJobId: string;
  remediationJobId: string;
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

export interface HealthSnapshot extends LintLatestResult {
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

export interface PostconditionReport {
  status: 'clean' | 'residual';
  checkedAt: string;
  scope: PostconditionScope;
  residualFindings: PostconditionFinding[];
  semanticStatus: PostconditionSemanticStatus;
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
  /** 受 Saga 管理但不属于页面索引的 vault 辅助文件（当前仅 source sidecar）。 */
  auxiliary?: boolean;
  auxiliaryKind?: 'source-sidecar' | 'asset';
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

export type SelectionSourceKind = 'canonical' | 'reshape';

/** 阅读页选区绑定的顶层 Markdown 块范围；page/subject 由当前请求上下文注入。 */
export interface SelectionAnchorInput {
  sourceKind: SelectionSourceKind;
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

export const PersistedMarkdownBlockAnchorSchema = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  markdown: z.string().min(1),
  prefix: z.string(),
  suffix: z.string(),
  quote: z.string().trim().min(1),
  section: z.string().trim().min(1).nullable(),
}).strict().refine((anchor) => anchor.end > anchor.start, {
  message: 'anchor end must be after start',
  path: ['end'],
});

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
  | { operation: 'workflow-research-start'; payload: { topic: string } }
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

/** Wiki 阅读正文的全局字号；16px 与功能引入前的固定样式一致。 */
export const DEFAULT_BODY_FONT_SIZE = 16;
export const BodyFontSizeSchema = z.number().int().min(14).max(22);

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

export const WebSearchProviderSchema = z.enum(['tavily']);
// 允许空串：空 = 未配置 / 关闭联网核查（优雅降级纯自检）
export const WebSearchApiKeySchema = z.string().trim().max(200);
export const WebSearchMaxResultsSchema = z.number().int().min(1).max(10);

export type WebSearchProvider = z.infer<typeof WebSearchProviderSchema>;

// ── P5 维护层：维护设置 ────────────────────────────────────────────────────
// maintenanceEnabled 默认 false：维护层默认关闭，避免静默烧 token。
// maintenanceLastSweepAt 是运行态内部时间戳，不进 AppSettings（仅 settings-repo 内部读写）。

export const DEFAULT_MAINTENANCE_ENABLED = false;
export const DEFAULT_MAINTENANCE_SWEEP_INTERVAL_HOURS = 24;
export const DEFAULT_MAINTENANCE_MAX_PAGES_PER_SWEEP = 5;

export const MaintenanceEnabledSchema = z.boolean();
export const MaintenanceSweepIntervalHoursSchema = z.number().int().min(1).max(168);
export const MaintenanceMaxPagesPerSweepSchema = z.number().int().min(1).max(50);
export const MaintenanceScopeSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('all') }),
  z.object({
    mode: z.literal('subjects'),
    subjectIds: z.array(z.string().trim().min(1)).min(1).superRefine((ids, ctx) => {
      if (new Set(ids).size !== ids.length) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Subject IDs must be unique' });
      }
    }),
  }),
]);

export type MaintenanceScope = z.infer<typeof MaintenanceScopeSchema>;
export const DEFAULT_MAINTENANCE_SCOPE: MaintenanceScope = { mode: 'all' };

/** 到期页面明细条目（`GET /api/maintenance/due-pages`）；口径与 countDue/sweep 一致。 */
export interface MaintenanceDuePage {
  subjectId: string;
  subjectSlug: string;
  subjectName: string;
  slug: string;
  /** pages 表标题；maturity 孤儿行（页已删未 prune）为 null，UI 回退显示 slug。 */
  title: string | null;
  nextDueAt: string;
  priority: number;
  state: MaturityState;
}

export interface MaintenanceDuePagesResult {
  /** 与 status 的 dueCount 同口径的全量数（可能大于 entries 长度）。 */
  total: number;
  /** 按 priority DESC, next_due_at ASC 排序，最多 limit 条。 */
  entries: MaintenanceDuePage[];
  /** 服务端单次返回上限，供 UI 判断截断。 */
  limit: number;
}

/** 维护层只读运行态（`GET /api/maintenance/status`）；非设置，故不进 AppSettings。 */
export interface MaintenanceStatus {
  enabled: boolean;
  /** 上次 sweep 时间（ISO）；从未扫描为 null。 */
  lastSweepAt: string | null;
  sweepIntervalHours: number;
  /** 当前维护范围内到期且未毕业的页数（与 sweep 同口径）。 */
  dueCount: number;
}

export interface AppSettings {
  wikiLanguage: string;
  bodyFontSize: number;
  agentMaxSteps: number;
  agentMaxTokensPerJob: number;
  agentMaxParallelSubAgents: number;
  agentTaskRouterMode: AgentTaskRouterMode;
  agentAutoCurate: boolean;
  ingestConcurrency: number;
  webSearchProvider: WebSearchProvider;
  webSearchApiKey: string;
  webSearchMaxResults: number;
  maintenanceEnabled: boolean;
  maintenanceScope: MaintenanceScope;
  maintenanceSweepIntervalHours: number;
  maintenanceMaxPagesPerSweep: number;
}

export const AppSettingsSchema = z.object({
  wikiLanguage: WikiLanguageSchema,
  bodyFontSize: BodyFontSizeSchema,
  agentMaxSteps: AgentMaxStepsSchema,
  agentMaxTokensPerJob: AgentMaxTokensPerJobSchema,
  agentMaxParallelSubAgents: AgentMaxParallelSubAgentsSchema,
  agentTaskRouterMode: AgentTaskRouterModeSchema,
  agentAutoCurate: AgentAutoCurateSchema,
  ingestConcurrency: IngestConcurrencySchema,
  webSearchProvider: WebSearchProviderSchema,
  webSearchApiKey: WebSearchApiKeySchema,
  webSearchMaxResults: WebSearchMaxResultsSchema,
  maintenanceEnabled: MaintenanceEnabledSchema,
  maintenanceScope: MaintenanceScopeSchema,
  maintenanceSweepIntervalHours: MaintenanceSweepIntervalHoursSchema,
  maintenanceMaxPagesPerSweep: MaintenanceMaxPagesPerSweepSchema,
});

// ── P5 维护层：页面成熟度 ──────────────────────────────────────────────────

// 注：'dormant' 当前为保留/未使用状态。nextMaturity 仅发出 'active'/'graduated'，
// bumpNeighbor 也始终复活为 'active'。为未来冬眠模式预留，暂不从联合类型中移除。
export type MaturityState = 'active' | 'dormant' | 'graduated';

/** 每页成熟度（维护层 P5）。spacing 阶梯由 maintenance-policy 推进。 */
export interface PageMaturity {
  subjectId: SubjectId;
  slug: string;
  passes: number;
  lastEnrichedAt: string | null;
  intervalDays: number;
  nextDueAt: string;
  state: MaturityState;
  priority: number;
  updatedAt: string;
}

// ── Cognitive Lens（读时内容重塑）─────────────────────────────────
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
  | 'reshape-request'   // 重塑请求
  | 'page-read'         // 滚动到底 + 停留 ≥30s
  | 'concept-unknown';  // 重塑版里的「这个我其实不懂」（由地图纠错入口写入）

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

/**
 * 只有这两种证据说的是「讲法」，其余说的是「掌握度」。
 * 风格 reducer 必须按显式白名单筛选——若 `quiz-wrong` / `selection-ask` 混进来，
 * 读者每答错一道题就把全库 readingLevel 往下推一格。
 */
export const STYLE_BEARING_EVIDENCE_KINDS: readonly EvidenceKind[] = [
  'self-report-hard',
  'self-report-easy',
];

// ── 深入解释卡片（P2：选区定向深挖的暂存区，可编辑、可并入正文）────────────
export type ExplainCardStatus = 'generating' | 'ready' | 'failed' | 'merged';

export interface ExplainCard {
  id: string;
  subjectId: string;
  pageSlug: string;
  anchor: PersistedMarkdownBlockAnchor;
  quote: string;
  section: string | null;
  contentMd: string;
  status: ExplainCardStatus;
  collapsed: boolean;
  createdAt: string;
  updatedAt: string;
}

export type MasteryState = 'unknown' | 'exposed' | 'mastered' | 'struggling';
export type MasteryConfidence = 'none' | 'low' | 'high';

export interface EvidenceRow {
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

/** Usage 统计时间窗。 */
export type UsageWindow = '7d' | '30d' | 'all';

/** GET /api/usage 聚合行：按 (task, model) 分组。 */
export interface UsageSummaryRow {
  task: string;
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
}
