import { descriptionSeed, listSubjects } from '../db/repos/subjects-repo';
import { getOrCreateJobAtomic } from '../jobs/queue';

/** 仅在写入成功后或启动恢复后调用。派生任务失败不影响正文提交。 */
export function tryEnqueueSubjectDescription(subjectId: string, supersededJobId?: string): void {
  try {
    if (!descriptionSeed(subjectId, 1)) return;
    getOrCreateJobAtomic({
      type: 'subject-description',
      subjectId,
      params: { subjectId },
      lintRanAt: new Date().toISOString(),
      matcher: (jobs) => jobs.find((job) =>
        job.id !== supersededJobId && (job.status === 'pending' || job.status === 'running'),
      ) ?? null,
    });
  } catch (error) {
    console.warn('[subject-description] enqueue failed', subjectId, error);
  }
}

export function enqueueMissingSubjectDescriptions(): void {
  for (const subject of listSubjects()) {
    if (!subject.description) tryEnqueueSubjectDescription(subject.id);
  }
}
