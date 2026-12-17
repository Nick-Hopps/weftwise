import * as jobsRepo from '../db/repos/jobs-repo';
import type { JobStreamEvent } from '@/lib/contracts';

export function emit(jobId: string, type: string, message: string, data?: Record<string, unknown>): void {
  jobsRepo.appendJobEvent(jobId, type, message, data);
}

// Maximum SSE stream lifetime to prevent connection leaks (H4 fix)
const MAX_STREAM_LIFETIME_MS = 30 * 60 * 1000; // 30 minutes

export function createEventStream(jobId: string, lastEventId?: string, fullHistory = false): ReadableStream {
  let intervalId: ReturnType<typeof setInterval> | null = null;
  let lifetimeTimerId: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  function cleanup(): void {
    if (closed) return;
    closed = true;
    if (intervalId !== null) {
      clearInterval(intervalId);
      intervalId = null;
    }
    if (lifetimeTimerId !== null) {
      clearTimeout(lifetimeTimerId);
      lifetimeTimerId = null;
    }
  }

  return new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();

      function sendSSE(eventId: string, eventType: string, data: unknown): void {
        const chunk = `id: ${eventId}\nevent: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`;
        controller.enqueue(encoder.encode(chunk));
      }

      function sendHeartbeat(): void {
        controller.enqueue(encoder.encode(': heartbeat\n\n'));
      }

      let lastSeenId: string | undefined = lastEventId;
      let heartbeatCount = 0;

      // 同一份回放逻辑用于首屏、断线续播和增量轮询。详情按批传递任意事件类型，
      // 旧客户端仍接收原命名事件。批次 ID 是本批最后一条真实记录，终态另发。
      function sendChanges() {
        const { events, job } = jobsRepo.getJobStreamSnapshot(jobId, lastSeenId);
        const size = fullHistory ? 100 : 1;
        for (let start = 0; start < events.length; start += size) {
          const batch = events.slice(start, start + size).map((row): JobStreamEvent => ({
            id: row.id,
            type: row.type,
            data: {
              message: row.message,
              data: row.dataJson ? JSON.parse(row.dataJson) : null,
              createdAt: row.createdAt,
            },
          }));
          lastSeenId = batch.at(-1)!.id!;
          if (fullHistory) sendSSE(lastSeenId, 'job:history', { events: batch });
          else sendSSE(lastSeenId, batch[0].type, batch[0].data);
        }
        if (job && (job.status === 'completed' || job.status === 'failed')) {
          sendSSE('final', `job:${job.status}`, {
            status: job.status,
            resultJson: job.resultJson,
            completedAt: job.completedAt,
          });
          cleanup();
          controller.close();
        }
      }

      sendChanges();
      if (closed) return;

      // Auto-close after max lifetime to prevent connection leaks
      lifetimeTimerId = setTimeout(() => {
        cleanup();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }, MAX_STREAM_LIFETIME_MS);

      // Poll for new events
      intervalId = setInterval(() => {
        if (closed) return;

        try {
          // Send heartbeat every ~5s (every 5th 1000ms tick)
          heartbeatCount++;
          if (heartbeatCount % 5 === 0) {
            sendHeartbeat();
          }

          sendChanges();
        } catch {
          cleanup();
          controller.close();
        }
      }, 1000);
    },
    cancel() {
      cleanup();
    },
  });
}
