import { cookies } from 'next/headers';
import { count, eq } from 'drizzle-orm';
import * as pagesRepo from '@/server/db/repos/pages-repo';
import * as subjectsRepo from '@/server/db/repos/subjects-repo';
import { GENERAL_SUBJECT_SLUG } from '@/server/wiki/page-identity';
import { getDb } from '@/server/db/client';
import { sources } from '@/server/db/schema';
import { PageSubjectSync } from '@/components/subjects/page-subject-sync';
import { DueForReview } from '@/components/dashboard/due-for-review';
import { listProgress } from '@/server/db/repos/reading-progress-repo';
import { continueReading } from '@/lib/reading-navigation';
import { ContinueReading } from '@/components/dashboard/continue-reading';
import { RecentPages } from '@/components/dashboard/recent-pages';
import { Explorer } from '@/components/dashboard/explorer';
import { buildExploration } from '@/components/dashboard/exploration';
import { getServerI18n } from '@/lib/i18n/server';
import { withSubjectParam } from '@/lib/subject-nav';
import { DashboardHero } from './_components/dashboard-hero';
import { DashboardIngestHero } from './_components/dashboard-ingest-hero';

export default async function DashboardPage({
  searchParams,
}: {
  searchParams?: Promise<{ s?: string | string[] }>;
}) {
  const { t, formatDate, formatNumber } = await getServerI18n();
  const requested = (await searchParams)?.s;
  const slug = Array.isArray(requested) ? requested[0] : requested;
  const cookie = (await cookies()).get('wiki_subject')?.value ?? GENERAL_SUBJECT_SLUG;
  const subject =
    (slug ? subjectsRepo.getBySlug(slug) : null) ??
    subjectsRepo.getBySlug(cookie) ??
    subjectsRepo.getFallbackSubject();
  if (!subject) throw new Error('No project exists yet');

  const { pages, links } = pagesRepo.getSubjectGraph(subject.id);
  const data = buildExploration(subject.id, pages, links);
  const sync = <PageSubjectSync subject={{ id: subject.id, slug: subject.slug }} />;
  if (!data.pages.length)
    return (
      <>
        {sync}
        <DashboardHero key={subject.id} />
      </>
    );

  const sourceCount =
    getDb().select({ count: count() }).from(sources).where(eq(sources.subjectId, subject.id)).get()?.count ?? 0;
  const items = listProgress(subject.id);
  const initialReading = { items, continuing: continueReading(items) };
  const stats = [
    { label: t(data.pages.length === 1 ? 'dashboard.page' : 'dashboard.pages'), value: data.pages.length },
    { label: t(data.edges.length === 1 ? 'dashboard.link' : 'dashboard.links'), value: data.edges.length },
    { label: t(sourceCount === 1 ? 'dashboard.source' : 'dashboard.sources'), value: sourceCount },
  ];

  return (
    <div className="explore-home mx-auto w-full min-w-0 space-y-6 sm:space-y-7">
      {sync}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-balance text-2xl font-semibold leading-tight tracking-tight [overflow-wrap:anywhere] sm:text-[27px]">
            {subject.name}
          </h1>
          <ul className="mt-2.5 flex flex-wrap gap-y-1 text-[13px] text-foreground-tertiary">
            {stats.map(({ label, value }) => (
              <li
                key={label}
                className="inline-flex items-center gap-1.5 [&:not(:first-child)]:before:mx-2 [&:not(:first-child)]:before:h-1 [&:not(:first-child)]:before:w-1 [&:not(:first-child)]:before:rounded-full [&:not(:first-child)]:before:bg-border-strong"
              >
                <span className="tabular-nums">{formatNumber(value)}</span>
                {label}
              </li>
            ))}
          </ul>
        </div>
        <DashboardIngestHero key={subject.id} compact />
      </div>
      <ContinueReading
        key={'read:' + subject.id}
        subjectId={subject.id}
        subjectSlug={subject.slug}
        pages={data.pages}
        initial={initialReading}
      />
      <Explorer key={subject.id} subjectSlug={subject.slug} data={data} />
      <DueForReview subjectSlug={subject.slug} />
      <RecentPages
        subjectId={subject.id}
        subjectSlug={subject.slug}
        pages={data.pages}
        initial={initialReading}
      />
    </div>
  );
}
