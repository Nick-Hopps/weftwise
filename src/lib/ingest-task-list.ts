import type { JobStreamEvent } from '@/hooks/use-job-stream';
import { parseJobError } from '@/lib/job-log';
import type { CheckpointProgress, Job } from '@/lib/contracts';

export interface IngestTask {
  subjectId?: string;
  cancelled?: boolean;
  reused?: 'active' | 'completed';
  id: string;
  sourceName: string;
  queueStatus: Job['status'];
  createdAt: string;
  checkpointProgress: CheckpointProgress | null;
}

type IngestJobWithProgress = Job & {
  checkpointProgress?: CheckpointProgress | null;
};

function sourceNameFromParams(job: Pick<Job, 'id' | 'paramsJson'>): string {
  try {
    const params = JSON.parse(job.paramsJson || '{}') as Record<string, unknown>;
    const candidate = params.filename ?? params.url ?? params.topic ?? params.slug;
    if (typeof candidate === 'string' && candidate.trim()) return candidate;
  } catch {
    // JSON 损坏时退回到稳定的任务 ID 标签。
  }
  return `Ingest ${job.id.slice(0, 8)}`;
}

function isCancelled(result: string | null) {
  if (!result) return false;
  try {
    return JSON.parse(result)?.cancelled === true;
  } catch {
    return false;
  }
}

/** SSE 含任务错误码，旧任务也可能直到点击重试才由 API 返回不可续传的原因。 */
export function ingestRestartWarning(code: unknown, reason?: unknown) {
  if (code === 'ingest-page-changed' || code === 'page-changed') return 'ingest.pageChanged' as const;
  if (code === 'ingest-pdf-changed' || (code === 'restart-required' && reason === 'pdf-changed')) return 'ingest.pdfChanged' as const;
  if (code === 'ingest-source-changed' || (code === 'restart-required' && reason === 'source-changed')) return 'ingest.sourceChanged' as const;
  if (code === 'ingest-invalid-plan' || code === 'restart-required') return 'ingest.restartWarning' as const;
}
export type IngestRestartWarning = ReturnType<typeof ingestRestartWarning>;

/** 仅确认过正文变更的提示才能授权使用新快照。 */
export function ingestRestartConsent(warning: IngestRestartWarning) {
  return { allowRestart: !!warning, ...(warning === 'ingest.sourceChanged' && { acceptSourceChange: true }) };
}

export function ingestRetryRequest(warning: IngestRestartWarning): RequestInit {
  if (!warning) return { method: 'POST' };
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ingestRestartConsent(warning)) };
}

/** 终态标记只有 resultJson，普通事件只有 message。回放不跨重试取旧错误。 */
export function ingestFailure(events: readonly JobStreamEvent[]): { cancelled: boolean; message: string; restartWarning?: IngestRestartWarning } {
  let message = '';
  let restartWarning: IngestRestartWarning;
  for (let i = events.length - 1; i >= 0; i--) {
    const { type, data } = events[i];
    if (type === 'job:retrying' || type === 'job:completed') break;
    if (type === 'job:cancelled') return { cancelled: true, message: '' };
    if (type !== 'job:failed') continue;
    const result = typeof data.resultJson === 'string' ? data.resultJson : null;
    if (isCancelled(result)) return { cancelled: true, message: '' };
    const error = parseJobError(result);
    const detail = data.data as { code?: string } | undefined;
    restartWarning ??= ingestRestartWarning(error?.code ?? detail?.code);
    const reason = error?.message;
    if (!message && reason && reason !== 'Job failed') message = reason;
    if (!message && typeof data.message === 'string') message = data.message;
  }
  return { cancelled: false, message, ...(restartWarning && { restartWarning }) };
}

export function ingestTaskFromJob(job: IngestJobWithProgress): IngestTask {
  const cancelled = job.status === 'failed' && isCancelled(job.resultJson);
  return {
    ...(cancelled && { cancelled: true }),
    id: job.id,
    subjectId: job.subjectId ?? undefined,
    sourceName: sourceNameFromParams(job),
    queueStatus: job.status,
    createdAt: job.createdAt,
    checkpointProgress: job.checkpointProgress ?? null,
  };
}

export function mergeIngestTasks(
  current: readonly IngestTask[],
  incoming: readonly IngestTask[],
): IngestTask[] {
  const byId = new Map(current.map((task) => [task.id, task]));
  for (const task of incoming) {
    const existing = byId.get(task.id);
    byId.set(task.id, {
      ...existing,
      ...task,
      sourceName: existing?.sourceName || task.sourceName,
    });
  }
  return [...byId.values()].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
}

export function pickInitialIngestTaskId(tasks: readonly IngestTask[]): string | null {
  for (const status of ['running', 'pending', 'failed'] as const) {
    const matching = tasks.filter((task) => task.queueStatus === status);
    if (matching.length > 0) return matching[matching.length - 1].id;
  }
  return tasks.at(-1)?.id ?? null;
}

/** 复用是本次打开任务的回执，服务端保存的原始 job 不会携带它。 */
export function rememberIngestReceipt(task: IngestTask) {
  if (!task.reused) return;
  try { sessionStorage.setItem('ingest:reused:' + task.id, task.reused); } catch { /* 仍在内存中显示 */ }
}

export function restoreIngestTask(job: IngestJobWithProgress) {
  const task = ingestTaskFromJob(job);
  try {
    const kind = sessionStorage.getItem('ingest:reused:' + job.id);
    if (kind === 'active' || kind === 'completed') task.reused = kind;
  } catch { /* 无回执时仍可查看任务 */ }
  return task;
}

export function forgetIngestReceipt(jobId: string) {
  try { sessionStorage.removeItem('ingest:reused:' + jobId); } catch { /* 隐私模式下无需清理。 */ }
}
