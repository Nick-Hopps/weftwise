import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';

let dir: string;
beforeEach(() => {
  vi.resetModules();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cancelled-ingest-'));
  vi.stubEnv('DATABASE_PATH', path.join(dir, 'wiki.db'));
  vi.stubEnv('VAULT_PATH', path.join(dir, 'vault'));
  vi.stubEnv('WIKI_API_KEY', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function setup() {
  const { getRawDb } = await import('@/server/db/client');
  const db = getRawDb();
  const { listSubjects } = await import('@/server/db/repos/subjects-repo');
  const subject = listSubjects()[0];
  const jobs = await import('@/server/db/repos/jobs-repo');
  const checkpoints = await import('@/server/db/repos/checkpoints-repo');
  const sources = await import('@/server/db/repos/sources-repo');
  const { saveRawSource, saveUrlSource } = await import('@/server/sources/source-store');
  const { ensureVaultRepo, getVaultGit } = await import('@/server/git/git-service');
  const { cancelJobWithEvent } = await import('@/server/jobs/transition');
  const { vaultPath } = await import('@/server/config/env');
  await ensureVaultRepo();
  const git = getVaultGit();
  const raw = saveRawSource(subject, '笔记[1].md', '正文');
  const { chunkVersion } = await import('@/server/sources/preview-version');
  const job = jobs.enqueueJob('ingest', {
    subjectId: subject.id, sourceId: raw.id, filename: raw.filename,
    resumeSourceVersions: { [raw.id]: chunkVersion([{ id: 'c0', text: '正文' }]) },
  }, subject.id);
  const file = vaultPath('raw', subject.slug, raw.filename);
  const sidecar = vaultPath('.llm-wiki', 'sources', subject.slug, raw.id + '.json');
  const cancel = () => cancelJobWithEvent(job.id);
  const context = { params: Promise.resolve({ id: job.id }) };
  async function remove(subjectId = subject.id) {
    const { DELETE } = await import('../[id]/route');
    return DELETE(new NextRequest('http://localhost/api/jobs/' + job.id + '?subjectId=' + subjectId,
      { method: 'DELETE' }), context);
  }
  async function resume(allowRestart = false, subjectId = subject.id, acceptSourceChange = false) {
    const { POST } = await import('../[id]/resume/route');
    return POST(new NextRequest('http://localhost/api/jobs/' + job.id + '/resume', {
      method: 'POST', body: JSON.stringify({ subjectId, allowRestart, acceptSourceChange }),
    }), context);
  }
  return { db, jobs, checkpoints, sources, subject, raw, file, sidecar, git, job, cancel, remove, resume, saveUrlSource };
}

it('删除独占任务、事件、断点、原文与侧车，只提交其跟踪文件', async () => {
  const { git, db, job, jobs, checkpoints, sources, file, sidecar, raw, cancel, remove } = await setup();
  const other = path.join(path.dirname(file), '笔记1.md');
  fs.writeFileSync(other, '另一份');
  await git.add('.');
  await git.commit('source');
  fs.writeFileSync(other, '未提交');
  await git.add('.');
  checkpoints.putCheckpoint(job.id, 'plan', '', { plan: { pages: [] } });
  cancel();
  expect(jobs.getJobEvents(job.id)).toHaveLength(1);
  expect((await remove()).status).toBe(200);
  expect(jobs.getJob(job.id)).toBeNull();
  expect(jobs.getJobEvents(job.id)).toEqual([]);
  expect(checkpoints.getCheckpoints(job.id)).toEqual([]);
  expect(sources.getSource(raw.id)).toBeNull();
  expect(fs.existsSync(file)).toBe(false);
  expect(fs.existsSync(sidecar)).toBe(false);
  expect(fs.readFileSync(other, 'utf8')).toBe('未提交');
  expect((await git.status()).staged).toHaveLength(1);
  expect(await git.raw(['ls-files', '-z'])).not.toContain(raw.filename);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  expect((await remove()).status).toBe(404);
});

it.each(['page', 'history', 'multi', 'modified'])('保留已被引用或已变化的资料 %s', async (kind) => {
  const { jobs, sources, raw, file, sidecar, subject, cancel, remove } = await setup();
  cancel();
  if (kind === 'page') sources.linkPageSource(subject.id, 'wiki', raw.id);
  if (kind === 'modified') fs.writeFileSync(file, '手工改动');
  if (kind === 'history') jobs.completeJob(jobs.enqueueJob('ingest', { sourceId: raw.id }, subject.id).id, {});
  if (kind === 'multi') jobs.enqueueJob('ingest', { sources: [{ sourceId: raw.id, filename: raw.filename }] }, subject.id);
  expect((await remove()).status).toBe(200);
  expect(sources.getSource(raw.id)).toBeTruthy();
  expect(fs.existsSync(file)).toBe(true);
  expect(fs.existsSync(sidecar)).toBe(true);
});

it('不可删除在途、普通失败或其他主题任务，认证和 CSRF 均生效', async () => {
  const { remove, job, jobs, file, cancel } = await setup();
  expect((await remove()).status).toBe(409);
  jobs.failJob(job.id, new Error('oops'));
  expect((await remove()).status).toBe(409);
  cancel();
  expect((await remove('missing')).status).toBe(404);
  vi.stubEnv('WIKI_API_KEY', 'test');
  expect((await remove()).status).toBe(401);
  const { DELETE } = await import('../[id]/route');
  const request = new NextRequest('http://localhost/api/jobs/' + job.id + '?apiKey=test',
    { method: 'DELETE', headers: { origin: 'http://other.test' } });
  expect((await DELETE(request, { params: Promise.resolve({ id: job.id }) })).status).toBe(403);
  expect(jobs.getJob(job.id)).toBeTruthy();
  expect(fs.existsSync(file)).toBe(true);
});

it('Git 提交失败时恢复原文件、任务与来源，可再次删除', async () => {
  const { job, jobs, sources, git, file, sidecar, raw, cancel, remove } = await setup();
  await git.add('.');
  await git.commit('source');
  cancel();
  const lock = path.join(dir, 'vault', '.git', 'index.lock');
  fs.writeFileSync(lock, '');
  expect((await remove()).status).toBe(500);
  expect(jobs.getJob(job.id)).toBeTruthy();
  expect(sources.getSource(raw.id)).toBeTruthy();
  expect(fs.readFileSync(file, 'utf8')).toBe('正文');
  expect(fs.existsSync(sidecar)).toBe(true);
  fs.unlinkSync(lock);
  expect((await remove()).status).toBe(200);
});

it('继续原任务复用规划与小节，不复活旧轮次，也不能重复继续或删除', async () => {
  const { job, jobs, checkpoints, cancel, resume, remove } = await setup();
  const { loadCheckpoint } = await import('@/server/agents/runtime/checkpoint');
  expect(jobs.claimNextJob()?.attemptCount).toBe(1);
  const original = loadCheckpoint(job.id, 1);
  original.putPlan({ plan: { pages: [{ slug: 'saved' }] } });
  original.putWriterSection('saved', 0, '已写小节');
  cancel();
  expect(checkpoints.getProgress(job.id)?.totalPages).toBe(1);
  const response = await resume();
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ jobId: job.id });
  expect(jobs.getJob(job.id)).toMatchObject({
    status: 'pending', resultJson: null, completedAt: null, startedAt: null, attemptCount: 1,
  });
  expect(jobs.isCancelRequested(job.id)).toBe(false);
  expect((await resume()).status).toBe(409);
  expect((await remove()).status).toBe(409);
  expect(jobs.getJobEvents(job.id).map(e => e.type)).toEqual(['job:cancelled', 'job:retrying']);
  expect(jobs.claimNextJob()?.attemptCount).toBe(2);
  expect(() => original.putWriterSection('saved', 0, '迟到')).toThrow('Agent cancelled');
  expect(jobs.completeJob(job.id, {}, 1)).toBe(false);
  expect(loadCheckpoint(job.id, 2).getWriterSection('saved', 0)).toBe('已写小节');
});

it.each([
  ['ingest-page-changed', 'page-changed'],
  ['ingest-invalid-plan', 'restart-required'],
])('写作基准尚未登记就发生 %s，失败后取消也须明确确认从头采集', async (code, reason) => {
  const { job, jobs, checkpoints, cancel, resume } = await setup();
  jobs.claimNextJob();
  checkpoints.putCheckpoint(job.id, 'plan', '', { plan: { pages: [{ slug: 'one' }] } });
  checkpoints.putCheckpoint(job.id, 'page-state', 'one', { attempt: 1 });
  expect(jobs.failJob(job.id, Object.assign(new Error(code), { code }), 1)).toBe(true);
  cancel();
  const before = jobs.getJob(job.id);
  const response = await resume();
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: reason });
  expect(jobs.getJob(job.id)).toEqual(before);
  expect(checkpoints.getProgress(job.id)?.totalPages).toBe(1);
  expect(jobs.claimNextJob()).toBeNull();
  expect((await resume(true)).status).toBe(202);
  expect(checkpoints.getCheckpoints(job.id)).toEqual([]);
});

