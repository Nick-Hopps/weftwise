import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Job, Subject } from '@/lib/contracts';
import type { AgentContext } from '../../agents/types';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ingest-turns-'));
  vi.stubEnv('DATABASE_PATH', join(root, 'wiki.db'));
  vi.stubEnv('VAULT_PATH', join(root, 'vault'));
  vi.resetModules();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

async function setup() {
  const { getRawDb } = await import('../../db/client');
  const jobs = await import('../../db/repos/jobs-repo');
  const checkpoints = await import('../../db/repos/checkpoints-repo');
  const subjects = await import('../../db/repos/subjects-repo');
  const subject = subjects.getFallbackSubject()!;
  const { beginIngestPages } = await import('../ingest-page-turns');
  function begin(job: Job, slugs: string[], s: Subject = subject) {
    const ctx = {
      job, subject: s, cancelled: () => jobs.isCancelRequested(job.id, job.attemptCount),
      overlay: { readPage: async () => null },
    } as unknown as AgentContext;
    return beginIngestPages(ctx, slugs, new Map(), []);
  }
  function claim(s: Subject = subject) {
    const job = jobs.enqueueJob('ingest', { subjectId: s.id }, s.id);
    const owner = jobs.claimNextJob()!;
    expect(owner.id).toBe(job.id);
    return owner;
  }
  return { jobs, subject, subjects, checkpoints, db: getRawDb(), begin, claim };
}

it('排队后再读缓存页也必须等在写的任务交还锁，独立新页不受影响', async () => {
  const { claim, subject, db } = await setup();
  const { beginIngestPages } = await import('../ingest-page-turns');
  const { acquireVaultLock } = await import('../../wiki/vault-mutex');
  const readPage = vi.fn(async () => null);
  const ctx = { job: claim(), subject, cancelled: () => false, overlay: { readPage } } as unknown as AgentContext;
  const turns = beginIngestPages(ctx, ['cached', 'fresh'], new Map([['cached', null]]), []);
  const release = await acquireVaultLock();
  db.prepare(`INSERT INTO operations(id,job_id,subject_id,pre_head,changeset_json,status)
    VALUES('writing','other',?,'before',?,'pending')`)
    .run(subject.id, JSON.stringify([{ path: `wiki/${subject.slug}/cached.md` }]));
  const cached = turns.start(0);
  try {
    await expect(turns.start(1)).resolves.toBeNull();
    expect(readPage.mock.calls).toEqual([[subject.slug, 'fresh']]);
  } finally {
    db.prepare("UPDATE operations SET status='rolled-back' WHERE id='writing'").run();
    release();
  }
  await expect(cached).resolves.toBeNull();
  expect(readPage.mock.calls).toEqual([[subject.slug, 'fresh'], [subject.slug, 'cached']]);
});

it('读取期间开始又回滚的发布不会留下临时基准', async () => {
  const { claim, subject, db } = await setup();
  const { beginIngestPages } = await import('../ingest-page-turns');
  const readPage = vi.fn().mockImplementationOnce(async () => {
    db.prepare(`INSERT INTO operations(id,job_id,subject_id,pre_head,changeset_json,status)
      VALUES('interleaved','other',?,'before','[]','rolled-back')`).run(subject.id);
    return { markdown: '临时稿' };
  }).mockResolvedValue(null);
  const ctx = { job: claim(), subject, cancelled: () => false, overlay: { readPage } } as unknown as AgentContext;
  const bases = new Map<string, string | null>();
  const turns = beginIngestPages(ctx, ['one'], bases, []);
  await expect(turns.start(0)).resolves.toBeNull();
  expect(readPage).toHaveBeenCalledTimes(2);
  expect(bases.get('one')).toBeNull();
});

