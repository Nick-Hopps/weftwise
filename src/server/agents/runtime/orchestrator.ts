import { copyLiteralContext } from '@/server/sources/numeric-boundary';
import { joinConcurrent, mapConcurrent, runConcurrent } from '@/lib/concurrency';
import { buildWikiPath, isCanonicalPageSlug, META_PAGE_SLUGS } from '@/server/wiki/page-identity';
import type { AgentContext, SkillTemplate } from '../types';
import { runAgentLoop, AgentCancelled, type AgentRunResult } from './agent-loop';
import { ingestPlanPageCount, InvalidIngestPlanError } from './ingest-plan';
import { runPageVerification } from './verify-page';
import { runPageSupplement } from './supplement-page';
import { reconcileMergeUpdateFidelity } from './merge-update-fidelity';
import { reconcileQuizSeparator } from './quiz-separator-guard';
import { reconcileBareCallouts, finalizeCalloutShape } from './bare-callout-guard';
import { assembleWriterPage, type WriterPlanItem } from './assemble-writer-page';
import { runSectionedWriterPage, isSectionedDeepDiveItem } from './sectioned-writer';
import { repairFigureCheckpoint, resolveFigureSlotsForPage } from './figure-slot-resolver';
import { checkSources, updatePageCitation } from './revision-sources';
import { restoreAssetImages } from './asset-image-guard';
import { createFigureAttemptBudget } from '../tools/builtin/checked-figure';

/** P4：sectioned 深挖页（大纲 + 多节调用）的 fanout 预留放大系数（C6）。 */
const SECTIONED_RESERVE_FACTOR = 3;
import { BudgetExceededError, withReservation } from './budget';
import { extractWikiLinks } from '@/server/wiki/wikilinks';
import type { ChangesetAssetEntry, ChangesetEntry } from '@/lib/contracts';

/** T2.2：fanout 每页 existingPages 检索式子集的 top-K 常量（可调）。 */
export const EXISTING_PAGES_FANOUT_TOP_K = 20;

export type PipelineStep =
  | { kind: 'sequence'; skillId: string; carryThrough?: string[]; omitFromInput?: string[]; checkpointAs?: 'plan' }
  | { kind: 'fanout'; afterEachPage?: boolean; skillId: string; fromOutput: string; checkpointAs?: 'writer-page' | 'enricher-page' | 'verifier-page'; injectPriorPageAs?: string; injectExistingPageForUpdate?: boolean; calloutGuards?: boolean; assemblePageFromText?: boolean; sectionedDeepDive?: boolean; resolveFigureSlots?: boolean; protectAssetImages?: boolean }
  | { kind: 'supplement'; skillId: string; fromOutput: string; checkpointAs?: 'supplement-page'; injectPriorPageAs?: string }
  | { kind: 'verify'; afterEachPage?: boolean; fromOutput: string; checkpointAs?: 'verifier-page'; injectPriorPageAs?: string; protectAssetImages?: boolean }
  | { kind: 'map'; skillId: string; fromOutput: string; intoOutput: string; checkpointAs?: 'chunk-summary' };

type PageStep = Extract<PipelineStep, { kind: 'fanout' | 'verify' | 'supplement' }>;
type FinalPageHandler = (
  entry: ChangesetEntry, spareSlots: number, checkStopped: () => void, stop: (error: unknown) => void,
) => void;

/** 采集任务可按计划索引暂缓同页写作。轮到本页时再取得与版本检查一致的原文。 */
export interface PageTurns {
  blocked: ReadonlySet<number>;
  refresh(): void;
  wait(): Promise<void>;
  start(index: number): Promise<{ markdown: string } | null>;
}

export class WriterConflictError extends Error {
  constructor(public readonly slug: string) {
    super(`Multiple writers produced an entry for slug: ${slug}`);
    this.name = 'WriterConflictError';
  }
}

export async function runSingle(opts: {
  skill: SkillTemplate;
  ctx: AgentContext;
  input: unknown;
}): Promise<AgentRunResult> {
  return runAgentLoop(opts);
}

