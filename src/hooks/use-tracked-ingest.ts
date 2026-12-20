'use client';

import { useEffect } from 'react';
import { useCurrentSubject } from './use-current-subject';
import { useJobStream } from './use-job-stream';
import { SYNTHETIC_FINAL_ID } from './job-stream-logic';
import { useTaskActivity } from '@/components/shared/global-job-tracker';
import { attemptEvents } from '@/lib/ingest-studio';
import { currentIngestPhase } from '@/lib/ingest-phase';

/** 首页复用全局摘要。用户刚刚投递的采集可以来自另一个主题。 */
export function useTrackedIngest() {
  const { id } = useCurrentSubject();
  const { data, started, reload } = useTaskActivity();
  const candidates = data?.active.filter((task) => task.type === 'ingest') ?? [];
  const task =
    candidates.find((t) => t.id === started) ??
    candidates.find((t) => t.subjectId === id && t.status === 'running') ??
    candidates.find((t) => t.subjectId === id);
  const queued = task?.status === 'pending';
  const stream = useJobStream(task && !queued ? task.id : null);
  const events = attemptEvents(stream.events, task?.attemptCount);
  const final = stream.events.at(-1)?.id === SYNTHETIC_FINAL_ID;
  useEffect(() => {
    if (final) reload();
  }, [final, reload]);
  return {
    ...stream,
    events,
    jobId: task?.id ?? null,
    status: task && !final ? ('streaming' as const) : stream.status,
    latestMessage: events.length && stream.status === 'streaming' && !stream.disconnected ? stream.latestMessage : '',
    progress: task?.ingestProgress,
    phase: currentIngestPhase(events),
    queued,
  };
}