it.each(['ENAMETOOLONG', 'EACCES'])('读取计划目标时仅路径超长需重新规划（%s）', async code => {
  const { claim, subject } = await setup();
  const { beginIngestPages } = await import('../ingest-page-turns');
  const error = Object.assign(new Error(code), { code });
  const ctx = {
    job: claim(), subject, cancelled: () => false,
    overlay: { readPage: async () => { throw error; } },
  } as unknown as AgentContext;
  const start = beginIngestPages(ctx, ['nested/page'], new Map(), []).start(0);
  if (code === 'ENAMETOOLONG') await expect(start).rejects.toMatchObject({ code: 'ingest-invalid-plan' });
  else await expect(start).rejects.toBe(error);
});

it('交叉计划仅等待同主题内先登记的页，多个空位共用轮询，前序失败或取消后及时放行', async () => {
  const { begin, claim, jobs, subjects } = await setup();
  const other = subjects.create({ slug: 'other', name: 'Other' });
  const a = claim();
  const b = claim();
  const c = claim();
  const first = begin(b, ['shared', 'b']);
  const second = begin(a, ['a', 'shared']);
  const third = begin(c, ['b', 'a', 'shared', 'c']);
  expect(first.blocked.size).toBe(0);
  expect([...second.blocked]).toEqual([1]);
  expect(third.blocked).toEqual(new Set([0, 1, 2]));
  expect(begin(claim(other), ['shared'], other).blocked.size).toBe(0);
  expect(jobs.failJob(b.id, new Error('failed'), b.attemptCount)).toBe(true);
  const wait = second.wait();
  expect(second.wait()).toBe(wait);
  const check = third.wait();
  await vi.advanceTimersByTimeAsync(250);
  await Promise.all([wait, check]);
  expect(second.blocked.size).toBe(0);
  expect(third.blocked).toEqual(new Set([1, 2]));
  expect(jobs.requestCancel(a.id)).toBe('cancelled');
  const done = third.wait();
  await vi.advanceTimersByTimeAsync(250);
  await done;
  expect(third.blocked.size).toBe(0);
});

it.each(['新计划登记', '同页等待'] as const)('%s发现前序租约到期，放行前阻断旧轮次续租和写入', async mode => {
  const { begin, claim, jobs, db } = await setup();
  const first = claim();
  const second = claim();
  begin(first, ['shared']);
  const prior = mode === '同页等待' ? begin(second, ['shared']) : null;
  db.prepare('UPDATE jobs SET lease_expires_at = ? WHERE id = ?').run(new Date().toISOString(), first.id);
  if (prior) {
    expect([...prior.blocked]).toEqual([0]);
    const pending = prior.wait();
    await vi.advanceTimersByTimeAsync(250);
    await pending;
  }
  const next = prior ?? begin(second, ['shared']);
  expect([...next.blocked]).toEqual([]);
  expect(jobs.updateHeartbeat(first.id, first.attemptCount)).toBe(false);
  const write = vi.fn();
  expect(jobs.writeForAttempt(first.id, first.attemptCount, write)).toBe(false);
  expect(write).not.toHaveBeenCalled();
  await expect(next.start(0)).resolves.toBeNull();
  expect(jobs.claimNextJob('ingest')).toMatchObject({ id: first.id, attemptCount: 2 });
});

it('释放过期同页不重排无关任务，等待已登记的 Saga，发布后直接放行', async () => {
  const { begin, claim, jobs, db, subject } = await setup();
  const pending = claim();
  const unrelated = claim();
  const second = claim();
  begin(pending, ['shared']);
  begin(unrelated, ['another']);
  db.prepare(`INSERT INTO operations(id, job_id, subject_id, pre_head, changeset_json, status)
    VALUES ('operation', ?, ?, 'head', '[]', 'pending')`).run(pending.id, subject.id);
  db.prepare("UPDATE jobs SET lease_expires_at = '2000' WHERE id IN (?, ?)").run(pending.id, unrelated.id);
  const next = begin(second, ['shared']);
  expect([...next.blocked]).toEqual([0]);
  db.prepare("UPDATE operations SET status = 'applied' WHERE id = 'operation'").run();
  next.refresh();
  expect([...next.blocked]).toEqual([0]);
  await vi.advanceTimersByTimeAsync(250);
  next.refresh();
  expect([...next.blocked]).toEqual([]);
  expect(jobs.getJob(pending.id)?.status).toBe('running');
  expect(jobs.getJob(unrelated.id)?.status).toBe('running');
});

