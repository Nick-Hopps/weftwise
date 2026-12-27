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
  expect(jobs.deferIngestPublication(first.id, 0, { message: 'late', action: 'fail', retryDelay: 0 })).toBe(false);
  expect(jobs.interruptedIngests()).toEqual([]);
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

it('提交历史暂时不可查时保留 pending，恢复查询后只补成功，不执行原重试', async () => {
  const { db, jobs, first, cs, checkpoints, applyChangeset, getVaultHead } = await setup();
  const { recoverInterruptedIngests } = await import('../ingest-recovery');
  const before = await getVaultHead();
  const committed = await applyChangeset(cs);
  // 模拟前一个对象暂不可读。此时 git log <preHead>..HEAD 失败，读取 HEAD 仍然成功。
  db.prepare("UPDATE operations SET status = 'pending', post_head = NULL, pre_head = ? WHERE id = ?")
    .run('0'.repeat(40), cs.id);
  expect(jobs.deferIngestPublication(first.id, 1, { message: 'retry later', action: 'retry', retryDelay: 0 })).toBe(true);
  const lookup = () => db.prepare('SELECT status FROM operations WHERE id = ?').pluck().get(cs.id);
  const poll = () => recoverInterruptedIngests(jobs.interruptedIngests());
  const error = await poll().catch(reason => reason);
  expect(lookup()).toBe('pending');
  expect(error).toBeInstanceOf(Error);
  expect(await getVaultHead()).toBe(committed.postHead);
  expect(jobs.getJob(first.id)?.status).toBe('running');
  expect(jobs.getJobEvents(first.id)).toEqual([]);
  expect(checkpoints.getCheckpoints(first.id)).toHaveLength(2);
  expect(jobs.claimNextJob('ingest')).toBeNull();
  db.prepare('UPDATE operations SET pre_head = ? WHERE id = ?').run(before, cs.id);
  expect(await poll()).toEqual([first.id]);
  expect(lookup()).toBe('applied');
  expect(jobs.getJob(first.id)).toMatchObject({ status: 'completed', attemptCount: 1 });
  expect(jobs.getJobEvents(first.id).map(event => event.type)).toEqual(['job:completed']);
  expect(checkpoints.getCheckpoints(first.id)).toEqual([]);
  expect(await getVaultHead()).toBe(committed.postHead);
});

