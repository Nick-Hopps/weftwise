import { copyLiteralContext } from '../sources/numeric-boundary';
import { SourceInputError } from '../sources/source-input-error';
import { chunkText, sourceKindFor, type SourceChunk } from '../sources/source-chunker';
import { cleanSourceText, cleanerKindFor } from '../sources/source-cleaner';
import type { ChunkRef, StoredChunk } from '../agents/types';
import type { CheckpointProgress } from '@/lib/contracts';

/** inline / map 路径分界（token）；超过则插入 map 摘要步 */
export const PLAN_INLINE_THRESHOLD = 25_000;
/**
 * 大路径全文处理倍率：map 步通读全文一遍（输入≈totalTokens），writer 步再按
 * planner 的 sourceRefs 从 chunkStore 二次读相关全文（最坏≈再读一遍）≈ 2× totalTokens，
 * 余下 0.3× 给两遍读各自的输出与 slack。旧值 1.2× 只建模 map 输入、漏算 writer 二次读，
 * 导致书本级文档预检放行后运行期爆 maxTokensPerJob。
 */
const MAP_REDUCE_TOKEN_FACTOR = 2.3;
/**
 * 每块的固定开销（与全文输入正交，计输出与重复读）：summarizer 系统提示（~250）
 * + 摘要输出（实测 ~700/块；不封顶——封顶会截断 structured-output 产生残缺 JSON）
 * + planner 复读该摘要（~700）。摘要输出被算两次（map 写 + planner 读），含余量取 1500。
 */
const PER_CHUNK_OVERHEAD_TOKENS = 1_500;
/** planner / writers / reviewer 的预留 token */
const PIPELINE_RESERVE_TOKENS = 60_000;
/**
 * 内容阶段倍率：讲解模式下每页要经 writer（产讲解长文）→ enricher（读全文+叠脚手架）
 * → verifier（读全文+核查改写）三次"读全文+产全文"，且每页正文显著长于旧忠实模式
 *（writer 引入自有知识讲解）。每页正文被读写约 3 遍、每遍体量更大，故按 5× 内容计；
 * inline 路径直接 ×5，大路径在 MAP_REDUCE_TOKEN_FACTOR 之上再叠加内容阶段。
 */
const CONTENT_STAGE_FACTOR = 5;
/**
 * fanout（writer/enricher/verifier 等逐页阶段）占总估算的份额；与 reduceCostForResume
 * 折减、estimatePerPageTokens 预扣共用同一常量，避免两套估算体系互相漂移。
 */
const FANOUT_SHARE = 0.6;

export interface PreparedSourceInput {
  sourceId: string;
  filename: string;
  cleanText: string;
  /** 已确认的研究简报是原始指令，文件扩展名不能决定其清洗方式。 */
  isPrompt?: boolean;
}

export interface PreparedIngest {
  chunkStore: Map<string, StoredChunk>;
  chunkRefs: ChunkRef[];
  outline: string;
  totalTokens: number;
  chunkCount: number;
  /** 按源聚合的原始 chunk（供 source-store 持久化） */
  chunksBySource: Record<string, SourceChunk[]>;
}

/** 解析期确定性准备：预清洗 → 切块 → 构建 chunkStore / chunkRefs / outline。零 token。 */
export function prepareIngest(sources: PreparedSourceInput[]): PreparedIngest {
  // 重复 sourceId 会让 chunkStore key 互相覆盖、chunksBySource 静默丢数据，直接 fail-fast
  const seen = new Set<string>();
  for (const src of sources) {
    if (seen.has(src.sourceId)) throw new SourceInputError(`Duplicate sourceId: ${src.sourceId}`);
    seen.add(src.sourceId);
  }

  const chunkStore = new Map<string, StoredChunk>();
  const chunkRefs: ChunkRef[] = [];
  const outlineLines: string[] = [];
  const chunksBySource: Record<string, SourceChunk[]> = {};
  let totalTokens = 0;

  for (const src of sources) {
    // URL 身份和快照统一用 .html 名字，实际可能为纯文本。网页已经取文，不能再按 Markdown 压缩代码空行。
    const cleaned = src.isPrompt || /\.html?$/i.test(src.filename)
      ? src.cleanText : cleanSourceText(src.cleanText, cleanerKindFor(src.filename));
    const chunks = chunkText(cleaned, sourceKindFor(src.filename));
    chunksBySource[src.sourceId] = chunks;
    for (const c of chunks) {
      const key = `${src.sourceId}:${c.id}`;
      chunkStore.set(key, copyLiteralContext(c, { sourceId: src.sourceId, id: c.id, heading: c.heading, text: c.text }));
      chunkRefs.push({ key, sourceId: src.sourceId, id: c.id, heading: c.heading, content: '' });
      // heading 为空（plain 源）回退块首行截断作 pseudo-outline 条目
      outlineLines.push(`- [${key}] ${c.heading || firstLineOf(c.text)}`);
      totalTokens += c.tokenCount;
    }
  }

  return {
    chunkStore,
    chunkRefs,
    outline: outlineLines.join('\n'),
    totalTokens,
    chunkCount: chunkRefs.length,
    chunksBySource,
  };
}

