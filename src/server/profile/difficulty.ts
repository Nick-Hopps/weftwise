import type { EvidenceRow } from '@/lib/contracts';
import type { DifficultyTier } from '@/server/db/repos/difficulty-repo';

/**
 * 概念难度的读时派生（难点锚定重构 P1）。
 *
 * 先验（planner 快照）⊕ 后验（page_evidence 证据）→ 有效难度。规则刻意简单可解释：
 *
 * - 只有 **strong 负向** 证据计入抬档（quiz-wrong / selection-ask / self-report-hard /
 *   concept-unknown 均派生为 strong negative）；weak 负向（citation-hit 等）噪音大，不计。
 * - **只升不降**：正向证据不降低难度——「页面讲清楚了」不改变概念本身的认知负担，
 *   难点表的用途是分配解释预算，已被讲清的概念在 re-ingest 时仍值得深讲。
 * - P1 不做时间衰减（SD2：页级粗粒度证据，量小；概念级细化随 P2 卡片锚点再议）。
 */
export const STRONG_NEGATIVE_ESCALATE_THRESHOLD = 2;
export const STRONG_NEGATIVE_ESCALATE_TWICE_THRESHOLD = 4;

const TIER_ORDER: DifficultyTier[] = ['low', 'medium', 'high'];

export interface ConceptDifficultyVerdict {
  effective: DifficultyTier;
  rule: 'prior' | 'escalated-1' | 'escalated-2';
  strongNegatives: number;
}

export function deriveConceptDifficulty(
  prior: DifficultyTier,
  evidence: EvidenceRow[],
): ConceptDifficultyVerdict {
  const strongNegatives = evidence.filter(
    (e) => e.polarity === 'negative' && e.strength === 'strong',
  ).length;

  let steps = 0;
  if (strongNegatives >= STRONG_NEGATIVE_ESCALATE_TWICE_THRESHOLD) steps = 2;
  else if (strongNegatives >= STRONG_NEGATIVE_ESCALATE_THRESHOLD) steps = 1;

  const idx = Math.min(TIER_ORDER.indexOf(prior) + steps, TIER_ORDER.length - 1);
  return {
    effective: TIER_ORDER[idx],
    rule: steps === 0 ? 'prior' : (`escalated-${steps}` as 'escalated-1' | 'escalated-2'),
    strongNegatives,
  };
}

export type PageDepthTier = 'normal' | 'deep';

/**
 * 页级深挖档判定（SD3）：该页绑定概念的有效难度含 ≥1 个 high → deep。
 * writer 篇幅加码与 verifier 搜索预算共用此判定，防两处漂移。
 */
export function derivePageDepthTier(effectiveTiers: DifficultyTier[]): PageDepthTier {
  return effectiveTiers.includes('high') ? 'deep' : 'normal';
}
