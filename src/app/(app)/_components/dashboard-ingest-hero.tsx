'use client';

import { useShortcuts } from '@/hooks/use-shortcuts';
import { useCallback, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FileUp, Loader2, Maximize2, Plus } from 'lucide-react';
import { useTrackedIngest } from '@/hooks/use-tracked-ingest';
import { ingestTaskHref } from '@/lib/ingest-phase';
import { activityText, visibleIngestSteps } from '@/lib/ingest-studio';
import { useSubjectDirectory } from '@/components/subjects/use-subject-directory';
import { setPendingIngestFile } from '@/lib/pending-ingest-file';
import { cn } from '@/lib/cn';
import { Button, buttonVariants } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { useI18n } from '@/components/i18n-provider';
import type { MessageKey } from '@/lib/i18n/messages';

/** The real ingest pipeline's six phases, in order. */
const PHASES: ReadonlyArray<{ labelKey: MessageKey; verbKey: MessageKey }> = [
  { labelKey: 'jobs.phase.parse', verbKey: 'ingest.phase.parsing' },
  { labelKey: 'jobs.phase.plan', verbKey: 'ingest.phase.planning' },
  { labelKey: 'jobs.phase.write', verbKey: 'ingest.phase.writing' },
  { labelKey: 'jobs.phase.enrich', verbKey: 'ingest.phase.enriching' },
  { labelKey: 'jobs.phase.verify', verbKey: 'ingest.phase.verifying' },
  { labelKey: 'jobs.phase.commit', verbKey: 'ingest.phase.committing' },
];

/** Accepted source file types — mirrors the ingest workbench. */
const ACCEPT = '.md,.mdx,.txt,.html,.htm,.pdf';

/** 空主题显示采集入口，有内容时收为工具按钮。实际上传与处理由 /ingest 接手。 */
export function DashboardIngestHero({ compact = false }: { compact?: boolean }) {
  const { t } = useI18n();
  const { key } = useShortcuts();
  const router = useRouter();
  const { jobId, status, events, progress, phase: idx, queued, disconnected } = useTrackedIngest();
  const { name } = useSubjectDirectory();
  const fileRef = useRef<HTMLInputElement>(null);

  // "Choose a file" → open the native picker, then hand the file off to the
  // /ingest workspace, which starts the upload and shows it live.
  const onPickFile = useCallback(
    (file: File) => {
      setPendingIngestFile(file);
      router.push('/ingest');
    },
    [router],
  );

  const running = !!jobId && status === 'streaming';

  // ── Running strip ───────────────────────────────────────────────────────────
  if (running) {

    const newIngest = (
      <Link
        href="/ingest"
        prefetch={false}
        className={cn(buttonVariants({ intent: 'outline', size: 'sm' }), 'shrink-0')}
      >
        <Plus className="h-4 w-4" aria-hidden />
        {t('ingest.new')}
      </Link>
    );

    if (disconnected) {
      return (
        <div className="flex max-w-full flex-wrap items-center gap-2">
          <Button intent="outline" onClick={() => router.push(ingestTaskHref(jobId))}
            className="h-auto w-auto max-w-full whitespace-normal py-3">
            <Maximize2 size={16} /> {t('studio.connection')}
          </Button>
          {newIngest}
        </div>
      );
    }
    const phase = PHASES[idx];
    const current = events;
    const include = visibleIngestSteps(current, idx, !queued);
    const steps = PHASES.filter((_, i) => include(i));
    const position = phase ? steps.indexOf(phase) : -1;
    const latestMessage = current.slice().reverse().map(e => activityText(e, new Map(), t)).find(Boolean);
    const status = queued ? t('ingest.status.pending') : latestMessage ? latestMessage.replace(/\[\[|\]\]/g, '') : t('ingest.starting');
    return (
      <div className="flex w-full max-w-lg items-start gap-2">
      <button
        type="button"
        onClick={() => router.push(ingestTaskHref(jobId))}
        aria-label={t('ingest.openRunning')}
        className="ig-sheen group relative min-w-0 flex-1 overflow-hidden rounded-lg border border-accent/35 bg-surface p-5 text-left shadow-sm transition-colors hover:bg-subtle/40 focus-ring"
      >
        <div className="relative z-[1] flex items-center gap-3">
          <Loader2 className="h-5 w-5 shrink-0 animate-spin text-accent" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-foreground">{t('ingest.inProgress')}</p>
            <p className="mt-0.5 truncate text-xs text-foreground-secondary">
              <span className="font-semibold text-accent-strong">{queued ? t('ingest.queued') : !phase ? t('ingest.starting') : t(phase.verbKey)}</span>
            </p>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-accent group-hover:bg-accent/10">
            <Maximize2 className="h-3.5 w-3.5" /> {t('ingest.watchLive')}
          </span>
        </div>

        {/* mini phase stepper */}
        <div className="relative z-[1] mt-3.5 flex gap-1">
          {steps.map((p, i) => (
            <span
              key={p.labelKey}
              className={cn(
                'h-1 flex-1 rounded-full transition-colors',
                i < position ? 'bg-success' : i === position ? 'bg-accent' : 'bg-subtle',
              )}
            />
          ))}
        </div>

        {/* status line: live step (left) · saved drafts + stage (right) */}
        <div className="relative z-[1] mt-3 flex items-center justify-between gap-3">
          <span className="min-w-0 truncate text-xs text-foreground-tertiary">{status}</span>
          <span className="shrink-0 text-xs text-foreground-secondary">
            {progress && <span>{t('studio.drafts', progress)}</span>}
            {position >= 0 && <span className="font-mono tabular-nums">{progress && ' · '}{position + 1}/{steps.length}</span>}
          </span>
        </div>
      </button>
      {newIngest}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center justify-center gap-2">
      <input
        ref={fileRef}
        type="file"
        accept={ACCEPT}
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) onPickFile(file);
        }}
      />
      {compact && (
        <Button intent="outline" onClick={() => router.push('/ingest')}>
          <Plus className="h-4 w-4" aria-hidden />{t('explore.add')}
        </Button>
      )}
      <Button className={compact ? 'w-9 p-0' : 'max-w-full'} intent={compact ? 'outline' : 'primary'}
        title={t('ingest.quick', { name: name ?? '' })} size={compact ? 'base' : 'lg'} onClick={() => fileRef.current?.click()}>
        <FileUp className="h-4 w-4" aria-hidden /><span className={compact ? 'sr-only' : 'truncate'}>{t('ingest.quick', { name: name ?? '' })}</span>
      </Button>
      {!compact && (
        <Button intent="outline" size="lg" onClick={() => router.push('/ingest')} aria-keyshortcuts={key('ingest').aria} aria-label={t('explore.other')}>
          {t('explore.other')}<Kbd className="hidden sm:inline-flex">{key('ingest').display}</Kbd>
        </Button>
      )}
    </div>
  );
}
