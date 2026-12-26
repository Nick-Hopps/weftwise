'use client';

import Link from 'next/link';
import { memo, type MouseEventHandler } from 'react';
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
  onNavigate?: MouseEventHandler<HTMLAnchorElement>;
}) {
  const { t } = useI18n();
  const description = progress === undefined ? undefined : readingLabel(t, progress);
  // 手机抽屉每次打开都重新挂载。保留原生链接供查找、长按和键盘使用，
  // 共享站内导航处理，避免为每篇文章挂载路由监听及预取。
  const ArticleLink = onNavigate ? 'a' : Link;
  return (
    <ArticleLink
      aria-current={current ? 'page' : undefined}
      aria-description={description}
      title={description ? page.title + ' · ' + description : page.title}
      href={resumeHref(page.slug, subjectSlug)}
      onClick={onNavigate}
      className={cn(
        'relative flex h-11 items-center gap-2.5 rounded-md pl-7 pr-2 text-sm transition-colors focus-ring lg:h-[33px]',
        current
          ? 'bg-accent-subtle font-semibold text-accent-strong'
          : 'text-foreground-secondary hover:bg-subtle hover:text-foreground',
      )}
    >
      {current ? (
        <Bookmark className="h-4 w-3.5 shrink-0 fill-accent text-accent" aria-hidden />
      ) : onNavigate && !progress ? (
        <span aria-hidden className={cn('mx-px h-3 w-3 shrink-0 rounded-full border border-foreground-tertiary', progress === undefined && 'opacity-40')} />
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
    </ArticleLink>
  );
});
