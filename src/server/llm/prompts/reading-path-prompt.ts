import { z } from 'zod';
import { renderLanguageDirective, type PromptContext } from './prompt-context';

/**
 * 主题学习路线的三组 prompt（task `reading-path:summary` / `reading-path:order`）。
 * 见 docs/specs/2026-09-28-reading-path.md。
 */

function renderSubjectBlock(ctx: PromptContext): string[] {
  if (!ctx.subject) return [];
  const lines = ['=== SUBJECT ===', `Name: ${ctx.subject.name}`];
  if (ctx.subject.description?.trim()) lines.push(`Description: ${ctx.subject.description.trim()}`);
  lines.push('=== END SUBJECT ===', '');
  return lines;
}

// ── 排序摘要 ────────────────────────────────────────────────────────────────

export const PATH_SUMMARY_BODY_CHAR_LIMIT = 12_000;

export const PathSummarySchema = z.object({
  pathSummary: z
    .string()
    .min(1)
    .describe('One short sentence locating this page on a learning path.'),
});

export const PATH_SUMMARY_SYSTEM_PROMPT = `You write a routing note for one page of a personal study wiki.

The note is never shown to readers. It is used only to decide where this page belongs in the subject's recommended reading order.

Write exactly one sentence (about 50 Chinese characters, or 30 English words, at most) that states:
- what the page teaches;
- which prerequisite ideas it depends on (if any);
- what later topics it prepares the reader for (if evident).

Base it on the page as written. Plain text only: no markdown, no [[wikilinks]] (name related topics in words), no quotes, no list, no numbering.`;

export function buildPathSummaryUserPrompt(page: { title: string; body: string }, ctx: PromptContext): string {
  const truncated = page.body.length > PATH_SUMMARY_BODY_CHAR_LIMIT;
  const body = truncated ? page.body.slice(0, PATH_SUMMARY_BODY_CHAR_LIMIT) : page.body;
  return [
    renderLanguageDirective(ctx.language),
    '',
    ...renderSubjectBlock(ctx),
    `=== PAGE: ${page.title} ===`,
    body,
    ...(truncated ? ['[... page body truncated ...]'] : []),
    '=== END PAGE ===',
    '',
    'Write the routing note now.',
  ].join('\n');
}

// ── 整体重排 ────────────────────────────────────────────────────────────────

export const FullOrderSchema = z.object({
  order: z.array(z.string()).describe('Every given slug exactly once, in recommended reading order.'),
});

export const FULL_ORDER_SYSTEM_PROMPT = `You maintain the recommended reading order of a study subject: the sequence in which a learner should read its pages.

You receive every page (slug, title, routing note) listed in the CURRENT order, with newly added pages marked NEW.

Rules:
- Output exactly the given slugs, each once, in the recommended order. Never invent, rename or drop slugs.
- Put foundations before the pages that depend on them; overviews and introductions early.
- Place NEW pages where they fit. Move an existing page only when it is clearly necessary for a sensible learning sequence — keep the current order otherwise.
- The order is a recommendation, not a numbering: do not number items or add any text besides the slugs.`;

export interface FullOrderInput {
  currentOrder: readonly string[];
  items: readonly { slug: string; title: string; pathSummary: string }[];
  newSlugs: readonly string[];
}

export function buildFullOrderUserPrompt(input: FullOrderInput, ctx: PromptContext): string {
  const bySlug = new Map(input.items.map((item) => [item.slug, item]));
  const fresh = new Set(input.newSlugs);
  const ordered = [
    ...input.currentOrder.filter((slug) => bySlug.has(slug) && !fresh.has(slug)),
    ...input.items.map((item) => item.slug).filter((slug) => !input.currentOrder.includes(slug) && !fresh.has(slug)),
    ...input.newSlugs.filter((slug) => bySlug.has(slug)),
  ];
  const lines = [...new Set(ordered)].map((slug) => {
    const item = bySlug.get(slug)!;
    return `- ${item.slug}${fresh.has(slug) ? ' [NEW]' : ''} | ${item.title} | ${item.pathSummary}`;
  });
  return [
    renderLanguageDirective(ctx.language),
    '',
    ...renderSubjectBlock(ctx),
    '=== PAGES (current order; NEW pages at the end) ===',
    ...lines,
    '=== END PAGES ===',
    '',
    'Return the full recommended order now.',
  ].join('\n');
}

// ── 锚点插入（标题全景 / 检索兜底共用）─────────────────────────────────────

export const PlacementSchema = z.object({
  placements: z.array(
    z.object({
      slug: z.string(),
      after: z.string().nullable().describe('Slug to insert after; null = at the very beginning.'),
    }),
  ),
});

export const PLACEMENT_SYSTEM_PROMPT = `You insert new pages into the recommended reading order of a study subject.

You receive the existing pages (slug and title) in their current reading order, and the new pages with routing notes.

For each new page, choose the page it should come right after:
- "after" must be one of the listed existing slugs, or another new page from this batch that you placed earlier in your answer;
- use null to put it at the very beginning;
- foundations come before the pages that depend on them.

Answer every new page exactly once. Do not reorder existing pages and do not number anything.`;

export interface PlacementInput {
  anchors: readonly { slug: string; title: string }[];
  newItems: readonly { slug: string; title: string; pathSummary: string }[];
}

export function buildPlacementUserPrompt(input: PlacementInput, ctx: PromptContext): string {
  return [
    renderLanguageDirective(ctx.language),
    '',
    ...renderSubjectBlock(ctx),
    '=== EXISTING PAGES (current reading order) ===',
    ...input.anchors.map((a) => `- ${a.slug} | ${a.title}`),
    '=== END EXISTING PAGES ===',
    '',
    '=== NEW PAGES ===',
    ...input.newItems.map((n) => `- ${n.slug} | ${n.title} | ${n.pathSummary}`),
    '=== END NEW PAGES ===',
    '',
    'Return the placements now.',
  ].join('\n');
}
