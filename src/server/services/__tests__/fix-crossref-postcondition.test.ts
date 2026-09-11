import { describe, expect, it } from 'vitest';
import { recheckCrossrefFindings } from '../fix-crossref-postcondition';
import type { EnrichedLintFinding } from '@/lib/contracts';

const SUBJECT_ID = 'b8f1faab-17e9-45d7-b8a9-38c9364ffba8';
const SUBJECT_SLUG = 'linear-algebra';

function finding(
  overrides: Partial<EnrichedLintFinding> = {},
): EnrichedLintFinding {
  return {
    id: 'a'.repeat(64),
    type: 'missing-crossref',
    severity: 'info',
    pageSlug: 'determinant-geometry',
    targetSlug: 'eigenvalues-and-eigenvectors',
    description: '几何意义页在结尾提到“特征值”这一已有专题页，但没有添加 wikilink。',
    suggestedFix: null,
    subjectId: SUBJECT_ID,
    subjectSlug: SUBJECT_SLUG,
    ...overrides,
  };
}

function pages(map: Record<string, string>) {
  return (slug: string) => map[slug] ?? null;
}

describe('recheckCrossrefFindings', () => {
  it('页面已有指向 targetSlug 的链接 → resolved', () => {
    const result = recheckCrossrefFindings({
      findings: [finding()],
      readPage: pages({
        'determinant-geometry': '……与[[eigenvalues-and-eigenvectors|特征值]]时反复被调用。',
      }),
      subjectSlug: SUBJECT_SLUG,
    });

    expect(result.resolvedFindingIds).toEqual(['a'.repeat(64)]);
    expect(result.residualFindings).toEqual([]);
  });

  it('页面仍没有该链接 → residual，并说明缺的是哪个目标', () => {
    const result = recheckCrossrefFindings({
      findings: [finding()],
      readPage: pages({
        'determinant-geometry': '……与特征值时反复被调用，但没有链接。',
      }),
      subjectSlug: SUBJECT_SLUG,
    });

    expect(result.resolvedFindingIds).toEqual([]);
    expect(result.residualFindings).toHaveLength(1);
    expect(result.residualFindings[0]).toMatchObject({
      type: 'missing-crossref',
      severity: 'info',
      pageSlug: 'determinant-geometry',
    });
    expect(result.residualFindings[0].description)
      .toContain('eigenvalues-and-eigenvectors');
  });

  // 本轮真实缺陷的回归锚点：修复落在正文末尾（offset 9669 / 全长 9718），
  // 旧实现把页面截到 8000 字后送模型，那一句根本没进 prompt，只能保守判 residual。
  // 确定性判据读全文，页面多长都不影响结论。
  it('修复落在 8000 字截断线之后的长页面 → 仍判 resolved', () => {
    const filler = '这一节继续推导行列式的几何意义，'.repeat(600);
    const body = `${filler}\n\n这套几何直觉，也正是后续讨论逆矩阵公式（[[cramers-rule-and-adjugate]]）与[[eigenvalues-and-eigenvectors|特征值]]时反复被调用的基础图像。`;
    expect(body.length).toBeGreaterThan(8_000);
    expect(body.indexOf('[[eigenvalues-and-eigenvectors|')).toBeGreaterThan(8_000);

    const result = recheckCrossrefFindings({
      findings: [finding()],
      readPage: pages({ 'determinant-geometry': body }),
      subjectSlug: SUBJECT_SLUG,
    });

    expect(result.resolvedFindingIds).toEqual(['a'.repeat(64)]);
    expect(result.residualFindings).toEqual([]);
  });

  it('缺 targetSlug 的旧快照 → residual，不抛错', () => {
    const result = recheckCrossrefFindings({
      findings: [finding({ targetSlug: undefined })],
      readPage: pages({
        'determinant-geometry': '……与[[eigenvalues-and-eigenvectors|特征值]]……',
      }),
      subjectSlug: SUBJECT_SLUG,
    });

    expect(result.resolvedFindingIds).toEqual([]);
    expect(result.residualFindings).toHaveLength(1);
  });

  it('页面已被删除 → residual', () => {
    const result = recheckCrossrefFindings({
      findings: [finding()],
      readPage: pages({}),
      subjectSlug: SUBJECT_SLUG,
    });

    expect(result.resolvedFindingIds).toEqual([]);
    expect(result.residualFindings).toHaveLength(1);
  });

  it('跨主题链接不算已修：目标在本 subject，链接却指向别的 subject', () => {
    const result = recheckCrossrefFindings({
      findings: [finding()],
      readPage: pages({
        'determinant-geometry': '见 [[other-subject:eigenvalues-and-eigenvectors]]',
      }),
      subjectSlug: SUBJECT_SLUG,
    });

    expect(result.resolvedFindingIds).toEqual([]);
    expect(result.residualFindings).toHaveLength(1);
  });

  it('标题形式的链接经 resolveTitle 判 resolved', () => {
    const result = recheckCrossrefFindings({
      findings: [finding()],
      readPage: pages({ 'determinant-geometry': '见 [[特征值与特征向量]]' }),
      subjectSlug: SUBJECT_SLUG,
      resolveTitle: (title) => (
        title === '特征值与特征向量' ? 'eigenvalues-and-eigenvectors' : undefined
      ),
    });

    expect(result.resolvedFindingIds).toEqual(['a'.repeat(64)]);
  });

  it('非 missing-crossref 的 finding 既不 resolved 也不 residual', () => {
    const result = recheckCrossrefFindings({
      findings: [
        finding({ id: 'b'.repeat(64), type: 'contradiction', targetSlug: undefined }),
      ],
      readPage: pages({ 'determinant-geometry': '正文' }),
      subjectSlug: SUBJECT_SLUG,
    });

    expect(result.resolvedFindingIds).toEqual([]);
    expect(result.residualFindings).toEqual([]);
  });

  it('多条混合时逐条独立判定，顺序稳定', () => {
    const result = recheckCrossrefFindings({
      findings: [
        finding({ id: 'a'.repeat(64) }),
        finding({
          id: 'c'.repeat(64),
          pageSlug: 'determinant',
          targetSlug: 'matrix',
          description: '行列式页提到矩阵乘法但未链接。',
        }),
      ],
      readPage: pages({
        'determinant-geometry': '……[[eigenvalues-and-eigenvectors|特征值]]……',
        determinant: '提到矩阵乘法，但没有链接。',
      }),
      subjectSlug: SUBJECT_SLUG,
    });

    expect(result.resolvedFindingIds).toEqual(['a'.repeat(64)]);
    expect(result.residualFindings).toHaveLength(1);
    expect(result.residualFindings[0].pageSlug).toBe('determinant');
  });

  it('空输入返回空结果，不读任何页面', () => {
    let reads = 0;
    const result = recheckCrossrefFindings({
      findings: [],
      readPage: () => { reads += 1; return null; },
      subjectSlug: SUBJECT_SLUG,
    });

    expect(result).toEqual({ resolvedFindingIds: [], residualFindings: [] });
    expect(reads).toBe(0);
  });
});
