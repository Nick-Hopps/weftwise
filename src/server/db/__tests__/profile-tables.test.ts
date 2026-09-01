import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;
let prev: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'profile-tables-'));
  prev = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  vi.resetModules();
});
afterEach(() => {
  process.env.DATABASE_PATH = prev;
  rmSync(dir, { recursive: true, force: true });
});

it('ensureTables 建出画像与证据表，且已退役表被丢弃', async () => {
  const { getRawDb } = await import('../client');
  const db = getRawDb();
  const names = (
    db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as { name: string }[]
  ).map((r) => r.name);
  expect(names).toContain('user_profiles');
  // profile_signals 已退役（真实源迁到 page_evidence）；
  // page_renditions / page_rendition_assets 随 reshape 退役（P3）被 DROP
  expect(names).not.toContain('profile_signals');
  expect(names).not.toContain('page_renditions');
  expect(names).not.toContain('page_rendition_assets');
  expect(names).toContain('page_evidence');
});
