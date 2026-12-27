'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Ban,
  Bookmark,
  Check,
  Clock,
  FileText,
  Loader2,
  Minimize2,
  RefreshCw,
  Square,
} from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import { useI18n } from '@/components/i18n-provider';
import { cn } from '@/lib/cn';
import { isPlainEscape } from '@/lib/keyboard';
import { currentIngestPhase } from '@/lib/ingest-phase';
import {
  activityText,
  visibleIngestSteps,
  verificationFor,
  attemptEvents,
  pageState,
  payload,
  firstRead,
  rememberFirstRead,
} from '@/lib/ingest-studio';
import type { IngestPreview, JobStreamEvent } from '@/lib/contracts';
import type { JobStreamStatus } from '@/hooks/use-job-stream';
import { IngestPaper, pageHref, SourceExcerpts } from './ingest-paper';

interface IngestLiveViewProps {
  jobId: string;
  sourceName: string;
  status: JobStreamStatus;
  events: JobStreamEvent[];
  latestMessage: string;
  articles?: { title: string; href: string }[];
  reused: boolean;
  onBackground: () => void;
  inline?: boolean;
  onRetry?: () => void;
  retrying?: boolean;
  retryLabel?: string;
  retryKind?: 'retry' | 'authenticate';
  onTerminate?: () => void;
  terminating?: boolean;
  queued?: boolean;
  cancelled?: boolean;
  cancelledActions?: React.ReactNode;
  subjectId?: string;
  subjectSlug?: string | null;
  preview?: IngestPreview;
  onSelect?: (slug: string) => void;
  onCompare?: (open: boolean) => void;
  previewError?: boolean;
  loadingPage?: boolean;
  loadingCompleted?: boolean;
  reloadPreview?: () => void;
  disconnected?: boolean;
  onReconnect?: () => void;
}

const phases = [
  'jobs.phase.parse',
  'jobs.phase.plan',
  'studio.draftPhase',
  'jobs.phase.enrich',
  'jobs.phase.verify',
  'jobs.phase.commit',
] as const;
const card = 'rounded-xl border border-border bg-surface shadow-xs';

function Elapsed({ from }: { from: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const handle = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(handle);
  }, []);
  const seconds = Math.max(0, Math.floor((now - Date.parse(from)) / 1000));
  return Number.isFinite(seconds) ? (
    <span className="flex items-center gap-1 font-mono text-xs tabular-nums text-foreground-tertiary">
      <Clock size={13} />
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
    </span>
  ) : null;
}

