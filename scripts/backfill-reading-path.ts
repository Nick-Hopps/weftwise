/**
 * CLI script — 为存量主题回填学习路线：每个需要的 subject 入队一个 `reading-path` job，
 * 由 worker 补齐缺失的 pathSummary、计算路线清单并按新顺序重渲染 index.md。
 *
 * Usage:
 *   npm run vault:backfill-reading-path              # dry-run，只打印各主题统计
 *   npm run vault:backfill-reading-path -- --apply   # 入队 job（需 worker 在运行才会执行）
 *
 * 本脚本自身不调 LLM、不写 vault：真正的写入由 worker 走 Saga 完成（带 vault 锁与 git 提交）。
 * 同 subject 已有排队中的 reading-path job 时入队会被去重。
 * 见 docs/specs/2026-09-28-reading-path.md D10。
 */

import { parseFrontmatter } from '../src/server/wiki/frontmatter';

export interface BackfillRow {
  subjectId: string;
  slug: string;
  name: string;
  pages: number;
  missingSummaries: number;
  hasOrder: boolean;
  needsJob: boolean;
}

/** 统计一个 subject 的回填需求；无内容页的主题不需要入队 */
export function summarizeSubjectForBackfill(
  subject: { id: string; slug: string; name: string },
  pages: ReadonlyArray<{ slug: string; tags?: string[] }>,
  readRaw: (slug: string) => string | null,
  hasOrder: boolean,
): BackfillRow {
  const content = pages.filter((p) => !(p.tags ?? []).includes('meta'));
  let missing = 0;
  for (const page of content) {
    const raw = readRaw(page.slug);
    if (raw === null) continue;
    if (!parseFrontmatter(raw).data.pathSummary?.trim()) missing++;
  }
  return {
    subjectId: subject.id,
    slug: subject.slug,
    name: subject.name,
    pages: content.length,
    missingSummaries: missing,
    hasOrder,
    needsJob: content.length > 0 && (!hasOrder || missing > 0),
  };
}

export function formatBackfillReport(rows: readonly BackfillRow[]): string {
  const lines = ['subject | pages | missing pathSummary | order file | action'];
  for (const row of rows) {
    lines.push(
      `${row.slug} (${row.name}) | ${row.pages} | ${row.missingSummaries} | ${row.hasOrder ? 'yes' : 'no'} | ${row.needsJob ? 'enqueue' : 'skip'}`,
    );
  }
  return lines.join('\n');
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const { listSubjects } = await import('../src/server/db/repos/subjects-repo');
  const pagesRepo = await import('../src/server/db/repos/pages-repo');
  const { readPageRawInSubject } = await import('../src/server/wiki/wiki-store');
  const { readReadingPath } = await import('../src/server/reading-path/store');

  const rows = listSubjects().map((subject) =>
    summarizeSubjectForBackfill(
      subject,
      pagesRepo.getAllPages(subject.id),
      (slug) => readPageRawInSubject(subject.slug, slug),
      readReadingPath(subject.slug).exists,
    ),
  );
  console.log(formatBackfillReport(rows));

  if (!apply) {
    console.log('\nDry run. Re-run with --apply to enqueue reading-path jobs.');
    return;
  }
  const { enqueueReadingPath } = await import('../src/server/services/reading-path-enqueue');
  for (const row of rows.filter((r) => r.needsJob)) {
    const job = enqueueReadingPath(row.subjectId);
    console.log(`enqueued reading-path job ${job.id} for ${row.slug}`);
  }
  console.log('\nJobs are processed by the worker (npm run dev:all / start:all).');
}

if (process.argv[1] && process.argv[1].endsWith('backfill-reading-path.ts')) {
  void main();
}