export async function runPipeline(opts: {
  steps: PipelineStep[];
  resolveSkill: (id: string) => SkillTemplate;
  ctx: AgentContext;
  initialInput: unknown;
  /** 单网页重试会先重抓并清空断点，不能承诺复用本轮已经保存的分块摘要。 */
  canReuseChunkSummaries?: boolean;
  beginPages?: (slugs: string[]) => PageTurns;
  /** 仅最后一组的定稿可供后续只读工作使用。每个剩余页面保留一个名额。 */
  onFinalPage?: FinalPageHandler;
}): Promise<unknown> {
  let carry: unknown = opts.initialInput;
  // 单次任务的生图尝试额度：图位填充与 enricher 的生图工具共用同一个对象（子上下文经展开共享）。
  opts.ctx.figureBudget ??= createFigureAttemptBudget();
  const inputCtx = withSharedRetrieval(opts.ctx);
  for (let pos = 0; pos < opts.steps.length; pos++) {
    const step = opts.steps[pos];
    if (opts.ctx.cancelled()) throw new AgentCancelled();
    if (step.kind === 'sequence') {
      const skill = opts.resolveSkill(step.skillId);
      const input = step.omitFromInput && isPlainObject(carry)
        ? omitKeys(carry, step.omitFromInput)
        : carry;
      // 断点续传：planner 已缓存则跳过 LLM，用缓存 plan 当作步骤输出
      const cachedPlan = step.checkpointAs === 'plan' ? opts.ctx.checkpoint?.getPlan() : undefined;
      let r: AgentRunResult;
      if (cachedPlan !== undefined && cachedPlan !== null) {
        r = { runId: 'cached-plan', output: cachedPlan, tokensUsed: 0, stepCount: 0, cacheHitTokens: 0 };
      } else {
        r = await runAgentLoop({ skill, ctx: opts.ctx, input });
        if (step.checkpointAs === 'plan') {
          // 无效计划不能变成永久命中的断点。只保留来源允许复用的分块进度提示。
          if (opts.ctx.job.type === 'ingest' && ingestPlanPageCount(r.output) === null) {
            const reusable = opts.canReuseChunkSummaries !== false && (opts.ctx.checkpoint?.progress().chunkSummaries ?? 0) > 0;
            throw new InvalidIngestPlanError(reusable);
          }
          if (opts.ctx.job.type === 'ingest' && isPlainObject(r.output)) {
            // 只信任本轮工具的成功读取。多页计划无法判定每次阅读归哪一页，由各自的 rationale 明示。
            const output = omitKeys(r.output, ['plannerReadSlugs']);
            const pages = readPath(output, 'plan.pages');
            if (Array.isArray(pages) && pages.length === 1 && r.plannerReadSlugs?.length) {
              const reads = r.plannerReadSlugs.filter(slug => slug !== pages[0].slug
                && isCanonicalPageSlug(slug) && !META_PAGE_SLUGS.has(slug));
              if (reads.length) output.plannerReadSlugs = reads.slice(0, EXISTING_PAGES_FANOUT_TOP_K);
            }
            r.output = output;
          }
          opts.ctx.checkpoint?.putPlan(r.output);
        }
      }
      if (opts.ctx.job.type === 'ingest' && step.checkpointAs === 'plan') {
        const pages = readPath(r.output, 'plan.pages');
        if (Array.isArray(pages)) opts.ctx.emit('ingest:planned', 'Article plan ready', { total: pages.length });
      }
      carry = step.carryThrough && isPlainObject(carry) && isPlainObject(r.output)
        ? { ...pickKeys(carry, step.carryThrough), ...r.output }
        : r.output;
    } else if (step.kind === 'map') {
      const skill = opts.resolveSkill(step.skillId);
      const items = readPath(carry, step.fromOutput);
      if (!Array.isArray(items)) {
        throw new Error(`Map source at "${step.fromOutput}" is not an array (got ${typeof items})`);
      }
      const limit = opts.ctx.budgetSnapshot.maxParallelSubAgents;
      let saved = 0;
      const reportSummary = () => {
        if (opts.ctx.job.type === 'ingest' && step.checkpointAs === 'chunk-summary' && opts.ctx.checkpoint) {
          opts.ctx.emit('ingest:summarized', 'Source block summarized', { saved: ++saved, total: items.length });
        }
      };
      const results = await mapConcurrent(items, limit, async (item, _index, checkStopped) => {
        if (opts.ctx.cancelled()) throw new AgentCancelled();
        if (!isPlainObject(item) || typeof item.key !== 'string') {
          opts.ctx.emit('ingest:warn', 'Map item missing string key — skipping summarizer', { item });
          return item;
        }
        const stored = opts.ctx.chunkStore.get(item.key);
        if (!stored) {
          opts.ctx.emit('ingest:warn', `Chunk not found in chunkStore: ${item.key}`, { key: item.key });
          return item;
        }
        // 断点续传：命中已缓存摘要则跳过 summarizer（书本级 map 步是 N 次 LLM 调用）
        if (step.checkpointAs === 'chunk-summary') {
          const cached = opts.ctx.checkpoint?.getChunkSummary(item.key);
          if (typeof cached === 'string') {
            reportSummary();
            return { ...item, content: cached };
          }
        }
        // map 纯收集（summarizer 无 overlay 副作用），无需像 fanout 那样做 overlay snapshot 隔离
        const childCtx: AgentContext = {
          ...opts.ctx, parentRunId: opts.ctx.rootRunId,
          assertCanDispatch: () => {
            checkStopped();
            opts.ctx.assertCanDispatch?.();
          },
        };
        const languageDirective = isPlainObject(carry) ? carry.languageDirective : undefined;
        // 只注入本块全文：整份 outline 一行/块，若按块广播即 O(N²) token（书本级会爆预算）。
        // summarizer 仅就本块定位即可；全局结构由 planner 汇总所有摘要时形成（outline 仍单次给 planner）。
        let r: AgentRunResult;
        try {
          r = await runAgentLoop({
            skill,
            ctx: childCtx,
            input: { sourceId: stored.sourceId, id: stored.id, heading: stored.heading, text: stored.text, languageDirective },
          });
        } catch (err) {
          // map 逐块独立：单块摘要失败（如 provider 返回无法解析的输出）降级为空摘要，
          // 不拖垮整本书的 ingest——writer 取的是 chunkStore 全文，不依赖摘要。
          // BudgetExceeded / Cancelled 是控制流异常，必须照常上抛中断全程。
          checkStopped();
          if (err instanceof BudgetExceededError || err instanceof AgentCancelled) throw err;
          opts.ctx.emit('ingest:warn', `Summarizer failed for chunk ${item.key}; using empty summary`, {
            key: item.key,
            skillId: skill.id,
            error: (err as Error).message,
          });
          return item;
        }
        if (opts.ctx.cancelled()) throw new AgentCancelled();
        const out = r.output as { summary?: string } | undefined;
        if (typeof out?.summary !== 'string') {
          opts.ctx.emit('ingest:warn', `Summarizer returned no summary for chunk: ${item.key}`, { key: item.key, skillId: skill.id });
          return item;
        }
        if (step.checkpointAs === 'chunk-summary') opts.ctx.checkpoint?.putChunkSummary(item.key, out.summary);
        reportSummary();
        return { ...item, content: out.summary };
      });
      // intoOutput 只写顶层 key（点路径会被当作字面量键创建；当前用法仅顶层）
      carry = isPlainObject(carry)
        ? { ...carry, [step.intoOutput]: results }
        : { [step.intoOutput]: results };
    } else if (step.kind === 'fanout' || step.kind === 'verify' || step.kind === 'supplement') {
      // fanout / verify / supplement 分支：overlay 快照隔离、WriterConflictError 检测、putEntries 合并。
      // verify / supplement 与 fanout 共用全部骨架，仅「每项的计算」不同（verify 跑两段式核查、supplement 跑护栏化正文补全，而非单 skill）。
      const items = readPath(carry, step.fromOutput);
      if (!Array.isArray(items)) {
        throw new Error(`Fanout source at "${step.fromOutput}" is not an array (got ${typeof items})`);
      }
      // 只有明确声明仅依赖同页上一稿、共用同一计划的步骤才能衔接。
      // 需要读取整批草稿的步骤仍等前一批合入 overlay。补讲等其他流水线默认保留分段执行。
      const stages: PageStep[] = [step];
      let turns: PageTurns | undefined;
      const coordinate = step.kind === 'fanout' && step.injectExistingPageForUpdate && opts.beginPages;
      if (isPlainObject(carry) && typeof carry.subjectSlug === 'string'
        && items.every(item => isPlainObject(item) && typeof item.slug === 'string' && isCanonicalPageSlug(item.slug))) {
        for (const next of opts.steps.slice(pos + 1)) {
          if ((next.kind !== 'fanout' && next.kind !== 'verify') || !next.afterEachPage
            || !next.injectPriorPageAs || next.fromOutput !== step.fromOutput) break;
          stages.push(next);
          pos++;
        }
        if (stages.length > 1 || coordinate) {
          const slugs = new Set<string>();
          for (const { slug } of items) {
            if (slugs.has(slug)) throw new WriterConflictError(buildWikiPath(carry.subjectSlug, slug));
            slugs.add(slug);
          }
          if (coordinate) turns = coordinate([...slugs]);
        }
      } else if (coordinate) {
        throw new Error('Ingest requires canonical page slugs');
      }
      const deferred = new Set(turns?.blocked);
      for (const index of deferred) {
        opts.ctx.emit('ingest:waiting-page', 'Waiting for another ingest to finish this page', {
          slug: items[index].slug, stage: 'writer-page',
        });
      }
      const baseOverlay = opts.ctx.overlay.snapshot();
      const limit = opts.ctx.budgetSnapshot.maxParallelSubAgents;
      // T1.5：并发 fanout 的每一项都要在启动前预扣 token 额度，否则所有并发实例会在任何一页
      // 记账前就都通过 assertWithin 闸门，并行度直接击穿 maxTokensPerJob。估算优先复用调用方
      // （ingest-service）注入的 ingest-prep 估算；未注入时按 maxTokensPerJob 均分估算，
      // 保证 re-enrich 等非 ingest 场景也不会跳过预扣。
      const perItemReserve = opts.ctx.estimateFanoutReserve
        ? opts.ctx.estimateFanoutReserve(items.length)
        : Math.max(1, Math.ceil(opts.ctx.budgetSnapshot.maxTokensPerJob / Math.max(1, items.length)));
      // 同一路径可逐阶段覆盖，但同一阶段只能由一页认领。
      const states = stages.map(step => ({
        step,
        skill: step.kind === 'verify' ? undefined : opts.resolveSkill(step.skillId),
        claimedPaths: new Map<string, string>(),
      }));
      const results = await runPageStages(items.length, states.length, limit, async (index, stage, prior, checkStopped, stop) => {
        if (opts.ctx.cancelled()) throw new AgentCancelled();
        const { step, skill, claimedPaths } = states[stage];
        const item = items[index];
        const slug = isPlainObject(item) && typeof item.slug === 'string' ? item.slug : undefined;
        let current: { markdown: string } | null | undefined;
        if (turns && stage === 0) {
          current = await turns.start(index);
          checkStopped();
          if (opts.ctx.cancelled()) throw new AgentCancelled();
        }
        // 断点续传：命中已写页则跳过 LLM（fanout 是书本级最贵步骤）——不产生调用，不预扣。
        if (step.checkpointAs && slug) {
          const cached = readStageCheckpoint(opts.ctx.checkpoint, step.checkpointAs, slug);
          const expectedPath = (stages.length > 1 || opts.beginPages) && isPlainObject(carry)
            ? buildWikiPath(String(carry.subjectSlug), slug) : undefined;
          if (expectedPath && cached?.path !== expectedPath) {
            if (cached) opts.ctx.emit('ingest:warn', 'Discarding mismatched page checkpoint', { slug, path: cached.path });
            discardDependentDrafts(opts.ctx, slug, step.checkpointAs, !!cached);
          } else if (cached) {
            const cachedPath = cached.path;
            if (cachedPath && claimedPaths.has(cachedPath)) {
              // resume 防御：检查点中残留的同 path 冲突条目（如旧版本未做该检测时写入的）。
              // 丢弃后到者的缓存条目并重新生成，而不是原样复现冲突。
              const winnerSlug = claimedPaths.get(cachedPath);
              opts.ctx.emit('ingest:warn', `Checkpoint conflict on resume: "${slug}" and "${winnerSlug}" both cached path "${cachedPath}" — discarding "${slug}"'s checkpoint and regenerating`, {
                slug, winnerSlug, path: cachedPath,
              });
              opts.ctx.checkpoint?.deleteStagePage(step.checkpointAs, slug);
              // 不 return：继续走下方正常生成路径
            } else {
              if (cachedPath) claimedPaths.set(cachedPath, slug);
              restoreCheckpointAttachments(opts.ctx.pending, cached);
              if (stage === 0 && deferred.has(index)) {
                opts.ctx.emit('ingest:reused', 'Reused writing checkpoint', { slug, stage: step.checkpointAs });
              }
              if (opts.ctx.job.type === 'ingest' && step.checkpointAs === 'verifier-page') {
                opts.ctx.emit('ingest:reused', 'Reused verification checkpoint', { slug, stage: step.checkpointAs });
              }
              // P4 M-1：写盘与节级清理非原子，崩溃窗口可能残留大纲/节条目——缓存命中时补清。
              if (step.checkpointAs === 'writer-page') opts.ctx.checkpoint?.deleteWriterStage(slug);
              return reusePageCheckpoint(opts.ctx, step.checkpointAs, slug, cached, () => {
                if (step.kind === 'fanout' && step.injectExistingPageForUpdate) return current?.markdown;
                if (!step.injectPriorPageAs || !cachedPath) return;
                return (prior?.output as ChangesetEntry | undefined)?.content ?? priorPageBody(carry, cachedPath);
              });
            }
          }
        }
        if (opts.ctx.job.type === 'ingest' && slug && step.checkpointAs) {
          opts.ctx.emit('ingest:working', 'Processing article', { slug, stage: step.checkpointAs });
        }
        // P4：深挖档判定要在预留前完成（sectioned 页 = 大纲 + 多节调用，预留同比例放大，C6）。
        const pageInput = prior && isPlainObject(carry) ? { ...carry, writerOutputs: [prior.output] } : carry;
        const checkPageActive = () => {
          checkStopped();
          opts.ctx.assertCanDispatch?.();
          if (opts.ctx.cancelled()) throw new AgentCancelled();
        };
        const inputEarly = await buildFanoutInput(pageInput, item, { ...inputCtx, assertCanDispatch: checkPageActive }, step, current);
        checkPageActive();
        const existingForSectioned =
          isPlainObject(inputEarly) && typeof inputEarly.existingPageContent === 'string'
            ? inputEarly.existingPageContent
            : undefined;
        const sectioned = step.kind === 'fanout' && step.sectionedDeepDive === true
          && isSectionedDeepDiveItem(item, existingForSectioned);
        // 放大只作用于注入的成本估算；未注入时的均分回退本就是把整份预算摊给各项的
        // 保守上限，再乘系数必然击穿 maxTokensPerJob。
        const amplified = sectioned && opts.ctx.estimateFanoutReserve
          ? perItemReserve * SECTIONED_RESERVE_FACTOR
          : perItemReserve;
        const reservation = await opts.ctx.budget.reserve(amplified);
        try {
          let r: AgentRunResult;
          checkStopped();
          if (opts.ctx.cancelled()) throw new AgentCancelled();
          const childBudget = withReservation(opts.ctx.budget, reservation);
          const childCtx: AgentContext = {
            ...opts.ctx,
            // 核查有自检和保留原稿的降级路径，由核查步骤自己判断是否失败。
            stopDispatch: step.kind === 'verify' ? undefined : stop,
            assertCanDispatch() {
              checkPageActive();
              // 填图、增强工具与核查也可能独立发请求，复用本页预留，不得挤占其他页。
              if (opts.ctx.job.type === 'ingest') childBudget.assertWithin();
            },
            budget: childBudget,
            overlay: baseOverlay.snapshot(),
            parentRunId: opts.ctx.rootRunId,
          };
          let input = inputEarly;
          // 填图：把上一阶段正文里的图位换成带图的 callout（或文字说明），再交给 skill。
          // 与 calloutGuards 同一范式——哪个步骤带这道处理由 service 的流水线声明决定；
          // ingest 与 re-enrich 的 enricher 步骤都打开，所以两边自动一致。
          if (step.kind === 'fanout' && step.resolveFigureSlots && step.injectPriorPageAs && slug && isPlainObject(input)) {
            const draft = input[step.injectPriorPageAs];
            if (typeof draft === 'string') {
              const resolved = await resolveFigureSlotsForPage({ slug, draft, ctx: childCtx });
              if (resolved !== draft) input = { ...input, [step.injectPriorPageAs]: resolved };
            }
          }
          if (step.kind === 'verify') {
            r = await runPageVerification({ resolveSkill: opts.resolveSkill, ctx: childCtx, input, checkStopped: checkPageActive });
          } else if (step.kind === 'supplement') {
            r = await runPageSupplement({ skill: skill!, ctx: childCtx, input });
          } else {
            const existingContent =
              isPlainObject(input) && typeof input.existingPageContent === 'string'
                ? input.existingPageContent
                : undefined;
            // writer v7 文本产出：skill 无 outputSchema、agent-loop 走 generateText 文本路径，
            // 产物在此确定性组装为 changeset entry（模型不负责文件格式）。rerun（护栏重写）
            // 的产物也必须过同一组装，否则 fidelity 护栏读不到 entry.content。
            const runOnce = async (extra?: Record<string, unknown>): Promise<AgentRunResult> => {
              // 填图或上一轮生成期间，另一页可能已冲突。护栏重写也必须重新检查。
              checkStopped();
              const rr = await runAgentLoop({
                skill: skill!,
                ctx: childCtx,
                input: extra ? { ...(isPlainObject(input) ? input : {}), ...extra } : input,
              });
              if (!step.assemblePageFromText) return rr;
              const entry = assembleWriterPage({
                item: item as WriterPlanItem,
                bodyText: typeof rr.output === 'string' ? rr.output : String(rr.output ?? ''),
                subjectSlug: isPlainObject(carry) ? String(carry.subjectSlug) : '',
                existingPageContent: existingContent,
              });
              return { ...rr, output: entry };
            };
            if (sectioned && slug) {
              // P4 逐节深挖档（create-only）：大纲→逐节→拼装，产物过同一 assembleWriterPage。
              // fidelity/quiz 护栏不适用（前者是 update 语义专属，后者是 enricher step 专属）。
              const sectionedResult = await runSectionedWriterPage({
                runSkill: (skillId, sectionInput) => {
                  checkStopped();
                  return runAgentLoop({ skill: opts.resolveSkill(skillId), ctx: childCtx, input: sectionInput });
                },
                slug,
                baseInput: input,
                checkpoint: opts.ctx.checkpoint,
                emit: opts.ctx.emit,
              });
              const entry = assembleWriterPage({
                item: item as WriterPlanItem,
                bodyText: sectionedResult.output,
                subjectSlug: isPlainObject(carry) ? String(carry.subjectSlug) : '',
                existingPageContent: undefined,
              });
              r = { ...sectionedResult, output: entry };
            } else {
            r = await runOnce();
            // 增量合并保真护栏：仅本页命中 existingPages（update 语义，buildFanoutInput 已注入
            // existingPageContent）时校验——create 语义的新页没有"现有正文"可比较，不适用。
            if (step.injectExistingPageForUpdate && existingContent !== undefined) {
              r = await reconcileMergeUpdateFidelity({
                existingContent,
                first: r,
                rerun: (extra) => runOnce(extra),
                emit: opts.ctx.emit,
                slug,
              });
            }
            // callout 护栏组：只有产出 callout 的 enricher step 打开这个 flag。
            // 用 step flag 而不是按 skillId 硬编码——「哪个阶段需要哪道护栏」属于 service
            // 的流水线声明（与 injectExistingPageForUpdate 同一范式）。
            //
            // **顺序不可换**：先形状、后分隔符。裸 callout 状态下 quiz 护栏的探测器只遍历
            // blockquote，什么都发现不了（`vector-spaces.md` 整页脱模时它一声不吭）；
            // 形状修对之后，「有答案没分隔符」才暴露得出来。
            // 见 `docs/specs/2026-09-15-bare-callout-guard.md` 的 C2。
            if (step.calloutGuards) {
              r = await reconcileBareCallouts({
                first: r,
                rerun: (extra) => runOnce(extra),
                emit: opts.ctx.emit,
                slug,
              });
              r = await reconcileQuizSeparator({
                first: r,
                rerun: (extra) => runOnce(extra),
                emit: opts.ctx.emit,
                slug,
              });
              // 收口：两道护栏的 rerun 都从原始 input 重跑模型，**不携带**上一道的确定性修复，
              // 所以第二道的重写可能把第一道修好的内容整个换掉（且它对裸页是瞎的，会当合规放行）。
              // 这一步零 token、幂等，合规内容逐字节不变。
              r = finalizeCalloutShape(r, opts.ctx.emit, slug);
            }
            }
          }
          // 在进入下一阶段和检查点之前保留草稿出处，避免把增益生成的网址当作已知来源。
          if ((step.kind === 'supplement' || (step.kind === 'fanout' && step.skillId === 'ingest-enricher'))
            && step.injectPriorPageAs && isPlainObject(input)) {
            const original = input[step.injectPriorPageAs];
            const entry = r.output as ChangesetEntry;
            if (typeof original === 'string' && typeof entry?.content === 'string') {
              const checked = checkSources({ slug, content: original }, entry.content, opts.ctx);
              r = { ...r, output: { ...entry, content: checked?.content ?? original } };
            }
          }
          // 图片行守卫：以本步骤的输入正文为基准，把产物里被改坏或删掉的图片行还原。
          // 排在 callout 护栏之后（它们可能触发模型重写），且在落检查点之前——修好的内容
          // 进检查点，续传后仍然是好的。见 `docs/specs/2026-12-02-asset-image-line-guard.md`。
          if ((step.kind === 'fanout' || step.kind === 'verify') && step.protectAssetImages && step.injectPriorPageAs && isPlainObject(input)) {
            const baseline = input[step.injectPriorPageAs];
            if (typeof baseline === 'string') {
              r = restoreAssetImages({ result: r, baseline, emit: opts.ctx.emit, slug });
            }
          }
          if (opts.ctx.cancelled()) throw new AgentCancelled();
          // 路径强制规范：fanout over plan.pages 时 orchestrator 已知 slug+subjectSlug，
          // 不信任模型自填的 path——实测 verifier 等会吐裸 slug（如 "quicksort" 而非
          // "wiki/general/quicksort.md"），导致落到 vault 根、indexer 解析不出 slug 而漏建索引。
          if (slug && isPlainObject(carry) && typeof carry.subjectSlug === 'string') {
            const entry = r.output as { path?: string } | undefined;
            if (entry && typeof entry.path === 'string') {
              entry.path = `wiki/${carry.subjectSlug}/${slug}.md`;
            }
          }
          // 每页完成即落断点。另一页失败时，已启动且正常完成的页仍然可复用。
          // T1.6：落盘前先按 path 认领；撞见已认领的 path 时，判定为 WriterConflict——
          // 既不写入本页检查点，也把先前"认领者"已落盘的检查点一并撤销，防止任一方
          // 单独存活成为死循环续传的种子（真正的失败判定仍由下方 seenSlugs 统一抛出）。
          if (step.checkpointAs && slug) {
            const entry = r.output as ChangesetEntry | undefined;
            if (entry?.path) {
              if (claimedPaths.has(entry.path)) {
                const winnerSlug = claimedPaths.get(entry.path);
                if (winnerSlug) opts.ctx.checkpoint?.deleteStagePage(step.checkpointAs, winnerSlug);
              } else {
                claimedPaths.set(entry.path, slug);
                const attachments = opts.ctx.pending.entries.filter((candidate) => (
                  candidate.auxiliaryKind === 'asset' && candidate.assetFor === slug
                )) as unknown as ChangesetAssetEntry[];
                writeStageCheckpoint(
                  opts.ctx.checkpoint,
                  step.checkpointAs,
                  slug,
                  attachments.length > 0 ? { ...entry, attachments } : entry,
                );
                if (opts.ctx.job.type === 'ingest' && opts.ctx.checkpoint) {
                  opts.ctx.emit('ingest:saved', 'Article checkpoint saved', { slug, stage: step.checkpointAs });
                }
                // P4：页级 writer-page 落盘后清理该页大纲/节级检查点，避免双份存储（R4）。
                if (step.checkpointAs === 'writer-page') opts.ctx.checkpoint?.deleteWriterStage(slug);
              }
            }
          }
          return r;
        } catch (error) {
          // 页断点写入或清理失败也要先停派。释放预留会立即唤醒等额度的下一页。
          stop(error);
          throw error;
        } finally {
          opts.ctx.budget.settle(reservation, 0);
        }
      }, pos === opts.steps.length - 1 ? opts.onFinalPage : undefined, turns);
      // 冲突检测：writer 直接产出单个 changeset entry（ingest-writer v3 起无 `entry` 包装——
      // 单键包装会被 DeepSeek 等拍平致结构化输出失败，故 schema 扁平化）。
      const seenSlugs = new Set<string>();
      const merged: unknown[] = [];
      for (const r of results) {
        const path = (r.output as { path?: string } | undefined)?.path;
        if (path) {
          if (seenSlugs.has(path)) {
            throw new WriterConflictError(path);
          }
          seenSlugs.add(path);
        }
        merged.push(r.output);
      }
      // 整组完成后才按计划顺序发布最终稿，写作中的其他页看不到半成品。
      for (const r of results) {
        const entry = r.output as { action: 'create' | 'update' | 'delete'; path: string; content: string } | undefined;
        if (entry?.path) {
          opts.ctx.overlay.putEntries([entry]);
          upsertPending(opts.ctx.pending, entry);
        }
      }
      carry = isPlainObject(carry)
        ? { ...carry, writerOutputs: merged }
        : { writerOutputs: merged };
    }
  }
  return carry;
}

