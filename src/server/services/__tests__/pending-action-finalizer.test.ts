import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;
let previousDatabasePath: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pending-action-finalizer-'));
  previousDatabasePath = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  vi.resetModules();
});

afterEach(() => {
  process.env.DATABASE_PATH = previousDatabasePath;
  vi.resetModules();
  rmSync(dir, { recursive: true, force: true });
});

describe('finalizeAppliedPageAction', () => {
  it('embedding job 与 action applied 同事务提交，mark false/throw 均回滚 job', async () => {
    const { getRawDb } = await import('../../db/client');
    const db = getRawDb();
    const nowIso = '2026-07-13T00:00:00.000Z';
    db.prepare(`
      INSERT INTO subjects (id, slug, name, description, augmentation_level, created_at, updated_at)
      VALUES ('s1', 'subject-1', 'Subject 1', '', 'standard', ?, ?)
    `).run(nowIso, nowIso);
    db.prepare(`
      INSERT INTO conversations (id, subject_id, title, created_at, updated_at)
      VALUES ('c1', 's1', 'Conversation', ?, ?)
    `).run(nowIso, nowIso);
    const repo = await import('../../db/repos/pending-actions-repo');
    const { finalizeAppliedPageAction } = await import('../pending-action-finalizer');
    repo.createPendingAction({
      id: 'a1', conversationId: 'c1', subjectId: 's1', operation: 'delete',
      payloadJson: '{}', payloadHash: 'hash', previewJson: '{}',
      createdAt: nowIso, updatedAt: nowIso, expiresAt: '2026-07-13T00:30:00.000Z',
    });

    expect(() => finalizeAppliedPageAction({
      actionId: 'a1', subjectId: 's1', nowIso,
    })).toThrow(/executing/i);
    expect(repo.getScoped('a1', 's1')?.status).toBe('pending');
    expect(jobCount(db)).toBe(0);

    repo.claimApproval('a1', 's1', nowIso);
    repo.claimExecution('a1', 's1', 'op-1', null, nowIso);
    const mark = vi.spyOn(repo, 'markApplied').mockImplementationOnce(() => {
      throw new Error('mark failed');
    });
    expect(() => finalizeAppliedPageAction({
      actionId: 'a1', subjectId: 's1', nowIso,
    })).toThrow(/mark failed/i);
    expect(repo.getScoped('a1', 's1')?.status).toBe('executing');
    expect(jobCount(db)).toBe(0);
    mark.mockRestore();

    finalizeAppliedPageAction({ actionId: 'a1', subjectId: 's1', nowIso });
    expect(repo.getScoped('a1', 's1')).toMatchObject({
      status: 'applied', operationId: 'op-1', errorJson: null,
    });
    expect(db.prepare(`
      SELECT type, subject_id AS subjectId, params_json AS paramsJson
      FROM jobs
    `).all()).toEqual([{
      type: 'embed-index', subjectId: 's1', paramsJson: JSON.stringify({ subjectId: 's1' }),
    }]);

    expect(() => finalizeAppliedPageAction({
      actionId: 'a1', subjectId: 's1', nowIso,
    })).toThrow(/executing/i);
    expect(repo.getScoped('a1', 's1')?.status).toBe('applied');
    expect(jobCount(db)).toBe(1);
  });
});

