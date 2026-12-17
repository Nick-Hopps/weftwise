import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;
let prevDb: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'subjects-repo-'));
  prevDb = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  vi.resetModules();
});

afterEach(() => {
  process.env.DATABASE_PATH = prevDb;
  rmSync(dir, { recursive: true, force: true });
});

describe('subjects-repo augmentationLevel', () => {
  it('新建 subject 默认 augmentationLevel = standard', async () => {
    const { randomUUID } = await import('crypto');
    const subjectsRepo = await import('../subjects-repo');
    const s = subjectsRepo.create({ slug: `t-${randomUUID().slice(0, 8)}`, name: 'T' });
    expect(s.augmentationLevel).toBe('standard');
  });

  it('setAugmentationLevel 持久化且 getById 可读回', async () => {
    const { randomUUID } = await import('crypto');
    const subjectsRepo = await import('../subjects-repo');
    const s = subjectsRepo.create({ slug: `t-${randomUUID().slice(0, 8)}`, name: 'T' });
    const updated = subjectsRepo.setAugmentationLevel(s.id, 'deep');
    expect(updated.augmentationLevel).toBe('deep');
    expect(subjectsRepo.getById(s.id)?.augmentationLevel).toBe('deep');
  });
});

it('存量主题原位补齐外观，单改图标或色彩不改变其它字段，多次启动可读回', async () => {
  const { default: Database } = await import('better-sqlite3');
  const sql = new Database(process.env.DATABASE_PATH!);
  sql.exec(`CREATE TABLE subjects(id TEXT PRIMARY KEY,slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
 description TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
 INSERT INTO subjects(id,slug,name,created_at,updated_at) VALUES('old','archive','Archive','t','t');`);
  sql.close();
  const repo = await import('../subjects-repo');
  expect(repo.getById('old')).toMatchObject({ icon: 'book', color: 'indigo', name: 'Archive' });
  const added = repo.create({ slug: 'art', name: 'Art', icon: 'feather', color: 'rose' });
  expect(repo.rename(added.id, { icon: 'leaf' })).toMatchObject({ name: 'Art', color: 'rose', icon: 'leaf' });
  repo.rename(added.id, { color: 'teal' });
  vi.resetModules();
  const next = await import('../subjects-repo');
  expect(next.getBySlug('art')).toMatchObject({ name: 'Art', color: 'teal', icon: 'leaf' });
  expect(next.getBySlug('general')).toBeNull();
});

it('运行时先建表后再执行独立 Drizzle 迁移仍保留外观，删除会级联清理', async () => {
  const { readFileSync } = await import('node:fs');
  const repo = await import('../subjects-repo');
  const sqlite = (await import('../../client')).getRawDb();
  const subject = repo.create({ slug: 'legacy', name: 'Legacy', icon: 'orbit', color: 'blue' });
  sqlite.exec(readFileSync('drizzle/0017_subject_appearance.sql', 'utf-8'));
  expect(repo.getById(subject.id)).toMatchObject({ icon: 'orbit', color: 'blue' });
  sqlite.prepare('DELETE FROM subjects WHERE id = ?').run(subject.id);
  expect(
    sqlite.prepare('SELECT * FROM subject_appearance WHERE subject_id = ?').get(subject.id),
  ).toBeUndefined();
});