/** 暂存区按 path 覆盖（last-write-wins）：后阶段同 path 页替换前阶段，避免重复 entry。 */
function upsertPending(pending: { entries: ChangesetEntry[] }, entry: ChangesetEntry): void {
  const i = pending.entries.findIndex((e) => e.path === entry.path);
  if (i >= 0) pending.entries[i] = entry;
  else pending.entries.push(entry);
}

function restoreCheckpointAttachments(
  pending: { entries: ChangesetEntry[] },
  entry: ChangesetEntry,
): void {
  for (const asset of entry.attachments ?? []) upsertPending(pending, asset);
}

/** 即使自定义技能分批执行，旧增强稿和核查稿也只能跟随其原始上游稿件复用。 */
function discardDependentDrafts(
  ctx: AgentContext, slug: string, kind: NonNullable<PageStep['checkpointAs']>, mismatch: boolean,
) {
  const ck = ctx.checkpoint;
  if (!ck) return;
  // 从下游往回删。中途被取消时，旧上游仍会触发同一检查。分节中断没有完整初稿，保留可续写的章节。
  if (kind === 'supplement-page') {
    if (mismatch) ck.deleteStagePage(kind, slug);
    return;
  }
  if (ck.getVerifierPage(slug)) ck.deleteStagePage('verifier-page', slug);
  if (kind !== 'verifier-page' && ck.getEnricherPage(slug)) ck.deleteStagePage('enricher-page', slug);
  if (kind === 'writer-page' && mismatch) {
    ck.deleteWriterStage(slug);
    ck.deleteStagePage('writer-page', slug);
  }
  // 核查引用先于整页断点落盘，重做该页时只移除它自己的旧关联。
  if (!ctx.citedSources?.size) return;
  let changed = false;
  for (const [url, source] of ctx.citedSources) {
    if (!source.citedBy.includes(slug)) continue;
    changed = true;
    const remaining = updatePageCitation(source, slug, null);
    if (remaining.citedBy.length) ctx.citedSources.set(url, remaining);
    else ctx.citedSources.delete(url);
  }
  if (changed) ck.putCitedSources([...ctx.citedSources.values()]);
}

