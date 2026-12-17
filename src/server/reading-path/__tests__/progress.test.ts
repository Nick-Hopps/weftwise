import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ReadingWrite, Subject } from '@/lib/contracts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'read-lifecycle-'));
  vi.stubEnv('VAULT_PATH', join(dir, 'vault'));
  vi.stubEnv('DATABASE_PATH', join(dir, 'wiki.db'));
  vi.resetModules();
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const location = { ratio: 0.4, headingId: 'title', block: { start: 10, signature: '1234abcd', offset: 0.2 } };
const original = '## Title\n\nFirst paragraph.\n\nSecond.\n';
async function fixture() {
  const subjects = await import('../../db/repos/subjects-repo');
  const db = (await import('../../db/client')).getRawDb();
  const { indexTouchedPages } = await import('../../wiki/indexer');
  const { writeVaultFiles } = await import('../../wiki/wiki-store');
  const { serializeFrontmatter } = await import('../../wiki/frontmatter');
  const { readProgress, saveProgress, readingVersion } = await import('../progress');
  const { listProgress } = await import('../../db/repos/reading-progress-repo');
  const a = subjects.getBySlug('general')!,
    b = subjects.create({ name: 'Books', slug: 'books' });
  const put = (sub: Subject, slug: string, body = original, title = 'Page', tags: string[] = []) => {
    writeVaultFiles([
      {
        path: 'wiki/' + sub.slug + '/' + slug + '.md',
        content: serializeFrontmatter(
          { title, created: '2026-12-01', updated: '2026-12-15', sources: [], tags },
          body,
        ),
      },
    ]);
    indexTouchedPages(sub.id, [slug]);
  };
  put(a, 'same');
  put(b, 'same');
  const get = (sub = a, slug = 'same', diff = false) => readProgress(sub, slug, diff);
  const save = (partial: Partial<Extract<ReadingWrite, { action: 'save' }>> = {}, sub = a) => {
    const detail = get(sub, partial.slug);
    const input: ReadingWrite = {
      action: 'save',
      slug: 'same',
      revision: detail.record?.revision ?? null,
      bodyVersion: detail.bodyVersion,
      visibleMs: 8000,
      location,
      peak: 40,
      ...partial,
    };
    return saveProgress(sub, input);
  };
  return { subjects, db, a, b, get, save, put, saveProgress, listProgress, readingVersion };
}

it('同名页隔离，最后位置可以回退，最远进度不回退，无证据追加', async () => {
  const { a, b, get, save, listProgress, db } = await fixture();
  expect(get().record).toBeNull();
  const first = save().record!;
  expect(first).toMatchObject({ slug: 'same', location, furthest: 40, hasUpdate: false });
  expect(get(b).record).toBeNull();
  expect(listProgress(b.id)).toEqual([]);
  expect(save({ peak: 10, location: { ...location, ratio: 0.1 } }).record).toMatchObject({
    furthest: 40,
    location: { ratio: 0.1 },
  });
  expect(listProgress(a.id)).toEqual([
    expect.objectContaining({ slug: 'same', furthest: 40, hasUpdate: false }),
  ]);
  expect(listProgress(a.id)[0]).not.toHaveProperty('location');
  expect(db.prepare('SELECT count(*) n FROM page_evidence').get()).toEqual({ n: 0 });
});

it('短访不能覆盖，先到文末后回读只在可见 30 秒后变成已读', async () => {
  const { get, save } = await fixture();
  expect(() => save({ visibleMs: 2499 })).toThrow();
  expect(get().record).toBeNull();
  expect(save({ peak: 100, visibleMs: 29999 }).record?.furthest).toBe(99);
  expect(save({ peak: 98, visibleMs: 30000 }).record?.furthest).toBe(100);
  expect(save({ peak: 25, location: { ...location, ratio: 0.25 } }).record?.furthest).toBe(100);
});

it('并发设备用版本条件写入，迟到的首写和旧位置都不能覆盖新记录', async () => {
  const { save, get } = await fixture();
  const old = save().record!;
  expect(() => save({ revision: null, peak: 20 })).toThrow(/conflict/i);
  const newer = save({ revision: old.revision, peak: 80, location: { ...location, ratio: 0.8 } }).record!;
  expect(() => save({ revision: old.revision, peak: 30 })).toThrow(/conflict/i);
  expect(get().record).toEqual(newer);
});

