import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('@/server/services/pending-action-maintenance', () => ({
  maintainPendingActions: vi.fn(() => ({ expired: 0, recovered: 0, pruned: 0 })),
}));
vi.mock('@/server/db/repos/operations-repo', () => ({
  pruneOldOperations: vi.fn(() => 0),
}));
vi.mock('@/server/services/research-provenance-reconciler', () => ({
  reconcileResearchProvenance: vi.fn(() => 0),
  reconcileResearchProvenanceForJob: vi.fn(),
}));
vi.mock('@/server/db/repos/usage-repo', () => ({
  pruneOldUsage: vi.fn(() => 0),
  USAGE_RETENTION_MS: 90 * 24 * 60 * 60_000,
}));
vi.mock('@/server/db/repos/settings-repo', () => ({
  getIngestConcurrency: vi.fn(() => 1),
}));

let dir: string;
let previousDb: string | undefined;
let stopWorker: (() => void) | null = null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'worker-terminal-'));
  previousDb = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-07-14T00:00:00.000Z'));
  vi.resetModules();
});

afterEach(() => {
  stopWorker?.();
  stopWorker = null;
  vi.useRealTimers();
  process.env.DATABASE_PATH = previousDb;
  rmSync(dir, { recursive: true, force: true });
});

describe('Worker / Saga 失败终态一致性（真实 SQLite）', () => {
  it('一轮领满采集并在释放后补位，动态降限与停止时不再补位', async () => {
    const queue = await import('../queue');
    const worker = await import('../worker');
    const limit = vi.mocked((await import('../../db/repos/settings-repo')).getIngestConcurrency);
    limit.mockReturnValue(3);
    const jobs = Array.from({ length: 6 }, () => queue.enqueue('ingest'));
    const running: Array<() => void> = [];
    worker.registerHandler('ingest', async () => {
      await new Promise<void>(resolve => { running.push(resolve); });
      return {};
    });
    try {
      stopWorker = worker.startWorker(2000);
      await vi.advanceTimersByTimeAsync(2000);
      expect(running).toHaveLength(3);
      expect(worker.runningJobCount()).toBe(3);
      running[0]();
      await vi.advanceTimersByTimeAsync(10);
      expect(running).toHaveLength(4);
      expect(worker.runningJobCount()).toBe(3);
      limit.mockReturnValue(1);
      running[1]();
      running[2]();
      await vi.advanceTimersByTimeAsync(2000);
      expect(running).toHaveLength(4);
      expect(worker.runningJobCount()).toBe(1);
      running[3]();
      await vi.advanceTimersByTimeAsync(10);
      expect(running).toHaveLength(5);
      stopWorker();
      running[4]();
      await vi.advanceTimersByTimeAsync(2100);
      expect(worker.runningJobCount()).toBe(0);
      expect(jobs.map(j => queue.get(j.id)?.status).sort()).toEqual([
        'completed', 'completed', 'completed', 'completed', 'completed', 'pending',
      ]);
    } finally {
      stopWorker?.();
      limit.mockReturnValue(1);
      running.forEach(release => release());
      await vi.advanceTimersByTimeAsync(1);
    }
  });

  it('多个采集正在排队时，先领到的非采集任务仍独占整个 Worker', async () => {
    const queue = await import('../queue');
    const worker = await import('../worker');
    const limit = vi.mocked((await import('../../db/repos/settings-repo')).getIngestConcurrency);
    limit.mockReturnValue(3);
    const first = queue.enqueue('lint');
    await vi.advanceTimersByTimeAsync(1);
    const queued = [queue.enqueue('ingest'), queue.enqueue('ingest')];
    let release!: () => void;
    worker.registerHandler('lint', async () => {
      await new Promise<void>(resolve => { release = resolve; });
      return {};
    });
    worker.registerHandler('ingest', async () => ({}));
    try {
      stopWorker = worker.startWorker(100);
      await vi.advanceTimersByTimeAsync(250);
      expect(queue.get(first.id)?.status).toBe('running');
      expect(queued.map(j => queue.get(j.id)?.status)).toEqual(['pending', 'pending']);
      release();
      await vi.advanceTimersByTimeAsync(50);
      expect(queued.map(j => queue.get(j.id)?.status)).toEqual(['completed', 'completed']);
    } finally {
      stopWorker?.();
      release?.();
      limit.mockReturnValue(1);
    }
  });

  it('业务事件完成后先落 failed 状态，再追加唯一 job:failed 终态事件', async () => {
    const queue = await import('../queue');
    const worker = await import('../worker');
    const jobsRepo = await import('../../db/repos/jobs-repo');
    const { getRawDb } = await import('../../db/client');
    const job = queue.enqueue('lint', {}, null);

    // 若 Worker 在 jobs.status 仍为 running 时插入 job:failed，本 trigger 会让测试直接失败。
    getRawDb().exec(`
      CREATE TRIGGER assert_failed_status_before_event
      BEFORE INSERT ON job_events
      WHEN NEW.type = 'job:failed'
        AND COALESCE((SELECT status FROM jobs WHERE id = NEW.job_id), '') <> 'failed'
      BEGIN
        SELECT RAISE(ABORT, 'job:failed emitted before failed status');
      END;
    `);

    worker.registerHandler('lint', async (_claimed, emit) => {
      emit('saga:apply', 'Applying changeset');
      emit('saga:rollback', 'Rollback completed');
      throw new Error('Saga commit failed');
    });
    stopWorker = worker.startWorker(10);

    await vi.advanceTimersByTimeAsync(10);

    expect(queue.get(job.id)).toMatchObject({
      status: 'failed',
      leaseExpiresAt: null,
      heartbeatAt: null,
    });
    const persisted = queue.get(job.id)!;
    expect(persisted.completedAt).not.toBeNull();
    expect(JSON.parse(persisted.resultJson!)).toMatchObject({
      error: { message: 'Saga commit failed' },
    });
    expect(jobsRepo.getJobEvents(job.id).map((event) => event.type)).toEqual([
      'saga:apply',
      'saga:rollback',
      'job:failed',
    ]);
  });
});

