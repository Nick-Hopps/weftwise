import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { AgentContext } from '../../agents/types';

let root: string;
let stop: (() => void) | undefined;
let release: (() => void) | undefined;
afterEach(() => {
  stop?.();
  release?.();
  vi.unstubAllEnvs();
  vi.resetModules();
  if (root) rmSync(root, { recursive: true, force: true });
});

async function setup() {
  root = mkdtempSync(join(tmpdir(), 'ingest-recovery-'));
  const vault = join(root, 'vault');
  vi.stubEnv('VAULT_PATH', vault);
  vi.stubEnv('DATABASE_PATH', join(root, 'wiki.db'));
  const { getRawDb } = await import('../../db/client');
  const { ensureVaultRepo, getVaultHead } = await import('../../git/git-service');
  const { getFallbackSubject } = await import('../../db/repos/subjects-repo');
  const { setIngestConcurrency } = await import('../../db/repos/settings-repo');
  const jobs = await import('../../db/repos/jobs-repo');
  const checkpoints = await import('../../db/repos/checkpoints-repo');
  const { createChangeset, applyChangeset } = await import('../../wiki/wiki-transaction');
  const { acquireVaultLock } = await import('../../wiki/vault-mutex');
  const worker = await import('../worker');
  await ensureVaultRepo();
  const db = getRawDb();
  const subject = getFallbackSubject()!;
  db.prepare("UPDATE subjects SET description = '已有描述' WHERE id = ?").run(subject.id);
  setIngestConcurrency(1);
  const sources = ['a', 'b'].map(sourceId => ({ sourceId, filename: sourceId + '.txt' }));
  jobs.enqueueJob('ingest', { subjectId: subject.id, sources }, subject.id);
  const first = jobs.claimNextJob('ingest')!;
  const entries = ['one', 'two', 'index'].map(slug => ({
    path: 'wiki/' + subject.slug + '/' + slug + '.md', action: 'create' as const,
    content: '---\ntitle: ' + slug + '\n---\n\n正文',
  }));
  const cs = createChangeset(first.id, subject, entries);
  checkpoints.putCheckpoint(first.id, 'page-state', 'one', { attempt: 1, base: null });
  checkpoints.putCheckpoint(first.id, 'plan', '', { plan: { pages: [
    { slug: 'one', sourceRefs: [{ sourceId: 'a' }] },
    { slug: 'two', sourceRefs: [{ sourceId: 'b' }] },
  ] } });
  const expire = () => db.prepare("UPDATE jobs SET lease_expires_at = '2000' WHERE id = ?").run(first.id);
  const unlock = () => { release?.(); release = undefined; };
  return { db, vault, jobs, first, subject, cs, worker, checkpoints, applyChangeset, getVaultHead, acquireVaultLock, expire, unlock };
}

it.each(['pending', 'applied', '旧版已重排'])('Git 已提交但任务未完成，%s 只补终态和来源归属，不能重跑模型', async mode => {
  const { db, jobs, first, cs, worker, checkpoints, applyChangeset, getVaultHead, acquireVaultLock, expire, unlock } = await setup();
  const committed = await applyChangeset(cs);
  expect(committed.postHead).toBeTruthy();
  release = await acquireVaultLock();
  if (mode === 'pending') db.prepare("UPDATE operations SET status = 'pending', post_head = NULL WHERE id = ?").run(cs.id);
  expire();
  if (mode === '旧版已重排') db.prepare("UPDATE jobs SET status = 'pending', lease_expires_at = NULL WHERE id = ?").run(first.id);
  const handler = vi.fn(async () => ({}));
  worker.registerHandler('ingest', handler);
  stop = worker.startWorker(15);
  await new Promise(resolve => setTimeout(resolve, 65));
  expect(jobs.getJob(first.id)?.attemptCount).toBe(1);
  expect(checkpoints.getCheckpoints(first.id)).toHaveLength(2);
  unlock();
  await vi.waitFor(() => {
    expect(jobs.getJob(first.id)?.status).toBe('completed');
    expect(worker.runningJobCount()).toBe(0);
  }, { timeout: 3000 });
  const job = jobs.getJob(first.id)!;
  expect(handler).not.toHaveBeenCalled();
  expect(JSON.parse(job.resultJson!)).toEqual({
    commitSha: committed.postHead, pagesCreated: ['one', 'two', 'index'], pagesUpdated: [], linksAdded: 0,
    pagesBySource: { a: ['one'], b: ['two'] },
  });
  expect(await getVaultHead()).toBe(committed.postHead);
  expect(db.prepare('SELECT status, post_head FROM operations').all()).toEqual([{ status: 'applied', post_head: committed.postHead }]);
  expect(jobs.getJobEvents(first.id).filter(event => event.type === 'job:completed')).toHaveLength(1);
  expect(checkpoints.getCheckpoints(first.id)).toEqual([]);
  expect(jobs.updateHeartbeat(first.id, 1)).toBe(false);
});