it('只比较正文，版本变化时既有位置和已读状态保留，确认或重读后才清提醒', async () => {
  const { a, put, get, save, saveProgress, listProgress } = await fixture();
  const first = save({ peak: 100, visibleMs: 30000 });
  put(a, 'same', original, 'Renamed', ['tag']);
  expect(get().record?.hasUpdate).toBe(false);
  put(a, 'same', original.replace('First', 'New'), 'Other');
  expect(get().record).toMatchObject({ furthest: 100, hasUpdate: true, location });
  expect(listProgress(a.id)[0].hasUpdate).toBe(true);
  expect(() => save({ bodyVersion: first.bodyVersion })).toThrow(/version/i);
  save({ peak: 40 });
  const changed = get(a, 'same', true);
  expect(changed.record?.hasUpdate).toBe(true);
  expect(changed.diff).toContain('-First paragraph.');
  expect(changed.diff).toContain('+New paragraph.');
  expect(changed.diff).not.toContain('Renamed');
  expect(get()).not.toHaveProperty('diff');
  const acknowledge = {
    action: 'acknowledge' as const,
    slug: 'same',
    revision: changed.record!.revision,
    bodyVersion: changed.bodyVersion,
  };
  expect(saveProgress(a, acknowledge).record).toMatchObject({ hasUpdate: false, furthest: 100 });
  put(a, 'same', 'Rewritten.\n');
  expect(() => saveProgress(a, acknowledge)).toThrow(/version/i);
  expect(get().record?.hasUpdate).toBe(true);
  expect(save({ peak: 99, visibleMs: 30000 }).record?.hasUpdate).toBe(false);
  expect(get(a, 'same', true).diff).toBe('');
});

it('未读、读到一半和已回退的正文不提示更新，不能替别的页确认', async () => {
  const { a, b, save, put, get, saveProgress, readingVersion } = await fixture();
  expect(readingVersion('a\r\nb\n')).toBe(readingVersion('a\nb\n'));
  const half = save().record!;
  expect(() =>
    saveProgress(a, {
      action: 'acknowledge',
      slug: 'same',
      revision: half.revision,
      bodyVersion: get().bodyVersion,
    }),
  ).toThrow();
  put(a, 'same', 'Changed.\n');
  expect(get().record?.hasUpdate).toBe(false);
  save({ peak: 100, visibleMs: 30000 });
  const seen = get();
  put(a, 'same', original);
  expect(get().record?.hasUpdate).toBe(true);
  put(a, 'same', 'Changed.\n');
  expect(get().record?.hasUpdate).toBe(false);
  expect(() =>
    saveProgress(b, {
      action: 'acknowledge',
      slug: 'same',
      revision: seen.record!.revision,
      bodyVersion: seen.bodyVersion,
    }),
  ).toThrow();
});

it('拒绝 meta、非规范路径和不存在的页', async () => {
  const { a, get, put } = await fixture();
  put(a, 'log', original, 'Log', ['meta']);
  for (const slug of ['../same', 'missing', 'log', 'index', '/same']) expect(() => get(a, slug)).toThrow();
});

it('同库重建保留位置和已读基准，更新正文版本，移除丢失页，不从其他资料推断', async () => {
  const { a, b, save, get, listProgress, db } = await fixture();
  const { writeVaultFiles, deleteVaultFile } = await import('../../wiki/wiki-store');
  const { rebuildDatabaseFromVault } = await import('../../wiki/rebuild');
  const old = save({ peak: 100, visibleMs: 30000 }).record!;
  save({}, b);
  writeVaultFiles([{ path: 'wiki/general/same.md', content: '## New\n\nDifferent body.\n' }]);
  deleteVaultFile('wiki/books/same.md');
  rebuildDatabaseFromVault();
  expect(get().record).toMatchObject({ revision: old.revision, location, hasUpdate: true });
  expect(listProgress(a.id)[0].hasUpdate).toBe(true);
  expect(db.prepare('SELECT slug FROM page_reading_progress WHERE subject_id=?').all(b.id)).toEqual([]);
  db.exec('DELETE FROM page_reading_progress');
  rebuildDatabaseFromVault();
  expect(listProgress(a.id)).toEqual([]);
});