it.each(['暂存前', '已提交', '其他写者先回滚'])('Git %s出错且同步补偿失败，先恢复发布再写入唯一终态', async mode => {
  const { db, vault, jobs, first, cs, worker, checkpoints, applyChangeset, getVaultHead, acquireVaultLock, expire, unlock } = await setup();
  const { acquireVaultWriteLock } = await import('../../wiki/vault-mutex');
  const committed = mode === '已提交';
  const before = await getVaultHead();
  const gitLock = join(vault, '.git', committed ? 'HEAD.lock' : 'index.lock');
  const lookup = () => db.prepare('SELECT status FROM operations WHERE id = ?').pluck().get(cs.id);
  const files = () => existsSync(join(vault, cs.entries[0].path));
  const pages = () => db.prepare('SELECT count(*) FROM pages').pluck().get();
  if (committed) {
    // Git 已写入后才创建引用锁，同时让 applied 登记失败，阻止同步补偿重置 HEAD。
    db.function('block_reset', () => { writeFileSync(gitLock, 'busy'); return 1; });
    db.exec(`CREATE TRIGGER block_applied BEFORE UPDATE OF status ON operations
      WHEN NEW.status = 'applied' BEGIN SELECT block_reset(); SELECT RAISE(ABORT, 'applied blocked'); END`);
  } else {
    writeFileSync(gitLock, 'busy');
  }
  expire();
  const handler = vi.fn(async () => {
    try {
      await applyChangeset(cs, { ingest: true, links: [], linkPageSource: () => false, updateSourcePageLinks: vi.fn() });
      return {};
    } finally {
      release = await acquireVaultLock();
    }
  });
  worker.registerHandler('ingest', handler);
  stop = worker.startWorker(20);
  await vi.waitFor(() => {
    expect(handler).toHaveBeenCalledOnce();
    expect(worker.runningJobCount()).toBe(0);
  }, { timeout: 3000 });
  const head = await getVaultHead();
  expect(head !== before).toBe(committed);
  expect(lookup()).toBe('pending');
  expect(files()).toBe(true);
  expect(pages()).toBe(3);
  expect(jobs.getJob(first.id)?.status).toBe('running');
  expect(jobs.getJobEvents(first.id)).toEqual([]);
  expect(jobs.interruptedIngests()).toEqual([{ id: first.id, attempt: 2, operationId: cs.id }]);
  expect(jobs.claimNextJob('ingest')).toBeNull();
  if (committed) db.exec('DROP TRIGGER block_applied');
  rmSync(gitLock);
  if (mode === '其他写者先回滚') {
    stop();
    unlock();
    const releaseWriter = await acquireVaultWriteLock();
    releaseWriter();
    expect(lookup()).toBe('rolled-back');
    expect(jobs.reclaimExpiredJobs()).toBe(0);
    expect(jobs.claimNextJob('ingest')).toBeNull();
    stop = worker.startWorker(20);
  } else unlock();
  await vi.waitFor(() => {
    expect(jobs.getJob(first.id)?.status).toBe(committed ? 'completed' : 'failed');
    expect(worker.runningJobCount()).toBe(0);
  }, { timeout: 3000 });
  expect(lookup()).toBe(committed ? 'applied' : 'rolled-back');
  expect(files()).toBe(committed);
  expect(pages()).toBe(committed ? 3 : 0);
  expect(await getVaultHead()).toBe(head);
  expect(handler).toHaveBeenCalledOnce();
  const final = jobs.getJob(first.id)!;
  expect(final.attemptCount).toBe(2);
  expect(jobs.getJobEvents(first.id).map(event => event.type)).toEqual([committed ? 'job:completed' : 'job:failed']);
  expect(jobs.interruptedIngests()).toEqual([]);
  expect(checkpoints.getCheckpoints(first.id)).toHaveLength(committed ? 0 : 2);
  if (committed) expect(JSON.parse(final.resultJson!).commitSha).toBe(head);
  else expect(JSON.parse(final.resultJson!).error.message).toContain('index.lock');
});

it.each(['cancelled', 'retry'] as const)('未决操作回滚后仅执行一次原定的 %s 处置，清除恢复标记', async action => {
  const { db, jobs, first, cs, checkpoints } = await setup();
  const { recoverInterruptedIngests } = await import('../ingest-recovery');
  db.prepare(`INSERT INTO operations (id, job_id, subject_id, pre_head, changeset_json, status)
    VALUES (?, ?, ?, '', '[]', 'pending')`).run(cs.id, first.id, first.subjectId);
  expect(jobs.deferIngestPublication(first.id, 1, {
    message: 'interrupted', action, retryDelay: action === 'retry' ? 5000 : 0,
  })).toBe(true);
  db.prepare("UPDATE operations SET status = 'rolled-back' WHERE id = ?").run(cs.id);
  if (action === 'retry') {
    expect(jobs.interruptedIngests()).toEqual([]);
    expect(jobs.claimNextJob('ingest')).toBeNull();
    db.prepare("UPDATE jobs SET lease_expires_at = '2000' WHERE id = ?").run(first.id);
  }
  const candidates = jobs.interruptedIngests();
  expect(candidates).toEqual([{ id: first.id, attempt: 1, operationId: cs.id }]);
  expect(await recoverInterruptedIngests(candidates)).toEqual(action === 'retry' ? [] : [first.id]);
  expect(await recoverInterruptedIngests(candidates)).toEqual([]);
  expect(jobs.interruptedIngests()).toEqual([]);
  expect(jobs.getJobEvents(first.id).map(event => event.type)).toEqual([action === 'retry' ? 'job:retrying' : 'job:cancelled']);
  expect(checkpoints.getCheckpoints(first.id)).toHaveLength(2);
  if (action === 'retry') {
    expect(jobs.getJob(first.id)?.resultJson).toBeNull();
    expect(jobs.claimNextJob('ingest')).toMatchObject({ id: first.id, attemptCount: 2 });
  } else {
    expect(jobs.isCancelledResult(jobs.getJob(first.id)!.resultJson)).toBe(true);
    expect(jobs.claimNextJob('ingest')).toBeNull();
  }
});