it.each(['提交前', '提交后', '已标记 applied', '旧版已标记 applied'])('Git %s中断只补偿本次新增关联，已有和核查来源能在恢复后重建', async mode => {
  const { db, jobs, subject, first, applyChangeset, getVaultHead, expire, acquireVaultLock, unlock } = await setup();
  const { createChangeset } = await import('../../wiki/wiki-transaction');
  const { saveRawSource, updateSourcePageLinks, getSourceMetadata } = await import('../../sources/source-store');
  const { linkPageSource } = await import('../../db/repos/sources-repo');
  const { commitPending } = await import('../../agents/runtime/commit-pending');
  const { recoverLockedOperation } = await import('../../wiki/recovery');
  const { recoverInterruptedIngests } = await import('../ingest-recovery');
  const { rebuildDatabaseFromVault } = await import('../../wiki/rebuild');
  const git = await import('../../git/git-service');
  const path = (slug: string) => 'wiki/' + subject.slug + '/' + slug + '.md';
  const content = (slug: string) => '---\ntitle: ' + slug + '\n---\n\n正文';
  await applyChangeset(createChangeset('seed', subject, ['old', 'one', 'two', 'later'].map(slug => ({
    action: 'create', path: path(slug), content: content(slug),
  }))));
  const original = saveRawSource(subject, 'original.txt', '原始资料');
  const snapshot = saveRawSource(subject, 'web-note.md', '核查快照');
  // 已跟踪的侧车在 Git 中可能只有初稿。回滚恢复文件后仍要保留此前提交的来源关联。
  await git.commitVaultChanges('seed source', [`.llm-wiki/sources/${subject.slug}/${original.id}.json`]);
  const params = {
    subjectId: subject.id, sourceId: original.id, filename: original.filename,
    webSnapshots: { [snapshot.id]: snapshot.filename },
  };
  db.prepare('UPDATE jobs SET params_json = ? WHERE id = ?').run(JSON.stringify(params), first.id);
  for (const slug of ['old', 'one']) linkPageSource(subject.id, slug, original.id);
  const resetSidecars = () => {
    updateSourcePageLinks(original.id, ['old', 'one']);
    updateSourcePageLinks(snapshot.id, []);
  };
  resetSidecars();
  const preHead = await getVaultHead();
  // 让实际的索引事务执行。提交前中断时仅跳过 Git，随后把状态还原到写 applied 前的现场。
  const commit = vi.spyOn(git, 'commitVaultChanges');
  if (mode === '提交前') commit.mockResolvedValueOnce(preHead);
  try {
    await commitPending({
      job: jobs.getJob(first.id)!, subject, emit: vi.fn(), cancelled: () => false,
      committed: { value: false }, pending: { entries: ['one', 'two'].map(slug => ({
        action: 'update', path: path(slug), content: content(slug) + '增补',
      })) },
    } as unknown as AgentContext, [], { links: [{ sourceId: snapshot.id, pageSlugs: ['two'] }], extraStagePaths: [] });
  } finally {
    commit.mockRestore();
  }
  const originalLinks = () => getSourceMetadata(original.id)?.linkedPages;
  expect(originalLinks()).toEqual(['old', 'one', 'two']);
  resetSidecars();
  const applied = mode.endsWith('applied');
  if (!applied) db.prepare("UPDATE operations SET status = 'pending', post_head = NULL WHERE job_id = ?").run(first.id);
  if (mode.startsWith('旧版')) db.prepare("DELETE FROM ingest_checkpoints WHERE kind = 'publication-links'").run();
  const slugs = (id: string) => db.prepare('SELECT page_slug FROM page_sources WHERE source_id = ? ORDER BY 1')
    .pluck().all(id);
  expect(slugs(original.id)).toEqual(['old', 'one', 'two']);
  expect(slugs(snapshot.id)).toEqual(['two']);
  const rolledBack = mode === '提交前';
  if (!applied) {
    const operationId = db.prepare('SELECT id FROM operations WHERE job_id = ?').pluck().get(first.id) as string;
    release = await acquireVaultLock();
    expect(await recoverLockedOperation(operationId)).toBe(rolledBack ? 'rolled-back' : 'rolled-forward');
    unlock();
    expect(originalLinks()).toEqual(rolledBack ? ['old', 'one'] : ['old', 'one', 'two']);
  }
  // 其他任务在补终态前已使用同一来源，恢复不得用旧稿中的列表覆盖它。
  if (!rolledBack) linkPageSource(subject.id, 'later', original.id);
  expire();
  if (!rolledBack) expect(await recoverInterruptedIngests(jobs.interruptedIngests())).toEqual([first.id]);
  expect(db.prepare("SELECT 1 FROM ingest_checkpoints WHERE kind = 'publication-links'").get()).toBeUndefined();
  const verify = () => {
    expect(slugs(original.id)).toEqual(rolledBack ? ['old', 'one'] : ['later', 'old', 'one', 'two']);
    expect(slugs(snapshot.id)).toEqual(rolledBack ? [] : ['two']);
  };
  verify();
  rebuildDatabaseFromVault();
  verify();
});