function readStageCheckpoint(ck: AgentContext['checkpoint'], kind: 'writer-page' | 'enricher-page' | 'verifier-page' | 'supplement-page', slug: string): ChangesetEntry | undefined {
  if (!ck) return undefined;
  if (kind === 'writer-page') return ck.getWriterPage(slug);
  if (kind === 'enricher-page') return ck.getEnricherPage(slug);
  if (kind === 'verifier-page') return ck.getVerifierPage(slug);
  if (kind === 'supplement-page') return ck.getSupplementPage(slug);
  return undefined;
}

function writeStageCheckpoint(ck: AgentContext['checkpoint'], kind: 'writer-page' | 'enricher-page' | 'verifier-page' | 'supplement-page', slug: string, entry: ChangesetEntry): void {
  if (!ck) return;
  if (kind === 'writer-page') ck.putWriterPage(slug, entry);
  else if (kind === 'enricher-page') ck.putEnricherPage(slug, entry);
  else if (kind === 'verifier-page') ck.putVerifierPage(slug, entry);
  else if (kind === 'supplement-page') ck.putSupplementPage(slug, entry);
}

function readPath(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, key) => {
    if (acc && typeof acc === 'object' && key in (acc as Record<string, unknown>)) {
      return (acc as Record<string, unknown>)[key];
    }
    return undefined;
  }, obj);
}

