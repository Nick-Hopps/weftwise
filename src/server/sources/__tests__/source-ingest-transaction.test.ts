import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;
let previousDatabasePath: string | undefined;
let previousVaultPath: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'source-ingest-tx-'));
  previousDatabasePath = process.env.DATABASE_PATH;
  previousVaultPath = process.env.VAULT_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  process.env.VAULT_PATH = join(dir, 'vault');
  vi.resetModules();
});

afterEach(() => {
  process.env.DATABASE_PATH = previousDatabasePath;
  process.env.VAULT_PATH = previousVaultPath;
  rmSync(dir, { recursive: true, force: true });
});

it('重建索引后网页仍可全文采集，预览、余文和分块不复制到 SQLite 元数据', async () => {
  const { getBySlug } = await import('../../db/repos/subjects-repo');
  const { getSource } = await import('../../db/repos/sources-repo');
  const { rebuildDatabaseFromVault } = await import('../../wiki/rebuild');
  const store = await import('../source-store');
  const { readUrlSourceIngestText } = await import('../source-reader');
  const subject = getBySlug('general')!;
  const { id } = store.saveUrlSource(subject, 'https://example.com/full');
  const text = 'z'.repeat(119_999) + '🧮 tail 18.1';
  store.updateUrlSourceReaderText(id, text);
  store.updateSourceChunks(id, [{ id: 'c0', text: '片段备份', heading: '', tokenCount: 4 }]);
  store.updateSourcePresentation(id, { title: '长网页' });
  expect(rebuildDatabaseFromVault().sourcesFound).toBe(1);
  const cached = getSource(id)!.metadataJson;
  expect(cached.length).toBeLessThan(1024);
  expect(JSON.parse(cached)).toMatchObject({ kind: 'url', originUrl: 'https://example.com/full', title: '长网页' });
  expect(cached).not.toMatch(/readerText|chunks|tail 18.1/);
  expect(readUrlSourceIngestText(id) === text).toBe(true);
});