it.each([false, true])('继续前排除其他任务未提交的临时页面，保留有效断点（允许重启 %s）', async allowRestart => {
  const { db, subject, job, jobs, git, checkpoints, cancel, resume } = await setup();
  jobs.claimNextJob();
  checkpoints.putCheckpoint(job.id, 'plan', '', { plan: { pages: [{ slug: 'one' }] } });
  checkpoints.putCheckpoint(job.id, 'page-state', 'one', { attempt: 1, base: null });
  cancel();
  const target = 'wiki/' + subject.slug + '/one.md';
  const entries = [{ action: 'create', path: target, content: '另一任务的临时稿' }];
  db.prepare(`INSERT INTO operations(id,job_id,subject_id,pre_head,changeset_json,status)
    VALUES('temporary', 'other', ?, ?, ?, 'pending')`).run(subject.id, await git.revparse(['HEAD']), JSON.stringify(entries));
  const file = path.join(dir, 'vault', target);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, entries[0].content);
  await git.add(target);
  const before = checkpoints.getCheckpoints(job.id);
  expect((await resume(allowRestart)).status).toBe(202);
  expect(checkpoints.getCheckpoints(job.id)).toEqual(before);
  expect(fs.existsSync(file)).toBe(false);
  expect(db.prepare("SELECT status FROM operations WHERE id='temporary'").pluck().get()).toBe('rolled-back');
});

