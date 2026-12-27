'use client';

import Link from 'next/link';
import { ChevronRight, FileText } from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { ReadingRing } from '@/components/shared/reading-ring';
import { Tag } from '@/components/ui/tag';
import { useReadingList } from '@/hooks/use-reading-list';
import type { ReadingList } from '@/lib/contracts';
import { readingLabel } from '@/lib/reading-navigation';
import { withSubjectParam } from '@/lib/subject-nav';
import type { Exploration } from './exploration';

/** 首页「最近更新」：复用已查好的阅读清单，显示阅读环与更新徽标。 */
export function RecentPages({
  pages,
  subjectId,
  subjectSlug,
  initial,
}: {
  pages: Exploration['pages'];
  subjectId: string;
  subjectSlug: string;
  initial: ReadingList;
}) {
  const { t, formatDate } = useI18n();
  const { data = initial } = useReadingList(subjectId, true, initial);
  const progressBySlug = new Map(data.items.map((item) => [item.slug, item]));
  return (
    <section aria-labelledby="recent-pages-heading">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 id="recent-pages-heading" className="text-base font-semibold">
          {t('explore.latest')}
        </h2>
        <Link
          href={withSubjectParam('/history', subjectSlug)}
          className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded py-1 text-[13px] text-foreground-tertiary hover:text-link focus-ring lg:min-h-0"
        >
          {t('explore.history')}
          <ChevronRight className="h-4 w-4" aria-hidden />
        </Link>
      </div>
      <ul className="divide-y divide-border-subtle overflow-hidden rounded-xl border border-border bg-surface">
        {pages.slice(0, 4).map((page) => {
          const progress = progressBySlug.get(page.slug);
          const description = progress ? readingLabel(t, progress) : undefined;
          return (
            <li key={page.slug}>
              <Link
                href={withSubjectParam('/wiki/' + page.slug, subjectSlug)}
                title={page.summary || page.title}
                aria-description={description}
                className="group flex min-h-12 items-center gap-3 px-4 py-3 text-sm transition-colors hover:bg-subtle focus-ring sm:px-5"
              >
                {progress ? (
                  <ReadingRing progress={progress.furthest} />
                ) : (
                  <FileText className="h-4 w-4 shrink-0 text-foreground-tertiary" aria-hidden />
                )}
                <span className="min-w-0 flex-1 truncate font-medium group-hover:text-link">
                  {page.title}
                </span>
                {progress?.hasUpdate && (
                  <Tag tone="warning" size="sm" className="shrink-0">
                    {t('explore.updated')}
                  </Tag>
                )}
                <span className="hidden max-w-[22%] truncate text-xs text-foreground-tertiary sm:block">
                  {page.tags[0]}
                </span>
                <time
                  dateTime={page.updatedAt}
                  className="min-w-20 shrink-0 text-right text-xs tabular-nums text-foreground-tertiary"
                >
                  {formatDate(page.updatedAt, { month: 'short', day: 'numeric' })}
                </time>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