describe('persistSourceAndEnqueueIngest', () => {
  it('在同一写事务中落地 source 与 pending ingest job', async () => {
    const subjectsRepo = await import('../../db/repos/subjects-repo');
    const { getRawDb } = await import('../../db/client');
    const {
      acquireSubjectWriteLease,
      persistSourceAndEnqueueIngest,
    } = await import('../source-ingest-transaction');
    const subject = subjectsRepo.getBySlug('general')!;
    const result = persistSourceAndEnqueueIngest({
      subject,
      lease: acquireSubjectWriteLease(subject.id),
      filename: 'a.md',
      content: '# A',
    });

    const sqlite = getRawDb();
    expect(sqlite.prepare(`SELECT id FROM sources WHERE id = ?`).get(result.sourceId)).toBeTruthy();
    const job = sqlite.prepare(`SELECT * FROM jobs WHERE id = ?`).get(result.job.id) as {
      type: string;
      status: string;
      subject_id: string;
      params_json: string;
    };
    expect(job).toMatchObject({ type: 'ingest', status: 'pending', subject_id: subject.id });
    expect(JSON.parse(job.params_json)).toMatchObject({
      sourceId: result.sourceId,
      filename: 'a.md',
      subjectId: subject.id,
    });
  });

  it('重复 identity 复用 canonical source 且只保留一个 sidecar', async () => {
    const subjectsRepo = await import('../../db/repos/subjects-repo');
    const { getRawDb } = await import('../../db/client');
    const tx = await import('../source-ingest-transaction');
    const subject = subjectsRepo.getBySlug('general')!;
    const lease = tx.acquireSubjectWriteLease(subject.id);
    const first = tx.persistSourceAndEnqueueIngest({
      subject,
      lease,
      filename: 'same.md',
      content: 'same',
    });
    const second = tx.persistSourceAndEnqueueIngest({
      subject,
      lease,
      filename: 'same.md',
      content: 'same',
    });

    expect(second.sourceId).toBe(first.sourceId);
    expect(second.job.id).toBe(first.job.id);
    expect((getRawDb().prepare(`SELECT COUNT(*) AS count FROM sources`).get() as { count: number }).count).toBe(1);
    expect(readdirSync(join(dir, 'vault', '.llm-wiki', 'sources', 'general'))).toEqual([
      `${first.sourceId}.json`,
    ]);
  });

  it('URL Source 与 pending job 原子落地且不创建 raw HTML', async () => {
    const subjectsRepo = await import('../../db/repos/subjects-repo');
    const { getRawDb } = await import('../../db/client');
    const tx = await import('../source-ingest-transaction');
    const subject = subjectsRepo.getBySlug('general')!;

    const result = tx.persistSourceAndEnqueueIngest({
      kind: 'url',
      subject,
      lease: tx.acquireSubjectWriteLease(subject.id),
      url: 'https://example.com/article',
    });

    const sqlite = getRawDb();
    const source = sqlite.prepare(`SELECT * FROM sources WHERE id = ?`).get(result.sourceId) as {
      filename: string;
      metadata_json: string;
    };
    expect(JSON.parse(source.metadata_json)).toMatchObject({
      kind: 'url',
      originUrl: 'https://example.com/article',
    });
    expect(existsSync(join(dir, 'vault', 'raw', 'general', source.filename))).toBe(false);
    expect(existsSync(join(
      dir,
      'vault',
      '.llm-wiki',
      'sources',
      'general',
      `${result.sourceId}.json`,
    ))).toBe(true);
    // originUrl 进 params：取原文失败会回滚 source 行，重试要靠它重建 source 再重抓。
    expect(JSON.parse(result.job.paramsJson)).toEqual({
      sourceId: result.sourceId,
      filename: source.filename,
      subjectId: subject.id,
      originUrl: 'https://example.com/article',
    });
  });

  it('prompt source：提示词写进 raw 文件、metadata 标 kind=prompt + topic，job 走单源旧参数', async () => {
    const subjectsRepo = await import('../../db/repos/subjects-repo');
    const { getRawDb } = await import('../../db/client');
    const { readFileSync } = await import('node:fs');
    const tx = await import('../source-ingest-transaction');
    const subject = subjectsRepo.getBySlug('general')!;

    const result = tx.persistSourceAndEnqueueIngest({
      kind: 'prompt',
      subject,
      lease: tx.acquireSubjectWriteLease(subject.id),
      topic: 'Rust async runtimes',
      prompt: '重点讲 Tokio 与 async-std 的调度模型差异。',
      jobParams: { remediationContext: { lintJobId: 'lint-1', findingIds: ['a'.repeat(64)], action: 'research' } },
    });

    const sqlite = getRawDb();
    const source = sqlite.prepare(`SELECT * FROM sources WHERE id = ?`).get(result.sourceId) as {
      filename: string;
      metadata_json: string;
    };
    expect(source.filename).toMatch(/^prompt-rust-async-runtimes-\d{8}-\d{4}\.md$/);
    expect(JSON.parse(source.metadata_json)).toMatchObject({
      kind: 'prompt',
      topic: 'Rust async runtimes',
      title: 'Rust async runtimes',
    });
    expect(readFileSync(join(dir, 'vault', 'raw', 'general', source.filename), 'utf-8'))
      .toBe('重点讲 Tokio 与 async-std 的调度模型差异。');
    expect(JSON.parse(result.job.paramsJson)).toEqual({
      sourceId: result.sourceId,
      filename: source.filename,
      subjectId: subject.id,
      remediationContext: { lintJobId: 'lint-1', findingIds: ['a'.repeat(64)], action: 'research' },
    });
  });

  it('reset 提升 epoch 后拒绝旧 lease，且不重建文件、source 或 job', async () => {
    const subjectsRepo = await import('../../db/repos/subjects-repo');
    const { getRawDb } = await import('../../db/client');
    const tx = await import('../source-ingest-transaction');
    const subject = subjectsRepo.getBySlug('general')!;
    const lease = tx.acquireSubjectWriteLease(subject.id);
    getRawDb().prepare(`UPDATE subjects SET mutation_epoch = mutation_epoch + 1 WHERE id = ?`).run(subject.id);

    expect(() => tx.persistSourceAndEnqueueIngest({
      subject,
      lease,
      filename: 'late.md',
      content: 'late',
    })).toThrow(/抓取期间变更/);
    expect((getRawDb().prepare(`SELECT COUNT(*) AS count FROM sources`).get() as { count: number }).count).toBe(0);
    expect((getRawDb().prepare(`SELECT COUNT(*) AS count FROM jobs`).get() as { count: number }).count).toBe(0);
    expect(existsSync(join(dir, 'vault', 'raw', 'general', 'late.md'))).toBe(false);
  });

  it('Subject 被删除后旧 lease 失效', async () => {
    const subjectsRepo = await import('../../db/repos/subjects-repo');
    const tx = await import('../source-ingest-transaction');
    const subject = subjectsRepo.create({ slug: 'doomed', name: 'Doomed' });
    const lease = tx.acquireSubjectWriteLease(subject.id);
    subjectsRepo.deleteWithContents(subject.id);

    expect(() => tx.persistSourceAndEnqueueIngest({
      subject,
      lease,
      filename: 'late.md',
      content: 'late',
    })).toThrow(/已不存在/);
  });
});