/** 旧版本可能把坏图一路写到核查断点。逐稿修复同址残行，不重跑模型或丢弃附件。 */
function reusePageCheckpoint(
  ctx: AgentContext, stage: NonNullable<PageStep['checkpointAs']>, slug: string,
  cached: ChangesetEntry, readBaseline: () => string | undefined,
): AgentRunResult {
  const reused: AgentRunResult = { runId: 'cached-page', output: cached, tokensUsed: 0, stepCount: 0, cacheHitTokens: 0 };
  if (ctx.job.type !== 'ingest' || !cached.content?.includes('/api/assets/')) return reused;
  const baseline = readBaseline();
  if (!baseline) return reused;
  const fixed = restoreAssetImages({ result: reused, baseline, mode: 'repair-only', emit: ctx.emit, slug });
  if (fixed === reused) return reused;
  if (ctx.cancelled()) throw new AgentCancelled();
  const entry = fixed.output as ChangesetEntry;
  if (stage === 'writer-page' && entry.content) repairFigureCheckpoint(ctx, slug, cached.content, entry.content);
  writeStageCheckpoint(ctx.checkpoint, stage, slug, entry);
  return fixed;
}

function priorPageBody(carry: unknown, path: string): string | undefined {
  if (!isPlainObject(carry) || !Array.isArray(carry.writerOutputs)) return;
  const entry = carry.writerOutputs.find(e => e?.path === path);
  return typeof entry?.content === 'string' ? entry.content : undefined;
}

