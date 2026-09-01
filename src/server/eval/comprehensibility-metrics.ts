import { z } from 'zod';

/**
 * 可理解性 rubric 的指标纯函数（P1 T0）。
 *
 * 五个维度统一为「分越高越好」（1–5 整档）：
 * - difficultyExposition — 难点展开度：难概念被真正解释而非断言
 * - workedExamples      — 案例可走通性：例子带具体输入/步骤/结果
 * - stepContinuity      — 推理连贯度（跳步密度的正向表述）
 * - termDefinition      — 术语先定义后使用
 * - structure           — 结构完整性（对照维度，防深挖换来结构倒退）
 *
 * LLM 评分有噪音：本模块只提供均值与差值，用于同源文档新旧链路的方向性对比
 * （spec D8），不承诺绝对分数的可比性。
 */
export const RUBRIC_DIMENSIONS = [
  'difficultyExposition',
  'workedExamples',
  'stepContinuity',
  'termDefinition',
  'structure',
] as const;

export type RubricDimension = (typeof RUBRIC_DIMENSIONS)[number];

const dimensionScore = z.number().int().min(1).max(5);

export const PageRubricScoreSchema = z.object({
  slug: z.string().min(1),
  scores: z.object(
    Object.fromEntries(RUBRIC_DIMENSIONS.map((d) => [d, dimensionScore])) as Record<
      RubricDimension,
      typeof dimensionScore
    >,
  ),
  comments: z.string().optional(),
});

export type PageRubricScore = z.infer<typeof PageRubricScoreSchema>;

export interface RubricSummary {
  pageCount: number;
  byDimension: Record<RubricDimension, number>;
  overall: number;
}

export interface RubricDelta {
  pageCountBefore: number;
  pageCountAfter: number;
  byDimension: Record<RubricDimension, number>;
  overall: number;
}

export function summarizeRubric(pages: PageRubricScore[]): RubricSummary {
  if (pages.length === 0) throw new Error('summarizeRubric: no scores to summarize');
  const byDimension = Object.fromEntries(
    RUBRIC_DIMENSIONS.map((dim) => {
      const sum = pages.reduce((acc, p) => acc + p.scores[dim], 0);
      return [dim, sum / pages.length];
    }),
  ) as Record<RubricDimension, number>;
  const overall =
    RUBRIC_DIMENSIONS.reduce((acc, dim) => acc + byDimension[dim], 0) / RUBRIC_DIMENSIONS.length;
  return { pageCount: pages.length, byDimension, overall };
}

export function compareRubricSummaries(before: RubricSummary, after: RubricSummary): RubricDelta {
  const byDimension = Object.fromEntries(
    RUBRIC_DIMENSIONS.map((dim) => [dim, after.byDimension[dim] - before.byDimension[dim]]),
  ) as Record<RubricDimension, number>;
  return {
    pageCountBefore: before.pageCount,
    pageCountAfter: after.pageCount,
    byDimension,
    overall: after.overall - before.overall,
  };
}
