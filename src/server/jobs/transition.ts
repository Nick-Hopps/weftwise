import { getRawDb } from '../db/client';
import { deleteCheckpoints } from '../db/repos/checkpoints-repo';
import type { Job } from '@/lib/contracts';
import type { CancelResult } from '../db/repos/jobs-repo';
import * as events from './events';
import * as queue from './queue';

/** 先由状态迁移决定是否写事件，再一并提交。SSE 不能在两步之间读到终态。 */
export function recordTransition<T extends boolean | CancelResult>(
  change: () => T,
  ...event: Parameters<typeof events.emit>
): T {
  const db = getRawDb();
  const nested = db.inTransaction;
  let rolledBackByEvent = false;
  const commit = db.transaction(() => {
    const result = change();
    if (result !== true && result !== 'cancelled') return result;
    try {
      events.emit(...event);
    } catch (error) {
      // 单条日志失败不反转已落盘的业务，也不把结果内容写入服务端错误日志。
      const category = error instanceof Error ? error.name : 'UnknownError';
      console.error('[jobs] event write failed', event[0], event[1], category);
      // 在业务写回事务内完成时，业务尚未提交，事件写入失败应交给外层一并回滚。
      if (nested && event[1] === 'job:completed') throw error;
      if (!db.inTransaction) {
        rolledBackByEvent = true;
        throw error;
      }
    }
    return result;
  });
  try {
    return commit.immediate();
  } catch (error) {
    // 只有日志使独立事务整体回滚，才用原来的 CAS 单独补存已有结果一次。
    // 若还有外层审批，必须向外报告失败，不得在审批回滚后另行取消。
    if (!rolledBackByEvent || nested || db.inTransaction) throw error;
    return change();
  }
}

export function completeJobWithEvent(job: Job, result: Record<string, unknown>) {
  return recordTransition(
    () => {
      const done = queue.complete(job.id, result, job.attemptCount);
      if (done && job.type === 'ingest') deleteCheckpoints(job.id, { keepPublication: true });
      return done;
    },
    job.id, 'job:completed', 'Job completed successfully', { result },
  );
}

export function cancelJobWithEvent(jobId: string, attempt?: number) {
  const cancel = () => attempt === undefined ? queue.requestCancel(jobId) : queue.requestCancel(jobId, attempt);
  return recordTransition(cancel, jobId, 'job:cancelled', 'Job cancelled by user', {
    manual: true,
  });
}