export async function buildFanoutInput(
  carry: unknown,
  item: unknown,
  ctx: AgentContext,
  step: { kind?: PipelineStep['kind']; injectPriorPageAs?: string; injectExistingPageForUpdate?: boolean },
  current?: { markdown: string } | null,
): Promise<unknown> {
  if (!isPlainObject(carry) || !isPlainObject(item)) return item;

  const relevantChunks = resolveRelevantChunks(item, ctx, carry.sources);
  if (relevantChunks.length === 0) {
    ctx.emit('ingest:warn', `Writer for "${String(item.slug ?? item.path ?? '?')}" received zero relevant chunks`, {
      slug: item.slug ?? null,
    });
  }

  // 增益/核查阶段：把上一阶段该页产物的 content 按 path 先解出（existingPages 子集检索的
  // wikilink 提取需要用到这份草稿文本），再决定注入到哪个 key。
  let priorPageContent: string | undefined;
  if (step.injectPriorPageAs && typeof item.slug === 'string') {
    const path = `wiki/${String(carry.subjectSlug)}/${item.slug}.md`;
    priorPageContent = priorPageBody(carry, path);
    if (priorPageContent === undefined) {
      ctx.emit('ingest:warn', `Enrich/verify for "${item.slug}" found no prior-stage page at ${path}`, { slug: item.slug });
    }
  }

  // T2.2：existingPages 全量注入是 O(N·M) token 的元凶（N=现有页数，M=本次 fanout 页数）。
  // 单页规划已读目标与检索共用 top-K，另保留显式引用和自身条目（update 语义）。
  // plan 内的兄弟页信息仍经上面 `plan: carry.plan` 整体透传，不受影响（不在此处重复）。
  const existingPages = Array.isArray(carry.existingPages) ? (carry.existingPages as ExistingPageEntry[]) : [];
  const updateSlug = step.injectExistingPageForUpdate && typeof item.slug === 'string'
    && existingPages.some(page => page.slug === item.slug) ? item.slug : undefined;
  const pages = readPath(carry, 'plan.pages');
  const plannerReads = step.kind === 'fanout' && ctx.job?.type === 'ingest'
    && Array.isArray(pages) && pages.length === 1 && pages[0]?.slug === item.slug
    && Array.isArray(carry.plannerReadSlugs) ? carry.plannerReadSlugs : [];
  const [existingPagesSubset, existing] = await joinConcurrent([
    selectRelevantExistingPagesForFanout({
      ctx, item, existingPages, priorContent: priorPageContent, plannerReads,
      subjectSlug: typeof carry.subjectSlug === 'string' ? carry.subjectSlug : undefined,
    }),
    current !== undefined ? current : updateSlug ? ctx.overlay.readPage(String(carry.subjectSlug), updateSlug) : null,
  ]);

  // 共享字段在前、per-page 字段在后：序列化后各 writer 输入有字节一致的前缀，
  // 供 DeepSeek 自动前缀缓存（命中要求从第 0 token 起完全一致）复用 plan；
  // existingPages 自 T2.2 起按页裁剪、不再跨页恒定，该字段的前缀缓存收益因此让位于 token 节省
  // （见 spec 陷阱提示：属预期代价）。item / relevantChunks 为 per-page 内容，排在可变后缀。
  const base: Record<string, unknown> = {
    subjectSlug: carry.subjectSlug,
    existingPages: existingPagesSubset,
    plan: carry.plan,
    languageDirective: carry.languageDirective,
    augmentationDirective: carry.augmentationDirective,
    expositionDirective: carry.expositionDirective,
    ...item,
    relevantChunks,
  };

  // 读者背景只用于讲解，检索断言时不需要提供这些上下文。
  if (step.kind !== 'verify') {
    if (carry.readerContext) base.readerContext = carry.readerContext;
    if (carry.profileHint) base.profileHint = carry.profileHint;
  } else {
    delete base.readerContext;
    delete base.profileHint;
  }
  if (step.injectPriorPageAs && priorPageContent !== undefined) {
    base[step.injectPriorPageAs] = priorPageContent;
  }
  // 增量合并：writer 阶段若本页 slug 命中 existingPages（=更新已有页），注入现有正文供 writer 并入。
  if (existing?.markdown) base.existingPageContent = existing.markdown;
  return base;
}

