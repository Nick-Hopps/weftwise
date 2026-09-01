import * as difficultyRepo from '@/server/db/repos/difficulty-repo';
import * as evidenceRepo from '@/server/db/repos/evidence-repo';
import { deriveConceptDifficulty } from './difficulty';
import type { ExplainForm } from '@/server/db/repos/difficulty-repo';

const LOCAL_USER_ID = 'local';

export interface PageDifficultyEntry {
  concept: string;
  difficulty: 'low' | 'medium' | 'high';
  explainForms: ExplainForm[];
  note: string | null;
}

/**
 * 读取某页的有效难点条目：先验（planner 快照）⊕ 后验（page_evidence 读时派生，
 * SD2 页级聚合，只升不降）。P1 预留接口的第一个生产消费者（D-4 接线）：
 * 深入解释卡片的生成 prompt 按它决定深挖侧重；后续 re-ingest/verify 场景复用。
 */
export function buildPageDifficulties(subjectId: string, pageSlug: string): PageDifficultyEntry[] {
  const priors = difficultyRepo.listByPageSlugs(subjectId, [pageSlug]);
  if (priors.length === 0) return [];
  const evidence = evidenceRepo.listForPage(LOCAL_USER_ID, subjectId, pageSlug);
  return priors.map((row) => ({
    concept: row.label,
    difficulty: deriveConceptDifficulty(row.prior, evidence).effective,
    explainForms: row.explainForms,
    note: row.note,
  }));
}