it.each(['创建', '更新', '旧版创建', '旧版分节'])('已取消的%s稿与现页冲突，原任务及新正文保持不变，明确确认后才从头采集', async kind => {
  const { job, jobs, subject, checkpoints, cancel, resume } = await setup();
  const { contentHash } = await import('@/server/wiki/indexer');
  const page = path.join(dir, 'vault', 'wiki', subject.slug, 'one.md');
  fs.mkdirSync(path.dirname(page), { recursive: true });
  const current = '别人已经提交的版本';
  jobs.claimNextJob();
  checkpoints.putCheckpoint(job.id, 'plan', '', { plan: { pages: [{ slug: 'one' }] } });
  if (kind === '旧版分节') checkpoints.putCheckpoint(job.id, 'writer-section', '0::one', { body: '旧小节' });
  else checkpoints.putCheckpoint(job.id, 'writer-page', 'one', {
    action: kind === '更新' ? 'update' : 'create', content: '旧草稿', path: 'wiki/' + subject.slug + '/one.md',
  });
  if (!kind.startsWith('旧版')) {
    checkpoints.putCheckpoint(job.id, 'page-state', 'one', { attempt: 1, base: kind === '更新' ? contentHash('旧版') : null });
  }
  cancel();
  fs.writeFileSync(page, current);
  const before = jobs.getJob(job.id);
  const response = await resume();
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: 'page-changed' });
  expect(jobs.getJob(job.id)).toEqual(before);
  expect(checkpoints.getProgress(job.id)?.writerPages).toBe(kind === '旧版分节' ? 0 : 1);
  expect(jobs.claimNextJob()).toBeNull();
  expect((await resume(true)).status).toBe(202);
  expect(checkpoints.getCheckpoints(job.id)).toEqual([]);
  expect(fs.readFileSync(page, 'utf8')).toBe(current);
});

it.each(['增量索引', '全量重建', '手改原文', '后续提交'])('旧版更新稿核对%s的正文和时间，未改变的页面可以继续', async kind => {
  const { job, jobs, subject, checkpoints, cancel, resume } = await setup();
  const { indexTouchedPages, rebuildPageIndex } = await import('@/server/wiki/indexer');
  const page = path.join(dir, 'vault', 'wiki', subject.slug, 'one.md');
  fs.mkdirSync(path.dirname(page), { recursive: true });
  const updated = new Date(Date.parse(job.createdAt) + (kind === '后续提交' ? 1000 : -1000)).toISOString();
  fs.writeFileSync(page, ['---', 'title: One', 'updated: ' + updated, '---', '已有正文'].join('\n'));
  if (kind === '全量重建') rebuildPageIndex();
  else indexTouchedPages(subject.id, ['one']);
  jobs.claimNextJob();
  checkpoints.putCheckpoint(job.id, 'plan', '', { plan: { pages: [{ slug: 'one' }] } });
  checkpoints.putCheckpoint(job.id, 'writer-page', 'one', {
    action: 'update', path: 'wiki/' + subject.slug + '/one.md', content: '保存的更新稿',
  });
  cancel();
  if (kind === '手改原文') fs.appendFileSync(page, '\n手改内容');
  const response = await resume();
  const changed = kind === '手改原文' || kind === '后续提交';
  expect(response.status).toBe(changed ? 409 : 202);
  if (changed) expect(await response.json()).toEqual({ error: 'page-changed' });
  expect(checkpoints.getProgress(job.id)?.writerPages).toBe(1);
});