describe('finalizeAppliedHistoryRevertAction', () => {
  it('原 operation reverted、embedding job 与 action applied 同事务提交', async () => {
    const { getRawDb } = await import('../../db/client');
    const db = getRawDb();
    const nowIso = '2026-07-14T00:00:00.000Z';
    db.prepare(`
      INSERT INTO subjects (id, slug, name, description, augmentation_level, created_at, updated_at)
      VALUES ('s1', 'subject-1', 'Subject 1', '', 'standard', ?, ?)
    `).run(nowIso, nowIso);
    db.prepare(`
      INSERT INTO conversations (id, subject_id, title, created_at, updated_at)
      VALUES ('c1', 's1', 'Conversation', ?, ?)
    `).run(nowIso, nowIso);
    db.prepare(`
      INSERT INTO operations (id, job_id, subject_id, pre_head, post_head, changeset_json, status)
      VALUES ('op-old', 'job-old', 's1', 'head-0', 'head-1', '[]', 'applied')
    `).run();
    const repo = await import('../../db/repos/pending-actions-repo');
    const { finalizeAppliedHistoryRevertAction } = await import('../pending-action-finalizer');
    repo.createPendingAction({
      id: 'a-history', conversationId: 'c1', subjectId: 's1', operation: 'history-revert',
      payloadJson: '{}', payloadHash: 'hash', previewJson: '{}',
      createdAt: nowIso, updatedAt: nowIso, expiresAt: '2026-07-14T00:30:00.000Z',
    });
    repo.claimApproval('a-history', 's1', nowIso);
    repo.claimExecution('a-history', 's1', 'op-revert', null, nowIso);

    const mark = vi.spyOn(repo, 'markApplied').mockImplementationOnce(() => {
      throw new Error('mark failed');
    });
    expect(() => finalizeAppliedHistoryRevertAction({
      actionId: 'a-history', subjectId: 's1', originalOperationId: 'op-old', nowIso,
    })).toThrow(/mark failed/i);
    expect(db.prepare(`SELECT status FROM operations WHERE id = 'op-old'`).get())
      .toEqual({ status: 'applied' });
    expect(jobCount(db)).toBe(0);
    mark.mockRestore();

    finalizeAppliedHistoryRevertAction({
      actionId: 'a-history', subjectId: 's1', originalOperationId: 'op-old', nowIso,
    });
    expect(db.prepare(`SELECT status FROM operations WHERE id = 'op-old'`).get())
      .toEqual({ status: 'reverted' });
    expect(repo.getScoped('a-history', 's1')).toMatchObject({
      status: 'applied', operationId: 'op-revert',
    });
    expect(jobCount(db)).toBe(1);
  });
});

describe('finalizeWorkflowStartAction', () => {
  it('workflow job 与 action applied 同事务提交，失败时不留下孤儿 job', async () => {
    const { getRawDb } = await import('../../db/client');
    const db = getRawDb();
    const nowIso = '2026-07-14T01:00:00.000Z';
    seedSubjectAndConversation(db, nowIso);
    const repo = await import('../../db/repos/pending-actions-repo');
    const { finalizeWorkflowStartAction } = await import('../pending-action-finalizer');
    repo.createPendingAction({
      id: 'a-start', conversationId: 'c1', subjectId: 's1',
      operation: 'workflow-research-start', payloadJson: '{}', payloadHash: 'hash',
      previewJson: '{}', createdAt: nowIso, updatedAt: nowIso,
      expiresAt: '2026-07-14T01:30:00.000Z',
    });
    repo.claimApproval('a-start', 's1', nowIso);
    repo.claimExecution('a-start', 's1', null, null, nowIso);

    const mark = vi.spyOn(repo, 'markApplied').mockImplementationOnce(() => {
      throw new Error('mark failed');
    });
    expect(() => finalizeWorkflowStartAction({
      actionId: 'a-start', subjectId: 's1', type: 'research',
      params: { topic: 'SQLite', subjectId: 's1' }, nowIso,
    })).toThrow(/mark failed/i);
    expect(repo.getScoped('a-start', 's1')?.status).toBe('executing');
    expect(jobCount(db)).toBe(0);
    mark.mockRestore();

    const job = finalizeWorkflowStartAction({
      actionId: 'a-start', subjectId: 's1', type: 'research',
      params: { topic: 'SQLite', subjectId: 's1' }, nowIso,
    });
    expect(job).toMatchObject({ type: 'research', subjectId: 's1', status: 'pending' });
    expect(repo.getScoped('a-start', 's1')).toMatchObject({
      status: 'applied', jobId: job.id,
    });
    expect(jobCount(db)).toBe(1);

    repo.createPendingAction({
      id: 'a-image', conversationId: 'c1', subjectId: 's1',
      operation: 'workflow-image-insert-start', payloadJson: '{}', payloadHash: 'hash',
      previewJson: '{}', createdAt: nowIso, updatedAt: nowIso,
      expiresAt: '2026-07-14T01:30:00.000Z',
    });
    repo.claimApproval('a-image', 's1', nowIso);
    repo.claimExecution('a-image', 's1', null, null, nowIso);
    const imageJob = finalizeWorkflowStartAction({
      actionId: 'a-image', subjectId: 's1', type: 'image-insert',
      params: { subjectId: 's1', slug: 'page-a', anchor: {}, request: {} }, nowIso,
    });
    expect(imageJob).toMatchObject({ type: 'image-insert', subjectId: 's1', status: 'pending' });
    expect(repo.getScoped('a-image', 's1')).toMatchObject({
      status: 'applied', jobId: imageJob.id,
    });
    expect(jobCount(db)).toBe(2);
  });
});

