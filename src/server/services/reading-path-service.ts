/**
 * 主题学习路线：排序摘要生成 + 清单计算。
 *
 * 单一数据模型（主题级有序清单），规模只决定新页的插入策略：
 * - 页数 ≤ n：整体重排（带当前顺序、要求最小改动）；
 * - 否则按批锚点插入：旧序标题全景放得下就给全景，放不下用检索候选（中文 FTS 召回弱，
 *   召回不足用旧序末尾补足）；每批新页的 token 开销计入输入预算，批大小受输出预算约束；
 * - 全部是新页且超过 n（回填 / 首次）：先对前 n 篇整体重排播种，其余分批插入；
 * - 预算为零（maxTokens 挤占整个窗口）：不调 LLM，确定性追加并告警。
 * 所有 LLM 输出都经 order.ts 确定性修复。见 docs/specs/2026-09-28-reading-path.md。
 */
import { createHash } from 'node:crypto';
import { NoObjectGeneratedError } from 'ai';
import type { IngestCheckpoint } from '@/server/agents/types';
import type { Subject } from '@/lib/contracts';
import { mapConcurrent } from '@/lib/concurrency';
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
import { computeCapacity, type Capacity } from '@/server/reading-path/capacity';
import { applyPlacements, pruneOrder, repairOrder, type Placement } from '@/server/reading-path/order';

const SUMMARY_TASK = 'reading-path:summary';
const ORDER_TASK = 'reading-path:order';
export const SUMMARY_CONCURRENCY = 4;
/** 缺 pathSummary 时兜底文本里 summary 的截断长度（字符） */
const FALLBACK_SUMMARY_CHARS = 80;
/** 每个 prompt 条目行额外的换行 token */
const LINE_OVERHEAD_TOKENS = 1;

export type ReadingPathMode = 'none' | 'fallback' | 'full' | 'title' | 'retrieval';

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
  assertCanDispatch?: () => void;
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

/** 输出里 reasoning 占比达到该阈值即视为「思考耗尽了预算」 */
const REASONING_EXHAUSTED_SHARE = 0.9;

/**
 * 推理模型的思考 token 计入 maxOutputTokens：思考吃光预算时可见输出为空，AI SDK 只报 JSON 解析失败。
 * 识别这种情况并改写成可操作的错误（原错误挂 cause）；其他错误原样返回。
 */
export function explainReasoningExhaustion(err: unknown, task: string): unknown {
  if (!NoObjectGeneratedError.isInstance(err) || err.finishReason !== 'length') return err;
  const output = err.usage?.outputTokens ?? 0;
  const reasoning = err.usage?.reasoningTokens ?? 0;
  if (output === 0 || reasoning < output * REASONING_EXHAUSTED_SHARE) return err;
  return new Error(
    `${task}: the model spent ${reasoning}/${output} output tokens on reasoning and returned no usable answer; ` +
      `raise maxTokens of ${task} or lower its reasoning effort via providerOptions (e.g. deepseek.reasoningEffort: "low")`,
    { cause: err },
  );
}

async function callOrderModel<T>(...args: Parameters<typeof generateStructuredOutput<T>>): Promise<T> {
  try {
    return await generateStructuredOutput<T>(...args);
  } catch (err) {
    throw explainReasoningExhaustion(err, ORDER_TASK);
  }
}

/**
 * 摘要只作排序元数据：模型偶尔从正文抄 `[[target|alias]]` 进来（实测），确定性还原为纯文本——
 * 有别名取别名，否则取去掉 subject 前缀与锚点的 target。
 */
function stripWikiLinks(text: string): string {
  return text.replace(/\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g, (_m, target: string, alias?: string) => {
    if (alias?.trim()) return alias.trim();
    const page = target.split('#')[0];
    return page.slice(page.lastIndexOf(':') + 1).trim();
  });
}

