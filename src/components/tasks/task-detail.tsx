'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, CheckCircle2, Circle, CircleAlert, FileText, Loader2, ScrollText } from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { Button, buttonVariants } from '@/components/ui/button';
import { JobDetailDialog } from '@/components/shared/job-detail-dialog';
import { TaskStatus, taskTitle } from '@/components/shared/task-status';
import { refreshTasks } from '@/components/shared/global-job-tracker';
import { useJobStream, type JobStreamEvent } from '@/hooks/use-job-stream';
import { SYNTHETIC_FINAL_ID } from '@/hooks/job-stream-logic';
import { useApiFetch } from '@/lib/api-fetch';
import type { TaskSummary, WikiPage } from '@/lib/contracts';
import { eventLogLines } from '@/lib/job-log';
import { currentIngestPhase, phaseIndexForEvent, ingestTaskHref } from '@/lib/ingest-phase';
import { currentUrlAuthChallenge } from '@/lib/ingest-auth';
import { ingestFailure } from '@/lib/ingest-task-list';
import { countResearchDeliveries, resultSlugs, taskArticleLinks } from '@/lib/task-results';
import { withSubjectParam } from '@/lib/subject-nav';
import { summarizeFixOutcomes } from '@/components/health/remediation-ui';
import { TaskActions } from './task-actions';

const phases = ['parse', 'plan', 'write', 'enrich', 'verify', 'commit'] as const;

