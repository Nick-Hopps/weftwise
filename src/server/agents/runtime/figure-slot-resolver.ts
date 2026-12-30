/**
 * enrich 阶段开头的填图：把上一阶段正文里的图位换成带图的 callout，失败的退化成文字说明。
 *
 * 不经过模型——规格原样送进公共能力 `generateCheckedFigure`。由 orchestrator 在打开了
 * `resolveFigureSlots` 的 fanout 步骤里、跑 skill 之前调用；ingest 与 re-enrich 的 enricher
 * 步骤都打开它，所以 enricher 看到的已经是普通的 `[!diagram]` callout，逐字约束不用改。
 * 设计稿见 `docs/specs/2026-12-01-figure-slots.md`。
 */
import { createHash } from 'node:crypto';
import { mapConcurrent } from '@/lib/concurrency';
import type { ChangesetAssetEntry, ChangesetEntry } from '@/lib/contracts';
import { findAssetImageBlocks, restoreAssetImageLines } from '@/server/wiki/asset-image-lines';
import { buildWikiPath } from '@/server/wiki/page-identity';
import {
  DEFAULT_FIGURE_STYLE,
  countRasterImages,
  figureFallbackText,
  parseFigureSlots,
  renderFigureFallback,
  renderFigureImage,
  replaceFigureSlots,
  type FigureSlot,
} from '@/server/wiki/figure-slot';
import {
  createCheckedFigureDeps,
  createFigureAttemptBudget,
  generateCheckedFigure,
  type CheckedFigureInput,
  type CheckedFigureResult,
} from '../tools/builtin/checked-figure';
import type { AgentContext } from '../types';
import { AgentCancelled } from './errors';

/** 每页位图上限（正文里已有的位图也计入）。 */
export const FIGURE_SLOTS_PER_PAGE = 10;
/** 同一页图位的并行上限。 */
export const FIGURE_SLOT_CONCURRENCY = 3;

const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex');

function figureQuota(draft: string, slots: FigureSlot[]) {
  const prose = replaceFigureSlots(draft, slots.map(slot => ({ slot, text: '' })));
  return Math.max(0, FIGURE_SLOTS_PER_PAGE - countRasterImages(prose));
}

interface ExcessFigure { slot: FigureSlot; asset: ChangesetAssetEntry }

/** 已完成的下游断点可能直接进入待提交区。只替换同页、同附件、仍为原填图形态的整块。 */
function trimCheckpointFigures(entry: ChangesetEntry | undefined, path: string, excess: ExcessFigure[]) {
  if (!entry?.content || entry.path !== path || !entry.attachments?.length) return;
  let { content, attachments } = entry;
  const images = findAssetImageBlocks(content);
  for (const { slot, asset } of excess) {
    if (!attachments.some(a => a.path === asset.path && a.assetFor === asset.assetFor && a.content === asset.content)) continue;
    const url = '/api/' + asset.path;
    const image = renderFigureImage(slot, url);
    if (!images.some(b => b.url === url && b.headLine?.trimEnd() + '\n' + b.imageLine.trimEnd() === image)) continue;
    // 示例代码中若还出现过相同的整块，不能凭文本替换猜哪一份是正文。
    const normalized = content.replaceAll('\r\n', '\n');
    if (normalized.indexOf(image) !== normalized.lastIndexOf(image)) continue;
    const eol = content.includes(image) ? '\n' : '\r\n';
    const block = image.replace('\n', eol);
    const start = content.indexOf(block);
    if (start < 0 || (start && content[start - 1] !== '\n')) continue;
    const end = start + block.length;
    if (end !== content.length && !/[\r\n]/.test(content[end])) continue;
    content = content.slice(0, start) + renderFigureFallback(slot).replace('\n', eol) + content.slice(end);
    if (!content.includes(url)) attachments = attachments.filter(a => a.path !== asset.path);
  }
  if (content !== entry.content) return { ...entry, content, attachments };
}