async function rawFixture() {
  const tx = await import('../source-ingest-transaction');
  const subjects = await import('../../db/repos/subjects-repo');
  const repo = await import('../../db/repos/sources-repo');
  const { getRawDb } = await import('../../db/client');
  const db = getRawDb();
  const subject = subjects.getBySlug('general')!;
  const raw = join(dir, 'vault', 'raw', subject.slug);
  const { getSourceMetadata, getRawSourceContent } = await import('../source-store');
  function upload(content: string, filename = '规则.md', force = false, target = subject) {
    return tx.persistSourceAndEnqueueIngest({
      subject: target, lease: tx.acquireSubjectWriteLease(target.id), filename, content, force,
    });
  }
  return { db, subject, subjects, repo, raw, upload, getSourceMetadata, getRawSourceContent };
}

it('每个同名版本单独可读，任一版重传复用。手工同名后缀和其他主题互不覆盖', async () => {
  const { upload, subjects, raw, repo, getSourceMetadata, getRawSourceContent } = await rawFixture();
  const a = upload('甲');
  const manual = upload('另一份', '规则-v2.md');
  const b = upload('乙');
  expect(JSON.parse(b.job.paramsJson).filename).toBe('规则-v3.md');
  for (const [saved, filename, content] of [
    [a, '规则.md', '甲'], [manual, '规则-v2.md', '另一份'], [b, '规则-v3.md', '乙'],
  ] as const) {
    expect(repo.getSource(saved.sourceId)?.filename).toBe(filename);
    expect(getSourceMetadata(saved.sourceId)?.filename).toBe(filename);
    expect(getRawSourceContent('general', filename)).toBe(content);
  }
  expect(upload('甲').sourceId).toBe(a.sourceId);
  expect(upload('乙').sourceId).toBe(b.sourceId);
  expect(upload('乙', '规则-v3.md').sourceId).not.toBe(b.sourceId);
  const other = upload('乙', '规则.md', false, subjects.create({ slug: 'other', name: 'Other' }));
  expect(other.sourceId).not.toBe(b.sourceId);
  expect(repo.getSource(other.sourceId)?.filename).toBe('规则.md');
  expect(readdirSync(raw)).toHaveLength(4);
});

it('后置入队异常只清理新版本，长文件名保留扩展名', async () => {
  const { upload, raw, db, repo } = await rawFixture();
  const name = '书'.repeat(83) + '.pdf';
  upload('a', name);
  db.exec("CREATE TRIGGER stop BEFORE INSERT ON jobs BEGIN SELECT RAISE(ABORT, 'blocked'); END");
  expect(() => upload('b', name)).toThrow('blocked');
  expect(readdirSync(raw)).toEqual([name]);
  db.exec('DROP TRIGGER stop');
  const b = upload('b', name);
  const file = repo.getSource(b.sourceId)!.filename;
  expect(Buffer.byteLength(file)).toBeLessThanOrEqual(255);
  expect(file).toMatch(/-v2\.pdf$/);
  expect(upload('b', name).job.id).toBe(b.job.id);
});

