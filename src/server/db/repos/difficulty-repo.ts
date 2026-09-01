import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../client';
import { conceptDifficulties } from '../schema';
import { normalizeSlug } from '@/lib/slug';

/**
 * 概念难点表 repo（难点锚定重构 P1）。
 *
 * 只承载 **先验快照**（planner 生成的公认难度 + 所需解释形态）。后验证据
 * （selection-ask / quiz-wrong 等）由 `profile/difficulty.ts` 读时派生叠加，
 * 永不写回本表——与 mastery 同一模式：先验是快照，后验永远可回溯原始证据。
 */
export type DifficultyTier = 'low' | 'medium' | 'high';
export type ExplainForm = 'derivation' | 'worked-example' | 'diagram' | 'analogy';

export const DifficultyTierSchema = z.enum(['low', 'medium', 'high']);
export const ExplainFormSchema = z.enum(['derivation', 'worked-example', 'diagram', 'analogy']);

export const ConceptDifficultyPriorSchema = z.object({
  conceptKey: z.string().min(1),
  label: z.string().min(1),
  pageSlug: z.string().min(1).nullable(),
  prior: DifficultyTierSchema,
  explainForms: z.array(ExplainFormSchema),
  note: z.string().nullable().optional(),
});

export type ConceptDifficultyPrior = z.infer<typeof ConceptDifficultyPriorSchema>;

export interface ConceptDifficultyRow {
  subjectId: string;
  conceptKey: string;
  label: string;
  pageSlug: string | null;
  prior: DifficultyTier;
  explainForms: ExplainForm[];
  note: string | null;
  source: string;
  createdAt: string;
  updatedAt: string;
}

function toRow(r: typeof conceptDifficulties.$inferSelect): ConceptDifficultyRow {
  let forms: ExplainForm[] = [];
  try {
    const parsed = JSON.parse(r.explainForms);
    if (Array.isArray(parsed)) forms = parsed.filter((f): f is ExplainForm => ExplainFormSchema.safeParse(f).success);
  } catch {
    forms = [];
  }
  return {
    subjectId: r.subjectId,
    conceptKey: r.conceptKey,
    label: r.label,
    pageSlug: r.pageSlug,
    prior: r.prior as DifficultyTier,
    explainForms: forms,
    note: r.note,
    source: r.source,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/**
 * planner 落先验：同 conceptKey（归一化后）覆盖先验字段（prior/label/explainForms/
 * note/pageSlug），保留 createdAt。非法输入整批拒绝（planner 输出已过 skill schema，
 * 这里是最后一道防线）。
 */
export function upsertPriors(subjectId: string, rows: ConceptDifficultyPrior[]): void {
  const parsed = rows.map((r) => ConceptDifficultyPriorSchema.parse(r));
  if (parsed.length === 0) return;
  const db = getDb();
  const now = new Date().toISOString();
  for (const r of parsed) {
    const conceptKey = normalizeSlug(r.conceptKey);
    if (!conceptKey) continue;
    db.insert(conceptDifficulties)
      .values({
        subjectId,
        conceptKey,
        label: r.label,
        pageSlug: r.pageSlug,
        prior: r.prior,
        explainForms: JSON.stringify(r.explainForms),
        note: r.note ?? null,
        source: 'planner',
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [conceptDifficulties.subjectId, conceptDifficulties.conceptKey],
        set: {
          label: r.label,
          pageSlug: r.pageSlug,
          prior: r.prior,
          explainForms: JSON.stringify(r.explainForms),
          note: r.note ?? null,
          updatedAt: now,
        },
      })
      .run();
  }
}

export function listBySubject(subjectId: string): ConceptDifficultyRow[] {
  const db = getDb();
  return db
    .select()
    .from(conceptDifficulties)
    .where(eq(conceptDifficulties.subjectId, subjectId))
    .all()
    .map(toRow);
}

export function listByPageSlugs(subjectId: string, pageSlugs: string[]): ConceptDifficultyRow[] {
  if (pageSlugs.length === 0) return [];
  const db = getDb();
  return db
    .select()
    .from(conceptDifficulties)
    .where(and(eq(conceptDifficulties.subjectId, subjectId), inArray(conceptDifficulties.pageSlug, pageSlugs)))
    .all()
    .map(toRow);
}