export function IngestLiveView(props: IngestLiveViewProps) {
  const {
    jobId,
    subjectId,
    subjectSlug,
    sourceName,
    events,
    status,
    latestMessage,
    articles,
    reused,
    onBackground,
    inline,
    onRetry,
    retrying,
    retryLabel,
    onTerminate,
    terminating,
    cancelled,
    queued,
    disconnected,
    preview,
    loadingPage,
    loadingCompleted,
    onSelect,
    onCompare,
  } = props;
  const { t } = useI18n();
  const done = status === 'completed';
  const failed = status === 'failed' && !cancelled && !disconnected;
  const stopped = failed || cancelled || disconnected;
  const running = !stopped && !done && !queued;
  // 失败摘要和授权入口独立保留。缺少快照时不能把上轮的孤立进度当成当前状态。
  const current = !preview && (failed || disconnected) ? [] : attemptEvents(events, preview?.attempt);
  const phase = currentIngestPhase(current);
  const include = visibleIngestSteps(current, phase, running);
  const visible = phases.map((label, i) => ({ label, i })).filter(({ i }) => include(i));
  const pages = preview?.pages ?? [];
  const selected = pages.find((p) => p.slug === preview?.selected);
  const bySlug = new Map(pages.map((p) => [p.slug, p]));
  const activity = new Map<string, JobStreamEvent>();
  const updates: { message: string; at: string; id: string }[] = [];
  for (const e of current) {
    const data = payload(e);
    if (typeof data.slug === 'string') {
      if (e.type === 'ingest:working' || e.type === 'ingest:waiting-page') activity.set(data.slug, e);
      const active = activity.get(data.slug);
      if (active && (e.type === 'ingest:saved' || e.type === 'ingest:reused') && payload(active).stage === data.stage) {
        activity.delete(data.slug);
      }
    }
    const message = activityText(e, bySlug, t);
    if (message) updates.push({ message, at: String(e.data.createdAt ?? ''), id: e.id ?? String(updates.length) });
  }
  updates.reverse();
  const [first, setFirst] = useState(() => (subjectId ? firstRead(subjectId, jobId) : null));
  function pin() {
    const value = selected && first !== selected.slug ? selected.slug : null;
    setFirst(value);
    if (subjectId) rememberFirstRead(subjectId, jobId, value);
  }
  useEffect(() => {
    if (inline) return;
    function escape(e: KeyboardEvent) {
      if (isPlainEscape(e)) onBackground();
    }
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [onBackground, inline]);
  const links =
    done && preview && subjectSlug
      ? pages.map((p) => ({ title: p.title, href: pageHref(p.slug, subjectSlug) }))
      : (articles ?? []);
  const preferred = first && subjectSlug ? links.find((x) => x.href === pageHref(first, subjectSlug)) : undefined;
  const start = preferred ?? links[0];
  const written = pages.filter((p) => p.stage !== 'planned' && p.stage !== 'sections').length;
  const saved = pages.reduce((n, p) => n + p.saved, 0);
  const updated = pages.filter((p) => p.update).length;
  const last = current.at(-1);
  const verification = selected && verificationFor(events, selected.slug);
  function statusLabel() {
    if (disconnected) return t('studio.connection');
    if (cancelled) return t('jobs.cancelled');
    if (failed) return t('ingest.status.failed');
    if (done) {
      if (!preview && !articles) return t('ingest.status.completed');
      if (reused) return t('ingest.previous', { count: links.length });
      if (pages.length) return t('studio.summary', { added: pages.length - updated, updated });
      return t('ingest.complete', { count: links.length });
    }
    if (last?.type === 'job:retrying') return activityText(last, bySlug, t);
    if (queued) return t('ingest.queued');
    if (phase < 0) return t('ingest.starting');
    if (phase === 2 && pages.length) return t('studio.drafts', { written, total: pages.length });
    if (phase === 5) return t('studio.saving');
    return updates[0]?.message || t(phases[phase]);
  }
  const label = statusLabel();
  function eventLine({ id, message, at }: (typeof updates)[number]) {
    return (
      <li key={id} className="flex items-start gap-2 break-words text-xs leading-5 text-foreground-secondary">
        <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-accent/60" />
        <span className="min-w-0 flex-1">{message}</span>
        {Number.isFinite(Date.parse(at)) && (
          <time dateTime={at} className="tabular-nums text-foreground-tertiary">
            {new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </time>
        )}
      </li>
    );
  }
  return (
    <div
      role={inline ? 'region' : 'dialog'}
      aria-label={t('ingest.progress')}
      className={cn(
        'overflow-y-auto bg-canvas text-foreground [container-type:inline-size]',
        inline ? 'h-full min-h-0' : 'fixed inset-0 z-command',
      )}
    >
      <div className="mx-auto max-w-[1230px] space-y-4 p-3 sm:p-5">
        <header className="flex flex-wrap items-center gap-3">
          <span className="rounded-lg border border-border bg-surface p-2 text-accent-strong shadow-xs">
            <FileText size={23} />
          </span>
          <div className="min-w-[130px] flex-1">
            <h1 className="truncate text-lg font-semibold sm:text-xl" title={sourceName}>
              {sourceName}
            </h1>
            <p
              role="status"
              className={cn(
                'mt-1 line-clamp-2 break-words text-sm text-foreground-secondary',
                failed && 'text-danger',
              )}
            >
              {label}
            </p>
          </div>
          <div className="flex max-w-full flex-wrap items-center gap-2">
            {running && current[0]?.data.createdAt != null && <Elapsed from={String(current[0].data.createdAt)} />}
            {cancelled && props.cancelledActions ? props.cancelledActions : disconnected ? (
              <Button size="sm" onClick={props.onReconnect}>
                <RefreshCw size={14} />
                {t('studio.reconnect')}
              </Button>
            ) : failed ? (
              <>
                {onRetry && (
                  <Button size="sm" loading={retrying} onClick={onRetry}>
                    {retryLabel ?? t('common.retry')}
                  </Button>
                )}
                {onTerminate && (
                  <Button
                    size="sm"
                    intent="ghost"
                    loading={terminating}
                    onClick={onTerminate}
                    data-tip={t('ingest.abandon')}
                  >
                    <Ban size={14} />
                    {t('ingest.end')}
                  </Button>
                )}
              </>
            ) : !done && !cancelled && onTerminate ? (
              <Button
                size="sm"
                intent="ghost"
                onClick={onTerminate}
                loading={terminating}
                data-tip={t('ingest.stop')}
              >
                <Square size={14} />
                {t('ingest.stopButton')}
              </Button>
            ) : null}
            {!(cancelled && props.cancelledActions) && (
              <Button size="sm" intent="outline" onClick={onBackground}>
                {!stopped && !done && <Minimize2 size={14} />}
                {t(done && start ? 'studio.backToExplore' : stopped || done ? 'ingest.close' : 'ingest.background')}
              </Button>
            )}
          </div>
        </header>
        {failed && (
          <div
            role="alert"
            className="max-h-40 overflow-auto break-words rounded-lg border border-danger-border bg-danger-bg p-3 text-sm text-danger"
          >
            {latestMessage}
            {!!(written || saved) && <p>{t('studio.resume', { drafts: written, sections: saved })}</p>}
          </div>
        )}
        {(!done || current.some((e) => e.type.startsWith('ingest:'))) && (
          <ol
            className="studio-phases flex items-center justify-between gap-2 overflow-x-auto py-1.5"
            aria-label={t('studio.activity')}
          >
            {visible.map(({ label, i }, index) => {
              const past = done || phase > i;
              const active = phase === i && running;
              return (
                <li
                  key={i}
                  className={cn(
                    'flex shrink-0 items-center gap-2 text-xs',
                    index > 0 && 'flex-1 before:h-px before:flex-1 before:bg-border-strong',
                  )}
                  aria-current={active ? 'step' : undefined}
                >
                  <span
                    className={cn(
                      'flex items-center gap-1.5 font-medium text-foreground-tertiary',
                      active && 'text-accent-strong',
                    )}
                  >
                    <i
                      className={cn(
                        'grid h-6 w-6 shrink-0 place-items-center rounded-full border border-border-strong bg-surface text-xs not-italic',
                        past && 'border-success-border bg-success-bg text-success',
                        active && 'border-accent bg-accent text-accent-fg',
                      )}
                    >
                      {past ? (
                        <Check size={14} />
                      ) : active ? (
                        <Loader2 className="animate-spin" size={14} />
                      ) : (
                        index + 1
                      )}
                    </i>
                    {t(label)}
                  </span>
                </li>
              );
            })}
          </ol>
        )}
        {done && start && !loadingCompleted && (
          <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent/25 bg-accent-subtle p-4">
            <div className="min-w-0 flex-1">
              <p className="text-xs text-accent-strong">{t(preferred ? 'studio.first' : 'studio.recommended')}</p>
              <p className="truncate font-semibold">{start.title}</p>
            </div>
            <Link href={start.href} prefetch={false} className={buttonVariants({ size: 'sm' })}>
              {t('studio.start')}
              <ArrowRight size={15} />
            </Link>
          </section>
        )}
        {props.previewError && (
          <div className="flex flex-wrap items-center gap-2 text-sm text-foreground-secondary">
            {t('studio.unavailable')}
            <Button intent="outline" size="sm" onClick={props.reloadPreview}>
              {t('studio.retryPreview')}
            </Button>
          </div>
        )}
        <div className="studio-grid grid min-w-0 items-start gap-4">
          <aside className="studio-side min-w-0 space-y-4">
            {!!pages.length && (
              <section className={cn(card, 'p-2.5')}>
                <h2 className="flex items-baseline justify-between gap-2 px-2 pb-3 pt-1.5 text-sm font-semibold">
                  {t(done ? 'studio.result' : 'studio.plan')}
                  <span className="text-xs font-normal text-foreground-tertiary">
                    {done ? pages.length : t('studio.drafts', { written, total: pages.length })}
                  </span>
                </h2>
                <div className="studio-pages flex gap-1.5 overflow-auto">
                  {pages.map((page, i) => {
                    const event = running ? activity.get(page.slug) : undefined;
                    const busy = event?.type === 'ingest:working';
                    const ready = page.stage !== 'planned' && page.stage !== 'sections';
                    const chosen = page.slug === selected?.slug;
                    return (
                      <button
                        key={page.slug}
                        type="button"
                        onClick={() => {
                          if (!chosen) {
                            onCompare?.(false);
                            onSelect?.(page.slug);
                          }
                        }}
                        aria-label={page.title + ' · ' + pageState(page, event, t)}
                        aria-pressed={chosen}
                        className={cn(
                          'flex w-full min-w-0 items-start gap-2 rounded-lg border border-transparent p-3 text-left text-sm hover:bg-subtle focus-ring',
                          chosen && 'border-accent/30 bg-accent-subtle',
                        )}
                      >
                        {busy ? (
                          <Loader2 size={16} className="mt-0.5 shrink-0 animate-spin text-accent-strong" />
                        ) : ready ? (
                          <Check className="mt-0.5 shrink-0 text-success" size={16} />
                        ) : (
                          <span aria-hidden className="mt-0.5 text-xs tabular-nums text-foreground-tertiary">
                            {i + 1}
                          </span>
                        )}
                        <span className="min-w-0 flex-1 break-words">
                          <strong className="font-semibold">{page.title}</strong>
                          {first === page.slug && (
                            <Bookmark className="ml-1 inline fill-current text-accent-strong" size={13} />
                          )}
                          <span
                            className={cn(
                              'mt-1.5 block text-xs text-foreground-secondary',
                              busy && 'text-accent-strong',
                              !busy && ready && 'text-success',
                            )}
                          >
                            {pageState(page, event, t)}
                          </span>
                          {!!page.total && (
                            <span className="mt-3 flex gap-1">
                              {Array.from({ length: page.total }, (_, j) => (
                                <span
                                  key={j}
                                  className={cn(
                                    'h-1 flex-1 rounded-full bg-border-strong',
                                    j < page.saved && 'bg-accent',
                                    busy && j === page.saved && 'ig-blink bg-accent/60',
                                  )}
                                />
                              ))}
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}
            {!!updates.length && (
              <section className={cn(card, 'space-y-3 p-4')}>
                <h2 className="flex items-center justify-between text-sm font-semibold">
                  {t(done || stopped ? 'studio.log' : 'studio.feed')}
                  {running && <span className="ig-blink h-2 w-2 rounded-full bg-accent" />}
                </h2>
                <ol className="space-y-3">{updates.slice(0, 3).map(eventLine)}</ol>
                {updates.length > 3 && (
                  <details className="border-t border-border pt-2 text-xs text-foreground-tertiary">
                    <summary className="cursor-pointer">
                      {t('studio.log')} ({updates.length - 3})
                    </summary>
                    <ol className="mt-3 max-h-72 space-y-2 overflow-auto">{updates.slice(3).map(eventLine)}</ol>
                  </details>
                )}
              </section>
            )}
          </aside>
          <div className="min-w-0">
            {selected && preview && subjectSlug && subjectId ? (
              <IngestPaper
                key={selected.slug + ':' + done}
                page={selected}
                preview={preview}
                subjectSlug={subjectSlug}
                subjectId={subjectId}
                jobId={jobId}
                pinned={first === selected.slug}
                pin={pin}
                compare={onCompare ?? (() => {})}
                verification={verification && activityText(verification, bySlug, t)}
                running={running && activity.get(selected.slug)?.type === 'ingest:working'}
                loading={loadingPage || loadingCompleted}
              />
            ) : done ? (
              <div className="flex flex-wrap gap-3">
                {links.map((link) => (
                  <Link key={link.href} className="text-accent-strong underline" href={link.href}>
                    {link.title}
                  </Link>
                ))}
              </div>
            ) : (
              !cancelled && (
                <section className={cn(card, 'space-y-4 p-5')}>
                  <h2 className="font-semibold">
                    {t(
                      queued
                        ? 'ingest.waitingWorker'
                        : preview?.sources.length
                          ? 'studio.early'
                          : stopped
                            ? 'studio.unavailable'
                            : 'studio.preparing',
                    )}
                  </h2>
                  {!!preview?.sources.length && <SourceExcerpts sources={preview.sources} />}
                  {running && (
                    <div className="h-1 overflow-hidden rounded-full bg-subtle">
                      <div className="ingest-bar-indeterminate h-full w-1/4 bg-accent" />
                    </div>
                  )}
                </section>
              )
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