/** 模型可能回显展示格式（`slug [NEW]`）或多余空白：规整回真实 slug */
function normalizeSlug(raw: string): string {
  return raw.trim().replace(/\s*\[NEW\]$/i, '').trim();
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

  // 无新页、或只有一篇页面：顺序无需模型判断
  if (newSlugs.length === 0 || pages.length <= 1) {
    return { order: repairOrder(previous, allSlugs, previous, titleOf), mode: 'none', warnings: [] };
  }

  const ctx = promptContext(subject, input.language);
  const route = resolveTask(ORDER_TASK);
  const fullLine = (slug: string) => `- ${slug} [NEW] | ${titleOf(slug)} | ${routingText(bySlug.get(slug)!)}`;
  const titleLine = (slug: string) => `- ${slug} | ${titleOf(slug)}`;
  const fullTokens = new Map(allSlugs.map((s) => [s, countTokens(fullLine(s)) + LINE_OVERHEAD_TOKENS]));
  const titleTokens = new Map(allSlugs.map((s) => [s, countTokens(titleLine(s)) + LINE_OVERHEAD_TOKENS]));
  const capacity = computeCapacity({
    maxTokens: route.maxTokens,
    contextWindow: route.contextWindow,
    fullRerankLimit: route.fullRerankLimit,
    fixedPromptTokens: Math.max(
      countTokens(FULL_ORDER_SYSTEM_PROMPT) +
        countTokens(buildFullOrderUserPrompt({ currentOrder: [], items: [], newSlugs: [] }, ctx)),
      countTokens(PLACEMENT_SYSTEM_PROMPT) +
        countTokens(buildPlacementUserPrompt({ anchors: [], newItems: [] }, ctx)),
    ),
    fullItemTokens: allSlugs.map((s) => fullTokens.get(s)!),
    titleItemTokens: allSlugs.map((s) => titleTokens.get(s)!),
    slugTokens: allSlugs.map((s) => countTokens(JSON.stringify(s)) + 1),
  });
  const callOptions = {
    usageSubjectId: subject.id, abortSignal, schemaRetries: 2, assertCanDispatch: input.assertCanDispatch,
  };
  const warnings: string[] = [];

  const fullRerank = async (slugs: readonly string[], currentOrder: readonly string[], fresh: readonly string[]) => {
    const result = await callOrderModel(
      ORDER_TASK,
      FullOrderSchema,
      FULL_ORDER_SYSTEM_PROMPT,
      buildFullOrderUserPrompt(
        {
          currentOrder,
          items: slugs.map((s) => ({ slug: s, title: titleOf(s), pathSummary: routingText(bySlug.get(s)!) })),
          newSlugs: fresh,
        },
        ctx,
      ),
      {},
      callOptions,
    );
    const proposed = result.order.map(normalizeSlug);
    const scope = new Set(slugs);
    const kept = new Set(proposed.filter((s) => scope.has(s)));
    const repairedCount = slugs.filter((s) => !kept.has(s)).length;
    if (repairedCount > 0) {
      warnings.push(`reading-path: model order omitted ${repairedCount} page(s); repaired deterministically`);
    }
    return repairOrder(proposed, slugs, currentOrder, titleOf);
  };

  if (pages.length <= capacity.n) {
    return { order: await fullRerank(allSlugs, oldOrder, newSlugs), mode: 'full', warnings };
  }

  if (capacity.inputBudget === 0 || capacity.placementCap === 0 || capacity.nTitle === 0) {
    warnings.push(
      'reading-path: no token budget left for ordering (check contextWindow / maxTokens of reading-path:order); new pages appended by title',
    );
    return { order: repairOrder(oldOrder, allSlugs, previous, titleOf), mode: 'fallback', warnings };
  }

  let order = [...oldOrder];
  let pending = [...newSlugs];
  // 全部是新页：先对前 n 篇整体重排播种，给后续插入一个有意义的锚点序列
  if (order.length === 0) {
    const seed = pending.slice(0, Math.max(1, capacity.n));
    order = seed.length >= 2 ? await fullRerank(seed, [], seed) : [...seed];
    pending = pending.slice(seed.length);
  }

  let usedRetrieval = false;
  while (pending.length > 0) {
    input.assertCanDispatch?.();
    const titleCost = order.reduce((sum, s) => sum + titleTokens.get(s)!, 0);
    const useTitle = titleCost < capacity.inputBudget * 0.5 || order.length <= capacity.k;
    let anchors: string[];
    let anchorCost: number;
    const batch: string[] = [];
    if (useTitle) {
      anchors = order;
      anchorCost = titleCost;
      fillBatch(batch, pending, anchorCost, capacity, fullTokens);
    } else {
      usedRetrieval = true;
      // 先按检索候选的最大开销定批，再为这批检索锚点
      const retrievalCost = capacity.k * Math.max(...order.map((s) => titleTokens.get(s)!));
      fillBatch(batch, pending, retrievalCost, capacity, fullTokens);
      anchors = await retrievalAnchors(
        subject.id, batch.map((s) => ({ slug: s, title: titleOf(s), pathSummary: routingText(bySlug.get(s)!) })),
        order, capacity.k, input.assertCanDispatch,
      );
      if (anchors.length < Math.min(capacity.k, order.length)) {
        warnings.push('reading-path: retrieval returned too few candidates; padded with the tail of the current order');
      }
      anchorCost = anchors.reduce((sum, s) => sum + titleTokens.get(s)!, 0);
    }
    pending = pending.slice(batch.length);

    const batchSet = new Set(batch);
    const anchorSet = new Set(anchors);
    const result = await callOrderModel(
      ORDER_TASK,
      PlacementSchema,
      PLACEMENT_SYSTEM_PROMPT,
      buildPlacementUserPrompt(
        {
          anchors: anchors.map((slug) => ({ slug, title: titleOf(slug) })),
          newItems: batch.map((slug) => ({ slug, title: titleOf(slug), pathSummary: routingText(bySlug.get(slug)!) })),
        },
        ctx,
      ),
      {},
      callOptions,
    );
    const placements: Placement[] = result.placements
      .map((p) => ({ slug: normalizeSlug(p.slug), after: p.after === null ? null : normalizeSlug(p.after) }))
      .filter((p) => batchSet.has(p.slug));
    const placed = applyPlacements(order, placements, anchorSet);
    warnings.push(...placed.warnings);
    order = placed.order;
    const missing = batch.filter((s) => !order.includes(s)).sort((a, b) => titleOf(a).localeCompare(titleOf(b)));
    if (missing.length > 0) {
      warnings.push(`reading-path: model skipped ${missing.length} new page(s); appended to the end`);
      order.push(...missing);
    }
  }

  return { order: repairOrder(order, allSlugs, previous, titleOf), mode: usedRetrieval ? 'retrieval' : 'title', warnings };
}

