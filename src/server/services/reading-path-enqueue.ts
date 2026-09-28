import type { Job } from '@/lib/contracts';
import * as queue from '@/server/jobs/queue';

/**
 * 入队学习路线重排（`reading-path` job）；不注册 worker handler，便于在审批 finalizer
 * 等事务里复用。同 subject 已有排队中（pending）的同类 job 则直接复用——它开跑时会读到
 * 最新页面集合，再排一次是浪费；running 中的不算，它可能读不到刚建的页。
 */
export function enqueueReadingPath(subjectId: string): Job {
  return queue.getOrCreateJobAtomic({
    type: 'reading-path',
    params: { subjectId },
    subjectId,
    // null 时候选集会含已完成 job，由 matcher 只认 pending
    lintRanAt: null,
    matcher: (jobs) => jobs.find((job) => job.type === 'reading-path' && job.status === 'pending') ?? null,
  }).job;
}
