/**
 * 主题学习路线：排序摘要生成 + 清单计算。
 *
 * 单一数据模型（主题级有序清单），规模只决定新页的插入策略：
 * - 页数 ≤ n：整体重排（带当前顺序、要求最小改动）；
 * - 旧页 ≤ nTitle：标题级全景锚点插入；
 * - 否则：检索候选锚点插入（中文 FTS 召回弱，召回不足用旧序末尾补足）。
 * 所有 LLM 输出都经 order.ts 确定性修复。见 docs/specs/2026-09-28-reading-path.md。
 */
import type { Subject } from '@/lib/contracts';
import { generateStructuredOutput } from '@/server/llm/provider-registry';
import { resolveTask } from '@/server/llm/task-router';
import type { PromptContext } from '@/server/llm/prompts/prompt-context';
import {
  buildFullOrderUserPrompt,
  buildPathSummaryUserPrompt,
  buildPlacementUserPrompt,
  FULL_ORDER_SYSTEM_PROMPT,
  FullOrderSchema,
  PATH_SUMMARY_SYSTEM_PROMPT,
  PathSummarySchema,
  PLACEMENT_SYSTEM_PROMPT,
  PlacementSchema,
} from '@/server/llm/prompts/reading-path-prompt';
import { hybridRankSlugs } from '@/server/search/hybrid-retrieval';
import { countTokens } from '@/server/sources/source-chunker';
import { computeCapacity } from '@/server/reading-path/capacity';
import { applyPlacements, pruneOrder, repairOrder } from '@/server/reading-path/order';

const SUMMARY_TASK = 'reading-path:summary';
const ORDER_TASK = 'reading-path:order';
const SUMMARY_CONCURRENCY = 4;
/** 缺 pathSummary 时兜底文本里 summary 的截断长度（字符） */
const FALLBACK_SUMMARY_CHARS = 80;

export type ReadingPathMode = 'none' | 'full' | 'title' | 'retrieval';

export interface ReadingPathPage {
  slug: string;
  title: string;
  summary: string;
  pathSummary?: string;
}

export interface ComputeReadingPathInput {
  subject: Subject;
  language: string;
  pages: readonly ReadingPathPage[];
  previousOrder: readonly string[];
  /** 本次新建的页；不在旧清单中的页也一并视为新页 */
  newSlugs: readonly string[];
  abortSignal?: AbortSignal;
}

export interface ReadingPathResult {
  order: string[];
  mode: ReadingPathMode;
  warnings: string[];
}

function promptContext(subject: Subject, language: string): PromptContext {
  return { language, subject: { slug: subject.slug, name: subject.name, description: subject.description } };
}

function routingText(page: ReadingPathPage): string {
  const note = page.pathSummary?.trim();
  if (note) return note;
  const summary = page.summary.trim().slice(0, FALLBACK_SUMMARY_CHARS);
  return summary ? `${page.title}: ${summary}` : page.title;
}