/** 按剩余输入预算与输出批上限装一批新页；至少装一篇，保证循环推进 */
function fillBatch(
  batch: string[],
  pending: readonly string[],
  anchorCost: number,
  capacity: Capacity,
  fullTokens: ReadonlyMap<string, number>,
): void {
  let cost = anchorCost;
  for (const slug of pending) {
    if (batch.length >= capacity.placementCap) break;
    const itemCost = fullTokens.get(slug)!;
    if (batch.length > 0 && cost + itemCost > capacity.inputBudget) break;
    batch.push(slug);
    cost += itemCost;
  }
}

/** 检索候选锚点：各新页召回的旧页并集；不足 k 时用旧序末尾补足；按当前顺序排列 */
async function retrievalAnchors(
  subjectId: string,
  newItems: readonly { slug: string; title: string; pathSummary: string }[],
  order: readonly string[],
  k: number,
  assertCanDispatch?: () => void,
): Promise<string[]> {
  const orderSet = new Set(order);
  const picked = new Set<string>();
  for (const item of newItems) {
    if (picked.size >= k) break;
    assertCanDispatch?.();
    const hits = await hybridRankSlugs(subjectId, `${item.title} ${item.pathSummary}`, k, assertCanDispatch);
    for (const slug of hits) {
      if (picked.size >= k) break;
      if (orderSet.has(slug)) picked.add(slug);
    }
  }
  for (let i = order.length - 1; i >= 0 && picked.size < k; i--) picked.add(order[i]);
  return order.filter((slug) => picked.has(slug));
}

export interface GeneratePathSummariesOptions {
  language: string;
  checkpoint?: IngestCheckpoint['pathSummaries'];
  assertCanDispatch?: () => void;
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
  await mapConcurrent(pages, SUMMARY_CONCURRENCY, async (page, _index, checkStopped) => {
    options.abortSignal?.throwIfAborted();
    const assertCanDispatch = () => {
      checkStopped();
      options.assertCanDispatch?.();
    };
    assertCanDispatch();
    const prompt = buildPathSummaryUserPrompt({ title: page.title, body: page.body }, ctx);
    // 提示会截断长文。校验包含完整正文，避免只改了文末仍命中旧摘要。
    const inputHash = options.checkpoint && createHash('sha256')
      .update(JSON.stringify([PATH_SUMMARY_SYSTEM_PROMPT, prompt, options.language]))
      .update(page.body).digest('hex');
    const cached = inputHash && options.checkpoint?.get(page.slug, inputHash);
    if (cached) {
      out.set(page.slug, cached);
      return;
    }
    let note: string;
    try {
      const result = await generateStructuredOutput(
        SUMMARY_TASK,
        PathSummarySchema,
        PATH_SUMMARY_SYSTEM_PROMPT,
        prompt,
        {},
        {
          usageSubjectId: subject.id, abortSignal: options.abortSignal, schemaRetries: 2,
          assertCanDispatch: options.assertCanDispatch ? assertCanDispatch : undefined,
        },
      );
      options.abortSignal?.throwIfAborted();
      note = stripWikiLinks(result.pathSummary).trim();
    } catch (err) {
      if (options.abortSignal?.aborted) throw err;
      assertCanDispatch();
      const explained = explainReasoningExhaustion(err, SUMMARY_TASK);
      options.onWarning?.(
        `reading-path: failed to generate path summary for "${page.slug}": ${explained instanceof Error ? explained.message : String(explained)}`,
      );
      return;
    }
    if (note) {
      // 轮次失效时断点写入会抛 AgentCancelled，不能按模型失败降级。
      if (inputHash) options.checkpoint?.put(page.slug, inputHash, note);
      out.set(page.slug, note);
    }
  });
  return out;
}
