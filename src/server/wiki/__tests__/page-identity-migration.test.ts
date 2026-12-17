import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;
let previousDb: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'page-identity-move-'));
  previousDb = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  vi.resetModules();
});

afterEach(() => {
  process.env.DATABASE_PATH = previousDb;
  rmSync(dir, { recursive: true, force: true });
});

describe('migratePageIdentityCaches', () => {
  it('幂等迁移来源、向量与掌握度证据，并可反向迁移', async () => {
    const { getRawDb } = await import('../../db/client');
    const { migratePageIdentityCaches } = await import('../page-identity-migration');
    const db = getRawDb();
    db.prepare(`
      INSERT INTO subjects (id, slug, name, description, created_at, updated_at)
      VALUES ('s1', 'general-move', 'General', '', 'now', 'now')
    `).run();
    db.prepare(`INSERT INTO page_sources VALUES ('s1','old-page','source-1')`).run();
    db.prepare(`
      INSERT INTO page_embeddings VALUES ('s1','old-page','m','h',1,?, 'now')
    `).run(Buffer.from([1]));
    db.prepare(`
      INSERT INTO page_evidence
        (user_id,subject_id,slug,kind,polarity,strength,anchor,detail_json,created_at)
      VALUES ('local','s1','old-page','quiz-correct','positive','strong','q1',NULL,'now')
    `).run();

    db.prepare(`
      INSERT INTO page_highlights
        (id,subject_id,page_slug,anchor_json,color,created_at,updated_at)
      VALUES ('h1','s1','old-page','{}','orange','now','now')
    `).run();

    db.prepare(`INSERT INTO page_reading_progress
      (subject_id,slug,revision,location_json,location_version,furthest,current_version,updated_at)
      VALUES ('s1','old-page','revision','{}','v',40,'v','now')`).run();
    migratePageIdentityCaches('s1', { fromSlug: 'old-page', toSlug: 'new-page' });
    migratePageIdentityCaches('s1', { fromSlug: 'old-page', toSlug: 'new-page' });

    for (const [table, column] of [
      ['page_sources', 'page_slug'],
      ['page_embeddings', 'slug'],
      ['page_evidence', 'slug'],
      ['page_highlights', 'page_slug'],
      ['page_reading_progress', 'slug'],
    ]) {
      expect(db.prepare(`SELECT ${column} AS slug FROM ${table}`).all())
        .toEqual([{ slug: 'new-page' }]);
    }

    migratePageIdentityCaches('s1', { fromSlug: 'new-page', toSlug: 'old-page' });
    expect(db.prepare('SELECT slug FROM page_reading_progress').all()).toEqual([{ slug: 'old-page' }]);
    expect(db.prepare(`SELECT page_slug AS slug FROM page_sources`).all())
      .toEqual([{ slug: 'old-page' }]);
  });
});
