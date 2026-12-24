'use client';

import Link from 'next/link';
import { ArrowLeft, ArrowRight, Compass, CornerDownLeft, Link2 } from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import type { ReadingFooterData } from '@/lib/contracts';
import { withSubjectParam } from '@/lib/subject-nav';

function article(slug: string, subjectSlug: string) {
  return withSubjectParam('/wiki/' + slug.split('/').map(encodeURIComponent).join('/'), subjectSlug);
}

export function ReadingFooter({ data, subjectSlug }: { data: ReadingFooterData; subjectSlug: string }) {
  const { t } = useI18n();
  const { previous, next, related } = data;
  return (
    <footer className="mx-auto w-full max-w-[var(--reading-max-width)] pb-8 sm:pb-10" data-reading-footer="">
      {next && (
        <Link
          href={article(next.slug, subjectSlug)}
          rel="next"
          className="group block rounded-xl border border-accent/10 bg-accent-subtle p-5 transition-colors hover:border-accent/30 focus-ring sm:p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-accent-strong">{t('reading.next')}</span>
            {next.minutes && (
              <span className="text-foreground-secondary">{t('reader.minutes', { count: next.minutes })}</span>
            )}
          </div>
          <div className="mt-2 flex items-center justify-between gap-3 text-accent-strong">
            <h2 className="text-xl font-semibold leading-snug [overflow-wrap:anywhere]">
              {next.title || next.slug}
            </h2>
            <ArrowRight
              aria-hidden
              className="h-5 w-5 shrink-0 motion-safe:transition-transform motion-safe:group-hover:translate-x-1"
            />
          </div>
          {next.summary && (
            <p className="mt-2 line-clamp-3 text-sm leading-6 text-foreground-secondary [overflow-wrap:anywhere]">
              {next.summary}
            </p>
          )}
        </Link>
      )}
      {!!related.length && (
        <nav aria-label={t('reading.related')} className="mt-6">
          <h2 className="mb-2 text-xs font-medium text-foreground-secondary">{t('reading.related')}</h2>
          {related.map((item) => (
            <Link
              key={item.subjectSlug + ':' + item.slug}
              href={article(item.slug, item.subjectSlug)}
              className="group -mx-2 flex items-start gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-subtle focus-ring"
            >
              {item.kind === 'incoming' ? (
                <CornerDownLeft aria-hidden className="mt-1 h-4 w-4 shrink-0 text-foreground-tertiary" />
              ) : (
                <Link2 aria-hidden className="mt-1 h-4 w-4 shrink-0 text-foreground-tertiary" />
              )}
              <span className="min-w-0">
                <span className="flex flex-wrap items-baseline gap-x-2 text-[15px] font-medium text-foreground [overflow-wrap:anywhere] group-hover:text-link">
                  {item.title || item.slug}
                  {item.subjectSlug !== subjectSlug && (
                    <span className="text-xs font-normal text-foreground-secondary">{item.subjectName}</span>
                  )}
                  {item.kind === 'application' && (
                    <span className="text-xs font-normal text-foreground-secondary">
                      {t('wiki.connections.applications')}
                    </span>
                  )}
                </span>
                {item.summary && (
                  <span className="mt-1 line-clamp-1 text-[13px] text-foreground-secondary [overflow-wrap:anywhere]">
                    {item.summary}
                  </span>
                )}
              </span>
            </Link>
          ))}
        </nav>
      )}
      <nav
        aria-label={t('reading.navigation')}
        className="mt-6 flex flex-wrap items-center gap-4 border-t border-border-subtle pt-4 text-sm text-foreground-secondary"
      >
        {previous && (
          <Link
            className="inline-flex min-w-0 max-w-[60%] items-center gap-2 rounded py-2 hover:text-link focus-ring"
            title={previous.title}
            href={article(previous.slug, subjectSlug)}
            rel="prev"
          >
            <ArrowLeft aria-hidden className="h-4 w-4 shrink-0" />
            <span className="shrink-0">{t('reading.previous')}</span>
            <span className="hidden truncate text-[13px] sm:block">{previous.title}</span>
          </Link>
        )}
        <Link
          className="ml-auto inline-flex items-center gap-2 rounded py-2 hover:text-link focus-ring"
          href={withSubjectParam('/', subjectSlug)}
        >
          <Compass aria-hidden className="h-4 w-4" />
          {t('reading.explore')}
        </Link>
      </nav>
    </footer>
  );
}