describe('finalizeWorkflowCancelAction', () => {
  it('job 取消与 action applied 同事务提交，失败时回滚取消', async () => {
    const { getRawDb } = await import('../../db/client');
    const db = getRawDb();
    const nowIso = '2026-07-14T02:00:00.000Z';
    seedSubjectAndConversation(db, nowIso);
    const queue = await import('../../jobs/queue');
    const target = queue.enqueue('research', { topic: 'SQLite', subjectId: 's1' }, 's1');
    const repo = await import('../../db/repos/pending-actions-repo');
    const { finalizeWorkflowCancelAction } = await import('../pending-action-finalizer');
    repo.createPendingAction({
      id: 'a-cancel', conversationId: 'c1', subjectId: 's1',
      operation: 'workflow-cancel', payloadJson: '{}', payloadHash: 'hash', previewJson: '{}',
      createdAt: nowIso, updatedAt: nowIso, expiresAt: '2026-07-14T02:30:00.000Z',
    });
    repo.claimApproval('a-cancel', 's1', nowIso);
    repo.claimExecution('a-cancel', 's1', null, target.id, nowIso);

    const mark = vi.spyOn(repo, 'markApplied').mockImplementationOnce(() => {
      throw new Error('mark failed');
    });
    expect(() => finalizeWorkflowCancelAction({
      actionId: 'a-cancel', subjectId: 's1', jobId: target.id, nowIso,
    })).toThrow(/mark failed/i);
    expect(queue.get(target.id)).toMatchObject({ status: 'pending' });
    const jobs = await import('../../db/repos/jobs-repo');
    expect(jobs.getJobEvents(target.id)).toEqual([]);
    expect(repo.getScoped('a-cancel', 's1')?.status).toBe('executing');
    mark.mockRestore();

    const cancelled = finalizeWorkflowCancelAction({
      actionId: 'a-cancel', subjectId: 's1', jobId: target.id, nowIso,
    });
    expect(cancelled).toMatchObject({ id: target.id, status: 'failed' });
    expect(JSON.parse(cancelled.resultJson!)).toMatchObject({ cancelled: true });
    expect(jobs.getJobEvents(target.id).map(event => event.type)).toEqual(['job:cancelled']);
    expect(repo.getScoped('a-cancel', 's1')).toMatchObject({
      status: 'applied', jobId: target.id,
    });
  });
});

function seedSubjectAndConversation(
  db: import('better-sqlite3').Database,
  nowIso: string,
): void {
  db.prepare(`
    INSERT INTO subjects (id, slug, name, description, augmentation_level, created_at, updated_at)
    VALUES ('s1', 'subject-1', 'Subject 1', '', 'standard', ?, ?)
  `).run(nowIso, nowIso);
  db.prepare(`
    INSERT INTO conversations (id, subject_id, title, created_at, updated_at)
    VALUES ('c1', 's1', 'Conversation', ?, ?)
  `).run(nowIso, nowIso);
}

function jobCount(db: import('better-sqlite3').Database): number {
  return (db.prepare(`SELECT COUNT(*) AS count FROM jobs`).get() as { count: number }).count;
}