it.each(['pending', 'applied', 'reverted'])('采集发布记录为 %s 时普通领取和启动回收都不抢轮次', async status => {
  const { begin, claim, jobs, db, subject } = await setup();
  const first = claim();
  begin(first, ['shared']);
  db.prepare(`INSERT INTO operations(id, job_id, subject_id, pre_head, changeset_json, status)
    VALUES ('operation', ?, ?, 'head', '[]', ?)`).run(first.id, subject.id, status);
  db.prepare("UPDATE jobs SET lease_expires_at = '2000' WHERE id = ?").run(first.id);
  expect.soft(jobs.reclaimExpiredJobs()).toBe(0);
  expect.soft(jobs.claimNextJob('ingest')).toBeNull();
  expect.soft(jobs.claimNextJob()).toBeNull();
  expect(jobs.getJob(first.id)).toMatchObject({ status: 'running', attemptCount: 1 });
  // 不拦截其他可运行的采集。
  expect(claim().id).not.toBe(first.id);
  expect(jobs.requestCancel(first.id)).not.toBe('cancelled');
});

it('旧版把发布中任务提前改为排队，仍等恢复操作结束才放行同页', async () => {
  const { begin, claim, db, subject } = await setup();
  const first = claim();
  const follower = claim();
  begin(first, ['shared']);
  db.prepare(`INSERT INTO operations(id, job_id, subject_id, pre_head, changeset_json, status)
    VALUES ('interrupted', ?, ?, 'head', '[]', 'pending')`).run(first.id, subject.id);
  db.prepare("UPDATE jobs SET status = 'pending', lease_expires_at = NULL WHERE id = ?").run(first.id);
  const turns = begin(follower, ['shared', 'different']);
  expect([...turns.blocked]).toEqual([0]);
  db.prepare("UPDATE operations SET status = 'rolled-back' WHERE id = 'interrupted'").run();
  await vi.advanceTimersByTimeAsync(250);
  turns.refresh();
  expect([...turns.blocked]).toEqual([]);
});

it('过期任务被接管，旧轮次不能再写，新轮次排到已登记的任务之后', async () => {
  const { begin, claim, jobs, db, checkpoints, subject } = await setup();
  const first = claim();
  const old = begin(first, ['a']);
  const second = claim();
  const earlier = begin(second, ['a']);
  expect([...earlier.blocked]).toEqual([0]);
  db.prepare('UPDATE jobs SET lease_expires_at = ? WHERE id = ?').run(new Date().toISOString(), first.id);
  expect(checkpoints.activeIngestPages(subject.id, second.id, ['a'])).toEqual([]);
  const reclaimed = jobs.claimNextJob()!;
  expect(reclaimed).toMatchObject({ id: first.id, attemptCount: 2 });
  expect(checkpoints.activeIngestPages(subject.id, second.id, ['a'])).toEqual([]);
  const later = begin(reclaimed, ['a']);
  await expect(old.start(0)).rejects.toThrow('Agent cancelled');
  expect([...later.blocked]).toEqual([0]);
  const wait = earlier.wait();
  await vi.advanceTimersByTimeAsync(250);
  await wait;
  expect(earlier.blocked.size).toBe(0);
  expect(jobs.requestCancel(first.id)).toBe('cancelled');
  const cancelled = expect(later.wait()).rejects.toThrow('Agent cancelled');
  await vi.advanceTimersByTimeAsync(250);
  await cancelled;
  expect(vi.getTimerCount()).toBe(0);
});
