import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  commit: vi.fn(async () => 'sha-after'),
}));

vi.mock('@/server/middleware/auth', () => ({
  requireAuth: () => null,
  requireCsrf: () => null,
}));
vi.mock('@/server/git/git-service', () => ({
  getVaultHead: vi.fn(async () => 'sha-before'),
  commitVaultChanges: (...args: unknown[]) => mocks.commit(...(args as [])),
  restoreToHead: vi.fn(async () => {}),
  cleanUntrackedPaths: vi.fn(async () => {}),
  ensureVaultRuntimeExcludes: vi.fn(),
}));

let dir: string;
let previousDatabasePath: string | undefined;
let previousVaultPath: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'subject-patch-route-'));
  previousDatabasePath = process.env.DATABASE_PATH;
  previousVaultPath = process.env.VAULT_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  process.env.VAULT_PATH = join(dir, 'vault');
  vi.resetModules();
  mocks.commit.mockClear();
});

afterEach(() => {
  process.env.DATABASE_PATH = previousDatabasePath;
  process.env.VAULT_PATH = previousVaultPath;
  rmSync(dir, { recursive: true, force: true });
});

async function seed(slug: string, name: string, withMeta = true) {
  const subjectsRepo = await import('@/server/db/repos/subjects-repo');
  const { renderIndexPage, renderLogPage } = await import('@/server/wiki/meta-pages');
  const { stampSystemFrontmatter } = await import('@/server/wiki/frontmatter');
  const subject = subjectsRepo.create({ slug, name });
  const wikiDir = join(dir, 'vault', 'wiki', slug);
  if (withMeta) {
    mkdirSync(wikiDir, { recursive: true });
    const opts = { subjectSlug: slug, subjectName: name, language: 'zh' as const };
    const stamp = (md: string) => stampSystemFrontmatter(md, { now: '2026-09-01T00:00:00.000Z' });
    writeFileSync(join(wikiDir, 'index.md'), stamp(renderIndexPage([], opts)));
    writeFileSync(join(wikiDir, 'log.md'), stamp(renderLogPage([], opts)));
  }
  return { subject, wikiDir };
}

async function patch(id: string, body: unknown) {
  const { PATCH } = await import('../route');
  const response = await PATCH(
    new NextRequest(`http://localhost/api/subjects/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );
  return { status: response.status, json: await response.json() };
}

describe('PATCH /api/subjects/[id] 元页面标题同步', () => {
  it('改名后两篇元页面换成新名，响应 metaPagesSynced: true', async () => {
    const { subject, wikiDir } = await seed('guitar', 'guitar');

    const res = await patch(subject.id, { name: '基础乐理' });

    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ name: '基础乐理', metaPagesSynced: true });
    expect(readFileSync(join(wikiDir, 'index.md'), 'utf-8')).toContain('title: 基础乐理 — 索引');
    expect(readFileSync(join(wikiDir, 'log.md'), 'utf-8')).toContain('title: 基础乐理 — 变更日志');
    expect(mocks.commit).toHaveBeenCalledTimes(1);
  });

  it('同名再保存幂等：不写入、不提交，仍报 synced', async () => {
    const { subject } = await seed('same', '同名');

    const res = await patch(subject.id, { name: '同名', description: 'x' });

    expect(res.json).toMatchObject({ metaPagesSynced: true });
    expect(mocks.commit).not.toHaveBeenCalled();
  });

  it('尚无元页面时改名照常成功', async () => {
    const { subject } = await seed('fresh', 'Fresh', false);

    const res = await patch(subject.id, { name: 'Renamed' });

    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ name: 'Renamed', metaPagesSynced: true });
  });

  it('同步失败（subject 维护中）不回滚改名，响应 metaPagesSynced: false', async () => {
    const { subject, wikiDir } = await seed('boom', 'boom');
    const { getRawDb } = await import('@/server/db/client');
    getRawDb().prepare(`UPDATE subjects SET maintenance_state = 'resetting' WHERE id = ?`).run(subject.id);

    const res = await patch(subject.id, { name: '新名' });

    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ name: '新名', metaPagesSynced: false });
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    expect(subjectsRepo.getById(subject.id)?.name).toBe('新名');
    expect(readFileSync(join(wikiDir, 'index.md'), 'utf-8')).toContain('title: boom — 索引');
  });

  it('不带 name 时不触发同步，响应不含 metaPagesSynced', async () => {
    const { subject, wikiDir } = await seed('desc', 'Desc');
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    // 让 DB 名与元页面不一致：若误触发同步，元页面会被改写。
    subjectsRepo.rename(subject.id, { name: 'Drifted' });
    const before = readFileSync(join(wikiDir, 'index.md'), 'utf-8');

    const res = await patch(subject.id, { description: 'only desc' });

    expect(res.status).toBe(200);
    expect(res.json).not.toHaveProperty('metaPagesSynced');
    expect(readFileSync(join(wikiDir, 'index.md'), 'utf-8')).toBe(before);
    expect(mocks.commit).not.toHaveBeenCalled();
  });
});

it('外观独立校验和更新，无效输入不更新名称，单改外观不重写元页面', async () => {
  const { subject } = await seed('science', 'Science');
  expect((await patch(subject.id, { name: 'Changed', icon: 'arbitrary' })).status).toBe(400);
  expect((await patch(subject.id, { color: 'url(custom)' })).status).toBe(400);
  const ok = await patch(subject.id, { icon: 'orbit', color: 'blue' });
  expect(ok.json).toMatchObject({
    name: 'Science',
    icon: 'orbit',
    color: 'blue',
    augmentationLevel: 'standard',
  });
  expect(mocks.commit).not.toHaveBeenCalled();
  const { GET } = await import('../route');
  const data = await (
    await GET(new NextRequest('http://localhost/api/subjects/' + subject.id), {
      params: Promise.resolve({ id: subject.id }),
    })
  ).json();
  expect(data).toMatchObject({ icon: 'orbit', color: 'blue', sourceCount: 0 });
});
it('创建时一次写入标识与增益，主题列表只返回本主题真实来源数', async () => {
  const { POST, GET } = await import('../../route');
  const create = (input: object) =>
    POST(new NextRequest('http://localhost/api/subjects', { method: 'POST', body: JSON.stringify(input) }));
  const fields = {
    name: 'Birds',
    slug: 'birds',
    description: 'A subject',
    augmentationLevel: 'deep',
    icon: 'leaf',
    color: 'teal',
  };
  expect((await create({ ...fields, color: '#123' })).status).toBe(400);
  const result = await create(fields);
  expect(result.status).toBe(201);
  const record = await result.json();
  expect(record).toMatchObject(fields);
  const { upsertSource } = await import('@/server/db/repos/sources-repo');
  upsertSource({
    id: 'bird',
    filename: 'bird.md',
    subjectId: record.id,
    contentHash: 'hash',
    metadataJson: '{}',
    parsedAt: null,
  });
  const list = await (await GET(new NextRequest('http://localhost/api/subjects'))).json();
  expect(list.find((s: { slug: string }) => s.slug === 'birds')).toMatchObject({
    ...fields,
    sourceCount: 1,
    pageCount: 0,
  });
  expect(list.find((s: { slug: string }) => s.slug === 'general').sourceCount).toBe(0);
});
