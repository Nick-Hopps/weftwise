'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FileUp, Loader2, Maximize2 } from 'lucide-react';
import { useJobStream, type JobStreamEvent } from '@/hooks/use-job-stream';
import { apiFetch } from '@/lib/api-fetch';
import { setPendingIngestFile } from '@/lib/pending-ingest-file';
import { useUIStore } from '@/stores/ui-store';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import {
  isIngestJobStarted,
  JOB_STARTED_EVENT,
  type JobStartedEventDetail,
} from '@/lib/job-started-event';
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

function payloadOf(evt: JobStreamEvent): Record<string, unknown> {
  const inner = evt.data?.data;
  return inner && typeof inner === 'object' ? (inner as Record<string, unknown>) : {};
}

/** Skills whose `label` payload names a page being written into the vault. */
const PAGE_SKILLS = new Set(['ingest-writer', 'ingest-enricher']);

/** Count of unique pages the run has drafted so far (mirrors the live view). */
function pagesWritten(events: JobStreamEvent[]): number {
  const seen = new Set<string>();
  for (const e of events) {
    const p = payloadOf(e);
    const skillId = typeof p.skillId === 'string' ? p.skillId : '';
    const label = typeof p.label === 'string' ? p.label : '';
    if (PAGE_SKILLS.has(skillId) && label) seen.add(label);
  }
  return seen.size;
}

/** Furthest pipeline phase any event has reached (mirrors ingest-live-view). */
function currentPhase(events: JobStreamEvent[]): number {
  let max = 0;
  for (const e of events) {
    const t = e.type;
    const skillId = typeof payloadOf(e).skillId === 'string' ? (payloadOf(e).skillId as string) : '';
    let idx: number | null = null;
    if (t === 'ingest:committing') idx = 5;
    else if (t === 'ingest:verify' || skillId.startsWith('ingest-verifier')) idx = 4;
    else if (skillId === 'ingest-enricher') idx = 3;
    else if (skillId === 'ingest-writer') idx = 2;
    else if (t === 'ingest:planning' || skillId === 'ingest-planner') idx = 1;
    else if (
      t === 'ingest:parsing' ||
      t === 'ingest:chunking' ||
      t === 'ingest:start' ||
      t === 'ingest:resuming' ||
      skillId === 'ingest-chunk-summarizer'
    ) {
      idx = 0;
    }
    if (idx !== null && idx > max) max = idx;
  }
  return max;
}

/** 空主题显示采集入口，有内容时收为工具按钮。实际上传与处理由 /ingest 接手。 */
export function DashboardIngestHero({ compact = false }: { compact?: boolean }) {
  const { t } = useI18n();
  const router = useRouter();
  const [jobId, setJobId] = useState<string | null>(null);
  const { events, status, latestMessage } = useJobStream(jobId);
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

  // Track a running background ingest (poll + the start event).
  const check = useCallback(async () => {
    if (jobId) return;
    const subjectId = useUIStore.getState().currentSubjectId;
    try {
      const qs = subjectId ? `&subjectId=${encodeURIComponent(subjectId)}` : '';
      const res = await apiFetch(`/api/jobs?status=running&type=ingest${qs}`);
      if (!res.ok) return;
      const jobs = (await res.json()) as Array<{ id: string }>;
      if (Array.isArray(jobs) && jobs.length > 0) setJobId(jobs[jobs.length - 1].id);
    } catch {
      /* ignore */
    }
  }, [jobId]);

  useEffect(() => {
    check();
    const interval = setInterval(check, 5000);
    return () => clearInterval(interval);
  }, [check]);

  useEffect(() => {
    const onStarted = (e: Event) => {
      const detail = (e as CustomEvent<JobStartedEventDetail>).detail;
      if (isIngestJobStarted(detail)) setJobId(detail.jobId);
    };
    window.addEventListener(JOB_STARTED_EVENT, onStarted);
    return () => window.removeEventListener(JOB_STARTED_EVENT, onStarted);
  }, []);

  // Drop the tracked job shortly after it settles.
  useEffect(() => {
    if (status !== 'completed' && status !== 'failed') return;
    const t = setTimeout(() => setJobId(null), 2000);
    return () => clearTimeout(t);
  }, [status]);

  // ⌘/Ctrl-I opens the ingest workspace.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        router.push('/ingest');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [router]);

  const running = !!jobId && status === 'streaming';

  // ── Running strip ───────────────────────────────────────────────────────────
  if (running) {
    const idx = currentPhase(events);
    const pct = Math.min(97, Math.round(((idx + 0.5) / PHASES.length) * 100));
    const phase = PHASES[idx];
    const pages = pagesWritten(events);
    const status = latestMessage ? latestMessage.replace(/\[\[|\]\]/g, '') : t('ingest.starting');
    return (
      <button
        type="button"
        onClick={() => router.push('/ingest')}
        aria-label={t('ingest.openRunning')}
        className="ig-sheen group relative w-full max-w-lg overflow-hidden rounded-lg border border-accent/35 bg-surface p-5 text-left shadow-sm transition-colors hover:bg-subtle/40 focus-ring"
      >
        <div className="relative z-[1] flex items-center gap-3">
          <Loader2 className="h-5 w-5 shrink-0 animate-spin text-accent" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-foreground">{t('ingest.inProgress')}</p>
            <p className="mt-0.5 truncate text-xs text-foreground-secondary">
              <span className="font-semibold text-accent-strong">{t(phase.verbKey)}…</span>
            </p>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-accent group-hover:bg-accent/10">
            <Maximize2 className="h-3.5 w-3.5" /> {t('ingest.watchLive')}
          </span>
        </div>

        {/* mini phase stepper */}
        <div className="relative z-[1] mt-3.5 flex gap-1">
          {PHASES.map((p, i) => (
            <span
              key={p.labelKey}
              className={cn(
                'h-1 flex-1 rounded-full transition-colors',
                i < idx ? 'bg-success' : i === idx ? 'bg-accent' : 'bg-subtle',
              )}
            />
          ))}
        </div>

        {/* status line: live step (left) · drafted-so-far + percent (right) */}
        <div className="relative z-[1] mt-3 flex items-center justify-between gap-3">
          <span className="min-w-0 truncate text-xs text-foreground-tertiary">{status}</span>
          <span className="shrink-0 text-xs text-foreground-secondary">
            {t('ingest.pageCount', { count: pages })}
            {' · '}
            <span className="font-mono tabular-nums">{pct}%</span>
          </span>
        </div>
      </button>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-center gap-2">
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
      <Button intent={compact ? 'outline' : 'primary'} size={compact ? 'base' : 'lg'} onClick={() => fileRef.current?.click()}>
        <FileUp className="h-4 w-4" aria-hidden />{t('ingest.chooseFile')}
      </Button>
      {!compact && (
        <Button intent="outline" size="lg" onClick={() => router.push('/ingest')} aria-label={t('explore.other')}>
          {t('explore.other')}<Kbd className="hidden sm:inline-flex">⌘I</Kbd>
        </Button>
      )}
    </div>
  );
}
