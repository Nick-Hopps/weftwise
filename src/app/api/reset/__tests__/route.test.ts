import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  resolveSubject: vi.fn(),
  rebuild: vi.fn(),
  commit: vi.fn(),
}));

vi.mock('@/server/middleware/auth', () => ({
  requireAuth: () => null,
  requireCsrf: () => null,
}));
vi.mock('@/server/middleware/subject', () => ({
  resolveSubjectFromRequest: (...args: unknown[]) => mocks.resolveSubject(...args),
}));
vi.mock('@/server/wiki/indexer', () => ({
  rebuildPageIndex: (...args: unknown[]) => mocks.rebuild(...args),
}));
vi.mock('@/server/git/git-service', () => ({
  commitVaultChanges: (...args: unknown[]) => mocks.commit(...args),
  ensureVaultRuntimeExcludes: vi.fn(),
}));

let dir: string;
let previousDatabasePath: string | undefined;
let previousVaultPath: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'reset-route-'));
  previousDatabasePath = process.env.DATABASE_PATH;
  previousVaultPath = process.env.VAULT_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  process.env.VAULT_PATH = join(dir, 'vault');
  vi.resetModules();
  vi.clearAllMocks();
  mocks.rebuild.mockReset();
  mocks.commit.mockReset().mockResolvedValue('sha');
});

afterEach(() => {
  process.env.DATABASE_PATH = previousDatabasePath;
  process.env.VAULT_PATH = previousVaultPath;
  rmSync(dir, { recursive: true, force: true });
});

