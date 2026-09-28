import type { Job } from '@/lib/contracts';
import * as queue from '@/server/jobs/queue';
import { createLogger } from '@/server/logging';

const log = createLogger('reading-path');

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
    // 传当前时间：候选查询只保留 completed_at 晚于此刻的 completed job（即没有），
    // 避免每次入队都把该 subject 全部历史 reading-path job 读出来；matcher 仍只认 pending
    lintRanAt: new Date().toISOString(),
    matcher: (jobs) => jobs.find((job) => job.type === 'reading-path' && job.status === 'pending') ?? null,
  }).job;
}

/**
 * 写入已提交之后的派生重排：入队失败只记日志，绝不让已落地的写入报错。
 * 漏掉的页不会丢——下一次重排会把不在清单中的页当新页排进去。
 */
export function tryEnqueueReadingPath(subjectId: string): void {
  try {
    enqueueReadingPath(subjectId);
  } catch (err) {
    log.warn(`failed to enqueue reading-path job for subject ${subjectId}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** 该写入计划是否新建了页面（create / move 的新 slug / 回滚恢复已删页） */
export function planCreatesPages(plan: { affectedPages?: ReadonlyArray<{ action: string }> }): boolean {
  return (plan.affectedPages ?? []).some((page) => page.action === 'create');
}
