import { describe, expect, it } from 'vitest';
import type { EvidenceRow } from '@/lib/contracts';
import {
  deriveConceptDifficulty,
  derivePageDepthTier,
  STRONG_NEGATIVE_ESCALATE_THRESHOLD,
  STRONG_NEGATIVE_ESCALATE_TWICE_THRESHOLD,
} from '../difficulty';

function ev(kind: EvidenceRow['kind'], polarity: EvidenceRow['polarity'], strength: EvidenceRow['strength']): EvidenceRow {
  return { kind, polarity, strength, anchor: null, createdAt: '2026-09-01T00:00:00.000Z' };
}

const strongNeg = () => ev('quiz-wrong', 'negative', 'strong');
const weakNeg = () => ev('citation-hit', 'negative', 'weak');
const positive = () => ev('quiz-correct', 'positive', 'strong');
const exposure = () => ev('page-read', 'exposure', 'weak');

describe('deriveConceptDifficulty', () => {
  it('零证据时 effective 等于先验，rule=prior', () => {
    const v = deriveConceptDifficulty('medium', []);
    expect(v.effective).toBe('medium');
    expect(v.rule).toBe('prior');
    expect(v.strongNegatives).toBe(0);
  });

  it('strong 负向达到阈值抬一档（low→medium）', () => {
    const rows = Array.from({ length: STRONG_NEGATIVE_ESCALATE_THRESHOLD }, strongNeg);
    const v = deriveConceptDifficulty('low', rows);
    expect(v.effective).toBe('medium');
    expect(v.rule).toBe('escalated-1');
  });

  it('strong 负向达到二档阈值抬两档（low→high），并封顶 high', () => {
    const rows = Array.from({ length: STRONG_NEGATIVE_ESCALATE_TWICE_THRESHOLD }, strongNeg);
    expect(deriveConceptDifficulty('low', rows).effective).toBe('high');
    expect(deriveConceptDifficulty('low', rows).rule).toBe('escalated-2');
    // high 先验无法再抬，但归因仍如实报告
    const capped = deriveConceptDifficulty('high', rows);
    expect(capped.effective).toBe('high');
  });

  it('weak 负向 / 正向 / exposure 都不计入抬档（只升不降，正向不减难度）', () => {
    const rows = [weakNeg(), weakNeg(), weakNeg(), positive(), positive(), exposure()];
    const v = deriveConceptDifficulty('medium', rows);
    expect(v.effective).toBe('medium');
    expect(v.rule).toBe('prior');
    expect(v.strongNegatives).toBe(0);
  });

  it('阈值以下的 strong 负向不抬档', () => {
    const rows = Array.from({ length: STRONG_NEGATIVE_ESCALATE_THRESHOLD - 1 }, strongNeg);
    expect(deriveConceptDifficulty('low', rows).effective).toBe('low');
  });
});

describe('derivePageDepthTier', () => {
  it('含至少一个 high → deep', () => {
    expect(derivePageDepthTier(['low', 'high', 'medium'])).toBe('deep');
  });

  it('无 high → normal（含空列表）', () => {
    expect(derivePageDepthTier(['low', 'medium'])).toBe('normal');
    expect(derivePageDepthTier([])).toBe('normal');
  });
});
