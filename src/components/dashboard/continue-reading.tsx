'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { BookMarked, ChevronRight, X } from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { IconButton } from '@/components/ui/icon-button';
import { OverlayPortal, useOverlayMotion } from '@/components/ui/overlay-portal';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { useReadingList } from '@/hooks/use-reading-list';
import type { ReadingList, ReadingSummary } from '@/lib/contracts';
import { readingLabel, resumeHref } from '@/lib/reading-navigation';
import { withSubjectParam } from '@/lib/subject-nav';
import type { Exploration } from './exploration';
import { ReadingArt } from './reading-art';

type Page = Exploration['pages'][number];
type Item = { page: Page; record: ReadingSummary };

export function ContinueReading({
  pages,
  subjectId,
  subjectSlug,
  initial,
}: {
  pages: Page[];
  subjectId: string;
  subjectSlug: string;
  initial: ReadingList;
}) {
  const { t } = useI18n();
  const [history, setHistory] = useState(false);
  const { data = initial, isError, refetch } = useReadingList(subjectId, true, initial);
  const items = useMemo(() => {
    const bySlug = new Map(pages.map((page) => [page.slug, page]));
    return data.items.flatMap((record) => {
      const page = bySlug.get(record.slug);
      return page ? [{ page, record }] : [];
    });
  }, [data.items, pages]);
  const continuing = items.filter((item) => item.record.furthest < 100).slice(0, 3);
  if (!items.length && !isError) return null;
  return (
    <>
      <section aria-label={continuing.length ? t('explore.continue') : undefined}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {continuing.length > 0 && <h2 className="text-base font-semibold">{t('explore.continue')}</h2>}
          {isError && (
            <button
              type="button"
              onClick={() => void refetch()}
              className="min-h-11 rounded text-xs text-link focus-ring lg:min-h-0"
            >
              {t('reading.retryList')}
            </button>
          )}
          {!!items.length && (
            <button
              type="button"
              onClick={() => setHistory(true)}
              className="ml-auto inline-flex min-h-11 items-center gap-1 rounded py-1 text-[13px] text-foreground-tertiary hover:text-link focus-ring lg:min-h-0"
            >
              {t('explore.readings')}
              <ChevronRight aria-hidden className="h-4 w-4" />
            </button>
          )}
        </div>
        {continuing.length > 0 && (
          <div className="resume-cards mt-3">
            {continuing.map(({ record, page }, index) => (
              <Link
                key={page.slug}
                href={resumeHref(page.slug, subjectSlug)}
                className="resume-card group relative flex min-w-0 flex-col justify-between overflow-hidden rounded-xl border border-border px-5 py-4 transition-colors hover:border-accent/50 focus-ring"
                data-art={index}
                title={page.title}
              >
                <ReadingArt type={index} />
                <span className="relative block max-w-[74%] truncate text-xs text-foreground-tertiary">
                  {page.tags[0] || t('reading.state')}
                </span>
                <h3 className="relative mt-1.5 line-clamp-2 max-w-[75%] text-[17px] font-semibold leading-snug text-foreground [overflow-wrap:anywhere] group-hover:text-link">
                  {page.title || page.slug}
                </h3>
                <div className="relative mt-auto flex items-center gap-2.5 pt-2 text-xs tabular-nums text-foreground-secondary">
                  <span className="h-1 w-[30%] max-w-24 overflow-hidden rounded-full bg-border">
                    <span
                      className="block h-full rounded-full bg-[rgb(var(--ink))]"
                      style={{ width: record.furthest + '%' }}
                    />
                  </span>
                  {record.furthest}%
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>
      <OverlayPortal>
        {history && <ReadingHistory items={items} subjectSlug={subjectSlug} close={() => setHistory(false)} />}
      </OverlayPortal>
    </>
  );
}

function ReadingHistory({
  items,
  subjectSlug,
  close,
}: {
  items: Item[];
  subjectSlug: string;
  close: () => void;
}) {
  const { t, formatDate } = useI18n();
  const motion = useOverlayMotion();
  const ref = useDialogFocus(!motion?.inert, true, close);
  return (
    <div
      ref={ref}
      {...motion}
      role="dialog"
      aria-modal="true"
      aria-label={t('explore.readings')}
      className="fixed inset-0 z-sheet grid place-items-center bg-overlay/40 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <section className="flex max-h-[78dvh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-xl">
        <div className="flex items-center gap-2.5 border-b border-border-subtle px-5 py-3">
          <BookMarked className="h-4 w-4 text-accent" aria-hidden />
          <h2 className="grow text-base font-semibold">{t('explore.readings')}</h2>
          <IconButton className="h-11 w-11 lg:h-9 lg:w-9" onClick={close} aria-label={t('common.close')} data-initial-focus="">
            <X />
          </IconButton>
        </div>
        <ul className="divide-y divide-border-subtle overflow-y-auto overscroll-contain px-3 py-2">
          {items.map(({ page, record }) => (
            <li key={page.slug}>
              <Link
                href={
                  record.furthest === 100
                    ? withSubjectParam('/wiki/' + page.slug, subjectSlug)
                    : resumeHref(page.slug, subjectSlug)
                }
                className="flex items-center gap-3 rounded-lg px-3 py-3 hover:bg-subtle focus-ring"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{page.title}</span>
                  <span className="mt-1 block text-xs text-foreground-secondary">
                    {readingLabel(t, record)}
                  </span>
                </span>
                <time dateTime={record.updatedAt} className="text-xs text-foreground-tertiary">
                  {formatDate(record.updatedAt, {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </time>
                <ChevronRight className="h-4 w-4 text-foreground-tertiary" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