interface ExistingPageEntry {
  slug: string;
  [key: string]: unknown;
}

/**
 * T2.2：从全量 existingPages 中为单个 fanout 项裁出相关子集。
 * 显式引用和自身必留。单页规划已读目标与检索候选共用 top-K，均按当前主题目录过滤。
 * 检索失败/未注入/零结果时继续使用已确认的目标。
 */
export async function selectRelevantExistingPagesForFanout(params: {
  ctx: AgentContext;
  item: Record<string, unknown>;
  existingPages: ExistingPageEntry[];
  priorContent?: string;
  plannerReads?: readonly unknown[];
  /** 本 subject 的 slug；wikilink 目标须属于本 subject 才纳入（existingPages 全是本 subject 的页）。 */
  subjectSlug?: string;
  topK?: number;
}): Promise<ExistingPageEntry[]> {
  const { ctx, item, existingPages, priorContent, subjectSlug, topK = EXISTING_PAGES_FANOUT_TOP_K } = params;
  if (existingPages.length === 0) return [];

  const bySlug = new Map(existingPages.map((p) => [p.slug, p]));
  const selectedSlugs = new Set<string>();
  const selfSlug = typeof item.slug === 'string' ? item.slug : undefined;

  // 自身条目：本页若命中 existingPages（=update 语义），必须在子集中——writer/enricher/verify
  // 都靠 existingPages.some(slug===item.slug) 判定 update/create（见 injectExistingPageForUpdate
  // 及 verify-page/supplement-page 的 exists 判定）。
  if (selfSlug && bySlug.has(selfSlug)) selectedSlugs.add(selfSlug);

  // 不拼接字段，避免一处未闭合的代码或链接吞掉另一字段中的有效引用。
  const currentSubjectSlug = subjectSlug ?? '';
  const includeLinks = (text: unknown, fromRationale = false) => {
    if (typeof text !== 'string' || !text.includes('[[')) return;
    for (const link of extractWikiLinks(text, { currentSubjectSlug })) {
      if (link.targetSubjectSlug === currentSubjectSlug && bySlug.has(link.target)
        && !(fromRationale && META_PAGE_SLUGS.has(link.target))) selectedSlugs.add(link.target);
    }
  };
  includeLinks(item.title);
  includeLinks(item.summary);
  includeLinks(item.rationale, true);
  includeLinks(priorContent);

  // 已读目标只是候选，不取正文、不触发新的检索。旧断点没有此字段时沿用原检索。
  const candidates = new Set<string>();
  for (const slug of params.plannerReads ?? []) {
    if (typeof slug === 'string' && bySlug.has(slug) && isCanonicalPageSlug(slug) && !META_PAGE_SLUGS.has(slug)
      && !selectedSlugs.has(slug)) candidates.add(slug);
  }
  if (ctx.retrieveRelevantPages) {
    const query = [
      typeof item.title === 'string' ? item.title : '',
      typeof item.summary === 'string' ? item.summary : '',
    ].filter(Boolean).join(' — ') || selfSlug;
    if (query) {
      try {
        const subjectId = ctx.subject?.id;
        if (subjectId) {
          const ranked = await ctx.retrieveRelevantPages(subjectId, query, topK, ctx.assertCanDispatch);
          for (const slug of ranked) {
            if (bySlug.has(slug) && !selectedSlugs.has(slug)) candidates.add(slug);
          }
        }
      } catch (err) {
        ctx.assertCanDispatch?.();
        ctx.emit('ingest:warn', `existingPages retrieval failed for "${selfSlug ?? '?'}" — falling back to minimal set`, {
          slug: selfSlug ?? null,
          error: (err as Error).message,
        });
        // 继续使用自身条目、显式内链目标和已有的规划候选。
      }
    }
  }

  for (const slug of [...candidates].slice(0, topK)) selectedSlugs.add(slug);
  return existingPages.filter((p) => selectedSlugs.has(p.slug));
}