it.each(['completed', 'failed', 'cancelled', 'retrying', 'unregistered'] as const)(
  '第二连接在写入 %s 事件前仍看到执行中，状态和事件一起可见',
  async (kind) => {
    const Database = (await import('better-sqlite3')).default;
    const queue = await import('../queue');
    const worker = await import('../worker');
    const jobs = await import('../../db/repos/jobs-repo');
    const db = (await import('../../db/client')).getRawDb();
    const job = queue.enqueue('lint', {}, null);
    const observer = new Database(join(dir, 'wiki.db'), { readonly: true });
    const before: string[] = [];
    try {
      db.function('inspect_before_emit', () => {
        before.push(observer.prepare('SELECT status FROM jobs WHERE id = ?').pluck().get(job.id) as string);
        return 1;
      });
      db.exec(
        "CREATE TRIGGER observe_state BEFORE INSERT ON job_events WHEN NEW.type LIKE 'job:%' BEGIN SELECT inspect_before_emit(); END;",
      );
      if (kind !== 'unregistered')
        worker.registerHandler('lint', async () => {
          if (kind === 'completed') return { ok: true };
          if (kind === 'cancelled') throw Object.assign(new Error('Cancelled'), { name: 'AgentCancelled' });
          if (kind === 'retrying') throw new Error('fetch failed');
          throw new Error('Application error');
        });
      stopWorker = worker.startWorker(10);
      await vi.advanceTimersByTimeAsync(10);
      if (kind === 'retrying') await vi.advanceTimersByTimeAsync(5000);
      expect(before).toEqual(['running']);
      expect(jobs.getJobEvents(job.id).map((event) => event.type)).toEqual([
        'job:' + (kind === 'unregistered' ? 'failed' : kind),
      ]);
      if (kind !== 'retrying')
        expect(queue.get(job.id)?.status).toBe(kind === 'completed' ? 'completed' : 'failed');
    } finally {
      observer.close();
    }
  },
);

