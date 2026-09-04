import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { PersistedTextRangeAnchor } from '@/lib/contracts';

let vaultDir: string;
let dbDir: string;
let previousVault: string | undefined;
let previousDb: string | undefined;

beforeEach(() => {
  vaultDir = mkdtempSync(join(tmpdir(), 'highlight-lifecycle-vault-'));
  dbDir = mkdtempSync(join(tmpdir(), 'highlight-lifecycle-db-'));
  previousVault = process.env.VAULT_PATH;
  previousDb = process.env.DATABASE_PATH;
  process.env.VAULT_PATH = vaultDir;
  process.env.DATABASE_PATH = join(dbDir, 'wiki.db');
  vi.resetModules();
});

afterEach(() => {
  process.env.VAULT_PATH = previousVault;
  process.env.DATABASE_PATH = previousDb;
  rmSync(vaultDir, { recursive: true, force: true });
  rmSync(dbDir, { recursive: true, force: true });
});

const anchor: PersistedTextRangeAnchor = {
  start: 0,
  end: 5,
  markdown: 'Body.',
  prefix: '',
  suffix: '',
  quote: 'Body',
  section: null,
  occurrence: 0,
};

function page(title: string, body: string): string {
  return [
    '---',
    `title: ${title}`,
    "created: '2026-01-01T00:00:00.000Z'",
    "updated: '2026-01-01T00:00:00.000Z'",
    'tags: []',
    'sources: []',
    '---',
    '',
    body,
  ].join('\n');
}

describe('高亮随页面生命周期闭合', () => {
  it('删页清空高亮，重建同名 slug 不复活旧标记', async () => {
    const subjectsRepo = await import('../../db/repos/subjects-repo');
    const highlightsRepo = await import('../../db/repos/highlights-repo');
    const { writeVaultFiles, deleteVaultFile } = await import('../wiki-store');
    const { indexTouchedPages } = await import('../indexer');

    const subject = subjectsRepo.create({
      slug: `hl-life-${randomUUID().slice(0, 8)}`,
      name: 'Life',
    });
    const path = `wiki/${subject.slug}/topic.md`;

    writeVaultFiles([{ path, content: page('Topic', 'Body.') }]);
    indexTouchedPages(subject.id, ['topic']);

    highlightsRepo.create({ subjectId: subject.id, pageSlug: 'topic', anchor, color: 'orange' });
    expect(highlightsRepo.listForPage(subject.id, 'topic')).toHaveLength(1);

    deleteVaultFile(path);
    indexTouchedPages(subject.id, ['topic']);
    expect(highlightsRepo.listForPage(subject.id, 'topic')).toHaveLength(0);

    writeVaultFiles([{ path, content: page('Topic', 'Rewritten body.') }]);
    indexTouchedPages(subject.id, ['topic']);
    expect(highlightsRepo.listForPage(subject.id, 'topic')).toHaveLength(0);
  });

  it('删除 subject 时 purge 事务显式清掉高亮', async () => {
    const subjectsRepo = await import('../../db/repos/subjects-repo');
    const highlightsRepo = await import('../../db/repos/highlights-repo');
    const { getRawDb } = await import('../../db/client');

    const subject = subjectsRepo.create({
      slug: `hl-purge-${randomUUID().slice(0, 8)}`,
      name: 'Purge',
    });
    highlightsRepo.create({ subjectId: subject.id, pageSlug: 'topic', anchor, color: 'green' });

    subjectsRepo.deleteWithContents(subject.id);

    const rows = getRawDb()
      .prepare(`SELECT COUNT(*) AS n FROM page_highlights WHERE subject_id = ?`)
      .get(subject.id) as { n: number };
    expect(rows.n).toBe(0);
  });
});
