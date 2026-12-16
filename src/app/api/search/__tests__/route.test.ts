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
  second = subjects.create({ slug: 'mind', name: '认知科学', icon: 'orbit', color: 'teal' }).id;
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
    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ subjectSlug: 'ml', subjectName: '人工智能' }),
        expect.objectContaining({
          subjectSlug: 'mind',
          subjectName: '认知科学',
          appearance: { icon: 'orbit', color: 'teal' },
        }),
      ]),
    );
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

it('标题命中展示摘要，正文在页头、双链、表格和公式之后保留查找词', async () => {
  const body = [
    '---', 'title: 注意力机制', 'created: 2026-12-16', 'sources: [https://example.org/context]', '---',
    '# 注意力机制', '> [!background] 先修', '> [[other:source-slug|前置概念]] 是理解 [基础](https://example.org) 的起点。',
    '| $M=AB$ | 后续的 context 需要注意。 |',
  ].join('\n');
  repo.updateFtsEntry(first, 'shared', '注意力机制', '摘要', body);
  const title = (await (await search('注意力机制')).json()).results[0];
  expect(title.snippet).toBe('摘要');
  const hit = (await (await search('context')).json()).results[0];
  expect(hit.snippet).toContain('前置概念');
  expect(hit.snippet).toContain('基础');
  expect(hit.snippet).toContain('<mark>context</mark>');
  expect(hit.snippet).not.toMatch(/source-slug|\[|\||created:|https:|M=AB|#|sources:/);
});

it('长正文截取命中附近的可读片段，不让 URL 或 YAML 来源占首屏', async () => {
  repo.updateFtsEntry(first, 'shared', '注意力机制', '摘要',
    '---\ntitle: 注意力机制\nsources: [https://example.org/context]\n---\n' +
    '背景内容。'.repeat(150) + ' before context after ' + '后文。'.repeat(150));
  const hit = (await (await search('context')).json()).results[0];
  expect(hit.snippet).toContain('before <mark>context</mark> after');
  expect(hit.snippet.length).toBeLessThan(240);
});

it('主题目录按知识页计数，排除与首页相同的 meta 页面', async () => {
  const subjects = await import('@/server/db/repos/subjects-repo');
  insert(second, 'index', '索引', ['meta']);
  expect(subjects.countPages(first)).toBe(1);
  expect(subjects.countPages(second)).toBe(2);
});

it('只有显式最近阅读模式按真实阅读时间返回，区分同名文章，排除失效页与系统页，响应不含位置或正文', async () => {
  const { GET } = await import('../route');
  const db = (await import('@/server/db/client')).getRawDb();
  const insert = db.prepare(`INSERT INTO page_reading_progress
 (subject_id,slug,revision,location_json,location_version,furthest,current_version,updated_at)
 VALUES(?,?,'r','{"hidden":"private"}','v',?,'v',?)`);
  insert.run(first, 'shared', 44, '2026-12-15');
  insert.run(second, 'shared', 100, '2026-12-16');
  insert.run(second, 'deleted', 25, '2026-12-17');
  insert.run(second, 'log', 55, '2026-12-18');
  const query = async (scope: string) =>
    await (
      await GET(new NextRequest('http://localhost/api/search?recent=1&scope=' + scope + '&subjectId=' + first))
    ).json();
  expect((await (await search('', 'all')).json()).results).toEqual([]);
  const all = await query('all');
  expect(all.results).toMatchObject([
    { page: { subjectId: second, slug: 'shared', summary: '摘要' }, subjectSlug: 'mind', furthest: 100 },
    { page: { subjectId: first, slug: 'shared' }, subjectSlug: 'ml', furthest: 44 },
  ]);
  expect(JSON.stringify(all)).not.toMatch(/private|contentHash|locationJson/);
  expect((await query('current')).results).toHaveLength(1);
  expect((await query('ALL')).results).toHaveLength(1);
  vi.stubEnv('WIKI_API_KEY', 'test');
  expect((await GET(new NextRequest('http://localhost/api/search?recent=1&scope=all'))).status).toBe(401);
});
