import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;
let first: string;
let second: string;
let repo: typeof import('@/server/db/repos/pages-repo');

function insert(subjectId: string, slug: string, title: string, tags: string[] = []) {
  const timestamp = '2026-12-12T00:00:00Z';
  repo.upsertPage({
    subjectId, slug, title, tags, path: 'wiki/' + subjectId + '/' + slug + '.md',
    updatedAt: timestamp, createdAt: timestamp, contentHash: slug, summary: '摘要',
  });
  repo.updateFtsEntry(subjectId, slug, title, '摘要', 'An example of alignment in context');
}

beforeEach(async () => {
  vi.resetModules();
  dir = mkdtempSync(join(tmpdir(), 'explore-search-'));
  vi.stubEnv('DATABASE_PATH', join(dir, 'wiki.db'));
  vi.stubEnv('WIKI_API_KEY', '');
  const subjects = await import('@/server/db/repos/subjects-repo');
  repo = await import('@/server/db/repos/pages-repo');
  first = subjects.create({ slug: 'ml', name: '人工智能' }).id;
  second = subjects.create({ slug: 'mind', name: '认知科学' }).id;
  insert(first, 'shared', '注意力机制');
  insert(second, 'shared', '注意力机制');
  insert(second, 'other', '多头注意力');
  insert(second, 'log', '注意力', ['meta']);
});

afterEach(async () => {
  (await import('@/server/db/client')).getRawDb().close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function search(q: string, scope = '', subjectId = first) {
  const { GET } = await import('../route');
  const params = new URLSearchParams({ q, subjectId });
  if (scope) params.set('scope', scope);
  return GET(new NextRequest('http://localhost/api/search?' + params));
}

describe('界面搜索', () => {
  it('当前范围能按中文标题片段命中，且问答用的 FTS 不变', async () => {
    const { results } = await (await search('注意力')).json();
    expect(results).toMatchObject([{ page: { subjectId: first, slug: 'shared' }, subjectSlug: 'ml', subjectName: '人工智能' }]);
    expect(repo.searchPages(first, '注意力')).toEqual([]);
    expect((await (await search('%', 'all')).json()).results).toEqual([]);
  });

  it('显式全局查询保留跨主题同名，去除同页重复与元页面', async () => {
    const { results } = await (await search('注意力机制', 'all')).json();
    expect(results).toHaveLength(2);
    expect(results).toEqual(expect.arrayContaining([
      expect.objectContaining({ subjectSlug: 'ml', subjectName: '人工智能' }),
      expect.objectContaining({ subjectSlug: 'mind', subjectName: '认知科学' }),
    ]));
    const { results: hits } = await (await search('注意力', 'all')).json();
    expect(hits).toHaveLength(3);
    expect(hits.map((hit: { page: {slug: string} }) => hit.page.slug)).not.toContain('log');
  });

  it('保留正文高亮，全局总数受限，精确标题优先', async () => {
    for (let i = 0; i < 55; i++) insert(second, 'page-' + i, 'alignment ' + i);
    insert(first, 'exact', 'alignment');
    const { results } = await (await search('alignment', 'all')).json();
    expect(results).toHaveLength(50);
    expect(results[0].page.slug).toBe('exact');
    const { results: body } = await (await search('context', 'current')).json();
    expect(body).toHaveLength(2);
    expect(body[0].snippet).toContain('<mark>context</mark>');
  });

  it('未授权、未知主题或拼错范围时不能扩大查询范围', async () => {
    expect((await search('alignment', 'all', 'absent')).status).toBe(404);
    expect((await (await search('alignment', 'ALL')).json()).results).toHaveLength(1);
    vi.stubEnv('WIKI_API_KEY', 'test');
    expect((await search('alignment', 'all')).status).toBe(401);
  });
});

it('界面搜索在限制返回数量之前排除元页面，保留可见标题和正文命中', async () => {
  for (let i = 0; i < 60; i++) {
    insert(second, 'meta-' + i, '注意力', ['meta']);
    insert(second, 'meta-body-' + i, 'alignment alignment alignment', ['meta']);
  }
  const titles = (await (await search('注意力', 'all')).json()).results;
  const body = (await (await search('alignment', 'all')).json()).results;
  expect.soft(titles).toHaveLength(3);
  expect(body).toHaveLength(3);
});