it('删除后即使同 slug 重建也不继承，删主题只影响本主题', async () => {
  const { a, b, subjects, put, save, get, db } = await fixture();
  const { deleteVaultFile } = await import('../../wiki/wiki-store');
  const { indexTouchedPages } = await import('../../wiki/indexer');
  save();
  save({}, b);
  deleteVaultFile('wiki/general/same.md');
  indexTouchedPages(a.id, ['same']);
  put(a, 'same');
  expect(get().record).toBeNull();
  expect(get(b).record?.furthest).toBe(40);
  subjects.deleteWithContents(b.id);
  expect(db.prepare('SELECT COUNT(*) AS n FROM page_reading_progress').get()).toEqual({ n: 0 });
});

it('真实 Saga 删除提交失败回滚时保住记录，删除成功后才移除', async () => {
  const { a, get, save, db } = await fixture();
  const { ensureVaultRepo, commitVaultChanges } = await import('../../git/git-service');
  const { createChangeset, applyChangeset } = await import('../../wiki/wiki-transaction');
  await ensureVaultRepo();
  const path = 'wiki/general/same.md';
  await commitVaultChanges('seed', [path]);
  const saved = save().record!;
  const deletion = () => createChangeset('del', a, [{ path, action: 'delete', content: null }]);
  let calls = 0;
  let preserved = false;
  await expect(
    applyChangeset(deletion(), undefined, {
      assertCanApply: () => {
        if (++calls === 3) {
          preserved = Boolean(db.prepare('SELECT 1 FROM page_reading_progress WHERE subject_id=?').get(a.id));
          throw Error('cancel before commit');
        }
      },
    }),
  ).rejects.toThrow('cancel before commit');
  expect(preserved).toBe(true);
  expect(get().record).toEqual(saved);
  await applyChangeset(deletion());
  expect(db.prepare('SELECT COUNT(*) AS n FROM page_reading_progress').get()).toEqual({ n: 0 });
});

it('普通文章改为系统页后从续读清单退出，恢复成文章时保留原记录', async () => {
  const { a, get, put, save, listProgress } = await fixture();
  const record = save().record!;
  put(a, 'same', original, 'Page', ['meta']);
  expect(listProgress(a.id)).toEqual([]);
  expect(() => get()).toThrow(/missing/);
  put(a, 'same');
  expect(get().record?.revision).toBe(record.revision);
});

it.each(['wiki', 'subject', 'legacy', 'reset', 'pending', 'sources'])(
  '重建时 %s 不可用或未恢复，保留原索引、位置和唯一的已读正文基准',
  async (fault) => {
    const { db, a, save } = await fixture();
    const { renameSync, mkdirSync, writeFileSync } = await import('node:fs');
    const { rebuildDatabaseFromVault } = await import('../../wiki/rebuild');
    save({ peak: 100, visibleMs: 32000 });
    const before = () => ({
      progress: db.prepare('SELECT * FROM page_reading_progress').all(),
      pages: db.prepare('SELECT * FROM pages ORDER BY subject_id, slug').all(),
      hits: db.prepare('SELECT count(*) FROM pages_fts').get(),
    });
    const saved = before();
    expect(saved.progress[0]).toMatchObject({ seen_body: expect.any(Uint8Array) });
    const wiki = join(dir, 'vault', 'wiki');
    if (fault === 'wiki') renameSync(wiki, wiki + '-other');
    if (fault === 'subject') renameSync(join(wiki, a.slug), join(wiki, 'moved'));
    if (fault === 'legacy') {
      renameSync(join(wiki, a.slug), join(wiki, 'old'));
      writeFileSync(join(wiki, 'unrelated.md'), 'Other page');
    }
    if (fault === 'reset') db.prepare("UPDATE subjects SET maintenance_state='resetting' WHERE id=?").run(a.id);
    if (fault === 'pending')
      db.exec(
        "INSERT INTO operations (id, job_id, pre_head, changeset_json, status) VALUES ('p','j','','{}','pending')",
      );
    if (fault === 'sources') {
      renameSync(join(wiki, a.slug, 'same.md'), join(wiki, a.slug, 'different.md'));
      mkdirSync(join(dir, 'vault', '.llm-wiki'), { recursive: true });
      writeFileSync(join(dir, 'vault', '.llm-wiki', 'sources'), 'invalid directory');
    }
    expect(() => rebuildDatabaseFromVault()).toThrow();
    expect(before()).toEqual(saved);
    expect(db.inTransaction).toBe(false);
  },
);