it.each([
  ['失败重试', '重复页'], ['取消后继续', '重复页'],
  ['失败重试', '超长页名'], ['取消后继续', '超长页名'],
])('存量计划%s遇到%s需要确认从头采集，确认前不动原断点', async (mode, invalid) => {
  const { job, jobs, checkpoints, cancel, resume } = await setup();
  const { POST } = await import('../[id]/retry/route');
  const retry = (allowRestart: boolean) => POST(new NextRequest('http://localhost/api/jobs/' + job.id + '/retry', {
    method: 'POST', body: JSON.stringify({ allowRestart }),
  }), { params: Promise.resolve({ id: job.id }) });
  jobs.claimNextJob();
  const slug = invalid === '重复页' ? 'a' : 'a'.repeat(253);
  checkpoints.putCheckpoint(job.id, 'plan', '', { plan: { pages: [{ slug: 'a' }, { slug }] } });
  checkpoints.putCheckpoint(job.id, 'writer-page', 'a', { action: 'create', content: '原稿', path: 'wiki/general/a.md' });
  if (mode === '失败重试') jobs.failJob(job.id, new Error('Duplicate writer'), 1);
  else cancel();
  const request = mode === '失败重试' ? retry : resume;
  const refusal = await request(false);
  expect(refusal.status).toBe(409);
  expect(await refusal.json()).toMatchObject(mode === '失败重试' ? { code: 'restart-required' } : { error: 'restart-required' });
  expect(jobs.claimNextJob()).toBeNull();
  expect(checkpoints.getCheckpoints(job.id)).toHaveLength(2);
  expect(checkpoints.getProgress(job.id)).toBeNull();
  expect((await request(true)).status).toBe(202);
  expect(checkpoints.getCheckpoints(job.id)).toEqual([]);
  expect(jobs.claimNextJob()).toMatchObject({ id: job.id, attemptCount: 2 });
});

it('冲突失败后普通重试不能复用旧稿，确认从头采集才清除断点，不放开取消任务的删除权限', async () => {
  const { jobs, job, checkpoints, remove, resume } = await setup();
  const { IngestPageConflictError } = await import('@/server/services/ingest-page-turns');
  const { POST } = await import('../[id]/retry/route');
  const retry = (allowRestart: boolean) => POST(new NextRequest('http://localhost/api/jobs/' + job.id + '/retry', {
    method: 'POST', body: JSON.stringify({ allowRestart }),
  }), { params: Promise.resolve({ id: job.id }) });
  jobs.claimNextJob();
  checkpoints.putCheckpoint(job.id, 'plan', '', { plan: { pages: [{ slug: 'one' }] } });
  jobs.failJob(job.id, new IngestPageConflictError('one'), 1);
  expect((await remove()).status).toBe(409);
  expect((await resume(true)).status).toBe(409);
  expect((await retry(false)).status).toBe(409);
  expect(jobs.claimNextJob()).toBeNull();
  expect(checkpoints.getProgress(job.id)?.plan).toBe(true);
  expect((await retry(true)).status).toBe(202);
  expect(checkpoints.getCheckpoints(job.id)).toEqual([]);
  expect(jobs.claimNextJob()).toMatchObject({ id: job.id, attemptCount: 2 });
});

it('无断点或旧版残留的断点须明确允许从头运行，不自动恢复脏数据', async () => {
  const { job, jobs, checkpoints, db, cancel, resume } = await setup();
  cancel();
  db.prepare("INSERT INTO ingest_checkpoints VALUES (?, 'plan', '', '{}', '2026')").run(job.id);
  const response = await resume();
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: 'restart-required' });
  expect(jobs.isCancelRequested(job.id)).toBe(true);
  expect(jobs.getJobEvents(job.id)).toHaveLength(1);
  expect((await resume(true)).status).toBe(202);
  expect(checkpoints.getCheckpoints(job.id)).toEqual([]);
  expect(jobs.getJob(job.id)?.status).toBe('pending');
});

it('单 URL 要重抓，已有断点也要提示从头运行', async () => {
  const { job, subject, db, checkpoints, cancel, resume, saveUrlSource } = await setup();
  const url = saveUrlSource(subject, 'https://example.com/');
  db.prepare('UPDATE jobs SET params_json = ? WHERE id = ?').run(JSON.stringify({
    subjectId: subject.id, sourceId: url.id, filename: url.filename, originUrl: url.originUrl,
  }), job.id);
  checkpoints.putCheckpoint(job.id, 'plan', '', {});
  cancel();
  expect(await (await resume()).json()).toEqual({ error: 'restart-required' });
  expect((await resume(true)).status).toBe(202);
  expect(checkpoints.getCheckpoints(job.id)).toEqual([]);
});

it('来源已删、原文已改、同源任务在途都不能强行继续', async () => {
  const { job, jobs, raw, subject, sources, file, cancel, resume } = await setup();
  cancel();
  const other = jobs.enqueueJob('ingest', { sourceId: raw.id }, subject.id);
  expect(await (await resume(true)).json()).toEqual({ error: 'in-flight' });
  jobs.requestCancel(other.id);
  fs.writeFileSync(file, '新的内容');
  expect(await (await resume(true)).json()).toEqual({ error: 'source-unavailable' });
  sources.deleteSource(raw.id);
  expect(await (await resume(true)).json()).toEqual({ error: 'source-unavailable' });
  expect(jobs.isCancelRequested(job.id)).toBe(true);
});