it('轮询到过期记录后又收到心跳，不夺取活跃轮次，也不清理仍要用于恢复的提交和断点', async () => {
  const { jobs, first, cs, checkpoints, applyChangeset, expire } = await setup();
  const { pruneOldOperations } = await import('../../db/repos/operations-repo');
  const { recoverInterruptedIngests } = await import('../ingest-recovery');
  const { completeJobWithEvent } = await import('../transition');
  await applyChangeset(cs);
  expire();
  const candidates = jobs.interruptedIngests();
  expect(candidates).toEqual([{ id: first.id, attempt: 1, operationId: cs.id }]);
  expect(pruneOldOperations(0)).toBe(0);
  expect(jobs.updateHeartbeat(first.id, 1)).toBe(true);
  expect(await recoverInterruptedIngests(candidates)).toEqual([]);
  expect(jobs.getJob(first.id)?.status).toBe('running');
  expect(completeJobWithEvent({ ...first, attemptCount: 0 }, {})).toBe(false);
  expect(checkpoints.getCheckpoints(first.id)).toHaveLength(2);
  expect(completeJobWithEvent(first, { commitSha: 'original' })).toBe(true);
  expect(checkpoints.getCheckpoints(first.id)).toEqual([]);
  expect(pruneOldOperations(0)).toBe(1);
});

it('唯一名额在等待同页时仍能恢复未提交的发布，回滚临时文件后才恢复写作', async () => {
  const { db, vault, jobs, first, cs, subject, worker, getVaultHead, acquireVaultLock, expire, unlock } = await setup();
  const { beginIngestPages } = await import('../../services/ingest-page-turns');
  const { createOverlayVault } = await import('../../agents/runtime/overlay-vault');
  const head = await getVaultHead();
  release = await acquireVaultLock();
  db.prepare(`INSERT INTO operations(id, job_id, subject_id, pre_head, changeset_json, status)
    VALUES (?, ?, ?, ?, ?, 'pending')`).run(cs.id, first.id, subject.id, head, JSON.stringify(cs.entries));
  mkdirSync(join(vault, 'wiki', subject.slug), { recursive: true });
  const article = join(vault, cs.entries[0].path);
  writeFileSync(article, '发布过程中尚未提交的正文');
  const second = jobs.enqueueJob('ingest', { subjectId: subject.id }, subject.id);
  const attempts: string[] = [];
  let waiting = false;
  worker.registerHandler('ingest', async job => {
    attempts.push(job.id + ':' + job.attemptCount);
    if (job.id === first.id) return {};
    const turns = beginIngestPages({
      job, subject, overlay: createOverlayVault({ subjectSlug: subject.slug }),
      cancelled: () => jobs.isCancelRequested(job.id, job.attemptCount),
    } as AgentContext, ['one'], new Map(), []);
    waiting = turns.blocked.size === 1;
    while (turns.blocked.size) await turns.wait();
    return { current: await turns.start(0) };
  });
  stop = worker.startWorker(15);
  await vi.waitFor(() => expect(waiting).toBe(true));
  expire();
  await new Promise(resolve => setTimeout(resolve, 300));
  expect(existsSync(article)).toBe(true);
  expect(jobs.getJob(first.id)?.attemptCount).toBe(1);
  unlock();
  await vi.waitFor(() => {
    expect(jobs.getJob(second.id)?.status).toBe('completed');
    expect(jobs.getJob(first.id)?.status).toBe('completed');
    expect(worker.runningJobCount()).toBe(0);
  }, { timeout: 3000 });
  expect(JSON.parse(jobs.getJob(second.id)!.resultJson!)).toEqual({ current: null });
  expect(existsSync(article)).toBe(false);
  expect(await getVaultHead()).toBe(head);
  expect(attempts).toEqual([second.id + ':1', first.id + ':2']);
  expect(db.prepare('SELECT status FROM operations').all()).toEqual([{ status: 'rolled-back' }]);
});
