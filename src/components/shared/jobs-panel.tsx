'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ChevronRight, ListChecks, X } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useI18n } from '@/components/i18n-provider';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { OverlayPortal, useOverlayMotion } from '@/components/ui/overlay-portal';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { isImeComposing } from '@/lib/keyboard';
import { cn } from '@/lib/cn';
import { useQuery } from '@tanstack/react-query';
import { firstRead } from '@/lib/ingest-studio';
import { withSubjectParam } from '@/lib/subject-nav';
import { useApiFetch } from '@/lib/api-fetch';
import { ingestTaskHref } from '@/lib/ingest-phase';
import type { TaskSummary } from '@/lib/contracts';
import { useTaskActivity } from './global-job-tracker';
import { taskMenuRows } from './jobs-panel-state';
import { TaskLabel, TaskStatus, taskTitle } from './task-status';

const href = (id: string) => '/tasks?task=' + encodeURIComponent(id);
const canFirstRead = (item: TaskSummary) =>
  item.type === 'ingest' && item.status === 'completed' && !!item.subjectId && !!item.subjectSlug;
export function JobsPanel({ quiet = false }: { quiet?: boolean }) {
  const { t } = useI18n();
  const { data, notice, dismiss, error } = useTaskActivity();
  const pathname = usePathname();
  const button = useRef<HTMLButtonElement>(null);
  const [right, setRight] = useState<number>();
  const open = right !== undefined;
  const count = data?.active.length ?? 0;
  const alert = notice?.status === 'failed';
  const attention = !!data?.attention.length || alert || error;
  useEffect(() => {
    setRight(undefined);
  }, [pathname]);
  useEffect(() => {
    if (!open) return;
    const move = () => setRight(window.innerWidth - (button.current?.getBoundingClientRect().right ?? 12));
    window.addEventListener('resize', move);
    return () => window.removeEventListener('resize', move);
  }, [open]);
  return (
    <>
      <IconButton
        ref={button}
        aria-label={t('tasks.title')}
        title={t('tasks.title')}
        data-tasks-trigger=""
        data-attention={attention || undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="relative aria-expanded:bg-accent-subtle aria-expanded:text-accent-strong"
        onClick={(e) => {
          if (open) dismiss();
          setRight(open ? undefined : window.innerWidth - e.currentTarget.getBoundingClientRect().right);
        }}
      >
        <ListChecks />
        {(!!count || attention) && (
          <span aria-hidden className="task-count">
            {count ? (count > 99 ? '99+' : count) : null}
          </span>
        )}
      </IconButton>
      <OverlayPortal>
        {open && (
          <TaskPopover
            right={right}
            close={() => {
              setRight(undefined);
              dismiss();
            }}
          />
        )}
      </OverlayPortal>
      {notice && !open && !quiet && pathname !== '/tasks' && (
        <div role={alert ? 'alert' : 'status'} className="task-notice">
          <Link
            href={notice.type === 'ingest' ? ingestTaskHref(notice.id) : href(notice.id)}
            prefetch={false}
            onClick={dismiss}
            className="focus-ring flex min-w-0 flex-1 items-center gap-2 rounded-sm py-1"
          >
            <TaskStatus item={notice} />
            <span className="truncate text-sm">{taskTitle(notice, t)}</span>
            <ChevronRight className="shrink-0" size={15} aria-hidden />
          </Link>
          {notice.type === 'ingest' && notice.status === 'completed' && notice.subjectId && notice.subjectSlug && (
            <FirstReadLink key={notice.id} id={notice.id} subjectId={notice.subjectId} subjectSlug={notice.subjectSlug} dismiss={dismiss}/>
          )}
          <IconButton size="sm" aria-label={t('jobs.close')} onClick={dismiss}>
            <X />
          </IconButton>
        </div>
      )}
    </>
  );
}

function TaskPopover({ close, right }: { close: () => void; right: number }) {
  const { t } = useI18n();
  const motion = useOverlayMotion();
  const ref = useDialogFocus(!motion?.inert, true, close);
  const { data, loading, error, reload, notice } = useTaskActivity();
  const rows = taskMenuRows(data, notice);
  return (
    <div
      {...motion}
      data-motion="popover"
      className="fixed inset-0 z-command"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={t('tasks.title')}
        className="task-popover"
        style={{ right: `clamp(10px, ${right}px, max(10px, 100vw - 390px))` }}
        onKeyDown={(e) => {
          if (isImeComposing(e) || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
          const links = [...e.currentTarget.querySelectorAll('a')];
          const i = links.indexOf(document.activeElement as HTMLAnchorElement);
          const next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: links.length - 1 }[e.key];
          if (next === undefined || !links.length) return;
          e.preventDefault();
          links[(next + links.length) % links.length].focus();
        }}
      >
        <header className="flex items-center justify-between gap-2 px-4 pb-1.5 pt-3">
          <h2 className="text-sm font-semibold">{t('tasks.title')}</h2>
          <IconButton size="sm" aria-label={t('common.close')} onClick={close}>
            <X />
          </IconButton>
        </header>
        {error && (
          <div role="alert" className="flex items-center gap-2 px-4 py-2 text-xs text-danger">
            {t(data ? 'tasks.stale' : 'tasks.error')}
            <Button intent="outline" size="sm" onClick={reload}>
              {t('common.retry')}
            </Button>
          </div>
        )}
        {rows.map((item, i) => {
          const main = (
            <Link
              key={item.id}
              prefetch={false}
              href={item.ingestProgress || (item.type === 'ingest' && item.status === 'completed') ? ingestTaskHref(item.id) : href(item.id)}
              data-initial-focus={i === 0 || undefined}
              className={cn(
                'focus-ring flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-3 hover:bg-subtle',
                !canFirstRead(item) && 'mx-2',
              )}
              onClick={close}
            >
              <TaskLabel item={item} />
              <ChevronRight size={14} className="shrink-0 text-foreground-tertiary" aria-hidden />
            </Link>
          );
          if (!canFirstRead(item)) return main;
          return (
            <div key={item.id} className="mx-2 flex items-center gap-2 pr-2">
              {main}
              <FirstReadLink
                key={item.id}
                id={item.id}
                subjectId={item.subjectId!}
                subjectSlug={item.subjectSlug!}
                dismiss={close}
              />
            </div>
          );
        })}
        {!rows.length && !error && (
          <p className="px-4 py-6 text-center text-sm text-foreground-tertiary">
            {t(loading ? 'common.loading' : 'tasks.empty')}
          </p>
        )}
        <Link
          href="/tasks"
          data-initial-focus={!rows.length || undefined}
          prefetch={false}
          onClick={close}
          className="focus-ring mt-2 flex items-center justify-center gap-2 border-t border-border bg-canvas py-3 text-sm font-medium text-accent-strong hover:bg-subtle"
        >
          {t('tasks.allTasks')}
          <ChevronRight size={14} aria-hidden />
        </Link>
      </div>
    </div>
  );
}

function FirstReadLink({
  id,
  subjectId,
  subjectSlug,
  dismiss,
}: {
  id: string;
  subjectId: string;
  subjectSlug: string;
  dismiss: () => void;
}) {
  const { t } = useI18n();
  const api = useApiFetch();
  const slug = firstRead(subjectId, id);
  const { data } = useQuery({
    queryKey: ['ingest-first-read', id, subjectId, slug],
    enabled: !!slug,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ subjectId, directory: '1' });
      const response = await api('/api/jobs/' + encodeURIComponent(id) + '/preview?' + params, {
        signal,
        cache: 'no-store',
      });
      if (!response.ok) return false;
      const result = (await response.json()) as { pages: { slug: string }[] };
      return result.pages.some((p) => p.slug === slug);
    },
  });
  if (!data || !slug) return null;
  return (
    <Link
      onClick={dismiss}
      prefetch={false}
      className="shrink-0 rounded-sm text-xs font-medium text-accent-strong focus-ring"
      href={withSubjectParam('/wiki/' + slug, subjectSlug)}
    >
      {t('studio.start')}
    </Link>
  );
}
