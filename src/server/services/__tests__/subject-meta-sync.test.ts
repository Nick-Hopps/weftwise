import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const git = vi.hoisted(() => ({
  commit: vi.fn(async () => 'sha-after'),
}));

vi.mock('@/server/git/git-service', () => ({
  getVaultHead: vi.fn(async () => 'sha-before'),
  commitVaultChanges: (...args: unknown[]) => git.commit(...(args as [])),
  restoreToHead: vi.fn(async () => {}),
  cleanUntrackedPaths: vi.fn(async () => {}),
  ensureVaultRuntimeExcludes: vi.fn(),
}));

let dir: string;
let previousDatabasePath: string | undefined;
let previousVaultPath: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'subject-meta-sync-'));
  previousDatabasePath = process.env.DATABASE_PATH;
  previousVaultPath = process.env.VAULT_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  process.env.VAULT_PATH = join(dir, 'vault');
  vi.resetModules();
  git.commit.mockClear();
});

afterEach(() => {
  process.env.DATABASE_PATH = previousDatabasePath;
  process.env.VAULT_PATH = previousVaultPath;
  rmSync(dir, { recursive: true, force: true });
});

async function seedSubjectWithMeta(slug: string, renderedName: string) {
  const subjectsRepo = await import('@/server/db/repos/subjects-repo');
  const { renderIndexPage, renderLogPage } = await import('@/server/wiki/meta-pages');
  const { stampSystemFrontmatter } = await import('@/server/wiki/frontmatter');
  const subject = subjectsRepo.create({ slug, name: renderedName });
  const wikiDir = join(dir, 'vault', 'wiki', slug);
  mkdirSync(wikiDir, { recursive: true });
  const opts = { subjectSlug: slug, subjectName: renderedName, language: 'zh' as const };
  // 与真实落盘一致：commitPending 会给元页面盖系统时间戳。
  const stamp = (md: string) => stampSystemFrontmatter(md, { now: '2026-09-01T00:00:00.000Z' });
  writeFileSync(join(wikiDir, 'index.md'), stamp(renderIndexPage([], opts)));
  writeFileSync(join(wikiDir, 'log.md'), stamp(renderLogPage(['ingested "a.md": 1 page(s)'], opts)));
  return { subject, wikiDir };
}

describe('syncSubjectMetaTitles', () => {
  it('把两篇元页面换成当前名，经 Saga 写入 vault、重索引 DB 并 git 提交', async () => {
    const { subject, wikiDir } = await seedSubjectWithMeta('guitar', 'guitar');
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const renamed = subjectsRepo.rename(subject.id, { name: '基础乐理' });
    const { syncSubjectMetaTitles } = await import('../subject-meta-sync');

    const result = await syncSubjectMetaTitles(renamed);

    expect(result.updatedSlugs.sort()).toEqual(['index', 'log']);
    expect(readFileSync(join(wikiDir, 'index.md'), 'utf-8')).toContain('title: 基础乐理 — 索引');
    expect(readFileSync(join(wikiDir, 'index.md'), 'utf-8')).toContain('基础乐理 主题下所有页面的分组索引。');
    expect(readFileSync(join(wikiDir, 'log.md'), 'utf-8')).toContain('title: 基础乐理 — 变更日志');
    const pagesRepo = await import('@/server/db/repos/pages-repo');
    expect(pagesRepo.getPageBySlug(subject.id, 'index')?.title).toBe('基础乐理 — 索引');
    expect(pagesRepo.getPageBySlug(subject.id, 'log')?.title).toBe('基础乐理 — 变更日志');
    expect(git.commit).toHaveBeenCalledTimes(1);
  });

  it('已是当前名时零写入、不提交', async () => {
    const { subject } = await seedSubjectWithMeta('same', '同名');
    const { syncSubjectMetaTitles } = await import('../subject-meta-sync');

    const result = await syncSubjectMetaTitles(subject);

    expect(result.updatedSlugs).toEqual([]);
    expect(git.commit).not.toHaveBeenCalled();
  });

  it('尚无元页面（未 ingest 过）时直接返回', async () => {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const subject = subjectsRepo.create({ slug: 'empty', name: 'Empty' });
    const { syncSubjectMetaTitles } = await import('../subject-meta-sync');

    await expect(syncSubjectMetaTitles(subject)).resolves.toEqual({ updatedSlugs: [] });
    expect(git.commit).not.toHaveBeenCalled();
  });

  it('subject 处于维护状态时抛错，不写 vault', async () => {
    const { subject, wikiDir } = await seedSubjectWithMeta('busy', 'busy');
    const { getRawDb } = await import('@/server/db/client');
    getRawDb().prepare(`UPDATE subjects SET maintenance_state = 'resetting' WHERE id = ?`).run(subject.id);
    const before = readFileSync(join(wikiDir, 'index.md'), 'utf-8');
    const { syncSubjectMetaTitles } = await import('../subject-meta-sync');

    await expect(syncSubjectMetaTitles({ ...subject, name: '新名' })).rejects.toThrow();
    expect(readFileSync(join(wikiDir, 'index.md'), 'utf-8')).toBe(before);
  });
});