it('重排事件落库失败，任务和断点一并回滚', async () => {
  const { job, jobs, db, checkpoints, cancel, resume } = await setup();
  checkpoints.putCheckpoint(job.id, 'writer-page', 'one', {});
  cancel();
  db.exec("CREATE TRIGGER fail_event BEFORE INSERT ON job_events BEGIN SELECT RAISE(ABORT, 'test'); END");
  expect((await resume()).status).toBe(500);
  expect(jobs.isCancelRequested(job.id)).toBe(true);
  expect(checkpoints.getProgress(job.id)?.writerPages).toBe(1);
});

it('两个真实主题之间不能继续或删除，已提交的任务不能重复执行', async () => {
  const { job, jobs, db, subject, cancel, remove, resume } = await setup();
  db.exec("INSERT INTO subjects(id,slug,name,description,created_at,updated_at) VALUES('other','other','Other','','now','now')");
  cancel();
  expect((await remove('other')).status).toBe(404);
  expect((await resume(true, 'other')).status).toBe(404);
  db.prepare(`INSERT INTO operations(id,job_id,subject_id,pre_head,changeset_json,status)
    VALUES('op', ?, ?, 'prev', '{}', 'pending')`).run(job.id, subject.id);
  expect((await remove()).status).toBe(409);
  expect((await resume(true)).status).toBe(409);
  expect(db.prepare("SELECT status FROM operations WHERE id='op'").pluck().get()).toBe('pending');
  db.exec("UPDATE operations SET status='applied', post_head='head' WHERE id='op'");
  expect((await resume(true)).status).toBe(409);
  expect(jobs.isCancelRequested(job.id)).toBe(true);
});

it('只有采集失败回滚的 URL 可确认后重建来源，删除时清理新侧车', async () => {
  const { db, job, jobs, subject, sources, cancel, resume, remove } = await setup();
  const { vaultPath } = await import('@/server/config/env');
  db.prepare("UPDATE jobs SET status='failed', params_json=?, result_json=? WHERE id=?").run(
    JSON.stringify({ sourceId: 'gone', subjectId: subject.id, filename: 'gone.html', originUrl: 'https://example.com/' }),
    JSON.stringify({ error: { sourceRolledBack: true } }), job.id);
  cancel();
  expect((await resume()).status).toBe(409);
  expect((await resume(true)).status).toBe(202);
  const { sourceId } = JSON.parse(jobs.getJob(job.id)!.paramsJson);
  const file = vaultPath('.llm-wiki', 'sources', subject.slug, sourceId + '.json');
  expect(fs.existsSync(file)).toBe(true);
  cancel();
  expect((await remove()).status).toBe(200);
  expect(sources.getSource(sourceId)).toBeNull();
  expect(fs.existsSync(file)).toBe(false);
});

it('提交前在登记操作的事务内核对执行权，已取消时没有写入', async () => {
  const { db, job, subject, jobs, cancel } = await setup();
  const { applyChangeset, createChangeset } = await import('@/server/wiki/wiki-transaction');
  const attempt = jobs.claimNextJob()!.attemptCount;
  cancel();
  const cs = createChangeset(job.id, subject, []);
  await expect(applyChangeset(cs, undefined, {
    assertBaseVersion: () => {
      expect(db.inTransaction).toBe(true);
      if (jobs.isCancelRequested(job.id, attempt)) throw new Error('cancelled before commit');
    },
  })).rejects.toThrow('cancelled before commit');
  expect(db.prepare('SELECT id FROM operations WHERE job_id = ?').all(job.id)).toEqual([]);
});

it.each(['pending', 'applied'])('Wiki 已经进入提交阶段时不能取消 %s', async status => {
  const { db, job, jobs, subject, cancel } = await setup();
  jobs.claimNextJob();
  db.prepare(`INSERT INTO operations(id,job_id,subject_id,pre_head,changeset_json,status)
    VALUES('op', ?, ?, 'prev', '[]', ?)`).run(job.id, subject.id, status);
  expect(cancel()).toBe('already-terminal');
  expect(jobs.isCancelRequested(job.id)).toBe(false);
  expect(jobs.getJobEvents(job.id)).toEqual([]);
  expect(jobs.completeJob(job.id, {}, 1)).toBe(true);
});

it.each(['普通采集', 'Health'])('%s 的 URL 已回滚、等待文件清理时取消，仍能确认后恢复', async entry => {
  const { db, job, jobs, subject, sources, cancel, resume, saveUrlSource } = await setup();
  const { acquireVaultLock } = await import('@/server/wiki/vault-mutex');
  const { rollbackUnfetchedUrlSource } = await import('@/server/sources/source-rollback');
  const url = saveUrlSource(subject, 'https://example.com/unfetched');
  db.prepare('UPDATE jobs SET params_json = ? WHERE id = ?').run(JSON.stringify({
    subjectId: subject.id, sourceId: url.id, filename: url.filename, ...(entry === '普通采集' && { originUrl: url.originUrl }),
  }), job.id);
  const attempt = jobs.claimNextJob()!.attemptCount;
  const release = await acquireVaultLock();
  const pending = rollbackUnfetchedUrlSource({ subject, source: sources.getSource(url.id)!, jobId: job.id, attempt });
  try {
    expect(sources.getSource(url.id)).toBeNull();
    expect(cancel()).toBe('cancelled');
  } finally {
    release();
  }
  expect(await pending).toBe(true);
  expect(await (await resume()).json()).toEqual({ error: 'restart-required' });
  expect((await resume(true)).status).toBe(202);
  const params = JSON.parse(jobs.getJob(job.id)!.paramsJson);
  expect(params.sourceId).not.toBe(url.id);
  expect(params.rolledBackSourceId).toBeUndefined();
  expect(sources.getSource(params.sourceId)).toBeTruthy();
});