/** 按 planner 标注的 sourceRefs 从 chunkStore 解析出相关块全文；缺失块跳过并告警。 */
function resolveRelevantChunks(
  item: Record<string, unknown>,
  ctx: AgentContext,
  sources: unknown,
) {
  const refs = item.sourceRefs;
  if (!Array.isArray(refs)) return [];
  // 分块 ID 只在单个来源内唯一。按来源查文件名，不能用规划顺序配对。
  const names = new Map<string, string>();
  if (Array.isArray(sources) && sources.length > 1) {
    for (const source of sources) {
      if (isPlainObject(source) && typeof source.sourceId === 'string' && typeof source.filename === 'string') {
        names.set(source.sourceId, source.filename);
      }
    }
  }
  const out = [];
  for (const ref of refs) {
    if (!isPlainObject(ref) || typeof ref.sourceId !== 'string' || !Array.isArray(ref.chunkIds)) continue;
    for (const chunkId of ref.chunkIds) {
      if (typeof chunkId !== 'string') continue;
      const stored = ctx.chunkStore.get(`${ref.sourceId}:${chunkId}`);
      if (!stored) {
        ctx.emit('ingest:warn', `Planner referenced missing chunk: ${ref.sourceId}:${chunkId}`, {
          sourceId: ref.sourceId,
          chunkId,
        });
        continue;
      }
      out.push(copyLiteralContext(stored, {
        id: stored.id, heading: stored.heading, text: stored.text,
        ...(names.size ? { sourceId: stored.sourceId, filename: names.get(stored.sourceId) } : {}),
      }));
    }
  }
  return out;
}

function pickKeys(obj: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    if (k in obj) out[k] = obj[k];
  }
  return out;
}

function omitKeys(obj: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = { ...obj };
  for (const k of keys) delete out[k];
  return out;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 同一时刻每页只有一个就绪或运行中的步骤。先填满较早阶段，再按计划顺序领取
 * 后续已就绪项，避免慢页占住后面整批的空位，也避免每个阶段单独开一组并发。
 */
async function runPageStages(
  count: number,
  stages: number,
  limit: number,
  run: (index: number, stage: number, prior: AgentRunResult | undefined,
    checkStopped: () => void, stop: (error: unknown) => void) => Promise<AgentRunResult>,
  onFinalPage?: FinalPageHandler,
  turns?: PageTurns,
): Promise<AgentRunResult[]> {
  if (!count) return [];
  const results = new Array<AgentRunResult>(count);
  const ready = new Array<number>(count).fill(0);
  let remaining = count;
  const take = () => {
    // 仍有可运行页面时也按轮询间隔复查，已解锁的写作无需等到其余页全部核查完。
    turns?.refresh();
    for (let stage = 0; stage < stages; stage++) {
      const index = stage === 0 && turns?.blocked.size
        ? ready.findIndex((value, i) => value === 0 && !turns.blocked.has(i))
        : ready.indexOf(stage);
      if (index === -1) continue;
      ready[index] = -1;
      return { index, stage };
    }
    // 能推进的工作已领完才等，不能占着最后一个名额阻塞其他页的后续阶段。
    if (turns?.blocked.size) return { wait: turns.wait() };
  };
  await runConcurrent(Math.min(limit, count), take, async (item, checkStopped, stop) => {
    if ('wait' in item) return item.wait;
    const { index, stage } = item;
    results[index] = await run(index, stage, results[index], checkStopped, stop);
    if (stage + 1 < stages) {
      ready[index] = stage + 1;
      return;
    }
    remaining--;
    // 最后一页交给常规收尾，此时可以与旧页读取和来源提取并行。
    if (!onFinalPage || !remaining) return;
    checkStopped();
    const entry = results[index].output as ChangesetEntry | undefined;
    if (entry?.path) onFinalPage(entry, Math.max(0, limit - remaining), checkStopped, stop);
  });
  return results;
}

/** 仅共享本次采集中的同参数排名。每稿的链接和自身页仍按该稿重新选取，临时失败允许下一稿重试。 */
function withSharedRetrieval(ctx: AgentContext): AgentContext {
  const retrieve = ctx.retrieveRelevantPages;
  if (!retrieve || ctx.job.type !== 'ingest') return ctx;
  const rankings = new Map<string, Promise<string[]>>();
  return {
    ...ctx,
    retrieveRelevantPages(subjectId, query, topN, assertCanDispatch) {
      const key = JSON.stringify([subjectId, query, topN]);
      const hit = rankings.get(key);
      if (hit) return hit;
      const ranking = retrieve(subjectId, query, topN, assertCanDispatch).catch(error => {
        rankings.delete(key);
        throw error;
      });
      rankings.set(key, ranking);
      return ranking;
    },
  };
}
