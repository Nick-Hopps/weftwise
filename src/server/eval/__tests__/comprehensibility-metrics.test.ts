import { describe, expect, it } from 'vitest';
import {
  RUBRIC_DIMENSIONS,
  PageRubricScoreSchema,
  summarizeRubric,
  compareRubricSummaries,
  type PageRubricScore,
} from '../comprehensibility-metrics';

function score(slug: string, value: number): PageRubricScore {
  return {
    slug,
    scores: {
      difficultyExposition: value,
      workedExamples: value,
      stepContinuity: value,
      termDefinition: value,
      structure: value,
    },
  };
}

describe('summarizeRubric', () => {
  it('空集抛错（没有分数不允许静默产出 0 分基线）', () => {
    expect(() => summarizeRubric([])).toThrow(/no scores/i);
  });

  it('单页汇总等于该页分数', () => {
    const summary = summarizeRubric([score('a', 4)]);
    expect(summary.pageCount).toBe(1);
    for (const dim of RUBRIC_DIMENSIONS) {
      expect(summary.byDimension[dim]).toBe(4);
    }
    expect(summary.overall).toBe(4);
  });

  it('多页取维度均值，overall 为维度均值的均值', () => {
    const summary = summarizeRubric([
      {
        slug: 'a',
        scores: {
          difficultyExposition: 2,
          workedExamples: 4,
          stepContinuity: 3,
          termDefinition: 5,
          structure: 5,
        },
      },
      {
        slug: 'b',
        scores: {
          difficultyExposition: 4,
          workedExamples: 2,
          stepContinuity: 5,
          termDefinition: 3,
          structure: 5,
        },
      },
    ]);
    expect(summary.pageCount).toBe(2);
    expect(summary.byDimension.difficultyExposition).toBe(3);
    expect(summary.byDimension.workedExamples).toBe(3);
    expect(summary.byDimension.stepContinuity).toBe(4);
    expect(summary.byDimension.termDefinition).toBe(4);
    expect(summary.byDimension.structure).toBe(5);
    expect(summary.overall).toBeCloseTo((3 + 3 + 4 + 4 + 5) / 5, 10);
  });
});

describe('compareRubricSummaries', () => {
  it('逐维度与 overall 输出 after - before 的差值', () => {
    const before = summarizeRubric([score('a', 2)]);
    const after = summarizeRubric([score('a', 4), score('b', 3)]);
    const delta = compareRubricSummaries(before, after);
    for (const dim of RUBRIC_DIMENSIONS) {
      expect(delta.byDimension[dim]).toBeCloseTo(1.5, 10);
    }
    expect(delta.overall).toBeCloseTo(1.5, 10);
    expect(delta.pageCountBefore).toBe(1);
    expect(delta.pageCountAfter).toBe(2);
  });

  it('允许负向差值（倒退可见）', () => {
    const delta = compareRubricSummaries(summarizeRubric([score('a', 5)]), summarizeRubric([score('a', 3)]));
    expect(delta.overall).toBe(-2);
  });
});

describe('PageRubricScoreSchema', () => {
  it('接受 1–5 整数分并拒绝越界/缺维度', () => {
    const ok = PageRubricScoreSchema.safeParse(score('a', 5));
    expect(ok.success).toBe(true);

    const outOfRange = PageRubricScoreSchema.safeParse(score('a', 6));
    expect(outOfRange.success).toBe(false);

    const missing = PageRubricScoreSchema.safeParse({
      slug: 'a',
      scores: { difficultyExposition: 3 },
    });
    expect(missing.success).toBe(false);
  });

  it('拒绝非整数分（rubric 定义为 1–5 整档）', () => {
    expect(PageRubricScoreSchema.safeParse(score('a', 3.5)).success).toBe(false);
  });
});