function request(body: unknown) {
  return new NextRequest('http://localhost/api/reset', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/reset', () => {
  it('有 subject active job 时返回 409，且不提升 epoch', async () => {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const { getRawDb } = await import('@/server/db/client');
    const subject = subjectsRepo.getBySlug('general')!;
    mocks.resolveSubject.mockReturnValue({ subject, error: null });
    getRawDb().prepare(`
      INSERT INTO jobs (id, type, status, subject_id, params_json, created_at)
      VALUES ('active-ingest', 'ingest', 'pending', ?, '{}', ?)
    `).run(subject.id, new Date().toISOString());
    const { POST } = await import('../route');

    const response = await POST(request({ subjectId: subject.id }));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: 'active-jobs' });
    expect(getRawDb().prepare(`SELECT mutation_epoch FROM subjects WHERE id = ?`).get(subject.id))
      .toEqual({ mutation_epoch: 0 });
  });

  it('全局 active job 同样阻止单 Subject reset', async () => {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const { getRawDb } = await import('@/server/db/client');
    const subject = subjectsRepo.getBySlug('general')!;
    mocks.resolveSubject.mockReturnValue({ subject, error: null });
    getRawDb().prepare(`
      INSERT INTO jobs (id, type, status, subject_id, params_json, created_at)
      VALUES ('global-lint', 'lint', 'running', NULL, '{}', ?)
    `).run(new Date().toISOString());
    const { POST } = await import('../route');

    const response = await POST(request({ subjectId: subject.id }));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: 'active-jobs' });
  });

  it('领取维护权后出现 active job 时返回 409 并恢复目录', async () => {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const { getRawDb } = await import('@/server/db/client');
    const subject = subjectsRepo.getBySlug('general')!;
    mocks.resolveSubject.mockReturnValue({ subject, error: null });
    const sqlite = getRawDb();
    const wikiDir = join(dir, 'vault', 'wiki', 'general');
    mkdirSync(wikiDir, { recursive: true });
    writeFileSync(join(wikiDir, 'old.md'), '# Old');
    const realWriteFileSync = fs.writeFileSync.bind(fs);
    let injected = false;
    const writeSpy = vi.spyOn(fs, 'writeFileSync').mockImplementation((target, data, options) => {
      const result = realWriteFileSync(target, data, options);
      if (!injected && String(target).endsWith(join('wiki', 'general', 'index.md'))) {
        injected = true;
        sqlite.prepare(`
          INSERT INTO jobs (id, type, status, subject_id, params_json, created_at)
          VALUES ('late-ingest', 'ingest', 'pending', ?, '{}', ?)
        `).run(subject.id, new Date().toISOString());
      }
      return result;
    });
    const { POST } = await import('../route');

    const response = await POST(request({ subjectId: subject.id }));

    writeSpy.mockRestore();
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: 'active-jobs' });
    expect(readFileSync(join(wikiDir, 'old.md'), 'utf-8')).toBe('# Old');
    expect(sqlite.prepare(`
      SELECT maintenance_state, mutation_epoch FROM subjects WHERE id = ?
    `).get(subject.id)).toEqual({ maintenance_state: 'active', mutation_epoch: 1 });
  });

  it('无 active job 时清除 source/job/Research provenance 并恢复 active', async () => {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const { getRawDb } = await import('@/server/db/client');
    const subject = subjectsRepo.getBySlug('general')!;
    mocks.resolveSubject.mockReturnValue({ subject, error: null });
    const sqlite = getRawDb();
    const now = new Date().toISOString();
    sqlite.prepare(`INSERT INTO sources (id, subject_id, filename, content_hash, metadata_json) VALUES ('s1', ?, 'a.md', 'h1', '{}')`).run(subject.id);
    sqlite.prepare(`INSERT INTO jobs (id, type, status, subject_id, params_json, created_at) VALUES ('j1', 'ingest', 'completed', ?, '{}', ?)`).run(subject.id, now);
    sqlite.prepare(`
      INSERT INTO research_runs (
        id, subject_id, research_job_id, origin, candidate_set_hash, status, created_at, updated_at
      ) VALUES ('r1', ?, 'research-j1', 'topic', 'hash', 'awaiting-approval', ?, ?)
    `).run(subject.id, now, now);
    sqlite.prepare(`INSERT INTO research_candidates (id, run_id, normalized_url, snapshot_json, rank) VALUES ('c1', 'r1', 'https://example.com', '{}', 0)`).run();
    mocks.rebuild.mockImplementation(() => {
      expect(existsSync(join(dir, '.vault.lock'))).toBe(true);
    });
    const { POST } = await import('../route');

    const response = await POST(request({ subjectId: subject.id }));

    expect(response.status).toBe(200);
    expect(sqlite.prepare(`SELECT maintenance_state, mutation_epoch FROM subjects WHERE id = ?`).get(subject.id))
      .toEqual({ maintenance_state: 'active', mutation_epoch: 1 });
    expect((sqlite.prepare(`SELECT COUNT(*) AS count FROM sources`).get() as { count: number }).count).toBe(0);
    expect((sqlite.prepare(`SELECT COUNT(*) AS count FROM jobs WHERE subject_id = ?`).get(subject.id) as { count: number }).count).toBe(0);
    expect((sqlite.prepare(`SELECT COUNT(*) AS count FROM research_runs`).get() as { count: number }).count).toBe(0);
    expect(existsSync(join(dir, 'vault', 'wiki', 'general', 'index.md'))).toBe(true);
    expect(existsSync(join(dir, 'vault', 'wiki', 'general', 'log.md'))).toBe(true);
    expect(existsSync(join(dir, '.vault.lock'))).toBe(false);
  });

  it('指定的主题 slug 已失效时返回 404，不能重置兜底主题及其自动简介', async () => {
    const { resolveSubjectFromRequest } = await vi.importActual<typeof import('@/server/middleware/subject')>(
      '@/server/middleware/subject',
    );
    mocks.resolveSubject.mockImplementationOnce(resolveSubjectFromRequest);
    const repo = await import('@/server/db/repos/subjects-repo');
    const general = repo.getBySlug('general')!;
    repo.saveGeneratedDescription(general.id, '通用简介');
    const { POST } = await import('../route');

    const result = await POST(request({ subjectSlug: 'missing' }));
    expect(result.status).toBe(404);
    expect(repo.getById(general.id)).toMatchObject({ description: '通用简介', descriptionGenerated: true });
    expect(mocks.rebuild).not.toHaveBeenCalled();
    expect(mocks.commit).not.toHaveBeenCalled();
  });

  it('单主题重置只移除目标自动简介，新增正文后可重新生成', async () => {
    const repo = await import('@/server/db/repos/subjects-repo');
    const { POST } = await import('../route');
    const subject = repo.create({ slug: 'books', name: '文学' });
    const general = repo.getBySlug('general')!;
    const profiles = await import('@/server/db/repos/profiles-repo');
    profiles.saveReaderSettings('local', { teachingStarts: [{ subjectId: subject.id, startingPoint: '读过唐诗' }] });
    repo.saveGeneratedDescription(subject.id, '旧简介');
    repo.saveGeneratedDescription(general.id, '其他主题简介');
    mocks.resolveSubject.mockReturnValue({ subject, error: null });

    expect((await POST(request({ subjectId: subject.id }))).status).toBe(200);
    expect(repo.getById(subject.id)?.description).toBe('');
    expect(repo.getById(subject.id)?.descriptionGenerated).toBeUndefined();
    expect(repo.getById(general.id)).toMatchObject({ description: '其他主题简介', descriptionGenerated: true });

    const { tryEnqueueSubjectDescription } = await import('@/server/services/subject-description-enqueue');
    const { claim } = await import('@/server/jobs/queue');
    tryEnqueueSubjectDescription(subject.id);
    expect(claim('subject-description')).toBeNull();
    const { upsertPage } = await import('@/server/db/repos/pages-repo');
    upsertPage({
      subjectId: subject.id, slug: 'poetry', title: '唐诗', summary: '诗歌赏析', tags: [],
      path: 'wiki/books/poetry.md', contentHash: 'new', createdAt: '', updatedAt: '',
    });
    const metadata = await import('@/server/services/subject-metadata');
    const generate = vi.spyOn(metadata, 'generateSubjectDescription').mockResolvedValue('唐诗赏析');
    const { runSubjectDescriptionJob } = await import('@/server/services/subject-description-job');
    tryEnqueueSubjectDescription(subject.id);
    await runSubjectDescriptionJob(claim('subject-description')!);
    expect(generate.mock.calls[0][2]).toEqual([{ title: '唐诗', summary: '诗歌赏析' }]);
    expect(repo.getById(subject.id)).toMatchObject({ description: '唐诗赏析', descriptionGenerated: true });
    expect(profiles.getTeachingStart('local', subject.id)).toBe('读过唐诗');
    generate.mockRestore();
  });

  it('全局重置清空保留的 general 的自动简介与来源', async () => {
    const repo = await import('@/server/db/repos/subjects-repo');
    const { POST } = await import('../route');
    const general = repo.getBySlug('general')!;
    repo.saveGeneratedDescription(general.id, '旧简介');
    expect((await POST(request({ allSubjects: true }))).status).toBe(200);
    expect(repo.getById(general.id)?.description).toBe('');
    expect(repo.getById(general.id)?.descriptionGenerated).toBeUndefined();
  });

  it.each([false, true])('保留手动改写的简介（全局重置 %s）', async (allSubjects) => {
    const repo = await import('@/server/db/repos/subjects-repo');
    const { POST } = await import('../route');
    const { id } = repo.getBySlug('general')!;
    repo.saveGeneratedDescription(id, '旧简介');
    mocks.resolveSubject.mockReturnValue({ subject: repo.getById(id), error: null });
    repo.rename(id, { description: '手写背景' });
    expect((await POST(request(allSubjects ? { allSubjects } : { subjectId: id }))).status).toBe(200);
    expect(repo.getById(id)?.description).toBe('手写背景');
    expect(repo.getById(id)?.descriptionGenerated).toBeUndefined();
  });

  it.each([false, true])('重建失败回滚自动简介和来源（全局重置 %s）', async (allSubjects) => {
    const repo = await import('@/server/db/repos/subjects-repo');
    const { POST } = await import('../route');
    const subject = repo.getBySlug('general')!;
    repo.saveGeneratedDescription(subject.id, '原简介');
    mocks.resolveSubject.mockReturnValue({ subject, error: null });
    mocks.rebuild.mockImplementation(() => {
      expect(repo.getById(subject.id)?.description).toBe('');
      expect(repo.getById(subject.id)?.descriptionGenerated).toBeUndefined();
      throw new Error('rebuild failed');
    });
    await expect(POST(request(allSubjects ? { allSubjects } : { subjectId: subject.id }))).rejects.toThrow('rebuild failed');
    expect(repo.getById(subject.id)).toMatchObject({ description: '原简介', descriptionGenerated: true });
  });

  it('单 subject 与全局 reset 都清掉学习路线清单并纳入 commit', async () => {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const subject = subjectsRepo.getBySlug('general')!;
    const orderDir = join(dir, 'vault', '.llm-wiki', 'reading-path', 'general');
    mkdirSync(orderDir, { recursive: true });
    writeFileSync(join(orderDir, 'order.json'), '{"version":1,"order":["a"]}');
    mocks.resolveSubject.mockReturnValue({ subject, error: null });
    const { POST } = await import('../route');

    expect((await POST(request({ subjectId: subject.id }))).status).toBe(200);
    expect(existsSync(orderDir)).toBe(false);
    expect(mocks.commit.mock.lastCall![1]).toContain('.llm-wiki/reading-path/general');

    mkdirSync(orderDir, { recursive: true });
    writeFileSync(join(orderDir, 'order.json'), '{"version":1,"order":["a"]}');
    expect((await POST(request({ allSubjects: true }))).status).toBe(200);
    expect(existsSync(join(dir, 'vault', '.llm-wiki', 'reading-path'))).toBe(false);
    expect(mocks.commit.mock.lastCall![1]).toContain('.llm-wiki/reading-path');

    // 清单目录已不存在时仍固定进提交路径：不存在的路径由 commitVaultChanges 统一跳过
    expect((await POST(request({ subjectId: subject.id }))).status).toBe(200);
    expect(mocks.commit.mock.lastCall![1]).toContain('.llm-wiki/reading-path/general');
    expect((await POST(request({ allSubjects: true }))).status).toBe(200);
    expect(mocks.commit.mock.lastCall![1]).toContain('.llm-wiki/reading-path');
  });

  it('general 已被用户删除时全局 reset 先补回它，不再空指针', async () => {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const { getRawDb } = await import('@/server/db/client');
    const sqlite = getRawDb();
    const general = subjectsRepo.getBySlug('general')!;
    subjectsRepo.create({ slug: 'physics', name: 'Physics' });
    subjectsRepo.deleteWithContents(general.id);
    expect(subjectsRepo.getBySlug('general')).toBeNull();
    const { POST } = await import('../route');

    const response = await POST(request({ allSubjects: true }));

    expect(response.status).toBe(200);
    expect(subjectsRepo.listSubjects().map((s) => s.slug)).toEqual(['general']);
    expect(existsSync(join(dir, 'vault', 'wiki', 'general', 'index.md'))).toBe(true);
    expect(existsSync(join(dir, 'vault', 'wiki', 'general', 'log.md'))).toBe(true);
    expect((sqlite.prepare(`SELECT COUNT(*) AS count FROM sources`).get() as { count: number }).count).toBe(0);
  });

  it('维护步骤失败时仍恢复 active，但保留已提升的 epoch', async () => {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const { getRawDb } = await import('@/server/db/client');
    const subject = subjectsRepo.getBySlug('general')!;
    mocks.resolveSubject.mockReturnValue({ subject, error: null });
    const sqlite = getRawDb();
    sqlite.prepare(`INSERT INTO sources (id, subject_id, filename, content_hash, metadata_json) VALUES ('keep-source', ?, 'keep.md', 'keep-hash', '{}')`).run(subject.id);
    const wikiDir = join(dir, 'vault', 'wiki', 'general');
    const rawDir = join(dir, 'vault', 'raw', 'general');
    mkdirSync(wikiDir, { recursive: true });
    mkdirSync(rawDir, { recursive: true });
    writeFileSync(join(wikiDir, 'old.md'), '# Old');
    writeFileSync(join(rawDir, 'keep.md'), 'keep');
    mocks.rebuild.mockImplementation(() => {
      throw new Error('rebuild failed');
    });
    const { POST } = await import('../route');

    await expect(POST(request({ subjectId: subject.id }))).rejects.toThrow('rebuild failed');
    expect(getRawDb().prepare(`SELECT maintenance_state, mutation_epoch FROM subjects WHERE id = ?`).get(subject.id))
      .toEqual({ maintenance_state: 'active', mutation_epoch: 1 });
    expect(getRawDb().prepare(`SELECT id FROM sources WHERE id = 'keep-source'`).get())
      .toEqual({ id: 'keep-source' });
    expect(readFileSync(join(wikiDir, 'old.md'), 'utf-8')).toBe('# Old');
    expect(readFileSync(join(rawDir, 'keep.md'), 'utf-8')).toBe('keep');
  });

  it('目录补偿失败时保留 resetting 与旧 epoch，下次启动再恢复', async () => {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const { getRawDb } = await import('@/server/db/client');
    const subject = subjectsRepo.getBySlug('general')!;
    mocks.resolveSubject.mockReturnValue({ subject, error: null });
    const sqlite = getRawDb();
    const wikiDir = join(dir, 'vault', 'wiki', 'general');
    mkdirSync(wikiDir, { recursive: true });
    writeFileSync(join(wikiDir, 'old.md'), '# Old');
    mocks.rebuild.mockImplementation(() => {
      throw new Error('rebuild failed');
    });
    const realRmSync = fs.rmSync.bind(fs);
    const rmSpy = vi.spyOn(fs, 'rmSync').mockImplementation((target, options) => {
      if (String(target) === wikiDir) throw new Error('restore failed');
      return realRmSync(target, options);
    });
    const { POST } = await import('../route');

    await expect(POST(request({ subjectId: subject.id }))).rejects.toThrow('restore failed');

    expect(sqlite.prepare(`
      SELECT maintenance_state, mutation_epoch FROM subjects WHERE id = ?
    `).get(subject.id)).toEqual({ maintenance_state: 'resetting', mutation_epoch: 0 });
    expect(readFileSync(join(wikiDir, 'index.md'), 'utf-8')).toContain('has been reset');

    rmSpy.mockRestore();
    const { recoverInterruptedVaultMaintenance } = await import('@/server/wiki/maintenance-files');
    recoverInterruptedVaultMaintenance(sqlite);

    expect(readFileSync(join(wikiDir, 'old.md'), 'utf-8')).toBe('# Old');
    expect(sqlite.prepare(`
      SELECT maintenance_state, mutation_epoch FROM subjects WHERE id = ?
    `).get(subject.id)).toEqual({ maintenance_state: 'active', mutation_epoch: 1 });
  });
});

it('重置保留 general 行时也要清理其阅读数据，单主题不影响其他主题', async () => {
  const subjects = await import('@/server/db/repos/subjects-repo');
  const db = (await import('@/server/db/client')).getRawDb();
  const a = subjects.getBySlug('general')!;
  const b = subjects.create({ slug: 'reading', name: 'Reading' });
  const insert = db.prepare(`INSERT INTO page_reading_progress
   (subject_id,slug,revision,location_json,location_version,furthest,current_version,updated_at)
   VALUES (?,'same','rev','{}','v',55,'v','now')`);
  insert.run(a.id);
  insert.run(b.id);
  mocks.resolveSubject.mockReturnValue({ subject: a, error: null });
  const { POST } = await import('../route');
  expect((await POST(request({ subjectId: a.id }))).status).toBe(200);
  expect(db.prepare('select subject_id from page_reading_progress').all()).toEqual([{ subject_id: b.id }]);
  insert.run(a.id);
  expect((await POST(request({ allSubjects: true }))).status).toBe(200);
  expect(db.prepare('select subject_id from page_reading_progress').all()).toEqual([]);
});
