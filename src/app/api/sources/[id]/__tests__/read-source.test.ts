import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';

let dir: string;
beforeEach(() => {
  vi.resetModules();
  dir = mkdtempSync(join(tmpdir(), 'source-preview-'));
  vi.stubEnv('DATABASE_PATH', join(dir, 'wiki.db'));
  vi.stubEnv('VAULT_PATH', join(dir, 'vault'));
  vi.stubEnv('WIKI_API_KEY', '');
});
afterEach(async () => {
  (await import('@/server/db/client')).getRawDb().close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function load(id: string, subjectId: string) {
  const { GET } = await import('../route');
  return GET(new NextRequest('http://localhost/api/sources/' + id + '?subjectId=' + subjectId), {
    params: Promise.resolve({ id }),
  });
}
it('来源预览只读取当前主题原文与关联，文本截断，另一主题同名不可见', async () => {
  const subjects = await import('@/server/db/repos/subjects-repo');
  const { saveRawSource } = await import('@/server/sources/source-store');
  const { linkPageSource } = await import('@/server/db/repos/sources-repo');
  const { upsertPage } = await import('@/server/db/repos/pages-repo');
  const first = subjects.getBySlug('general')!,
    other = subjects.create({ slug: 'other', name: 'Other' });
  const src = saveRawSource(first, 'long.md', 'a'.repeat(120010));
  for (const subject of [first, other]) {
    upsertPage({
      slug: 'intro',
      subjectId: subject.id,
      path: 'wiki/' + subject.slug + '/intro.md',
      title: subject.name,
      tags: [],
      summary: '',
      contentHash: 'h',
      updatedAt: '2026-12-17',
      createdAt: '2026-12-15',
    });
  }
  linkPageSource(first.id, 'intro', src.id);
  expect((await load(src.id, other.id)).status).toBe(404);
  const res = await load(src.id, first.id);
  const value = await res.json();
  expect(value.document.text).toHaveLength(120000);
  expect(value).toMatchObject({
    document: { name: 'long.md', truncated: true },
    unreferenced: false,
    pages: [{ title: first.name, slug: 'intro' }],
  });
  expect(value.document).not.toHaveProperty('metadataJson');
});
it('无引用来源仍可读；网页只返回已存数据，活动任务禁止删除或再次入队', async () => {
  const subjects = await import('@/server/db/repos/subjects-repo');
  const { saveUrlSource } = await import('@/server/sources/source-store');
  const { enqueue } = await import('@/server/jobs/queue');
  const sub = subjects.getBySlug('general')!;
  const src = saveUrlSource(sub, 'https://example.com/p');
  const mocked = vi.fn();
  vi.stubGlobal('fetch', mocked);
  try {
    const old = await (await load(src.id, sub.id)).json();
    expect(old).toMatchObject({
      unreferenced: true,
      document: { sourceUrl: 'https://example.com/p' },
      pages: [],
    });
    const task = enqueue('ingest', { sourceId: src.id, subjectId: sub.id }, sub.id);
    const next = await (await load(src.id, sub.id)).json();
    expect(next.activeTaskId).toBe(task.id);
    expect(mocked).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
