'use client';

import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { useTrackedIngest } from '@/hooks/use-tracked-ingest';
import { ingestTaskHref } from '@/lib/ingest-phase';
import { useI18n } from '@/components/i18n-provider';
import type { MessageKey } from '@/lib/i18n/messages';

const PHASE_KEYS: MessageKey[] = [
  'jobs.phase.parse',
  'jobs.phase.plan',
  'jobs.phase.write',
  'jobs.phase.enrich',
  'jobs.phase.verify',
  'jobs.phase.commit',
];

/**
 * Background-ingest progress pill shown in the header while an ingest runs.
 * Clicking it opens the ingest workspace, where the live view lives.
 */
export function IngestPill() {
  const { t } = useI18n();
  const router = useRouter();
  const { jobId, status, phase: idx, queued } = useTrackedIngest();
  if (!jobId || status !== 'streaming') return null;

  return (
    <button
      type="button"
      onClick={() => router.push(ingestTaskHref(jobId))}
      aria-label={t('jobs.openIngest')}
      data-tip={t('jobs.openIngest')}
      className="tip tip-b hidden shrink-0 items-center gap-2 h-8 rounded-full border border-accent/30 bg-accent/[0.08] pl-2 pr-2.5 text-xs text-accent-strong transition-colors hover:bg-accent/[0.13] focus-ring sm:flex"
    >
      <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
      <span className="font-medium whitespace-nowrap">{queued ? t('ingest.status.pending') : idx < 0 ? t('ingest.starting') : t(PHASE_KEYS[idx])}</span>
      {idx >= 0 && <span className="font-mono tabular-nums text-foreground-tertiary">{idx + 1}/{PHASE_KEYS.length}</span>}
    </button>
  );
}