function TaskActivity({ task, events }: { task: TaskSummary; events: JobStreamEvent[] }) {
  const { t } = useI18n();
  const phase = task.type === 'ingest' ? currentIngestPhase(events) : -1;
  const observed = new Set(phase < 0 ? [] : events.map(phaseIndexForEvent));
  const lines = eventLogLines(
    events.filter((e) => e.type !== 'job:failed' && e.type !== 'job:cancelled').slice(-4),
  ).slice(-3);
  return (
    <>
      {phase >= 0 && (
        <ol className="task-phases">
          {phases.map((name, index) => {
            const current = phase === index && task.status === 'running';
            const problem = phase === index && task.status === 'failed';
            const ok = observed.has(index) && (index < phase || task.status === 'completed');
            const Icon = current ? Loader2 : problem ? CircleAlert : ok ? CheckCircle2 : Circle;
            return (
              <li
                key={name}
                className={
                  current
                    ? 'text-accent-strong'
                    : problem
                      ? 'text-danger'
                      : ok
                        ? 'text-success'
                        : 'text-foreground-tertiary'
                }
                aria-current={current ? 'step' : undefined}
              >
                <Icon aria-hidden size={15} className={current ? 'animate-spin' : undefined} />
                {t(`jobs.phase.${name}`)}
              </li>
            );
          })}
        </ol>
      )}
      {!!lines.length && (
        <ul aria-label={t('tasks.activity')} className="space-y-2 text-[13px] text-foreground-secondary">
          {lines.map((line, index) => (
            <li key={index} className="flex items-baseline gap-3">
              {line.time && <span className="text-xs tabular-nums text-foreground-tertiary">{line.time}</span>}
              <span className="line-clamp-2">{line.text}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function TaskResult({ task, raw, empty }: { task: TaskSummary; raw: unknown; empty: boolean }) {
  const { t } = useI18n();
  let result: Record<string, unknown> | null = null;
  if (typeof raw === 'string') {
    try {
      result = JSON.parse(raw);
    } catch {
      return (
        <p role="alert" className="text-sm text-danger">
          {t('tasks.detailsError')}
        </p>
      );
    }
  }
  const slugs = resultSlugs(result);
  if (slugs.size) return <TaskArticles task={task} slugs={slugs} />;
  let text = '';
  if (task.type === 'ingest') text = t('tasks.noPage');
  if (task.type === 'lint' && Array.isArray(result?.findings))
    text = t('tasks.findings', { count: result.findings.length });
  if (task.type === 'research' && Array.isArray(result?.candidates))
    text = t('tasks.candidates', { count: result.candidates.length });
  if (task.type === 'research-import' && Array.isArray(result?.deliveries)) {
    const counts = countResearchDeliveries(result.deliveries);
    return (
      <section className="rounded-lg bg-canvas px-3 py-3 text-sm">
        <h3 className="font-medium">{t('tasks.deliveries', { count: result.deliveries.length })}</h3>
        {!!counts.size && (
          <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-foreground-secondary">
            {Array.from(counts, ([key, count]) => (
              <li key={key} className={key === 'health.researchCandidates.delivery.failed' ? 'text-danger' : undefined}>
                {t(key)} · {count}
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  }
  if (task.type === 'fix' || task.type === 'curate') {
    const counts = summarizeFixOutcomes(result);
    if (counts.fixed + counts.failed + counts.skipped > 0) text = t('health.fixSummary', counts);
    else if (typeof result?.writes === 'number') text = t('tasks.writes', { count: result.writes });
  }
  return text || empty ? (
    <p className="rounded-lg bg-canvas px-3 py-3 text-sm text-foreground-secondary">
      {text || t('tasks.noEvents')}
    </p>
  ) : null;
}

function TaskArticles({ task, slugs }: { task: TaskSummary; slugs: Set<string> }) {
  const { t } = useI18n();
  const api = useApiFetch();
  const { data, isError, refetch } = useQuery({
    queryKey: ['task-articles', task.id, task.attemptCount, task.subjectId, task.subjectSlug],
    retry: false,
    queryFn: async ({ signal }) => {
      if (!task.subjectId || !task.subjectSlug) return [];
      const response = await api('/api/pages?' + new URLSearchParams({ subjectId: task.subjectId }), {
        signal,
      });
      if (!response.ok) throw Error('Task articles ' + response.status);
      return taskArticleLinks(slugs, (await response.json()) as WikiPage[], task.subjectSlug);
    },
  });
  if (isError)
    return (
      <div className="flex items-center gap-3 text-sm text-danger" role="alert">
        {t('tasks.detailsError')}
        <Button size="sm" intent="outline" onClick={() => void refetch()}>
          {t('common.retry')}
        </Button>
      </div>
    );
  if (!data?.length)
    return data ? <p className="text-sm text-foreground-secondary">{t('tasks.noPage')}</p> : null;
  return (
    <section>
      <h3 className="mb-1 text-sm font-semibold">{t('tasks.articles')}</h3>
      {data.map(({ title, href }) => (
        <Link
          key={href}
          href={href}
          prefetch={false}
          className="focus-ring flex items-center gap-2.5 rounded-md px-2 py-2 text-sm text-accent-strong hover:bg-subtle"
        >
          <FileText size={15} className="shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">{title}</span>
          <ArrowUpRight size={14} aria-hidden />
        </Link>
      ))}
    </section>
  );
}

export function TaskDetail({ task }: { task: TaskSummary }) {
  const { t, locale } = useI18n();
  const client = useQueryClient();
  const [log, setLog] = useState(false);
  const [reconnect, setReconnect] = useState(0);
  const [authChanged, setAuthChanged] = useState(false);
  const queued = task.status === 'pending';
  const { events, disconnected, reset } = useJobStream(queued ? null : task.id, reconnect, 'full');
  // 历史失败、重试、取消可以相邻回放。只有服务端 final 可以触发终态刷新。
  const last = events.at(-1);
  const final = last?.id === SYNTHETIC_FINAL_ID;
  const refresh = final && task.status === 'running';
  useEffect(() => {
    if (refresh) void refreshTasks(client);
  }, [refresh, client]);
  const recent = useMemo(
    () => events.slice(events.findLastIndex((event) => event.type === 'job:retrying') + 1),
    [events],
  );
  const challenge = task.requiresAuth && final ? currentUrlAuthChallenge(recent) : null;
  const failure = task.status === 'failed' && final ? ingestFailure(recent) : null;
  const error = failure?.restartWarning === 'ingest.pdfChanged'
    ? t('ingest.pdfProgressMismatch')
    : failure?.restartWarning === 'ingest.sourceChanged' ? t('ingest.sourceProgressMismatch') : failure?.message;
  const title = taskTitle(task, t);
  const status = task.status === 'pending' ? 'idle' : task.status === 'running' ? 'streaming' : task.status;
  const format = (date: string) =>
    new Date(date).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const health = ['lint', 'fix', 'research', 'research-import', 'curate'].includes(task.type);
  return (
    <div className="space-y-5" data-task-detail={task.id}>
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2.5 text-xs text-foreground-secondary">
          <TaskStatus item={task} />
          <span>{task.subjectName ?? t('tasks.global')}</span>
          {task.label && <span>{t(`tasks.type.${task.type}`)}</span>}
        </div>
        <h2 className="text-xl font-semibold leading-snug">{title}</h2>
      </header>
      {queued ? (
        <p className="text-sm text-foreground-secondary">{t('tasks.queued')}</p>
      ) : (
        <>
          {(error || (task.requiresAuth && final && !challenge)) && (
            <p className="rounded-md bg-danger-bg px-3 py-2.5 text-sm text-danger">
              {task.requiresAuth && !challenge ? t('tasks.signInMissing') : error}
            </p>
          )}
          {disconnected && (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-warning">
              <span>{t('tasks.offline')}</span>
              <Button intent="outline" size="sm" onClick={() => setReconnect((n) => n + 1)}>
                {t('tasks.reconnect')}
              </Button>
            </div>
          )}
          {!recent.length && !disconnected && (
            <p className="text-sm text-foreground-secondary">{t('tasks.checking')}</p>
          )}
          {final && task.status !== 'completed' && recent.length === 1 && !error && (
            <p className="text-sm text-foreground-secondary">{t('tasks.noEvents')}</p>
          )}
          <TaskActivity task={task} events={recent} />
          {task.status === 'completed' && final && (
            <TaskResult task={task} raw={last.data.resultJson} empty={recent.length === 1} />
          )}
        </>
      )}
      {authChanged && <p role="alert" className="text-sm text-warning">{t('ingest.auth.changed')}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <TaskActions
          key={task.status + String(task.requiresAuth)}
          task={task}
          challenge={challenge}
          restartWarning={failure?.restartWarning}
          onChallengeChanged={() => {
            reset();
            setAuthChanged(true);
            setReconnect((n) => n + 1);
            void refreshTasks(client);
          }}
        />
        {!queued && (
          <Button intent="outline" size="sm" onClick={() => setLog(true)}>
            <ScrollText size={15} aria-hidden />
            {t('tasks.logs')}
          </Button>
        )}
        {task.type === 'ingest' && (
          <Link
            prefetch={false}
            className={buttonVariants({ size: 'sm', intent: 'ghost' })}
            href={ingestTaskHref(task.id)}
          >
            {t('tasks.results')}
            <ArrowUpRight size={14} aria-hidden />
          </Link>
        )}
        {health && task.subjectSlug && (
          <Link
            prefetch={false}
            className={buttonVariants({ size: 'sm', intent: 'ghost' })}
            href={withSubjectParam('/health', task.subjectSlug)}
          >
            {t('nav.health')}
            <ArrowUpRight size={14} aria-hidden />
          </Link>
        )}
      </div>
      <dl className="task-meta">
        <div>
          <dt>{t('tasks.created')}</dt>
          <dd>{format(task.createdAt)}</dd>
        </div>
        {task.startedAt && (
          <div>
            <dt>{t('tasks.started')}</dt>
            <dd>{format(task.startedAt)}</dd>
          </div>
        )}
        {task.completedAt && (
          <div>
            <dt>{t('tasks.finished')}</dt>
            <dd>{format(task.completedAt)}</dd>
          </div>
        )}
        <div>
          <dt>{t('tasks.attempts')}</dt>
          <dd>{task.attemptCount}</dd>
        </div>
        <div className="col-span-full">
          <dt>{t('tasks.identifier')}</dt>
          <dd className="font-mono">{task.id}</dd>
        </div>
      </dl>
      <JobDetailDialog
        open={log}
        jobId={task.id}
        attempt={task.attemptCount}
        label={title}
        events={events}
        status={status}
        onClose={() => setLog(false)}
      />
    </div>
  );
}