it('已提交后清理断点失败，放回发布恢复队列，仅补一次成功终态', async () => {
  const { db, jobs, first, cs, worker, checkpoints, applyChangeset, getVaultHead, acquireVaultLock, expire, unlock } = await setup();
  db.exec(`CREATE TRIGGER block_content_cleanup BEFORE DELETE ON ingest_checkpoints
    WHEN OLD.kind = 'plan' BEGIN SELECT RAISE(ABORT, 'terminal cleanup blocked'); END`);
  expire();
  const handler = vi.fn(async () => {
    const committed = await applyChangeset(cs);
    // 暂时挡住恢复，验证错误发生后没有窗口让普通领取、失败或取消覆盖发布结果。
    release = await acquireVaultLock();
    return { commitSha: committed.postHead };
  });
  worker.registerHandler('ingest', handler);
  stop = worker.startWorker(15);
  await vi.waitFor(() => {
    expect(handler).toHaveBeenCalledOnce();
    expect(worker.runningJobCount()).toBe(0);
  }, { timeout: 3000 });
  expect(db.prepare('SELECT status FROM operations WHERE id = ?').get(cs.id)).toEqual({ status: 'applied' });
  expect(jobs.getJob(first.id)?.status).toBe('running');
  expect(jobs.interruptedIngests()).toEqual([{ id: first.id, attempt: 2, operationId: cs.id }]);
  expect(jobs.claimNextJob('ingest')).toBeNull();
  expect(checkpoints.getCheckpoints(first.id)).toHaveLength(2);
  expect(jobs.getJobEvents(first.id).filter(event => event.type.startsWith('job:'))).toEqual([]);
  db.exec('DROP TRIGGER block_content_cleanup');
  unlock();
  await vi.waitFor(() => {
    expect(jobs.getJob(first.id)?.status).toBe('completed');
    expect(worker.runningJobCount()).toBe(0);
  }, { timeout: 3000 });
  const completed = jobs.getJob(first.id)!;
  expect(completed.attemptCount).toBe(2);
  expect(handler).toHaveBeenCalledOnce();
  expect(JSON.parse(completed.resultJson!)).toMatchObject({
    commitSha: await getVaultHead(), pagesBySource: { a: ['one'], b: ['two'] },
  });
  expect(jobs.getJobEvents(first.id).map(event => event.type)).toEqual(['job:completed']);
  expect(checkpoints.getCheckpoints(first.id)).toEqual([]);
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
  const commitToGit = git.commitVaultChanges;
  let receipt: { key: string; data_json: string } | undefined;
  const commit = vi.spyOn(git, 'commitVaultChanges').mockImplementationOnce(async (message, paths) => {
    receipt = db.prepare("SELECT key, data_json FROM ingest_checkpoints WHERE job_id = ? AND kind = 'publication-links'")
      .get(first.id) as typeof receipt;
    return mode === '提交前' ? preHead : commitToGit(message, paths);
  });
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
  expect(receipt).toBeDefined();
  expect(db.prepare("SELECT 1 FROM ingest_checkpoints WHERE kind = 'publication-links'").get()).toBeUndefined();
  // 模拟中断到刷新侧车之前，连同文件一起还原刚才从实际索引事务截取的补偿清单。
  if (!mode.startsWith('旧版')) {
    db.prepare(`INSERT INTO ingest_checkpoints(job_id, kind, key, data_json, created_at)
      VALUES (?, 'publication-links', ?, ?, 'now')`).run(first.id, receipt!.key, receipt!.data_json);
  }
  resetSidecars();
  const applied = mode.endsWith('applied');
  if (!applied) db.prepare("UPDATE operations SET status = 'pending', post_head = NULL WHERE job_id = ?").run(first.id);
  const slugs = (id: string) => db.prepare('SELECT page_slug FROM page_sources WHERE source_id = ? ORDER BY 1')
    .pluck().all(id);
  expect(slugs(original.id)).toEqual(['old', 'one', 'two']);
  expect(slugs(snapshot.id)).toEqual(['two']);
  const rolledBack = mode === '提交前';
  if (applied) {
    // 停机先执行 db:rebuild 必须保留数据库里的最新关联，旧版 applied 也要保护。
    expect(() => rebuildDatabaseFromVault()).toThrow(/recovery is pending/i);
    expect(slugs(snapshot.id)).toEqual(['two']);
  }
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

it.each([false, true])('另一个页面先拿到写锁也必须先恢复上个任务（已提交 %s）', async committed => {
  const { db, subject, cs, applyChangeset, getVaultHead, vault } = await setup();
  const { createChangeset } = await import('../../wiki/wiki-transaction');
  const { writeVaultFiles } = await import('../../wiki/wiki-store');
  const { commitVaultChanges, getVaultGit } = await import('../../git/git-service');
  const git = getVaultGit();
  const head = await getVaultHead();
  db.prepare(`INSERT INTO operations(id, job_id, subject_id, pre_head, changeset_json, status)
    VALUES (?, ?, ?, ?, ?, 'pending')`).run(cs.id, cs.jobId, subject.id, head, JSON.stringify(cs.entries));
  writeVaultFiles(cs.entries.map(({ path, content }) => ({ path, content: content! })));
  const paths = cs.entries.map(entry => entry.path);
  await git.add(paths);
  const previous = committed ? await commitVaultChanges('[cs:' + cs.id + ']', paths) : head;

  // 首个任务的租约仍有效，但写锁已经释放。此时普通写入不能夹带上个任务的暂存页。
  const other = { ...cs.entries[0], path: 'wiki/' + subject.slug + '/independent.md' };
  const result = await applyChangeset(createChangeset('other', subject, [other]));
  expect(await git.diff(['--name-only', previous, result.postHead!])).toBe(other.path + '\n');
  expect(existsSync(join(vault, paths[0]))).toBe(committed);
  expect(db.prepare('SELECT status, post_head FROM operations WHERE id = ?').get(cs.id)).toEqual({
    status: committed ? 'applied' : 'rolled-back', post_head: committed ? previous : null,
  });
});

it.each(['文件清理', '重建索引'])('回滚期间%s失败仍保持 pending 和来源清单，故障解除后可再次恢复', async stage => {
  const { subject, cs, applyChangeset, vault, db, checkpoints } = await setup();
  const { saveRawSource, updateSourcePageLinks } = await import('../../sources/source-store');
  const { linkPageSource, unlinkPageSource } = await import('../../db/repos/sources-repo');
  const { acquireVaultWriteLock } = await import('../../wiki/vault-mutex');
  const git = await import('../../git/git-service');
  const index = await import('../../wiki/indexer');
  const source = saveRawSource(subject, 'new.md', '必须回滚');
  const failure = new Error(stage === '文件清理' ? 'EACCES' : 'SQLITE_BUSY');
  const commit = vi.spyOn(git, 'commitVaultChanges').mockImplementationOnce(async (_, files) => {
    await git.getVaultGit().add(files!);
    if (stage === '文件清理') vi.spyOn(git, 'cleanUntrackedPaths').mockRejectedValueOnce(failure);
    else vi.spyOn(index, 'indexTouchedPages').mockImplementationOnce(() => { throw failure; });
    throw new Error('commit failed');
  });
  const status = () => db.prepare('SELECT status FROM operations WHERE id = ?').pluck().get(cs.id);
  try {
    await expect(applyChangeset(cs, {
      ingest: true, links: [{ sourceId: source.id, pageSlugs: ['one'] }],
      linkPageSource, unlinkPageSource, updateSourcePageLinks,
    })).rejects.toBe(failure);
    expect(status()).toBe('pending');
    expect(checkpoints.getIngestPublication(cs.jobId, cs.id)?.inserted).toHaveLength(1);
  } finally {
    commit.mockRestore();
    vi.restoreAllMocks();
  }
  const release = await acquireVaultWriteLock();
  release();
  expect(status()).toBe('rolled-back');
  expect(checkpoints.getIngestPublication(cs.jobId, cs.id)).toBeUndefined();
  expect(existsSync(join(vault, cs.entries[0].path))).toBe(false);
  expect(db.prepare("SELECT 1 FROM pages WHERE slug = 'one'").get()).toBeUndefined();
  expect(db.prepare('SELECT 1 FROM page_sources WHERE source_id = ?').get(source.id)).toBeUndefined();
  expect(await git.listStagedVaultFiles()).toEqual([]);
});

it('旧版发布在 git add 后中断，下一笔提交不夹带新增或复用的核查快照，原件均保留', async () => {
  const { db, subject, cs, applyChangeset, getVaultHead, vault } = await setup();
  const { createChangeset } = await import('../../wiki/wiki-transaction');
  const { writeVaultFiles } = await import('../../wiki/wiki-store');
  const { getVaultGit, listStagedVaultFiles } = await import('../../git/git-service');
  const { linkPageSource, recordIngestSnapshots } = await import('../../db/repos/sources-repo');
  const { saveRawSource } = await import('../../sources/source-store');
  const snapshots = ['新增', '复用'].map(name => saveRawSource(subject, name + '.md', name));
  recordIngestSnapshots(cs.jobId, snapshots.map(({ id, filename }, i) => ({ id, filename, created: !i })));
  for (const snapshot of snapshots) {
    linkPageSource(subject.id, 'one', snapshot.id);
    linkPageSource(subject.id, 'published', snapshot.id);
  }
  const extras = snapshots.flatMap(source => [
    'raw/' + subject.slug + '/' + source.filename,
    '.llm-wiki/sources/' + subject.slug + '/' + source.id + '.json',
  ]);
  const head = await getVaultHead();
  db.prepare(`INSERT INTO operations(id, job_id, subject_id, pre_head, changeset_json, status)
    VALUES (?, ?, ?, ?, ?, 'pending')`).run(cs.id, cs.jobId, subject.id, head, JSON.stringify(cs.entries));
  writeVaultFiles(cs.entries.map(({ path, content }) => ({ path, content: content! })));
  const git = getVaultGit();
  await git.add([...cs.entries.map(entry => entry.path), ...extras]);
  expect(await listStagedVaultFiles()).toEqual(expect.arrayContaining(extras));
  const other = { ...cs.entries[0], path: 'wiki/' + subject.slug + '/independent.md' };
  const result = await applyChangeset(createChangeset('other', subject, [other]));
  expect(await git.diff(['--name-only', head, result.postHead!])).toBe(other.path + '\n');
  expect(await listStagedVaultFiles()).toEqual([]);
  for (const file of extras) expect(existsSync(join(vault, file))).toBe(true);
  expect(db.prepare('SELECT page_slug FROM page_sources').pluck().all()).toEqual(['published', 'published']);
});

it('回滚已暂存的采集保留独立来源的关联、原件和其他任务的侧车', async () => {
  const { subject, cs, applyChangeset, getVaultHead, vault, db } = await setup();
  const { createChangeset } = await import('../../wiki/wiki-transaction');
  const { getSourceMetadata, saveRawSource, updateSourcePageLinks } = await import('../../sources/source-store');
  const { linkPageSource, unlinkPageSource } = await import('../../db/repos/sources-repo');
  const { rebuildDatabaseFromVault } = await import('../../wiki/rebuild');
  const git = await import('../../git/git-service');
  const earlier = saveRawSource(subject, 'earlier.md', '其他任务的已发布快照');
  const fresh = saveRawSource(subject, 'fresh.md', '暂存后中断的快照');
  const paths = (source: typeof fresh) => [
    'raw/' + subject.slug + '/' + source.filename,
    '.llm-wiki/sources/' + subject.slug + '/' + source.id + '.json',
  ];
  // 真实提交跟踪的是初始侧车，linkedPages 在提交之后才会补写。
  await applyChangeset(createChangeset('earlier', subject, [{
    ...cs.entries[0], path: 'wiki/' + subject.slug + '/earlier.md',
  }]), {
    links: [{ sourceId: earlier.id, pageSlugs: ['earlier'] }], extraStagePaths: paths(earlier),
    linkPageSource, unlinkPageSource, updateSourcePageLinks,
  });
  expect(getSourceMetadata(earlier.id)?.linkedPages).toEqual(['earlier']);
  const head = await getVaultHead();
  const commit = vi.spyOn(git, 'commitVaultChanges').mockImplementationOnce(async (_, files) => {
    await git.getVaultGit().add(files!);
    throw new Error('after git add');
  });
  try {
    await expect(applyChangeset(cs, {
      ingest: true, links: [{ sourceId: fresh.id, pageSlugs: ['one'] }], extraStagePaths: paths(fresh),
      linkPageSource, unlinkPageSource, updateSourcePageLinks,
    })).rejects.toThrow('after git add');
  } finally {
    commit.mockRestore();
  }

  expect(await getVaultHead()).toBe(head);
  expect(await git.listStagedVaultFiles()).toEqual([]);
  expect(existsSync(join(vault, cs.entries[0].path))).toBe(false);
  expect.soft(getSourceMetadata(earlier.id)?.linkedPages).toEqual(['earlier']);
  for (const path of paths(fresh)) expect.soft(existsSync(join(vault, path))).toBe(true);
  rebuildDatabaseFromVault();
  expect(db.prepare('SELECT source_id, page_slug FROM page_sources').all())
    .toEqual([{ source_id: earlier.id, page_slug: 'earlier' }]);
});

it('写来源文件失败后仍保留补写清单，恢复前禁止从旧文件清空关联', async () => {
  const { first, subject, cs, checkpoints, applyChangeset, db } = await setup();
  const fs = (await import('node:fs')).default;
  const { saveRawSource, refreshSourcePageLinks, getSourceMetadata } = await import('../../sources/source-store');
  const { linkPageSource, unlinkPageSource } = await import('../../db/repos/sources-repo');
  const { rebuildDatabaseFromVault } = await import('../../wiki/rebuild');
  const { acquireVaultWriteLock } = await import('../../wiki/vault-mutex');
  const { completeJobWithEvent } = await import('../transition');
  const { pruneOldOperations } = await import('../../db/repos/operations-repo');
  const source = saveRawSource(subject, 'unwritable.md', '补写侧车');
  const onWarning = vi.fn(() => { throw new Error('logging unavailable'); });
  const rename = fs.renameSync;
  const fail = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (String(to).endsWith(source.id + '.json')) throw new Error('sidecar unavailable');
    rename(from, to);
  });
  try {
    const committed = await applyChangeset(cs, {
      ingest: true, links: [{ sourceId: source.id, pageSlugs: ['one'] }], linkPageSource, unlinkPageSource,
      updateSourcePageLinks: id => refreshSourcePageLinks(subject.id, id), onWarning,
    });
    expect(completeJobWithEvent(first, { commitSha: committed.postHead })).toBe(true);
    expect(getSourceMetadata(source.id)?.linkedPages).toBeUndefined();
    expect(onWarning).toHaveBeenCalledOnce();
    expect(checkpoints.getCheckpoints(first.id).map(cp => cp.kind)).toEqual(['publication-links']);
    expect(pruneOldOperations(0)).toBe(0);
    const release = await acquireVaultWriteLock();
    release();
    expect(checkpoints.getCheckpoints(first.id).map(cp => cp.kind)).toEqual(['publication-links']);
    expect(() => rebuildDatabaseFromVault()).toThrow(/recovery is pending/i);
    expect(db.prepare("SELECT page_slug FROM page_sources").pluck().all()).toEqual(['one']);
  } finally {
    fail.mockRestore();
  }
  const unlock = await acquireVaultWriteLock();
  unlock();
  expect(getSourceMetadata(source.id)?.linkedPages).toEqual(['one']);
  expect(checkpoints.getCheckpoints(first.id)).toEqual([]);
  expect(rebuildDatabaseFromVault().pageSourceLinksRestored).toBe(1);
  expect(pruneOldOperations(0)).toBe(1);
});

