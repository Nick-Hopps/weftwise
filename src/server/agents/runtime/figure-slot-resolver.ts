/**
 * enrich 阶段开头的填图：把上一阶段正文里的图位换成带图的 callout，失败的退化成文字说明。
 *
 * 不经过模型——规格原样送进公共能力 `generateCheckedFigure`。由 orchestrator 在打开了
 * `resolveFigureSlots` 的 fanout 步骤里、跑 skill 之前调用；ingest 与 re-enrich 的 enricher
 * 步骤都打开它，所以 enricher 看到的已经是普通的 `[!diagram]` callout，逐字约束不用改。
 * 设计稿见 `docs/specs/2026-12-01-figure-slots.md`。
 */
import { createHash } from 'node:crypto';
import type { ChangesetAssetEntry } from '@/lib/contracts';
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

  const emit = (slot: FigureSlot, data: Record<string, unknown>) => {
    const outcome = String(data.outcome);
    ctx.emit('ingest:figure', `Figure "${slot.caption || '(no caption)'}" on "${slug}": ${outcome}`, {
      slug,
      caption: slot.caption,
      style: slot.style ?? DEFAULT_FIGURE_STYLE,
      why: slot.why,
      // 规格原文：检查点在任务完成后清掉，事后复盘只能靠事件
      items: slot.items,
      ...data,
    });
  };

  let quota = Math.max(0, FIGURE_SLOTS_PER_PAGE - countRasterImages(replaceFigureSlots(draft, slots.map((slot) => ({ slot, text: '' })))));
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

  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < toGenerate.length) {
      const slot = toGenerate[next];
      next += 1;
      if (ctx.cancelled()) throw new AgentCancelled();
      let result: CheckedFigureResult;
      try {
        result = await generate({
          caption: slot.caption,
          items: slot.items,
          style: slot.style,
          aspectRatio: slot.aspect,
          subjectSlug,
          budget,
          onEvent: (event) => {
            if (event.phase === 'passed') return; // 最终结果统一在下面发，避免重复
            emit(slot, { outcome: event.phase, generation: event.generation, problems: event.problems });
          },
        });
      } catch (err) {
        if (ctx.cancelled()) throw new AgentCancelled();
        // 单个图位的意外失败只影响它自己，不让整页失败。
        emit(slot, { outcome: 'degraded', reason: 'error', problems: [err instanceof Error ? err.message : String(err)] });
        replacements.push({ slot, text: renderFigureFallback(slot) });
        continue;
      }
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
    }
  };
  await Promise.all(Array.from({ length: Math.min(FIGURE_SLOT_CONCURRENCY, toGenerate.length) }, worker));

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