export async function computeReadingPath(input: ComputeReadingPathInput): Promise<ReadingPathResult> {
  const { subject, pages, abortSignal } = input;
  const allSlugs = pages.map((p) => p.slug);
  const allSet = new Set(allSlugs);
  const bySlug = new Map(pages.map((p) => [p.slug, p]));
  const titleOf = (slug: string) => bySlug.get(slug)?.title ?? slug;

  const previous = pruneOrder(input.previousOrder, allSet);
  const previousSet = new Set(previous);
  const newSlugs = [
    ...new Set([
      ...input.newSlugs.filter((slug) => allSet.has(slug)),
      ...allSlugs.filter((slug) => !previousSet.has(slug)),
    ]),
  ];
  const newSet = new Set(newSlugs);
  const oldOrder = previous.filter((slug) => !newSet.has(slug));

  if (newSlugs.length === 0) {
    return { order: repairOrder(previous, allSlugs, previous, titleOf), mode: 'none', warnings: [] };
  }

  const ctx = promptContext(subject, input.language);
  const route = resolveTask(ORDER_TASK);
  const fixedPromptTokens = Math.max(
    countTokens(FULL_ORDER_SYSTEM_PROMPT) +
      countTokens(buildFullOrderUserPrompt({ currentOrder: [], items: [], newSlugs: [] }, ctx)),
    countTokens(PLACEMENT_SYSTEM_PROMPT) +
      countTokens(buildPlacementUserPrompt({ anchors: [], newItems: [] }, ctx)),
  );
  const capacity = computeCapacity({
    maxTokens: route.maxTokens,
    contextWindow: route.contextWindow,
    fullRerankLimit: route.fullRerankLimit,
    fixedPromptTokens,
    fullItemTokens: pages.map((p) => countTokens(`- ${p.slug} [NEW] | ${p.title} | ${routingText(p)}`)),
    titleItemTokens: pages.map((p) => countTokens(`- ${p.slug} | ${p.title}`)),
    slugTokens: pages.map((p) => countTokens(JSON.stringify(p.slug)) + 1),
  });
  const callOptions = { usageSubjectId: subject.id, abortSignal, schemaRetries: 2 };
  const newItems = newSlugs.map((slug) => {
    const page = bySlug.get(slug)!;
    return { slug, title: page.title, pathSummary: routingText(page) };
  });

  if (pages.length <= capacity.n) {
    const result = await generateStructuredOutput(
      ORDER_TASK,
      FullOrderSchema,
      FULL_ORDER_SYSTEM_PROMPT,
      buildFullOrderUserPrompt(
        {
          currentOrder: oldOrder,
          items: pages.map((p) => ({ slug: p.slug, title: p.title, pathSummary: routingText(p) })),
          newSlugs,
        },
        ctx,
      ),
      {},
      callOptions,
    );
    return { order: repairOrder(result.order, allSlugs, previous, titleOf), mode: 'full', warnings: [] };
  }

  const warnings: string[] = [];
  let mode: ReadingPathMode;
  let anchors: string[];
  if (oldOrder.length <= capacity.nTitle) {
    mode = 'title';
    anchors = oldOrder;
  } else {
    mode = 'retrieval';
    anchors = await retrievalAnchors(subject.id, newItems, oldOrder, capacity.k);
    if (anchors.length < Math.min(capacity.k, oldOrder.length)) {
      warnings.push(`reading-path: retrieval returned too few candidates; padded with the tail of the current order`);
    }
  }

  const anchorSet = new Set(anchors);
  const result = await generateStructuredOutput(
    ORDER_TASK,
    PlacementSchema,
    PLACEMENT_SYSTEM_PROMPT,
    buildPlacementUserPrompt({ anchors: anchors.map((slug) => ({ slug, title: titleOf(slug) })), newItems }, ctx),
    {},
    callOptions,
  );
  const placements = result.placements.filter((p) => newSet.has(p.slug));
  const placed = applyPlacements(oldOrder, placements, anchorSet);
  warnings.push(...placed.warnings);
  return { order: repairOrder(placed.order, allSlugs, previous, titleOf), mode, warnings };
}

/** 检索候选锚点：各新页召回的旧页并集；不足 k 时用旧序末尾补足；按当前顺序排列 */
async function retrievalAnchors(
  subjectId: string,
  newItems: readonly { slug: string; title: string; pathSummary: string }[],
  oldOrder: readonly string[],
  k: number,
): Promise<string[]> {
  const oldSet = new Set(oldOrder);
  const picked = new Set<string>();
  for (const item of newItems) {
    const hits = await hybridRankSlugs(subjectId, `${item.title} ${item.pathSummary}`, k);
    for (const slug of hits) if (oldSet.has(slug)) picked.add(slug);
  }
  for (let i = oldOrder.length - 1; i >= 0 && picked.size < k; i--) picked.add(oldOrder[i]);
  return oldOrder.filter((slug) => picked.has(slug));
}

export interface GeneratePathSummariesOptions {
  language: string;
  abortSignal?: AbortSignal;
  onWarning?: (message: string) => void;
}

/** 从最终正文逐页生成排序摘要；单页失败跳过并告警，已中止则上抛。 */
export async function generatePathSummaries(
  subject: Subject,
  pages: readonly { slug: string; title: string; body: string }[],
  options: GeneratePathSummariesOptions,
): Promise<Map<string, string>> {
  const ctx = promptContext(subject, options.language);
  const out = new Map<string, string>();
  let next = 0;

  const worker = async () => {
    while (next < pages.length) {
      const page = pages[next++];
      try {
        const result = await generateStructuredOutput(
          SUMMARY_TASK,
          PathSummarySchema,
          PATH_SUMMARY_SYSTEM_PROMPT,
          buildPathSummaryUserPrompt({ title: page.title, body: page.body }, ctx),
          {},
          { usageSubjectId: subject.id, abortSignal: options.abortSignal, schemaRetries: 2 },
        );
        const note = result.pathSummary.trim();
        if (note) out.set(page.slug, note);
      } catch (err) {
        if (options.abortSignal?.aborted) throw err;
        options.onWarning?.(
          `reading-path: failed to generate path summary for "${page.slug}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(SUMMARY_CONCURRENCY, pages.length) }, worker));
  return out;
}
