import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let dir: string;
let current: string;

beforeEach(async () => {
  vi.resetModules();
  dir = mkdtempSync(join(tmpdir(), 'subject-graph-'));
  vi.stubEnv('DATABASE_PATH', join(dir, 'wiki.db'));
  vi.stubEnv('WIKI_API_KEY', '');
  const subjects = await import('@/server/db/repos/subjects-repo');
  const repo = await import('@/server/db/repos/pages-repo');
  current = subjects.create({ slug: 'ai', name: 'AI' }).id;
  const other = subjects.create({ slug: 'books', name: 'Books' }).id;
  for (const subjectId of [current, other]) {
    for (const slug of ['alpha', 'beta', 'index']) {
      repo.upsertPage({
        subjectId, slug, title: slug, path: subjectId + '/' + slug + '.md',
        tags: slug === 'index' ? ['meta'] : ['Test'], summary: 'About ' + slug, contentHash: slug,
        createdAt: '2026-12-12', updatedAt: '2026-12-12',
      });
    }
    repo.setLinksForPage(subjectId, 'alpha', [
      ...['alpha', 'beta', 'beta', 'index', 'missing'].map((targetSlug) =>
        ({ targetSubjectId: subjectId, targetSlug, context: 'source context' })),
      { targetSubjectId: other, targetSlug: 'alpha', context: 'other' },
    ]);
    repo.setLinksForPage(subjectId, 'index', [{ targetSubjectId: subjectId, targetSlug: 'alpha', context: '' }]);
  }
});

afterEach(async () => {
  (await import('@/server/db/client')).getRawDb().close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('全图统计与探索首页一致，只计算图上实际存在的唯一有向边', async () => {
  const { GET } = await import('../route');
  const result = await GET(new NextRequest('http://localhost/api/graph?subjectId=' + current));
  expect(await result.json()).toMatchObject({
    nodes: [{ id: 'alpha', linkCount: 0, summary: 'About alpha', tags: ['Test'] }, { id: 'beta', linkCount: 1 }],
    edges: [{ source: 'alpha', target: 'beta' }],
    meta: { subjectId: current, nodeCount: 2, edgeCount: 1 },
  });
});

it('首页与全图共用主题查询，返回当前主题的可见页面和有向关系，省去原文上下文', async () => {
  const { getSubjectGraph } = await import('@/server/db/repos/pages-repo');
  const { pages, links } = getSubjectGraph(current);
  expect(pages.map((page) => page.slug)).toEqual(['alpha', 'beta']);
  expect(links).toEqual([{ subjectId: current, sourceSlug: 'alpha', targetSubjectId: current, targetSlug: 'beta' }]);
});
