'use client';

import { useLayoutEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bookmark, Check, CircleDot, FileDiff, RefreshCw, X } from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { OverlayPortal, useOverlayMotion } from '@/components/ui/overlay-portal';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import type { useReadingSession } from '@/hooks/use-reading-session';
import { useApiFetch } from '@/lib/api-fetch';
import { cn } from '@/lib/cn';
import type { ReadingDetail, ReadingScope } from '@/lib/contracts';

type Session = ReturnType<typeof useReadingSession>;

export function ReadingFeedback({ session, refresh }: { session: Session; refresh: () => void }) {
  const { t } = useI18n();
  const [later, setLater] = useState(false);
  if (!session.error && !(session.stale && !later) && !session.resumed) return null;
  return (
    <div
      role={session.error ? 'alert' : 'status'}
      className="fixed bottom-16 left-1/2 z-overlay flex w-max max-w-[92vw] -translate-x-1/2 items-center gap-3 rounded-xl border border-border bg-surface py-2 pl-4 pr-2 text-[13px] text-foreground shadow-lg lg:bottom-7"
    >
      {session.error ? (
        <>
          <span>{t('reading.error')}</span>
          <Button size="sm" intent="outline" onClick={session.retry}>
            {t('common.retry')}
          </Button>
        </>
      ) : session.stale ? (
        <>
          <RefreshCw aria-hidden className="h-4 w-4 shrink-0 text-accent" />
          <span>{t('reading.stale')}</span>
          <Button size="sm" onClick={refresh}>
            {t('reading.reload')}
          </Button>
          <IconButton size="sm" aria-label={t('reading.dismiss')} onClick={() => setLater(true)}>
            <X />
          </IconButton>
        </>
      ) : (
        <>
          <Bookmark aria-hidden className="h-4 w-4 shrink-0 fill-accent text-accent" />
          <span>{t('reading.resumed')}</span>
          <Button size="sm" intent="ghost" className="text-link" onClick={session.restart}>
            {t('reading.restart')}
          </Button>
        </>
      )}
    </div>
  );
}

interface UpdateProps {
  reading: ReadingScope;
  session: Session;
  slug: string;
  title: string;
}
export function ReadingUpdates(props: UpdateProps) {
  const { t } = useI18n();
  const { session } = props;
  const [hidden, setHidden] = useState(false);
  const [open, setOpen] = useState(false);
  if (!session.record?.hasUpdate || hidden || session.stale) return null;
  return (
    <>
      <div className="reading-update mb-6 grid items-center gap-x-2 rounded-lg border border-accent/15 bg-accent-subtle px-3 py-2 text-[13px] text-foreground">
        <CircleDot aria-hidden className="h-4 w-4 shrink-0 text-accent" />
        <span className="font-medium">{t('reading.updated')}</span>
        <div className="reading-update-actions flex flex-wrap items-center gap-x-2">
          <button
            type="button"
            className="focus-ring rounded px-1 py-1.5 font-medium text-link hover:underline"
            onClick={() => setOpen(true)}
          >
            {t('reading.view')}
          </button>
          <button
            type="button"
            className="focus-ring rounded px-1 py-1.5 text-foreground-secondary hover:text-foreground disabled:opacity-50"
            disabled={session.saving}
            onClick={session.acknowledge}
          >
            {t('reading.confirm')}
          </button>
        </div>
        <IconButton size="sm" aria-label={t('reading.dismiss')} onClick={() => setHidden(true)}>
          <X />
        </IconButton>
      </div>
      <OverlayPortal>{open && <ReadingDiff {...props} close={() => setOpen(false)} />}</OverlayPortal>
    </>
  );
}

function ReadingDiff({ reading, session, slug, title, close }: UpdateProps & { close: () => void }) {
  const { t } = useI18n();
  const { compare } = session;
  const motion = useOverlayMotion();
  useLayoutEffect(() => {
    if (motion?.inert) return;
    compare(true);
    return () => compare(false);
  }, [compare, motion?.inert]);
  const api = useApiFetch();
  const ref = useDialogFocus(!motion?.inert, true, close);
  const query = useQuery<ReadingDetail>({
    queryKey: ['reading-diff', reading.subjectId, slug, reading.bodyVersion],
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const res = await api('/api/reading-progress?slug=' + encodeURIComponent(slug) + '&diff=1', { signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    },
  });
  const latest = query.data?.bodyVersion === reading.bodyVersion;
  const lines = latest && query.data?.diff ? query.data.diff.trimEnd().split('\n').slice(3) : [];
  return (
    <div
      {...motion}
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label={t('reading.changes')}
      className="fixed inset-0 z-sheet flex items-center justify-center bg-overlay/40 p-3 sm:p-8"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="flex max-h-[84dvh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-border bg-surface text-foreground shadow-xl">
        <div className="flex items-start gap-3 border-b border-border-subtle p-5 sm:px-6">
          <FileDiff aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-accent" />
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold">{t('reading.changes')}</h2>
            <p className="mt-1 truncate text-sm text-foreground-secondary">{title}</p>
          </div>
          <IconButton data-initial-focus="" aria-label={t('common.close')} onClick={close}>
            <X />
          </IconButton>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-3 py-5 text-sm sm:px-5">
          {query.isPending ? (
            <p role="status">{t('common.loading')}</p>
          ) : query.isError ? (
            <Button intent="outline" onClick={() => void query.refetch()}>
              {t('common.retry')}
            </Button>
          ) : !latest ? (
            <p role="status">{t('reading.stale')}</p>
          ) : !lines.length ? (
            <p>{t('history.noDiff')}</p>
          ) : (
            <div className="font-prose text-[15px] leading-7">
              {lines.map((line, i) => (
                <div
                  key={i}
                  className={cn(
                    'flex gap-2 rounded px-2 py-0.5',
                    line.startsWith('-')
                      ? 'bg-danger-bg text-danger'
                      : line.startsWith('+')
                        ? 'bg-success-bg text-success'
                        : 'text-foreground-secondary',
                  )}
                >
                  <span aria-hidden className="w-4 shrink-0 text-center font-mono font-semibold">
                    {line[0]}
                  </span>
                  <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {line[0] === '+' && <span className="sr-only">{t('reading.added')} </span>}
                    {line[0] === '-' && <span className="sr-only">{t('reading.removed')} </span>}
                    {line.slice(1)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border-subtle px-5 py-4">
          <Button intent="ghost" onClick={close}>
            {t('common.close')}
          </Button>
          {lines.length > 0 && (
            <Button
              disabled={session.saving}
              onClick={() => {
                session.acknowledge();
                close();
              }}
            >
              <Check aria-hidden className="h-4 w-4" />
              {t('reading.confirm')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
