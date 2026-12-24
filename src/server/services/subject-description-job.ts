import { isDeepStrictEqual } from 'node:util';
import type { Job } from '@/lib/contracts';
import { AgentCancelled } from '../agents/runtime/errors';
import { isCancelRequested, writeForAttempt } from '../db/repos/jobs-repo';
import { getWikiLanguage } from '../db/repos/settings-repo';
import { descriptionSeed, saveGeneratedDescription } from '../db/repos/subjects-repo';
import { startCancelPolling } from '../llm/provider-registry';
import { completeJobWithEvent } from '../jobs/transition';
import { COMPLETED_IN_TRANSACTION, registerHandler } from '../jobs/worker';
import { acquireVaultLock } from '../wiki/vault-mutex';
import { tryEnqueueSubjectDescription } from './subject-description-enqueue';
import { generateSubjectDescription } from './subject-metadata';

// Saga 在 Git 提交前已更新索引。只在读快照、核对并写回时持锁，模型等待始终在锁外。
async function withStableIndex<T>(read: () => T): Promise<T> {
  const release = await acquireVaultLock();
  try {
    return read();
  } finally {
    release();
  }
}

export async function runSubjectDescriptionJob(job: Job) {
  const { subjectId, id, attemptCount } = job;
  if (!subjectId || JSON.parse(job.paramsJson).subjectId !== subjectId) {
    throw new Error('Invalid subject-description job');
  }
  const seed = await withStableIndex(() => descriptionSeed(subjectId));
  if (!seed) return { updated: false };
  const cancelled = () => isCancelRequested(id, attemptCount);
  if (cancelled()) throw new AgentCancelled();
  const language = getWikiLanguage();
  const controller = new AbortController();
  const polling = startCancelPolling(cancelled, controller);
  let description: string;
  try {
    description = await generateSubjectDescription(
      subjectId, seed.name, seed.pages, language,
      AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]),
    );
  } catch {
    if (cancelled()) throw new AgentCancelled();
    throw new Error('Could not generate the subject description');
  } finally {
    polling.cleanup();
  }

  return withStableIndex(() => {
    let updated = false;
    const owned = writeForAttempt(id, attemptCount, () => {
      const current = descriptionSeed(subjectId);
      if (!current) return;
      if (!isDeepStrictEqual(seed, current) || language !== getWikiLanguage()) {
        // 生成期间有新的正文或主题改名。放弃过期结果，按最新资料重新排队。
        tryEnqueueSubjectDescription(subjectId, id);
        return;
      }
      updated = saveGeneratedDescription(subjectId, description);
      // 此处仍在 writeForAttempt 的 IMMEDIATE 事务内，迟到的取消只能看到已完成状态。
      if (updated && !completeJobWithEvent(job, { updated })) throw new AgentCancelled();
    });
    if (!owned) throw new AgentCancelled();
    return { updated };
  });
}

registerHandler('subject-description', async (job) => {
  const result = await runSubjectDescriptionJob(job);
  return result.updated ? COMPLETED_IN_TRANSACTION : result;
});