it('日志单条写入失败不反转已完成的业务，不重复运行 handler', async () => {
  const queue = await import('../queue');
  const worker = await import('../worker');
  const db = (await import('../../db/client')).getRawDb();
  const job = queue.enqueue('lint', {}, null);
  db.exec(
    "CREATE TRIGGER blocked_log BEFORE INSERT ON job_events WHEN NEW.type='job:completed' BEGIN SELECT RAISE(ABORT, 'log write failed'); END;",
  );
  const handler = vi.fn(async () => ({ saved: true }));
  const warning = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    worker.registerHandler('lint', handler);
    stopWorker = worker.startWorker(10);
    await vi.advanceTimersByTimeAsync(50);
    expect(handler).toHaveBeenCalledOnce();
    expect(queue.get(job.id)).toMatchObject({ status: 'completed', resultJson: '{"saved":true}' });
    expect(warning).toHaveBeenCalledWith(
      '[jobs] event write failed',
      job.id,
      'job:completed',
      expect.any(String),
    );
    expect(JSON.stringify(warning.mock.calls)).not.toContain('saved');
    expect(
      (await import('../../services/research-provenance-reconciler')).reconcileResearchProvenanceForJob,
    ).toHaveBeenCalledWith(job.id);
  } finally {
    warning.mockRestore();
  }
});

it.each(['timeout', 'log failed'])(
  '日志触发完整回滚 %s 时仅补存完成结果，不重跑业务或错误地归类失败',
  async (message) => {
    const queue = await import('../queue');
    const worker = await import('../worker');
    const db = (await import('../../db/client')).getRawDb();
    const job = queue.enqueue('lint', {}, null);
    db.exec(
      "CREATE TRIGGER cancel_tx BEFORE INSERT ON job_events WHEN NEW.type='job:completed' BEGIN SELECT RAISE(ROLLBACK, '" +
        message +
        "'); END;",
    );
    const handler = vi.fn(async () => ({ saved: true }));
    const warning = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      worker.registerHandler('lint', handler);
      stopWorker = worker.startWorker(10);
      await vi.advanceTimersByTimeAsync(5050);
      expect(handler).toHaveBeenCalledOnce();
      expect(queue.get(job.id)).toMatchObject({
        status: 'completed',
        attemptCount: 1,
        resultJson: '{"saved":true}',
      });
      expect(warning).toHaveBeenCalledWith(
        '[jobs] event write failed',
        job.id,
        'job:completed',
        expect.any(String),
      );
      expect((await import('../../db/repos/jobs-repo')).getJobEvents(job.id)).toEqual([]);
    } finally {
      warning.mockRestore();
    }
  },
);

it('外层审批整体回滚时不能绕过审批另行取消', async () => {
  const queue = await import('../queue');
  const db = (await import('../../db/client')).getRawDb();
  const job = queue.enqueue('lint', {}, null);
  const { cancelJobWithEvent } = await import('../transition');
  db.exec(
    "CREATE TRIGGER cancel_tx BEFORE INSERT ON job_events WHEN NEW.type='job:cancelled' BEGIN SELECT RAISE(ROLLBACK, 'undo approval'); END;",
  );
  expect(() => db.transaction(() => cancelJobWithEvent(job.id))()).toThrow();
  expect(queue.get(job.id)).toMatchObject({ status: 'pending', resultJson: null });
});

it.each(['ingest', 'research-import', 'subject-description'] as const)('%s 租约被重新领取后，旧执行者不能发布迟到事件或取消新执行者', async (type) => {
  const queue = await import('../queue');
  const worker = await import('../worker');
  const jobs = await import('../../db/repos/jobs-repo');
  const { getRawDb } = await import('../../db/client');
  const task = queue.enqueue(type, {}, null);
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  worker.registerHandler(type, async (_, emit) => {
    emit('ingest:start', 'initial');
    await gate;
    emit('ingest:verify', 'late result', { slug: 'a', outcome: 'self' });
    throw Object.assign(new Error('stale'), { name: 'AgentCancelled' });
  });
  stopWorker = worker.startWorker(10);
  await vi.advanceTimersByTimeAsync(10);
  expect(queue.get(task.id)?.attemptCount).toBe(1);
  getRawDb().prepare("UPDATE jobs SET lease_expires_at='2000' WHERE id=?").run(task.id);
  expect(queue.claim(type)?.attemptCount).toBe(2);
  jobs.appendJobEvent(task.id, 'ingest:start', 'second');
  release();
  await vi.advanceTimersByTimeAsync(10);
  expect.soft(jobs.getJobEvents(task.id).map((e) => e.message)).toEqual(['initial', 'second']);
  expect(queue.get(task.id)).toMatchObject({ status: 'running', attemptCount: 2 });
});
