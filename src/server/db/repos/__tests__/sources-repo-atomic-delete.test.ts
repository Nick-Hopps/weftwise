/**
 * `deleteUnusedSourceAtomic` 的真实 SQLite 用例。
 *
 * 这条语句是「采集失败回滚」与用户数据之间唯一的屏障：被页面引用、或另有在途 ingest job
 * 在用的 source 永远不能被删掉，而且判定必须与删除同属一条语句（先查后删有竞态窗口）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;
let prevDb: string | undefined;

const NOW = '2026-01-01T00:00:00Z';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sources-repo-atomic-'));
  prevDb = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  vi.resetModules();
});

afterEach(() => {
  process.env.DATABASE_PATH = prevDb;
  rmSync(dir, { recursive: true, force: true });
});

/** 一个 subject、一条被引用的 source、一条零关联的孤儿 source，外加给定的 ingest job。 */
async function setup(jobs: Array<{ id: string; status: string; sourceId: string }> = []) {
  const { getRawDb } = await import('../../client');
  const db = getRawDb();

  db.prepare(
    `INSERT INTO subjects (id, slug, name, description, created_at, updated_at) VALUES (?,?,?,?,?,?)`,
  ).run('s1', 'sub-a', 'Sub A', '', NOW, NOW);
  db.prepare(
    `INSERT INTO subjects (id, slug, name, description, created_at, updated_at) VALUES (?,?,?,?,?,?)`,
  ).run('s2', 'sub-b', 'Sub B', '', NOW, NOW);

  const insSrc = db.prepare(
    `INSERT INTO sources (id, subject_id, filename, content_hash, parsed_at, metadata_json)
     VALUES (?,?,?,?,?,?)`,
  );
  insSrc.run('linked', 's1', 'a.md', 'h1', NOW, '{}');
  insSrc.run('orphan', 's1', 'web-x.html', 'h9', null, '{"kind":"url"}');
  db.prepare(
    `INSERT INTO page_sources (subject_id, page_slug, source_id) VALUES (?,?,?)`,
  ).run('s1', 'page-a', 'linked');

  const insJob = db.prepare(
    `INSERT INTO jobs (id, type, status, subject_id, params_json, result_json, created_at,
      started_at, completed_at, lease_expires_at, heartbeat_at, attempt_count)
     VALUES (?, 'ingest', ?, 's1', ?, NULL, ?, NULL, NULL, NULL, NULL, 1)`,
  );
  for (const job of jobs) {
    insJob.run(job.id, job.status, JSON.stringify({ sourceId: job.sourceId }), NOW);
  }
  return import('../sources-repo');
}

describe('sources-repo.deleteUnusedSourceAtomic', () => {
  it('零关联且只有本 job 在跑 → 删除', async () => {
    const repo = await setup([{ id: 'job-self', status: 'running', sourceId: 'orphan' }]);
    expect(repo.deleteUnusedSourceAtomic({
      sourceId: 'orphan', subjectId: 's1', exceptJobId: 'job-self',
    })).toBe(true);
    expect(repo.getSource('orphan')).toBeNull();
  });

  it('已被页面引用 → 不删', async () => {
    const repo = await setup([{ id: 'job-self', status: 'running', sourceId: 'linked' }]);
    expect(repo.deleteUnusedSourceAtomic({
      sourceId: 'linked', subjectId: 's1', exceptJobId: 'job-self',
    })).toBe(false);
    expect(repo.getSource('linked')).not.toBeNull();
  });

  it('同一 source 另有在途 ingest job → 不删（对方可能正要写 page_sources）', async () => {
    const repo = await setup([
      { id: 'job-self', status: 'running', sourceId: 'orphan' },
      { id: 'job-other', status: 'pending', sourceId: 'orphan' },
    ]);
    expect(repo.deleteUnusedSourceAtomic({
      sourceId: 'orphan', subjectId: 's1', exceptJobId: 'job-self',
    })).toBe(false);
    expect(repo.getSource('orphan')).not.toBeNull();
  });

  it('别的 job 已终态 → 照删', async () => {
    const repo = await setup([
      { id: 'job-self', status: 'running', sourceId: 'orphan' },
      { id: 'job-old', status: 'failed', sourceId: 'orphan' },
    ]);
    expect(repo.deleteUnusedSourceAtomic({
      sourceId: 'orphan', subjectId: 's1', exceptJobId: 'job-self',
    })).toBe(true);
  });

  it('旧轮次和同源的其他请求不能回滚已取消采集的来源', async () => {
    const repo = await setup([{ id: 'job-self', status: 'running', sourceId: 'orphan' }]);
    const input = { sourceId: 'orphan', subjectId: 's1', exceptJobId: 'job-self' };
    expect(repo.deleteUnusedSourceAtomic({ ...input, attempt: 2 })).toBe(false);
    const jobs = await import('../jobs-repo');
    jobs.requestCancel('job-self');
    expect(repo.deleteUnusedSourceAtomic({ ...input, attempt: 1 })).toBe(false);
    expect(repo.deleteUnusedSourceAtomic({ ...input, exceptJobId: 'another' })).toBe(false);
    expect(repo.getSource('orphan')).toBeTruthy();
  });

  it('单个网页抓取失败不能回滚已取消多源采集所需的原文', async () => {
    const repo = await setup([{ id: 'job-self', status: 'running', sourceId: 'orphan' }]);
    const jobs = await import('../jobs-repo');
    const multi = jobs.enqueueJob('ingest', {
      subjectId: 's1', sources: [{ sourceId: 'orphan', filename: 'web-x.html' }],
    }, 's1');
    jobs.requestCancel(multi.id);
    expect(repo.deleteUnusedSourceAtomic({
      sourceId: 'orphan', subjectId: 's1', exceptJobId: 'job-self', attempt: 1,
    })).toBe(false);
    expect(repo.getSource('orphan')).toBeTruthy();
  });

  it('跨 subject 不误删', async () => {
    const repo = await setup([{ id: 'job-self', status: 'running', sourceId: 'orphan' }]);
    expect(repo.deleteUnusedSourceAtomic({
      sourceId: 'orphan', subjectId: 's2', exceptJobId: 'job-self',
    })).toBe(false);
    expect(repo.getSource('orphan')).not.toBeNull();
  });
});
