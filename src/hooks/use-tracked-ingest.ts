'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useCurrentSubject } from './use-current-subject';
import { useJobStream } from './use-job-stream';
import { apiFetch } from '@/lib/api-fetch';
import { isIngestJobStarted, JOB_STARTED_EVENT, type JobStartedEventDetail } from '@/lib/job-started-event';
import { currentIngestPhase } from '@/lib/ingest-phase';

/** 顶栏与首页共用同一份队列查询。显式投递的任务优先，包括投往另一个主题的材料。 */
export function useTrackedIngest() {
  const { id } = useCurrentSubject();
  const [started, setStarted] = useState<JobStartedEventDetail | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { data, refetch } = useQuery({
    queryKey: ['ingest-activity', id],
    enabled: !!id && !started,
    refetchInterval: 5000,
    queryFn: async () => {
      for (const status of ['running', 'pending'] as const) {
        const response = await apiFetch('/api/jobs?status=' + status + '&type=ingest&subjectId=' + encodeURIComponent(id!));
        if (!response.ok) continue;
        const jobs = await response.json() as { id: string }[];
        if (jobs.length) return { jobId: jobs[jobs.length - 1].id, queueStatus: status };
      }
      return null;
    },
  });
  const task = started ?? data;
  const jobId = task?.jobId ?? null;
  const stream = useJobStream(jobId, attempt);
  useEffect(() => {
    const track = (event: Event) => {
      const detail = (event as CustomEvent<JobStartedEventDetail>).detail;
      if (!isIngestJobStarted(detail)) return;
      setStarted(detail);
      setAttempt(n => n + 1);
    };
    window.addEventListener(JOB_STARTED_EVENT, track);
    return () => window.removeEventListener(JOB_STARTED_EVENT, track);
  }, []);
  useEffect(() => {
    if (stream.status !== 'completed' && stream.status !== 'failed') return;
    setStarted(null);
    if (id) void refetch();
  }, [stream.status, id, refetch]);
  return {
    ...stream, jobId, phase: currentIngestPhase(stream.events),
    queued: task?.queueStatus === 'pending' && !stream.events.length,
  };
}