it('失败和仅关联元页面允许重建，成功且有知识页则复用，显式重采仍复用在途', async () => {
  const { upload, db, repo, subject } = await rawFixture();
  const a = upload('正文');
  db.prepare("UPDATE jobs SET status='running' WHERE id=?").run(a.job.id);
  expect(upload('正文', undefined, true).job.id).toBe(a.job.id);
  db.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(a.job.id);
  const b = upload('正文');
  expect(b.job.id).not.toBe(a.job.id);
  function link(slug: string, tags: string) {
    db.prepare(`INSERT INTO pages(subject_id,slug,title,path,summary,content_hash,tags,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(subject.id,slug,slug,slug+'.md','','hash',tags,'now','now');
    repo.linkPageSource(subject.id,slug,a.sourceId);
  }
  link('index', '["meta"]');
  db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(b.job.id);
  const c = upload('正文');
  expect(c.job.id).not.toBe(b.job.id);
  link('book', '[]');
  db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(c.job.id);
  db.prepare("UPDATE sources SET parsed_at='kept' WHERE id=?").run(a.sourceId);
  expect(upload('正文')).toMatchObject({ reused: 'completed', job: { id: c.job.id } });
  expect(repo.getSource(a.sourceId)?.parsedAt).toBe('kept');
  const d = upload('正文', undefined, true);
  expect(d.job.id).not.toBe(c.job.id);
  expect(upload('正文')).toMatchObject({ reused: 'active', job: { id: d.job.id } });
});

it('旧平铺原文重传复用在途任务', async () => {
  const { upload, raw } = await rawFixture();
  const { renameSync } = await import('node:fs');
  const original = upload('v1', 'legacy.md');
  renameSync(join(raw, 'legacy.md'), join(raw, '..', 'legacy.md'));
  expect(upload('v1', 'legacy.md').job.id).toBe(original.job.id);
});

it('旧链接即使具有同名原始字节也不能接管普通上传', async () => {
  const { upload, subject } = await rawFixture();
  const { saveRawSource } = await import('../source-store');
  const old = saveRawSource(subject, 'web.md', 'v1', { originUrl: 'https://example.org' });
  expect(upload('v1', 'web.md').sourceId).not.toBe(old.id);
});

it('URL 两条事务失败均不删除别的来源持有的同名文件', async () => {
  const { upload, subject, getRawSourceContent } = await rawFixture();
  const tx = await import('../source-ingest-transaction');
  const url = 'https://example.org/news';
  const { filename } = (await import('../url-source')).createUrlSourceIdentity(url);
  upload('existing', filename);
  const fail = () => { throw new Error('stop'); };
  const input = { url, subject, lease: tx.acquireSubjectWriteLease(subject.id) };
  expect(() => tx.persistSourceAndEnqueueIngest({
    ...input, kind: 'url', transactionHooks: { afterEnqueue: fail },
  })).toThrow('stop');
  expect(getRawSourceContent(subject.slug, filename)).toBe('existing');
  expect(() => tx.persistUrlSourceOnly({
    ...input, transactionHooks: { afterPersist: fail },
  })).toThrow('stop');
  expect(getRawSourceContent(subject.slug, filename)).toBe('existing');
});

it('核查快照可重建网址和标题，保留本地 Markdown 身份，不会当成要重抓的 URL 来源', async () => {
  const { getBySlug } = await import('../../db/repos/subjects-repo');
  const { getSource } = await import('../../db/repos/sources-repo');
  const { rebuildDatabaseFromVault } = await import('../../wiki/rebuild');
  const { saveRawSource } = await import('../source-store');
  const { readUrlSourceReference } = await import('../url-source');
  const { readSourceDocuments } = await import('../source-reader');
  const subject = getBySlug('general')!;
  const url = 'https://example.org/claim';
  const body = '# 勘误\n\nSource: ' + url + '\n\n实际数据。';
  const save = () => saveRawSource(subject, 'web-errata.md', body, { presentation: { title: '勘误' }, snapshotUrl: url });
  const first = save();
  expect(save().id).toBe(first.id);
  expect(rebuildDatabaseFromVault().sourcesFound).toBe(1);
  const source = getSource(first.id)!;
  expect(JSON.parse(source.metadataJson)).toMatchObject({ snapshotUrl: url, title: '勘误' });
  expect(readUrlSourceReference(source)).toBeNull();
  expect(readSourceDocuments(subject, [source])[0]).toMatchObject({ format: 'markdown', text: body });
});

it('简报主题含网址时，页面来源只显示安全标题和时间，仍可找到原件', async () => {
  const { getBySlug } = await import('../../db/repos/subjects-repo');
  const { getSource, linkPageSource } = await import('../../db/repos/sources-repo');
  const { writeVaultFiles } = await import('../../wiki/wiki-store');
  const { indexTouchedPages } = await import('../../wiki/indexer');
  const { readPageSourceInfo } = await import('../source-reader');
  const { persistSourceAndEnqueueIngest, acquireSubjectWriteLease } = await import('../source-ingest-transaction');
  const { readFileSync } = await import('node:fs');
  const subject = getBySlug('general')!;
  const topic = '解析 https://a.example/guide?token=private';
  const prompt = '说明这一节的范围。';
  const { sourceId } = persistSourceAndEnqueueIngest({
    kind: 'prompt', subject, lease: acquireSubjectWriteLease(subject.id), topic, prompt,
  });
  const { filename } = getSource(sourceId)!;
  expect(filename).toContain('guidetokenprivate');
  writeVaultFiles([{ path: 'wiki/general/entry.md', content: '说明。' }]);
  indexTouchedPages(subject.id, ['entry']);
  expect(linkPageSource(subject.id, 'entry', sourceId)).toBe(true);
  for (const declared of [[], [filename], ['raw/general/' + filename, topic]]) {
    const rows = readPageSourceInfo(subject, 'entry', declared);
    expect(rows).toEqual([{
      kind: 'prompt', id: sourceId, name: expect.stringMatching(/^prompt-\d{8}-\d{4}\.md$/),
      title: '解析 https://a.example/guide…',
    }]);
    expect(JSON.stringify(rows)).not.toMatch(/token|private/);
  }
  expect(readFileSync(join(dir, 'vault', 'raw', 'general', filename), 'utf8')).toBe(prompt);
});
