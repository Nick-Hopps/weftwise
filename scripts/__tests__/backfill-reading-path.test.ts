import { describe, expect, it } from 'vitest';
import { formatBackfillReport, summarizeSubjectForBackfill } from '../backfill-reading-path';

const raw = (pathSummary?: string) => [
  '---',
  'title: t',
  ...(pathSummary ? [`pathSummary: ${pathSummary}`] : []),
  '---',
  '',
  'body',
].join('\n');

describe('summarizeSubjectForBackfill', () => {
  it('统计非 meta 页数、缺摘要数与是否已有清单；空主题不需要入队', () => {
    const pages = [{ slug: 'index', tags: ['meta'] }, { slug: 'a', tags: [] }, { slug: 'b', tags: [] }];
    const reads: Record<string, string> = { a: raw('有'), b: raw() };
    const row = summarizeSubjectForBackfill(
      { id: 's1', slug: 'music', name: '基础乐理' },
      pages,
      (slug) => reads[slug] ?? null,
      false,
    );
    expect(row).toEqual({
      subjectId: 's1', slug: 'music', name: '基础乐理',
      pages: 2, missingSummaries: 1, hasOrder: false, needsJob: true,
    });

    const empty = summarizeSubjectForBackfill({ id: 's2', slug: 'e', name: 'E' }, [], () => null, false);
    expect(empty.needsJob).toBe(false);
  });

  it('已有清单且无缺摘要时不入队', () => {
    const row = summarizeSubjectForBackfill(
      { id: 's1', slug: 'm', name: 'M' },
      [{ slug: 'a', tags: [] }],
      () => raw('有'),
      true,
    );
    expect(row.needsJob).toBe(false);
  });
});

describe('formatBackfillReport', () => {
  it('每个主题一行，标出将入队的主题', () => {
    const text = formatBackfillReport([
      { subjectId: 's1', slug: 'music', name: '基础乐理', pages: 11, missingSummaries: 11, hasOrder: false, needsJob: true },
      { subjectId: 's2', slug: 'done', name: 'Done', pages: 3, missingSummaries: 0, hasOrder: true, needsJob: false },
    ]);
    expect(text).toContain('music');
    expect(text).toMatch(/music.*11.*11.*no.*enqueue/);
    expect(text).toMatch(/done.*skip/);
  });
});