/** 小路径：content 直接填全文。 */
export function fillInlineContent(
  chunkRefs: ChunkRef[],
  chunkStore: Map<string, StoredChunk>,
): ChunkRef[] {
  return chunkRefs.map((ref) => ({ ...ref, content: chunkStore.get(ref.key)?.text ?? '' }));
}

export function isInlinePath(totalTokens: number): boolean {
  return totalTokens <= PLAN_INLINE_THRESHOLD;
}

/** 粗粒度成本上界（宁可保守），用于流水线启动前的预算预检。 */
export function estimateIngestCost(totalTokens: number, chunkCount: number, inline: boolean): number {
  if (inline) return totalTokens * CONTENT_STAGE_FACTOR + PIPELINE_RESERVE_TOKENS;
  return (
    Math.round(totalTokens * (MAP_REDUCE_TOKEN_FACTOR + CONTENT_STAGE_FACTOR)) +
    chunkCount * PER_CHUNK_OVERHEAD_TOKENS +
    PIPELINE_RESERVE_TOKENS
  );
}

/**
 * 取文本首行并截断到 60 个 code point。
 * 截断本体必须按 code point：UTF-16 slice 可能切断 emoji 代理对产生孤立 surrogate，
 * 经 JSON.stringify 会变成 RFC 8259 无效的 \uXXXX 转义，provider 端会拒绝整个请求。
 * 外层 line.length（code unit）只是触发条件，宁可多触发，不影响正确性。
 */
function firstLineOf(text: string): string {
  const line = text.trimStart().split('\n', 1)[0] ?? '';
  return line.length > 60 ? `${Array.from(line).slice(0, 60).join('')}…` : line;
}

/**
 * 恢复态预算折减：full 估算按已写页比例扣减 fanout 占比。
 * 仅在 plan 已缓存（totalPages 已知）时折减；保守只折减 writer fanout 这一主成本
 * （估为整体 60%），map/planner/reserve 不折减——宁可少减不致放行后运行期爆预算。
 */
export function reduceCostForResume(fullEstimate: number, progress: CheckpointProgress): number {
  if (!progress.plan || !progress.totalPages || progress.totalPages <= 0) return fullEstimate;
  const doneFraction = Math.min(1, progress.writerPages / progress.totalPages);
  return Math.round(fullEstimate * (1 - FANOUT_SHARE * doneFraction));
}

/**
 * T1.5：单页 token 预扣估算。fanout（writer/enricher/verifier）总成本按
 * `fullEstimate * FANOUT_SHARE` 折算，再摊到每页——与 reduceCostForResume 用
 * 同一份额常量，不新造第二套估算体系。pageCount<=0 时退化为整份估算（保守）。
 */
export function estimatePerPageTokens(fullEstimate: number, pageCount: number): number {
  if (pageCount <= 0) return fullEstimate;
  return Math.max(1, Math.round((fullEstimate * FANOUT_SHARE) / pageCount));
}

export interface IngestSourceRef {
  sourceId: string;
  filename: string;
}

/** 按 planner 的 sourceRefs 把页归属到 source；没标注 refs 的页保守归属全部 source。 */
export function attributePagesToSources(
  planPages: Array<{ slug: string; sourceRefs?: Array<{ sourceId: string }> }>,
  sources: IngestSourceRef[],
  committedSlugs?: Iterable<string>,
): Record<string, string[]> {
  const committed = committedSlugs ? new Set(committedSlugs) : null;
  const known = new Set(sources.map((source) => source.sourceId));
  const bySource: Record<string, string[]> = Object.fromEntries(sources.map((source) => [source.sourceId, []]));
  for (const page of planPages) {
    if (committed && !committed.has(page.slug)) continue;
    const refs = (page.sourceRefs ?? []).map((ref) => ref.sourceId).filter((id) => known.has(id));
    const targets = refs.length > 0 ? new Set(refs) : known;
    for (const sourceId of targets) {
      if (!bySource[sourceId].includes(page.slug)) bySource[sourceId].push(page.slug);
    }
  }
  return bySource;
}

export function parseMultiSources(value: unknown): IngestSourceRef[] | null {
  if (value === undefined) return null;
  if (
    !Array.isArray(value)
    || value.length === 0
    || !value.every(
      (entry) => typeof entry === 'object' && entry !== null
        && typeof (entry as IngestSourceRef).sourceId === 'string' && (entry as IngestSourceRef).sourceId
        && typeof (entry as IngestSourceRef).filename === 'string' && (entry as IngestSourceRef).filename,
    )
  ) {
    throw new Error('Ingest job sources must be a non-empty array of { sourceId, filename }');
  }
  const ids = new Set((value as IngestSourceRef[]).map((entry) => entry.sourceId));
  if (ids.size !== value.length) throw new Error('Ingest job sources contain duplicate sourceId');
  return (value as IngestSourceRef[]).map(({ sourceId, filename }) => ({ sourceId, filename }));
}
