'use client';

import Link from 'next/link';
import { memo } from 'react';
import { Bookmark, FileText } from 'lucide-react';
import type { ReadingSummary, WikiPage } from '@/lib/contracts';
import { cn } from '@/lib/cn';
import { readingLabel, resumeHref } from '@/lib/reading-navigation';
import { useI18n } from '@/components/i18n-provider';
import { ReadingRing } from '@/components/shared/reading-ring';

export const SidebarArticle = memo(function SidebarArticle({
  page,
  subjectSlug,
  current,
  progress,
  onNavigate,
}: {
  page: Pick<WikiPage, 'title' | 'slug'>;
  subjectSlug: string;
  current: boolean;
  /** 未加载与确实未读分开。 */
  progress: ReadingSummary | null | undefined;
  onNavigate?: () => void;
}) {
  const { t } = useI18n();
  const description = progress === undefined ? undefined : readingLabel(t, progress);
  return (
    <Link
      aria-current={current ? 'page' : undefined}
      aria-description={description}
      title={description ? page.title + ' · ' + description : page.title}
      href={resumeHref(page.slug, subjectSlug)}
      onClick={onNavigate}
      className={cn(
        'relative flex h-10 items-center gap-2.5 rounded-md pl-7 pr-2 text-sm transition-colors focus-ring lg:h-[33px]',
        current
          ? 'bg-accent-subtle font-semibold text-accent-strong'
          : 'text-foreground-secondary hover:bg-subtle hover:text-foreground',
      )}
    >
      {current ? (
        <Bookmark className="h-4 w-3.5 shrink-0 fill-accent text-accent" aria-hidden />
      ) : progress === undefined ? (
        <FileText className="h-3.5 w-3.5 shrink-0 text-foreground-tertiary" aria-hidden />
      ) : (
        <ReadingRing progress={progress?.furthest ?? 0} />
      )}
      <span className="truncate">{page.title}</span>
      {progress?.hasUpdate && (
        <span
          aria-hidden
          title={t('reading.updated')}
          data-reading-update=""
          className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-warning"
        />
      )}
    </Link>
  );
});
