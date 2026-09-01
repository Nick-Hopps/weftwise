import {
  DifficultyTierSchema,
  ExplainFormSchema,
  type ConceptDifficultyPrior,
  type ExplainForm,
} from '@/server/db/repos/difficulty-repo';

/**
 * 从 planner v4 的 plan 条目提取概念难点先验（难点锚定重构 P1 T2，纯函数）。
 *
 * 宽容过滤而非抛错：planner 输出经 skill outputSchema 的 JSON schema 约束，
 * 但 provider 未必强制枚举值——空 concept / 非法 difficulty 整条丢弃，
 * 非法 explainForm 逐个过滤但条目保留。conceptKey 的归一化由 repo 负责。
 * 同 concept 跨页重复时保留首个声明（绑定页取首个）。
 */
export interface PlanPageDifficultyEntry {
  concept: string;
  difficulty: string;
  explainForms?: string[];
  note?: string;
}

export interface PlanPageWithDifficulties {
  slug: string;
  difficulties?: PlanPageDifficultyEntry[];
}

export function extractDifficultyPriors(pages: PlanPageWithDifficulties[]): ConceptDifficultyPrior[] {
  const out: ConceptDifficultyPrior[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    for (const d of page.difficulties ?? []) {
      const concept = (d.concept ?? '').trim();
      if (!concept || seen.has(concept)) continue;
      const prior = DifficultyTierSchema.safeParse(d.difficulty);
      if (!prior.success) continue;
      const explainForms = (d.explainForms ?? []).filter(
        (f): f is ExplainForm => ExplainFormSchema.safeParse(f).success,
      );
      seen.add(concept);
      out.push({
        conceptKey: concept,
        label: concept,
        pageSlug: page.slug,
        prior: prior.data,
        explainForms,
        note: d.note?.trim() ? d.note : null,
      });
    }
  }
  return out;
}