it.each(['缺少版本', '正文变化'])('多来源断点在%s时须确认从头采集', async kind => {
  const { db, job, jobs, subject, checkpoints, cancel, resume, saveUrlSource } = await setup();
  const { updateUrlSourceReaderText } = await import('@/server/sources/source-store');
  const url = saveUrlSource(subject, 'https://example.com/updated');
  const refs = [{ sourceId: url.id, filename: url.filename }];
  updateUrlSourceReaderText(url.id, '其他任务最近保存的正文');
  db.prepare('UPDATE jobs SET params_json = ? WHERE id = ?').run(JSON.stringify({
    subjectId: subject.id, sources: refs,
  }), job.id);
  if (kind === '正文变化') {
    jobs.appendJobEvent(job.id, 'ingest:chunking', 'chunk', { reuseSources: false, sourceVersions: { [url.id]: 'old' } });
  }
  checkpoints.putCheckpoint(job.id, 'plan', '', { plan: { pages: [] } });
  cancel();
  expect(await (await resume()).json()).toEqual({ error: 'restart-required', reason: 'source-changed' });
  expect(checkpoints.getCheckpoints(job.id)).toHaveLength(1);
  expect((await resume(true)).status).toBe(409);
  expect(checkpoints.getCheckpoints(job.id)).toHaveLength(1);
  expect((await resume(true, subject.id, true)).status).toBe(202);
  expect(JSON.parse(jobs.getJob(job.id)!.paramsJson).pendingSourceCheck).toBe(true);
  expect(checkpoints.getCheckpoints(job.id)).toEqual([]);
});

it('未被其他任务引用的历史网页快照如有手工改动，保留来源、侧车和原件', async () => {
  const { db, raw, file, sidecar, cancel, remove, sources } = await setup();
  db.prepare("UPDATE sources SET metadata_json = json_set(metadata_json, '$.originUrl', ?) WHERE id = ?")
    .run('https://example.com/old', raw.id);
  fs.writeFileSync(file, '手工补充');
  cancel();
  expect((await remove()).status).toBe(200);
  expect(sources.getSource(raw.id)).toBeTruthy();
  expect(fs.readFileSync(file, 'utf8')).toBe('手工补充');
  expect(fs.existsSync(sidecar)).toBe(true);
});

it('多源采集继续排队时再次取消，不因上次排队记录丢弃有效进度', async () => {
  const { db, job, jobs, subject, checkpoints, cancel, resume, saveUrlSource } = await setup();
  const { updateUrlSourceReaderText } = await import('@/server/sources/source-store');
  const { prepareIngest } = await import('@/server/services/ingest-prep');
  const { chunkVersion } = await import('@/server/sources/preview-version');
  const url = saveUrlSource(subject, 'https://example.com/stable');
  const ref = { sourceId: url.id, filename: url.filename };
  const cleanText = '没有变化';
  updateUrlSourceReaderText(url.id, cleanText);
  const chunks = prepareIngest([{ ...ref, cleanText }]).chunksBySource[url.id];
  db.prepare('UPDATE jobs SET params_json = ? WHERE id = ?').run(JSON.stringify({
    subjectId: subject.id, sources: [ref],
  }), job.id);
  jobs.appendJobEvent(job.id, 'ingest:chunking', 'chunk', {
    reuseSources: false, sourceVersions: { [url.id]: chunkVersion(chunks) },
  });
  checkpoints.putCheckpoint(job.id, 'plan', '', { plan: { pages: [] } });
  for (let i = 0; i < 2; i++) {
    cancel();
    expect((await resume()).status).toBe(202);
  }
  expect(checkpoints.getCheckpoints(job.id)).toHaveLength(1);
});

it('继续排队后覆写原文件，Worker 必须拒绝把新正文与旧断点一起使用', async () => {
  const { job, raw, file, jobs, subject, sources, cancel, resume, checkpoints } = await setup();
  const { loadSourceForIngest } = await import('@/server/sources/source-loader');
  checkpoints.putCheckpoint(job.id, 'plan', '', { plan: { pages: [] } });
  cancel();
  expect((await resume()).status).toBe(202);
  const { resumeContentHash } = JSON.parse(jobs.claimNextJob()!.paramsJson);
  const source = sources.getSource(raw.id)!;
  expect(resumeContentHash).toBe(source.contentHash);
  expect((await loadSourceForIngest(source, subject.slug, { expectedContentHash: resumeContentHash })).cleanText).toContain('正文');
  fs.writeFileSync(file, '改过了');
  await expect(loadSourceForIngest(source, subject.slug, { expectedContentHash: resumeContentHash })).rejects.toThrow('Source changed');
});