it.each(['applied', 'pending'])('轮询已发布任务前先撤销其他未过期任务的临时关联（%s）', async status => {
  const { db, jobs, subject, first, cs, checkpoints, applyChangeset, acquireVaultLock, unlock, expire } = await setup();
  const { saveRawSource, updateSourcePageLinks, getSourceMetadata } = await import('../../sources/source-store');
  const { linkPageSource, unlinkPageSource } = await import('../../db/repos/sources-repo');
  const { recoverInterruptedIngests } = await import('../ingest-recovery');
  const { rebuildDatabaseFromVault } = await import('../../wiki/rebuild');
  const source = saveRawSource(subject, 'shared.md', '共同引用的核查网页');
  const params = { subjectId: subject.id, webSnapshots: { [source.id]: source.filename } };
  db.prepare('UPDATE jobs SET params_json = ? WHERE id = ?').run(JSON.stringify(params), first.id);
  const committed = await applyChangeset(cs, {
    ingest: true, links: [{ sourceId: source.id, pageSlugs: ['one'] }],
    linkPageSource, unlinkPageSource, updateSourcePageLinks,
  });
  jobs.enqueueJob('ingest', params, subject.id);
  const second = jobs.claimNextJob('ingest')!;
  // 另一个进程在同一核查来源上插入关联后中断。它的锁已过期，任务租约仍有效。
  const entries = [{ ...cs.entries[1], action: 'update' }];
  db.prepare(`INSERT INTO operations(id, job_id, subject_id, pre_head, changeset_json, status)
    VALUES ('uncommitted', ?, ?, ?, ?, 'pending')`)
    .run(second.id, subject.id, committed.postHead, JSON.stringify(entries));
  linkPageSource(subject.id, 'two', source.id);
  checkpoints.recordIngestPublication(second.id, 'uncommitted', {
    sourceIds: [source.id], inserted: [{ sourceId: source.id, pageSlug: 'two' }],
  });
  if (status === 'pending') {
    // 旧版可能留下多条未决操作。即便先前滚成功的那一条，也不能提前消费补写清单。
    const { recoverLockedOperation } = await import('../../wiki/recovery');
    db.prepare("UPDATE operations SET status = 'pending', post_head = NULL WHERE id = ?").run(cs.id);
    checkpoints.recordIngestPublication(first.id, cs.id, {
      sourceIds: [source.id], inserted: [{ sourceId: source.id, pageSlug: 'one' }],
    });
    release = await acquireVaultLock();
    expect(await recoverLockedOperation(cs.id)).toBe('rolled-forward');
    unlock();
    expect(getSourceMetadata(source.id)?.linkedPages).toEqual(['one']);
    expect(checkpoints.getIngestPublication(first.id, cs.id)).toBeDefined();
  }
  expire();
  const candidates = jobs.interruptedIngests();
  expect(candidates.map(job => job.id)).toEqual([first.id]);
  expect(await recoverInterruptedIngests(candidates)).toEqual([first.id]);
  expect(getSourceMetadata(source.id)?.linkedPages).toEqual(['one']);
  expect(checkpoints.getIngestPublication(first.id, cs.id)).toBeUndefined();
  expect(jobs.getJob(second.id)).toMatchObject({ status: 'running', attemptCount: 1 });
  expect(db.prepare("SELECT status FROM operations WHERE id = 'uncommitted'").pluck().get()).toBe('rolled-back');
  expect(rebuildDatabaseFromVault().pageSourceLinksRestored).toBe(1);
  expect(db.prepare('SELECT page_slug FROM page_sources').pluck().all()).toEqual(['one']);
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
