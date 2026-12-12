import Link from 'next/link';
import { cookies } from 'next/headers';
import { BookOpenText, ChevronRight, Database, FileText, Link2 } from 'lucide-react';
import { count, eq } from 'drizzle-orm';
import * as pagesRepo from '@/server/db/repos/pages-repo';
import * as subjectsRepo from '@/server/db/repos/subjects-repo';
import { GENERAL_SUBJECT_SLUG } from '@/server/wiki/page-identity';
import { getDb } from '@/server/db/client';
import { sources } from '@/server/db/schema';
import { PageSubjectSync } from '@/components/subjects/page-subject-sync';
import { DueForReview } from '@/components/dashboard/due-for-review';
import { Explorer } from '@/components/dashboard/explorer';
import { buildExploration } from '@/components/dashboard/exploration';
import { Tag } from '@/components/ui/tag';
import { getServerI18n } from '@/lib/i18n/server';
import { withSubjectParam } from '@/lib/subject-nav';
import { DashboardHero } from './_components/dashboard-hero';
import { DashboardIngestHero } from './_components/dashboard-ingest-hero';

export default async function DashboardPage({ searchParams }: {
  searchParams?: Promise<{ s?: string | string[] }>;
}) {
  const { t, formatDate, formatNumber } = await getServerI18n();
  const requested = (await searchParams)?.s;
  const slug = Array.isArray(requested) ? requested[0] : requested;
  const cookie = (await cookies()).get('wiki_subject')?.value ?? GENERAL_SUBJECT_SLUG;
  const subject = (slug ? subjectsRepo.getBySlug(slug) : null)
    ?? subjectsRepo.getBySlug(cookie) ?? subjectsRepo.getFallbackSubject();
  if (!subject) throw new Error('No project exists yet');

  const { pages, links } = pagesRepo.getSubjectGraph(subject.id);
  const data = buildExploration(subject.id, pages, links);
  const sync = <PageSubjectSync subject={{ id: subject.id, slug: subject.slug }} />;
  if (!data.pages.length) return <>{sync}<DashboardHero key={subject.id} /></>;

  const sourceCount = getDb().select({ count: count() }).from(sources)
    .where(eq(sources.subjectId, subject.id)).get()?.count ?? 0;
  const stats = [
    { icon: BookOpenText, label: t(data.pages.length === 1 ? 'dashboard.page' : 'dashboard.pages'), value: data.pages.length },
    { icon: Link2, label: t(data.edges.length === 1 ? 'dashboard.link' : 'dashboard.links'), value: data.edges.length },
    { icon: Database, label: t(sourceCount === 1 ? 'dashboard.source' : 'dashboard.sources'), value: sourceCount },
  ];

  return (
    <div className="mx-auto w-full max-w-[1440px] space-y-7 px-4 py-6 sm:px-7 sm:py-8 xl:px-10">
      {sync}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-[26px] font-semibold leading-tight tracking-tight sm:text-[30px]">{t('explore.title')}</h1>
          <ul className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 text-xs text-foreground-secondary">
            {stats.map(({ icon: Icon, label, value }) => (
              <li key={label} className="inline-flex items-center gap-1.5">
                <Icon className="h-3.5 w-3.5 text-foreground-tertiary" aria-hidden />
                <span className="font-medium tabular-nums">{formatNumber(value)}</span>{label}
              </li>
            ))}
          </ul>
        </div>
        <DashboardIngestHero key={subject.id} compact />
      </div>
      <Explorer key={subject.id} subjectSlug={subject.slug} data={data} />
      <DueForReview />
      <section aria-labelledby="recent-pages-heading">
        <h2 id="recent-pages-heading" className="mb-3 text-lg font-semibold">{t('explore.latest')}</h2>
        <ul className="divide-y divide-border-subtle border-t border-border-subtle">
          {data.pages.slice(0, 10).map((page) => (
            <li key={page.slug}>
              <Link href={withSubjectParam('/wiki/' + page.slug, subject.slug)}
                className="group flex min-h-16 items-center gap-3 rounded-md px-1 py-3 transition-colors hover:bg-subtle focus-ring sm:px-3">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-accent-subtle text-accent">
                  <FileText className="h-[17px] w-[17px]" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium group-hover:text-accent">{page.title}</span>
                  {page.summary && <span className="mt-0.5 block truncate text-xs text-foreground-tertiary">{page.summary}</span>}
                </span>
                <span className="hidden max-w-[25%] gap-1 overflow-hidden md:flex">
                  {page.tags.slice(0, 2).map((tag) => <Tag key={tag}>{tag}</Tag>)}
                </span>
                <time dateTime={page.updatedAt} className="shrink-0 text-xs tabular-nums text-foreground-tertiary">
                  {formatDate(page.updatedAt, { month: 'short', day: 'numeric' })}
                </time>
                <ChevronRight className="hidden h-4 w-4 text-foreground-tertiary sm:block" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