it('清理核查期间保存的独占快照，保留外部原件和其他任务仍在使用的快照', async () => {
  const { job, jobs, subject, sources, cancel, remove } = await setup();
  const { saveRawSource } = await import('@/server/sources/source-store');
  const { vaultPath } = await import('@/server/config/env');
  const external = saveRawSource(subject, 'web-existing.md', '之前已存在');
  const attempt = jobs.claimNextJob()!.attemptCount;
  const shared = saveRawSource(subject, 'web-shared.md', '共享');
  const own = saveRawSource(subject, 'web-own.md', '本次新建');
  jobs.writeForAttempt(job.id, attempt, () => sources.recordIngestSnapshots(job.id, [
    own, shared, saveRawSource(subject, external.filename, '之前已存在'),
  ]));
  const other = jobs.enqueueJob('ingest', { subjectId: subject.id, sourceId: 'another', filename: 'other.md' }, subject.id);
  jobs.writeForAttempt(other.id, jobs.claimNextJob()!.attemptCount, () =>
    sources.recordIngestSnapshots(other.id, [saveRawSource(subject, shared.filename, '共享')]));
  cancel();
  expect((await remove()).status).toBe(200);
  for (const [snapshot, kept] of [[own, false], [shared, true], [external, true]] as const) {
    expect(!!sources.getSource(snapshot.id)).toBe(kept);
    expect(fs.existsSync(vaultPath('raw', subject.slug, snapshot.filename))).toBe(kept);
    expect(fs.existsSync(vaultPath('.llm-wiki', 'sources', subject.slug, snapshot.id + '.json'))).toBe(kept);
  }
  jobs.requestCancel(other.id);
  const { deleteCancelledIngest } = await import('@/server/services/cancelled-ingest');
  await deleteCancelledIngest(subject, other.id);
  expect(sources.getSource(shared.id)).toBeNull();
});

it('普通 URL 继续后抓取失败，保留正在等待用户确认的研究来源', async () => {
  const { db, job, jobs, subject, sources, cancel, resume, saveUrlSource } = await setup();
  const { prepareResearchCandidates } = await import('@/server/services/research-provenance');
  const repo = await import('@/server/db/repos/research-provenance-repo');
  const { rollbackUnfetchedUrlSource } = await import('@/server/sources/source-rollback');
  const { readUrlSourceReaderContent } = await import('@/server/sources/source-reader');
  const { updateUrlSourceReaderText } = await import('@/server/sources/source-store');
  const url = saveUrlSource(subject, 'https://example.com/awaiting');
  const subjectId = subject.id;
  db.prepare('UPDATE jobs SET params_json = ? WHERE id = ?').run(JSON.stringify({
    sourceId: url.id, filename: url.filename, originUrl: url.originUrl, subjectId,
  }), job.id);
  cancel();
  const run = repo.persistResearchRun({
    subjectId, researchJobId: 'research', origin: 'topic', lintJobId: null,
    topic: 'Topic', topics: ['Topic'], queries: ['Topic'], findings: [],
    candidates: prepareResearchCandidates([{ url: url.originUrl, title: 'Title', snippet: 'Intro', score: 3, reason: null }]),
  });
  repo.approveResearchRunAtomic({
    runId: run.run.id, subjectId, candidateIds: [run.candidates[0].id], expectedVersion: 1, idempotencyKey: 'approve',
  });
  updateUrlSourceReaderText(url.id, '已取回的正文');
  db.prepare("UPDATE research_candidate_ingests SET status='fetched', source_id=? WHERE run_id=?").run(url.id, run.run.id);
  db.prepare("UPDATE research_runs SET status='awaiting-ingest' WHERE id=?").run(run.run.id);
  expect((await resume(true)).status).toBe(202);
  const claimed = jobs.claimNextJob('ingest')!;
  expect(claimed.id).toBe(job.id);
  expect(await rollbackUnfetchedUrlSource({
    subject, source: sources.getSource(url.id)!, jobId: job.id, attempt: claimed.attemptCount,
  })).toBe(false);
  expect(sources.getSource(url.id)).toBeTruthy();
  expect(readUrlSourceReaderContent(url.id).text).toBe('已取回的正文');
});

