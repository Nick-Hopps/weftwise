import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ commit: vi.fn(async () => 'new-head'), embed: vi.fn(), before: vi.fn() }));
vi.mock('@/server/git/git-service', () => ({
  getVaultHead: async () => {
    mocks.before();
    return 'previous-head';
  },
  commitVaultChanges: mocks.commit,
  ensureVaultRuntimeExcludes: vi.fn(),
  cleanUntrackedPaths: vi.fn(),
  restoreToHead: vi.fn(),
}));
vi.mock('@/server/services/embedding-service', () => ({ enqueueEmbedIndex: mocks.embed }));
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'editor-version-'));
  vi.stubEnv('VAULT_PATH', join(dir, 'vault'));
  vi.stubEnv('DATABASE_PATH', join(dir, 'db.sqlite'));
  vi.stubEnv('WIKI_API_KEY', '');
  vi.clearAllMocks();
  vi.resetModules();
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
const raw = (title: string, body: string) =>
  [
    '---',
    'title: ' + title,
    'created: 2026-12-01',
    'updated: 2026-12-01',
    'tags: [math]',
    'sources: []',
    '# preserve this comment',
    '---',
    body,
    '',
  ].join('\n');
const original = raw('Linear', 'First paragraph');
const ref = raw('Notes', 'See [[Linear]] in the introduction.');
const slug = 'chapter/linear';
async function setup() {
  const { GET, PUT } = await import('../route');
  const { getBySlug, create } = await import('@/server/db/repos/subjects-repo');
  const { writeVaultFiles, readPageRawInSubject, deleteVaultFile } = await import('@/server/wiki/wiki-store');
  const { indexTouchedPages } = await import('@/server/wiki/indexer');
  const { getRawDb } = await import('@/server/db/client');
  const a = getBySlug('general')!,
    b = create({ slug: 'math', name: 'Math' });
  function write(name: string, text: string, subject = a) {
    writeVaultFiles([{ path: 'wiki/' + subject.slug + '/' + name + '.md', content: text }]);
    indexTouchedPages(subject.id, [name]);
  }
  for (const sub of [a, b]) write(slug, original, sub);
  write('notes', ref);
  const opts = { params: Promise.resolve({ slug: slug.split('/') }) };
  const url = 'http://localhost/api/pages/' + slug;
  const read = async (id = a.id) =>
    (await GET(new NextRequest(url + '?view=edit&subjectId=' + id), opts)).json();
  const save = (content: string, baseVersion?: string, subjectId = a.id) =>
    PUT(
      new NextRequest(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, baseVersion, subjectId }),
      }),
      opts,
    );
  const operations = () => getRawDb().prepare('SELECT id FROM operations').all().length;
  return {
    a,
    b,
    read,
    save,
    write,
    operations,
    raw: (name = slug) => readPageRawInSubject(a.slug, name),
    remove: () => deleteVaultFile('wiki/general/' + slug + '.md'),
  };
}
it('编辑快照是原文件，不能用另一主题相同原文的版本保存，缺失基准不回退盲写', async () => {
  const { read, save, b, raw, operations } = await setup();
  const page = await read();
  expect(page.raw).toBe(original);
  expect(page.version).toMatch(/^[0-9a-f]{64}$/);
  expect((await read(b.id)).version).not.toBe(page.version);
  expect((await save(original + 'new')).status).toBe(428);
  expect((await save(original + 'new', page.version, b.id)).status).toBe(409);
  expect(raw()).toBe(original);
  expect(operations()).toBe(0);
});
it('并行提交同一基准只有一个成功，冲突返回真实新版本，不落多余 operation 或 embedding', async () => {
  const { save, read, operations, raw } = await setup();
  const { version } = await read();
  const responses = await Promise.all([save(original + 'A', version), save(original + 'B', version)]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
  const latest = await read();
  expect(await responses.find((r) => r.status === 409)!.json()).toMatchObject({
    code: 'PAGE_VERSION_CONFLICT',
    latest,
  });
  expect(await responses.find((r) => r.status === 200)!.json()).toMatchObject({
    version: latest.version,
    raw: raw(),
  });
  expect(operations()).toBe(1);
  expect(mocks.commit).toHaveBeenCalledOnce();
  expect(mocks.embed).toHaveBeenCalledOnce();
});
it('外部只改元数据也冲突，删除后禁止重建，冲突不写任何文件', async () => {
  const { save, write, read, raw, remove, operations } = await setup();
  const { version } = await read();
  const changed = original.replace('[math]', '[algebra]');
  write(slug, changed);
  expect((await save(original + 'B', version)).status).toBe(409);
  expect(raw()).toBe(changed);
  remove();
  expect((await save(original + 'C', version)).status).toBe(404);
  expect(operations()).toBe(0);
});
it('改名联动在锁内复核原引用文件，准备后发生修改时两页均不覆盖，重试保留外部修改与原注释', async () => {
  const { save, read, write, operations, raw } = await setup();
  const { version } = await read();
  const next = original.replace('Linear', 'Vectors');
  mocks.before.mockImplementationOnce(() => write('notes', ref + '\nExternal change.'));
  const conflict = await save(next, version);
  expect(conflict.status).toBe(409);
  expect((await conflict.json()).code).toBe('REFERENCE_VERSION_CONFLICT');
  expect(operations()).toBe(0);
  expect(raw()).toBe(original);
  const ok = await save(next, version);
  expect(ok.status).toBe(200);
  expect((await ok.json()).referencesUpdated).toBe(1);
  expect(raw('notes')).toBe(ref.replace('Linear', 'Vectors') + '\nExternal change.');
  expect(raw()).toBe(next);
  expect(operations()).toBe(1);
});
it('无关页面更新不冲突，以数学归一实际结果推进下一次基准，坏 frontmatter 只返回 400', async () => {
  const { save, read, write, operations, raw } = await setup();
  const { version } = await read();
  write('notes', ref + ' unrelated');
  const result = await save(original + '\\(x\\)', version);
  expect(result.status).toBe(200);
  const body = await result.json();
  expect(body.raw).toBe(original + '$x$');
  expect(body.version).toBe((await read()).version);
  expect((await save('---\ntitle: [\n---\nbad', body.version)).status).toBe(400);
  expect(operations()).toBe(1);
  expect(raw()).toBe(body.raw);
});

it('编辑快照只提供同主题仍指向该页、未被实体页面占用的旧路径', async () => {
  const { a, b, read, write } = await setup();
  const { syncPageAliases } = await import('@/server/db/repos/pages-repo');
  write('reused', original);
  syncPageAliases(a.id, slug, ['past', 'reused']);
  syncPageAliases(b.id, slug, ['other']);
  expect((await read()).previousSlugs).toEqual(['past']);
  expect((await read(b.id)).previousSlugs).toEqual(['other']);
});