function matchCheckpointFigures(
  draft: string, content: string, attachments: ChangesetAssetEntry[], format: 'current' | 'legacy',
) {
  const slots = parseFigureSlots(draft);
  const valid = slots.filter(slot => !slot.problems.length);
  const parts = replaceFigureSlots(draft, slots.map(slot => ({
    slot, text: slot.problems.length ? figureFallbackText(draft, slot, format) : '\0',
  }))).split('\0');
  if (parts.length !== valid.length + 1 || !content.startsWith(parts[0])) return;
  let offset = parts[0].length;
  const matched: Array<ChangesetAssetEntry | undefined> = [];
  // 附件按并发完成顺序保存。同名图位要用整块内容和前后文确定位置。
  for (const [i, slot] of valid.entries()) {
    const image = (asset: ChangesetAssetEntry) => renderFigureImage(slot, '/api/' + asset.path);
    const asset = attachments.find(item => content.startsWith(image(item), offset));
    const previous = (asset ? image(asset) : renderFigureFallback(slot, format)) + parts[i + 1];
    if (!content.startsWith(previous, offset)) return;
    offset += previous.length;
    matched.push(asset);
  }
  if (offset === content.length && matched.filter(Boolean).length === attachments.length) return matched;
}

/** 旧初稿只修了同址图片时，随之修复对应的填图稿，避免断点恢复时重复生成新图。 */
export function repairFigureCheckpoint(ctx: AgentContext, slug: string, draft: string, fixed: string) {
  const cached = ctx.checkpoint?.getFigurePage?.(slug);
  if (!cached || cached.draftHash !== hashOf(draft)) return;
  if (restoreAssetImageLines(fixed, draft, 'repair-only').content !== fixed) return;
  const slots = parseFigureSlots(fixed);
  const quota = figureQuota(fixed, slots);
  const replacements = slots.map(slot => ({ slot, text: figureFallbackText(fixed, slot) }));
  const valid = replacements.filter(({ slot }) => !slot.problems.length);
  const draftHash = hashOf(fixed);
  if (!cached.attachments.length || valid.length <= quota) {
    const { content } = restoreAssetImageLines(fixed, cached.content, 'repair-only');
    ctx.checkpoint?.putFigurePage?.(slug, { ...cached, draftHash, content });
    return;
  }

  // 旧断点同时保存图注和说明。仅在整份缓存逐段匹配时复用对应附件，不凭图注猜位置。
  const matched = matchCheckpointFigures(draft, cached.content, cached.attachments, 'current')
    ?? matchCheckpointFigures(draft, cached.content, cached.attachments, 'legacy');
  if (!matched || matched.length !== valid.length) return;
  const attachments: ChangesetAssetEntry[] = [];
  const dropped: ExcessFigure[] = [];
  for (const [i, replacement] of valid.entries()) {
    const asset = matched[i];
    if (!asset) continue;
    // 失败的图位在首次填图时同样占名额。
    if (i >= quota) dropped.push({ slot: replacement.slot, asset });
    else {
      attachments.push(asset);
      replacement.text = renderFigureImage(replacement.slot, '/api/' + asset.path);
    }
  }
  const content = replaceFigureSlots(fixed, replacements);
  // 先写后续阶段。中途重启时旧初稿和填图稿仍然匹配，可安全地重做这一步。
  if (dropped.length) {
    const path = buildWikiPath(ctx.subject.slug, slug);
    const ck = ctx.checkpoint;
    const verified = trimCheckpointFigures(ck?.getVerifierPage?.(slug), path, dropped);
    const enriched = trimCheckpointFigures(ck?.getEnricherPage?.(slug), path, dropped);
    if (verified) ck?.putVerifierPage(slug, verified);
    if (enriched) ck?.putEnricherPage(slug, enriched);
  }
  ctx.checkpoint?.putFigurePage?.(slug, { draftHash, content, attachments });
  for (const { slot } of dropped) emitFigure(ctx, slug, slot, { outcome: 'degraded', reason: 'page-limit', problems: [] });
}

function emitFigure(ctx: AgentContext, slug: string, slot: FigureSlot, data: Record<string, unknown>) {
  ctx.emit('ingest:figure', `Figure "${slot.caption || '(no caption)'}" on "${slug}": ${String(data.outcome)}`, {
    slug, caption: slot.caption, style: slot.style ?? DEFAULT_FIGURE_STYLE, why: slot.why,
    // 规格原文：检查点在任务完成后清掉，事后复盘只能靠事件
    items: slot.items, ...data,
  });
}

type Generate = (input: CheckedFigureInput) => Promise<CheckedFigureResult>;

