import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'reading-records-'));
  vi.stubEnv('DATABASE_PATH', join(dir, 'wiki.db'));
  vi.stubEnv('VAULT_PATH', join(dir, 'vault'));
  vi.resetModules();
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('旧库升级仅创建空表，原证据、高亮、解释、对话仍在', async () => {
  const { getRawDb } = await import('../../client');
  const db = getRawDb();
  const id = (await import('../subjects-repo')).getBySlug('general')!.id;
  db.prepare(
    "INSERT INTO page_evidence (user_id,subject_id,slug,kind,polarity,strength,created_at) VALUES ('local',?,'same','page-read','positive','weak','now')",
  ).run(id);
  db.prepare(
    "INSERT INTO page_highlights(id,subject_id,page_slug,anchor_json,color,created_at,updated_at) VALUES('h',?,'same','{}','orange','now','now')",
  ).run(id);
  db.prepare(
    "INSERT INTO explain_cards(id,subject_id,page_slug,anchor_json,quote,content_md,status,created_at,updated_at) VALUES('c',?,'same','{}','q','body','ready','now','now')",
  ).run(id);
  db.prepare(
    "INSERT INTO conversations(id,subject_id,title,created_at,updated_at) VALUES('t',?,'Talk','now','now')",
  ).run(id);
  db.exec('DROP TABLE IF EXISTS page_reading_progress');
  db.close();
  vi.resetModules();
  const next = (await import('../../client')).getRawDb();
  expect(next.prepare('SELECT * FROM page_reading_progress').all()).toEqual([]);
  for (const name of ['page_evidence', 'page_highlights', 'explain_cards', 'conversations']) {
    expect(next.prepare('SELECT COUNT(*) AS n FROM ' + name).get()).toEqual({ n: 1 });
  }
  expect(next.pragma('foreign_key_check')).toEqual([]);
});

it('独立迁移可在已有启动建表的库安全重放，建表列与运行时一致', async () => {
  const { getRawDb } = await import('../../client');
  const file = readdirSync('drizzle').find((f) => f.endsWith('_page_reading_progress.sql'));
  expect(file).toBeTruthy();
  const sql = readFileSync(join('drizzle', file!), 'utf8');
  const db = new Database(':memory:');
  db.exec("CREATE TABLE subjects(id TEXT PRIMARY KEY);INSERT INTO subjects VALUES('s');");
  db.exec(sql);
  db.exec(sql);
  expect(db.pragma('table_info(page_reading_progress)')).toEqual(
    getRawDb().pragma('table_info(page_reading_progress)'),
  );
  expect(db.pragma('foreign_key_list(page_reading_progress)')).toEqual(
    getRawDb().pragma('foreign_key_list(page_reading_progress)'),
  );
  expect(db.pragma('foreign_key_list(page_reading_progress)')).toEqual([
    expect.objectContaining({ table: 'subjects', on_delete: 'CASCADE' }),
  ]);
  db.close();
});