it('核查快照登记失败回滚文件和来源，保留复用的原件及侧车', async () => {
  const { db, job, jobs, subject, sources } = await setup();
  const { saveRawSource } = await import('@/server/sources/source-store');
  const { vaultPath } = await import('@/server/config/env');
  const existing = saveRawSource(subject, 'web-old.md', '外部原件');
  const claimed = jobs.claimNextJob()!;
  db.exec("CREATE TRIGGER reject_snapshot BEFORE UPDATE OF params_json ON jobs BEGIN SELECT RAISE(ABORT, 'reject'); END");
  let createdId = '';
  const { persistIngestSnapshots } = await import('@/server/sources/source-ingest-transaction');
  expect(() => persistIngestSnapshots(claimed, subject, save => {
    save('web-old.md', '外部原件');
    createdId = save('web-new.md', '核查正文').id;
  })).toThrow('reject');
  expect(jobs.getJob(job.id)?.paramsJson).toBe(job.paramsJson);
  expect(createdId).toBeTruthy();
  expect(sources.getSource(createdId)).toBeNull();
  expect(fs.existsSync(vaultPath('raw', subject.slug, 'web-new.md'))).toBe(false);
  expect(fs.existsSync(vaultPath('.llm-wiki', 'sources', subject.slug, createdId + '.json'))).toBe(false);
  expect(sources.getSource(existing.id)).toBeTruthy();
  expect(fs.readFileSync(vaultPath('raw', subject.slug, existing.filename), 'utf8')).toBe('外部原件');
  expect(fs.existsSync(vaultPath('.llm-wiki', 'sources', subject.slug, existing.id + '.json'))).toBe(true);
});

it('研究审批过期时原子回退，仍有效时任务和交付一起继续，删除仍保留被研究引用的来源', async () => {
  const { db, job, jobs, checkpoints, subject, sources, cancel, resume, remove, saveUrlSource } = await setup();
  const repo = await import('@/server/db/repos/research-provenance-repo');
  const { prepareResearchCandidates } = await import('@/server/services/research-provenance');
  const { updateUrlSourceReaderText } = await import('@/server/sources/source-store');
  const url = saveUrlSource(subject, 'https://example.com/article');
  const { prepareIngest } = await import('@/server/services/ingest-prep');
  const { chunkVersion } = await import('@/server/sources/preview-version');
  const cleanText = '已取回的研究资料';
  updateUrlSourceReaderText(url.id, cleanText);
  const chunks = prepareIngest([{ sourceId: url.id, filename: url.filename, cleanText }]).chunksBySource[url.id];
  jobs.appendJobEvent(job.id, 'ingest:chunking', 'chunk', {
    reuseSources: false, sourceVersions: { [url.id]: chunkVersion(chunks) },
  });
  const subjectId = subject.id;
  const stored = repo.persistResearchRun({
    subjectId, researchJobId: 'research', origin: 'topic', lintJobId: null,
    topic: 'Topic', topics: ['Topic'], queries: ['Topic'], findings: [],
    candidates: prepareResearchCandidates([{ url: url.originUrl, title: 'Title', snippet: 'Intro', score: 3, reason: null }]),
  });
  const runId = stored.run.id;
  const candidateIds = [stored.candidates[0].id];
  const approved = repo.approveResearchRunAtomic({
    runId, subjectId, candidateIds, expectedVersion: 1, idempotencyKey: 'approve',
  });
  const approvalId = approved.stored.approval!.id;
  db.prepare("UPDATE research_candidate_ingests SET status='failed', source_id=?, ingest_job_id=? WHERE approval_id=?")
    .run(url.id, job.id, approvalId);
  db.prepare("UPDATE research_runs SET status='failed', verification_lint_job_id='verified' WHERE id=?").run(runId);
  db.prepare('UPDATE jobs SET params_json = ? WHERE id = ?').run(JSON.stringify({
    subjectId, sources: [{ sourceId: url.id, filename: url.filename }],
    researchProvenance: { runId, approvalId, candidateIds, idempotencyKey: 'selected' },
  }), job.id);
  checkpoints.putCheckpoint(job.id, 'plan', '', { plan: { pages: [] } });
  cancel();
  expect((await resume()).status).toBe(409);
  expect(jobs.isCancelRequested(job.id)).toBe(true);
  db.prepare('UPDATE research_runs SET verification_lint_job_id=NULL WHERE id=?').run(runId);
  expect((await resume()).status).toBe(202);
  const run = repo.findResearchRunById(runId, subjectId)!;
  expect(JSON.parse(jobs.getJob(job.id)!.paramsJson).resumeSourceVersions).toEqual({ [url.id]: chunkVersion(chunks) });
  expect(run.run.status).toBe('importing');
  expect(run.deliveries[0].status).toBe('queued');
  expect(jobs.getJob(job.id)?.status).toBe('pending');
  cancel();
  const { reconcileResearchProvenanceForJob } = await import('@/server/services/research-provenance-reconciler');
  reconcileResearchProvenanceForJob(job.id);
  expect((await remove()).status).toBe(200);
  expect(sources.getSource(url.id)).toBeTruthy();
  expect(repo.findResearchRunById(runId, subjectId)!.deliveries[0]).toMatchObject({
    sourceId: url.id, status: 'failed', ingestJobId: null,
  });
});
