'use client';

import { ChevronRight, Paperclip } from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';
import type { InputKind } from '@/lib/ingest-input';
import type { IngestTask } from '@/lib/ingest-task-list';
import { cn } from '@/lib/cn';
import { TaskStatusIcon } from './ingest-task-switcher';

export function IngestEntry({
  value,
  kind,
  detected,
  disabled,
  autoFocus,
  invalid,
  onChange,
  onKind,
  onAttach,
}: {
  value: string;
  kind: InputKind;
  detected: InputKind;
  disabled: boolean;
  autoFocus: boolean;
  invalid: boolean;
  onChange: (text: string) => void;
  onKind: (next: InputKind) => void;
  onAttach: () => void;
}) {
  const { t } = useI18n();
  const format = { text: t('ingest.plain'), markdown: t('source.format.markdown'), url: t('ingest.links') };
  const label = detected === 'auto' ? t('ingest.detect') : t('ingest.detected', { type: format[detected] });
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Textarea
        rows={5}
        aria-label={t('ingest.entry')}
        className="min-h-32 resize-y border-none bg-transparent p-1.5 text-base shadow-none focus:ring-1 sm:text-[16px]"
        aria-invalid={invalid}
        autoFocus={autoFocus}
        disabled={disabled}
        value={value}
        placeholder={t('ingest.entryHint')}
        onChange={(e) => onChange(e.target.value)}
      />
      {invalid && (
        <p role="alert" className="text-sm text-danger">
          {t('ingest.linkHint')}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button intent="ghost" size="sm" onClick={onAttach} disabled={disabled}>
          <Paperclip aria-hidden size={15} />
          {t('ingest.attach')}
        </Button>
        <select
          aria-label={t('ingest.type')}
          className="focus-ring h-9 max-w-full rounded-md border border-border bg-surface px-2 text-[13px] text-foreground-secondary"
          value={kind}
          onChange={(e) => onKind(e.target.value as InputKind)}
          disabled={disabled}
        >
          <option value="auto">{label}</option>
          <option value="text">{format.text}</option>
          <option value="markdown">{format.markdown}</option>
          <option value="url">{format.url}</option>
        </select>
      </div>
    </div>
  );
}

export function RecentIngest({
  tasks,
  loading,
  failed,
  onRetry,
  disabled,
  onOpen,
}: {
  tasks: readonly IngestTask[];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  disabled: boolean;
  onOpen: (task: IngestTask) => void;
}) {
  const { t, locale } = useI18n();
  const date = new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  return (
    <section aria-labelledby="recent-ingest">
      <h2 id="recent-ingest" className="mb-3 text-lg font-semibold">
        {t('ingest.recent')}
      </h2>
      {failed && (
        <div role="alert" className="flex items-center gap-2 text-sm text-danger">
          {t('ingest.recentFailed')}
          <Button intent="outline" size="sm" onClick={onRetry}>
            {t('common.retry')}
          </Button>
        </div>
      )}
      {loading ? (
        <div className="h-20 animate-pulse rounded-xl bg-subtle" aria-label={t('common.loading')} />
      ) : tasks.length ? (
        <ul className="divide-y divide-border-subtle rounded-xl border border-border bg-surface">
          {tasks.map((task) => {
            const stamp = Date.parse(task.createdAt);
            return (
              <li key={task.id}>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onOpen(task)}
                  className="focus-ring flex w-full items-center gap-3 rounded-lg px-4 py-3 text-left text-sm hover:bg-subtle"
                >
                  <TaskStatusIcon status={task.queueStatus} cancelled={task.cancelled} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium" title={task.sourceName}>
                      {task.sourceName}
                    </span>
                    {Number.isFinite(stamp) && (
                      <time className="text-xs tabular-nums text-foreground-tertiary" dateTime={task.createdAt}>
                        {date.format(stamp)}
                      </time>
                    )}
                  </span>
                  <span
                    className={cn(
                      'text-xs',
                      !task.cancelled && task.queueStatus === 'failed'
                        ? 'text-danger'
                        : 'text-foreground-secondary',
                    )}
                  >
                    {t(task.cancelled ? 'jobs.cancelled' : `ingest.status.${task.queueStatus}`)}
                  </span>
                  <ChevronRight size={15} className="text-foreground-tertiary" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        !failed && (
          <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-foreground-secondary">
            {t('ingest.recentEmpty')}
          </p>
        )
      )}
    </section>
  );
}