it.each(['exists', 'root', 'subject', 'masked'])('重建实际遍历中 %s 仅一次不可见，恢复后仍不得清理在盘页面', async (kind) => {
  const { db, save, get, a } = await fixture();
  const fs = (await import('node:fs')).default;
  const { rebuildDatabaseFromVault } = await import('../../wiki/rebuild');
  const saved = save({ peak: 100, visibleMs: 30_000 }).record!;
  const wiki = join(dir, 'vault', 'wiki');
  if (kind === 'masked') fs.writeFileSync(join(wiki, 'same.md'), 'old version');
  const exists = fs.existsSync;
  const read = fs.readdirSync;
  let checks = 0, roots = 0, dirs = 0;
  const missing = vi.spyOn(fs, 'existsSync').mockImplementation((path) =>
    kind === 'exists' && path === wiki && ++checks === 1 ? false : exists(path),
  );
  const transient = vi.spyOn(fs, 'readdirSync').mockImplementation((path, options) => {
    if (kind === 'root' && path === wiki && ++roots === 2) return [];
    if ((kind === 'subject' || kind === 'masked') && path === join(wiki, a.slug) && ++dirs === 1) return [];
    return read(path, options);
  });
  try {
    expect(() => rebuildDatabaseFromVault()).toThrow();
  } finally {
    transient.mockRestore();
    missing.mockRestore();
  }
  expect(get().record).toMatchObject({ revision: saved.revision, furthest: 100 });
  expect(db.prepare('SELECT count(*) n FROM pages').get()).toEqual({ n: 2 });
  expect(db.prepare('SELECT count(*) n FROM pages_fts').get()).toEqual({ n: 2 });
  expect(db.prepare('SELECT count(seen_body) n FROM page_reading_progress').get()).toEqual({ n: 1 });
});

it.each([true, false])('兼容的扁平文件与规范页同名时，全文、阅读和链接均采用规范页，旧文件先读=%s', async (legacyFirst) => {
  const { a, save, db, put, readingVersion } = await fixture();
  const { writeVaultFiles } = await import('../../wiki/wiki-store');
  const { rebuildDatabaseFromVault } = await import('../../wiki/rebuild');
  const fs = (await import('node:fs')).default;
  const body = 'current [[canonical]]\n';
  put(a, 'same', body, 'Current article');
  save({ peak: 100, visibleMs: 32_000 });
  writeVaultFiles([{ path: 'wiki/same.md', content: 'obsolete [[outdated]]\n' }]);
  const scan = fs.readdirSync;
  const ordered = vi.spyOn(fs, 'readdirSync').mockImplementation((path, options) => {
    const list = scan(path, options);
    if (path === join(dir, 'vault', 'wiki')) {
      list.sort((left, right) => (Number(left.isFile()) - Number(right.isFile())) * (legacyFirst ? -1 : 1));
    }
    return list;
  });
  try {
    rebuildDatabaseFromVault();
  } finally {
    ordered.mockRestore();
  }
  const row = (sql: string) => db.prepare(sql).get(a.id);
  expect(row("SELECT title, body FROM pages_fts WHERE subject_id=? AND slug='same'")).toEqual({ title: 'Current article', body });
  expect(row("SELECT target_slug FROM wiki_links WHERE subject_id=? AND source_slug='same'")).toEqual({ target_slug: 'canonical' });
  expect(row("SELECT current_version FROM page_reading_progress WHERE subject_id=? AND slug='same'")).toEqual({ current_version: readingVersion(body) });
  expect(fs.readFileSync(join(dir, 'vault', 'wiki', 'same.md'), 'utf8')).toContain('obsolete');
});

it('只剩同名旧文件时不得将现有进度绑定到无法按规范地址读取的旧副本', async () => {
  const { db, save, a } = await fixture();
  const { deleteVaultFile, writeVaultFiles } = await import('../../wiki/wiki-store');
  const { rebuildDatabaseFromVault } = await import('../../wiki/rebuild');
  save({ peak: 100, visibleMs: 30_000 });
  const record = () => db.prepare('SELECT * FROM page_reading_progress WHERE subject_id=?').get(a.id);
  const before = record();
  writeVaultFiles([{ path: 'wiki/same.md', content: 'old [[obsolete]]' }]);
  deleteVaultFile('wiki/general/same.md');
  expect(() => rebuildDatabaseFromVault()).toThrow(/legacy|migrat/i);
  expect(record()).toEqual(before);
  const hit = db.prepare("SELECT body FROM pages_fts WHERE subject_id=? AND slug='same'").get(a.id);
  expect(hit).toMatchObject({ body: original });
  expect(db.inTransaction).toBe(false);
});