export async function resolveFigureSlotsForPage(opts: {
  slug: string;
  draft: string;
  ctx: AgentContext;
  /** 测试注入；缺省走生产依赖。 */
  generate?: Generate;
}): Promise<string> {
  const { slug, draft, ctx } = opts;
  const slots = parseFigureSlots(draft);
  if (slots.length === 0) return draft;

  // 续传：同一份上游正文已经填过就直接复用，不重复生图。
  const draftHash = hashOf(draft);
  const cached = ctx.checkpoint?.getFigurePage?.(slug);
  if (cached && cached.draftHash === draftHash) {
    for (const asset of cached.attachments) stageAsset(ctx, asset);
    return cached.content;
  }

  if (ctx.cancelled()) throw new AgentCancelled();

  const subjectSlug = ctx.subject.slug;
  const budget = ctx.figureBudget ?? createFigureAttemptBudget();
  const generate: Generate = opts.generate ?? ((input) => generateCheckedFigure(input, createCheckedFigureDeps({
    subjectId: ctx.subject.id,
    onImageUsage: (usage) => ctx.budget.chargeTokens((usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)),
    onCheckUsage: (usage) => ctx.budget.chargeTokens((usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)),
  })));

  const emit = (slot: FigureSlot, data: Record<string, unknown>) => emitFigure(ctx, slug, slot, data);

  let quota = figureQuota(draft, slots);
  const attachments: ChangesetAssetEntry[] = [];
  const replacements: Array<{ slot: FigureSlot; text: string }> = [];
  const toGenerate: FigureSlot[] = [];

  for (const slot of slots) {
    if (slot.problems.length > 0) {
      emit(slot, { outcome: 'degraded', reason: 'malformed', problems: slot.problems });
      replacements.push({ slot, text: figureFallbackText(draft, slot) });
    } else if (quota <= 0) {
      emit(slot, { outcome: 'degraded', reason: 'page-limit', problems: [] });
      replacements.push({ slot, text: renderFigureFallback(slot) });
    } else {
      quota -= 1;
      toGenerate.push(slot);
    }
  }

  await mapConcurrent(toGenerate, FIGURE_SLOT_CONCURRENCY, async slot => {
    if (ctx.cancelled()) throw new AgentCancelled();
    ctx.assertCanDispatch?.();
    let result: CheckedFigureResult;
    try {
      result = await generate({
        caption: slot.caption,
        items: slot.items,
        style: slot.style,
        aspectRatio: slot.aspect,
        subjectSlug,
        budget,
        assertCanDispatch: ctx.assertCanDispatch,
        onEvent: (event) => {
          if (event.phase === 'passed') return; // 最终结果统一在下面发，避免重复
          emit(slot, { outcome: event.phase, generation: event.generation, problems: event.problems });
        },
      });
    } catch (err) {
      if (ctx.cancelled()) throw new AgentCancelled();
      ctx.assertCanDispatch?.();
      // 单个图位的意外失败只影响它自己，不让整页失败。
      emit(slot, { outcome: 'degraded', reason: 'error', problems: [err instanceof Error ? err.message : String(err)] });
      replacements.push({ slot, text: renderFigureFallback(slot) });
      return;
    }
    if (ctx.cancelled()) throw new AgentCancelled();
    if (result.ok) {
      const asset: ChangesetAssetEntry = {
        action: 'create',
        path: result.asset.path,
        content: result.asset.content,
        contentEncoding: 'base64',
        auxiliary: true,
        auxiliaryKind: 'asset',
        assetFor: slug,
      };
      stageAsset(ctx, asset);
      attachments.push(asset);
      replacements.push({ slot, text: renderFigureImage(slot, result.output.url) });
      emit(slot, { outcome: 'passed', generations: result.generations });
    } else {
      replacements.push({ slot, text: renderFigureFallback(slot) });
      emit(slot, { outcome: 'degraded', reason: result.reason, problems: result.problems, generations: result.generations });
    }
  });
  if (ctx.cancelled()) throw new AgentCancelled();

  const content = replaceFigureSlots(draft, replacements);
  ctx.checkpoint?.putFigurePage?.(slug, { draftHash, content, attachments });
  if (ctx.job?.type === 'ingest' && ctx.checkpoint?.putFigurePage) {
    ctx.emit('ingest:saved', 'Illustration checkpoint saved', { slug, stage: 'figure-page' });
  }
  return content;
}

function stageAsset(ctx: AgentContext, asset: ChangesetAssetEntry): void {
  const index = ctx.pending.entries.findIndex((entry) => entry.path === asset.path);
  if (index >= 0) ctx.pending.entries[index] = asset;
  else ctx.pending.entries.push(asset);
}
