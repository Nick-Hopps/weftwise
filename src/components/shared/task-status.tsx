'use client';
import { Ban, CheckCircle2, CircleAlert, Clock3, KeyRound, Loader2 } from 'lucide-react';
import type { TaskSummary } from '@/lib/contracts';
import type { TranslationFunction } from '@/lib/i18n/translator';
import { cn } from '@/lib/cn';
import { useI18n } from '@/components/i18n-provider';

const states = {
  running: [Loader2, 'ingest.status.running', 'text-accent-strong'],
  pending: [Clock3, 'jobs.queued', 'text-foreground-secondary'],
  completed: [CheckCircle2, 'tasks.completed', 'text-success'],
  failed: [CircleAlert, 'jobs.failed', 'text-danger'],
  cancelled: [Ban, 'jobs.cancelled', 'text-foreground-tertiary'],
  auth: [KeyRound, 'tasks.signIn', 'text-warning'],
} as const;

export function taskTitle(task: TaskSummary, t: TranslationFunction) {
  return task.label || t(`tasks.type.${task.type}`);
}

export function TaskStatus({ item }: { item: TaskSummary }) {
  const { t } = useI18n();
  const [Icon, key, tone] = states[item.requiresAuth ? 'auth' : item.status];
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1.5 text-xs font-medium', tone)}>
      <Icon size={15} aria-hidden className={item.status === 'running' ? 'animate-spin' : undefined} />
      {t(key)}
    </span>
  );
}

export function TaskLabel({ item }: { item: TaskSummary }) {
  const { t, formatDate } = useI18n();
  const created = new Date(item.createdAt);
  const title = taskTitle(item, t);
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-1.5 text-left">
      <span className="flex min-w-0 items-baseline gap-2">
        <span className="flex-1 truncate text-sm font-medium" title={title}>
          {title}
        </span>
        {Number.isFinite(created.getTime()) && (
          <time
            dateTime={item.createdAt}
            className="shrink-0 text-[11px] tabular-nums text-foreground-tertiary"
            title={formatDate(created, { dateStyle: 'medium', timeStyle: 'medium' }) + ' · ' + item.id}
          >
            {formatDate(created, {
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
              hourCycle: 'h23',
            })}
          </time>
        )}
      </span>
      <span className="flex min-w-0 items-center gap-2 text-xs text-foreground-secondary">
        <span className="truncate">{item.subjectName ?? t('tasks.global')}</span>
        {item.label && <span className="shrink-0">{t(`tasks.type.${item.type}`)}</span>}
        {item.ingestProgress && <span className="shrink-0 text-accent-strong">{t('studio.drafts', item.ingestProgress)}</span>}
        <TaskStatus item={item} />
      </span>
    </span>
  );
}
