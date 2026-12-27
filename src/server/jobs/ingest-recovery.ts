import type { Job } from '@/lib/contracts';
import { committedPageSlugs } from '../agents/runtime/commit-pending';
import { getRawDb } from '../db/client';
import { failJob, getJob, publicationFailure, requeueJob, type InterruptedIngest, type PublicationFailure } from '../db/repos/jobs-repo';
import { getById, type OperationRow } from '../db/repos/operations-repo';
import { attributePagesToSources, parseMultiSources } from '../services/ingest-prep';
import { deleteSourceAuthGrant } from '../sources/source-auth-grant';
import { recoverPendingOperations, restorePublicationLinks } from '../wiki/recovery';
import { tryAcquireVaultRecoveryLock } from '../wiki/vault-mutex';
import { cancelJobWithEvent, completeJobWithEvent, recordTransition } from './transition';

function stillInterrupted(job: Job | null, attempt: number): job is Job {
  return job?.type === 'ingest' && job.attemptCount === attempt && (job.status === 'pending'
    || (job.status === 'running' && !!job.leaseExpiresAt && Date.parse(job.leaseExpiresAt) <= Date.now()));
}

function publishedResult(job: Job, op: OperationRow) {
  const pages = committedPageSlugs(JSON.parse(op.changesetJson));
  const result = { commitSha: op.postHead, ...pages, linksAdded: 0 };
  const params = JSON.parse(job.paramsJson);
  const sources = parseMultiSources(params.sources);
  // applied 到写 sidecar 之间也可能中断。旧任务没有清单时从原资料及核查快照定位受影响的来源。
  restorePublicationLinks(op, [
    ...(typeof params.sourceId === 'string' ? [params.sourceId] : []),
    ...(sources ?? []).map(source => source.sourceId),
    ...Object.keys(params.webSnapshots ?? {}),
  ]);
  if (!sources) return result;

  const db = getRawDb();
  const plan = db.prepare("SELECT data_json FROM ingest_checkpoints WHERE job_id = ? AND kind = 'plan' AND key = ''")
    .get(job.id) as { data_json: string } | undefined;
  const slugs = [...pages.pagesCreated, ...pages.pagesUpdated];
  if (plan) {
    const pagesBySource = attributePagesToSources(JSON.parse(plan.data_json).plan.pages, sources, slugs);
    return { ...result, pagesBySource };
  }
  // 旧版本可能在完成任务前清除了计划，只认已经落库的来源关联。
  const linked = db.prepare('SELECT 1 FROM page_sources WHERE subject_id = ? AND source_id = ? AND page_slug = ?');
  const pagesBySource = Object.fromEntries(sources.map(({ sourceId }) =>
    [sourceId, slugs.filter(slug => linked.get(job.subjectId, sourceId, slug))]));
  return { ...result, pagesBySource };
}

/** 与轮次复查共用事务。重试的退避已由到期时间保留，清除本次处置记录后才重新开放领取。 */
function finishRollback(id: string, attempt: number, failure: PublicationFailure): boolean {
  if (failure.action === 'cancelled') return cancelJobWithEvent(id, attempt) === 'cancelled';
  if (failure.action === 'retry') {
    recordTransition(() => {
      if (!requeueJob(id, attempt)) return false;
      getRawDb().prepare('UPDATE jobs SET result_json = NULL WHERE id = ?').run(id);
      return true;
    }, id, 'job:retrying', 'Retrying after publication rollback', { attempt, delayMs: failure.retryDelay });
    return false;
  }
  return recordTransition(
    () => failJob(id, new Error(failure.message), attempt),
    id, 'job:failed', failure.message, { error: failure.message },
  );
}

/** 非阻塞抢锁，活跃发布者仍持锁时交给下次轮询。恢复不占用可能正在等同页的最后一个采集名额。 */
export async function recoverInterruptedIngests(candidates: InterruptedIngest[]): Promise<string[]> {
  const release = tryAcquireVaultRecoveryLock();
  if (!release) return [];
  const terminal: string[] = [];
  try {
    // 不同任务可能共享来源。先清掉所有中断发布的临时关联，不能把未过期任务的暂存页补进来源文件。
    await recoverPendingOperations();
    const db = getRawDb();
    for (const { id, attempt, operationId } of candidates) {
      try {
        const job = getJob(id);
        if (!stillInterrupted(job, attempt)) continue;
        const op = getById(operationId);
        if (!op || op.jobId !== id || op.subjectId !== job.subjectId) continue;
        const result = op.postHead && (op.status === 'applied' || op.status === 'reverted')
          ? publishedResult(job, op) : null;
        if (!result && op.status !== 'rolled-back') continue;
        const done = db.transaction(() => {
          const latest = getJob(id);
          if (!stillInterrupted(latest, attempt)) return false;
          const failure = result ? undefined : publicationFailure(latest, op.id);
          // 进程直接中断且已回滚，没有失败处置记录，仍由常规领取继续。
          if (!result && !failure) return false;
          // 旧版启动时可能已将任务提前重排。在同一事务内补回原轮次，不能被其他 Worker 领取。
          if (latest.status === 'pending') db.prepare("UPDATE jobs SET status = 'running' WHERE id = ?").run(id);
          if (result) return completeJobWithEvent(latest, result);
          return finishRollback(id, attempt, failure!);
        }).immediate();
        if (done) terminal.push(id);
        if (done && result) {
          const grantId = JSON.parse(job.paramsJson).sourceAuthGrantId;
          if (typeof grantId === 'string') deleteSourceAuthGrant(grantId);
        }
      } catch (error) {
        console.error('[ingest] could not recover publication', id, error);
      }
    }
  } finally {
    release();
  }
  return terminal;
}
