import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { serializeWikiDocument } from '@/server/wiki/markdown';
import type { WikiDocument } from '@/lib/contracts';

const sourcesForPage = vi.fn();
vi.mock('@/server/db/repos/sources-repo', () => ({ getSourcesForPage: (...args: unknown[]) => sourcesForPage(...args) }));
const mockGetPage = vi.fn();
const mockBacklinks = vi.fn();
const mockReadPage = vi.fn();
const mockResolve = vi.fn();
const mockResolvePageAlias = vi.fn();

vi.mock('@/server/middleware/auth', () => ({ requireAuth: () => null, requireCsrf: () => null }));
vi.mock('@/server/middleware/subject', () => ({
  resolveSubjectFromRequest: (request: unknown, options?: unknown) => mockResolve(request, options),
}));
vi.mock('@/server/db/repos/pages-repo', () => ({
  getPageBySlug: (subjectId: unknown, slug: unknown) => mockGetPage(subjectId, slug),
  resolvePageAlias: (subjectId: unknown, slug: unknown) => mockResolvePageAlias(subjectId, slug),
  getOutgoingPages: () => [{subjectId: 's2', slug:'next', title:'Next', contentHash:'private'}],
  getBacklinks: (subjectId: unknown, slug: unknown) => mockBacklinks(subjectId, slug),
  findPageBySlugAcrossSubjects: () => [],
}));
vi.mock('@/server/wiki/wiki-store', () => ({
  readPageInSubject: (subjectSlug: unknown, pageSlug: unknown) => mockReadPage(subjectSlug, pageSlug),
}));

import { GET } from '../route';

function call(slug: string[]) {
  const req = new NextRequest(`http://localhost/api/pages/${slug.join('/')}`);
  return GET(req, { params: Promise.resolve({ slug }) });
}

const DOC: WikiDocument = {
  frontmatter: {
    title: 'Vector Spaces',
    created: '2026-01-01',
    updated: '2026-01-02',
    tags: ['math'],
    sources: [],
  },
  body: 'A **vector space** is a set with vectors.',
  links: [],
};

beforeEach(() => {
  sourcesForPage.mockReset().mockReturnValue([]);
  mockGetPage.mockReset();
  mockBacklinks.mockReset();
  mockBacklinks.mockReturnValue([]);
  mockReadPage.mockReset();
  mockResolve.mockReset();
  mockResolvePageAlias.mockReset();
  mockResolvePageAlias.mockReturnValue(null);
  mockResolve.mockReturnValue({ subject: { id: 's1', slug: 'general' }, error: null });
});

describe('GET /api/pages/[...slug]', () => {
  it('页面存在时响应含 raw = serializeWikiDocument(doc)', async () => {
    mockGetPage.mockReturnValue({ slug: 'vector-spaces', title: 'Vector Spaces', tags: ['math'], createdAt: '2026-01-01', updatedAt: '2026-01-02' });
    mockReadPage.mockReturnValue(DOC);
    const res = await call(['vector-spaces']);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.raw).toBe(serializeWikiDocument(DOC));
    expect(body.outgoing).toEqual([{subjectId:'s2',slug:'next',title:'Next'}]);
    expect(body.content).toBe(DOC.body);
  });

  it('页面不存在时仍返回 404（行为不变）', async () => {
    mockGetPage.mockReturnValue(null);
    const res = await call(['missing']);
    expect(res.status).toBe(404);
  });

  it('旧 slug alias 返回 308 canonical redirect 并保留查询参数', async () => {
    mockGetPage.mockReturnValue(null);
    mockResolvePageAlias.mockReturnValue('new-page');
    const req = new NextRequest('http://localhost/api/pages/old-page?s=general');
    const res = await GET(req, { params: Promise.resolve({ slug: ['old-page'] }) });
    expect(res.status).toBe(308);
    expect(res.headers.get('location')).toBe('http://localhost/api/pages/new-page?s=general');
  });

  it('页面存在但 doc 为 null 时 raw 为空串', async () => {
    mockGetPage.mockReturnValue({ slug: 'x', title: 'X', tags: [], createdAt: '2026-01-01', updatedAt: '2026-01-01' });
    mockReadPage.mockReturnValue(null);
    const res = await call(['x']);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.raw).toBe('');
  });
});

it('预览只返回真实摘要和去重关联数量，不读 vault 正文', async () => {
  mockResolve.mockReturnValue({ subject: { id: 's1', slug: 'general', name: '基础知识' } });
  mockGetPage.mockReturnValue({
    slug: 'x',
    title: 'X',
    summary: '实际摘要',
    tags: ['linear'],
    contentHash: 'hidden',
  });
  mockBacklinks.mockReturnValue([
    { subjectId: 's2', slug: 'next' },
    { subjectId: 's1', slug: 'next' },
  ]);
  const res = await GET(new NextRequest('http://localhost/api/pages/x?view=preview'), {
    params: Promise.resolve({ slug: ['x'] }),
  });
  expect(await res.json()).toEqual({
    title: 'X',
    summary: '实际摘要',
    subjectName: '基础知识',
    tags: ['linear'],
    relatedCount: 2,
  });
  expect(mockReadPage).not.toHaveBeenCalled();
});

it('搜索预览只读目标主题，返回短正文节选，无 raw、隐藏 URL、代码和元数据', async () => {
  mockResolve.mockReturnValue({ subject: { id: 's1', slug: 'ml', name: '机器学习' } });
  mockGetPage.mockReturnValue({ slug: 'x', title: 'X', summary: 'Already in summary', tags: ['idea'] });
  mockReadPage.mockReturnValue({
    ...DOC,
    body:
      'Already in summary\n\n## Origins\n\n~~~text\nsecret\n~~~\n\nA sentence about [[choice|decisions]] with [source](https://example.com) and **proof**.\n\n' +
      'x'.repeat(700),
  });
  const req = new NextRequest('http://localhost/api/pages/x?view=search-preview&subjectId=s1');
  const res = await GET(req, { params: Promise.resolve({ slug: ['x'] }) });
  const body = await res.json();
  expect(body).toMatchObject({ subjectId: 's1', slug: 'x', heading: 'Origins' });
  expect(body.excerpt).toContain('A sentence about decisions with source and proof.');
  expect(body.excerpt.length).toBeLessThanOrEqual(360);
  expect(JSON.stringify(body)).not.toMatch(/secret|https:|Already in summary|contentHash|frontmatter|raw/);
  expect(mockReadPage).toHaveBeenCalledWith('ml', 'x');
});

it('meta 只返回当前主题的展示字段与字数，不序列化正文或链接内部字段', async () => {
  mockGetPage.mockReturnValue({ slug: 'a/b', title: 'Vector Spaces', contentHash: 'private' });
  mockReadPage.mockReturnValue({ ...DOC, body: '读一本书。[Read one book](https://example.org)' });
  mockBacklinks.mockReturnValue([{ subjectId: 's1', slug: 'back', title: 'Back', path: 'hidden' }]);
  const res = await GET(new NextRequest('http://localhost/api/pages/a/b?view=meta&subjectId=s1'), {
    params: Promise.resolve({ slug: ['a', 'b'] }),
  });
  expect(mockReadPage).toHaveBeenCalledWith('general', 'a/b');
  expect(await res.json()).toEqual({
    slug: 'a/b', title: 'Vector Spaces', subjectId: 's1', subjectSlug: 'general',
    frontmatter: DOC.frontmatter, wordCount: 7,
    outgoing: [{ subjectId: 's2', slug: 'next', title: 'Next' }],
    backlinks: [{ subjectId: 's1', slug: 'back', title: 'Back' }],
  });
});

it.each(['?view=meta', ''])('来源只下发同主题的展示字段，页头空数组仍有可对照的来源 %s', async view => {
  mockGetPage.mockReturnValue({ slug: 'a/b', title: 'Vector Spaces' });
  mockReadPage.mockReturnValue(DOC);
  sourcesForPage.mockReturnValue([{
    id: 'one', filename: 'paper.pdf', subjectId: 's1', metadataJson: '{"title":"Original","readerText":"private"}',
  }]);
  const res = await GET(new NextRequest('http://localhost/api/pages/a/b' + view), {
    params: Promise.resolve({ slug: ['a', 'b'] }),
  });
  const body = await res.json();
  expect(body.frontmatter.sources).toEqual([]);
  expect(body.sourceInfo).toEqual([{ id: 'one', name: 'paper.pdf', title: 'Original', kind: 'file' }]);
  expect(sourcesForPage).toHaveBeenCalledWith('s1', 'a/b');
  expect(JSON.stringify(body.sourceInfo)).not.toContain('private');
});

it('信息接口不下发网址中的账号或授权参数，标题预览完全跳过来源查询', async () => {
  mockGetPage.mockReturnValue({ slug: 'a', title: 'A', tags: [] });
  mockReadPage.mockReturnValue({
    ...DOC, frontmatter: { ...DOC.frontmatter, sources: ['https://name:private@example.org/guide?code=private'] },
  });
  const get = (view: string) => GET(new NextRequest('http://localhost/api/pages/a?view=' + view), {
    params: Promise.resolve({ slug: ['a'] }),
  });
  await get('preview');
  expect(sourcesForPage).not.toHaveBeenCalled();
  expect(JSON.stringify(await (await get('meta')).json())).not.toMatch(/private|code=|name:/);
});

it('信息接口与手写来源标签均不能泄露带空格的路径和查询所附参数', async () => {
  mockGetPage.mockReturnValue({ slug: 'a', title: 'A', tags: [] });
  const sources = ['https://example.org/docs/my file.pdf?token=private#secret', 'https://example.org/a?title=two words&token=private'];
  sourcesForPage.mockReturnValue([]);
  mockReadPage.mockReturnValue({ ...DOC, frontmatter: { ...DOC.frontmatter, sources } });
  const get = (search: string) => GET(new NextRequest('http://localhost/api/pages/a' + search), {
    params: Promise.resolve({ slug: ['a'] }),
  });
  const body = await (await get('?view=meta')).json();
  const labels = ['https://example.org/docs/my%20file.pdf…', 'https://example.org/a…'];
  expect(body.frontmatter.sources).toEqual(labels);
  expect(body.sourceInfo).toEqual(labels.map(name => ({ kind: 'manual', name })));
  expect(JSON.stringify(body)).not.toMatch(/private|token|secret|words/);
  const full = await (await get('')).json();
  expect(full.frontmatter.sources).toEqual(sources);
  expect(full.sourceInfo).toEqual(body.sourceInfo);
});

it('信息接口与手写来源不泄露相对网络路径的参数或第二个网址的用户信息', async () => {
  mockGetPage.mockReturnValue({ slug: 'a', title: 'A', tags: [] });
  const sources = [
    '//example.org/docs/my file?token=private#secret', 'https://example.org/a //bob:private@foo.example/b',
    'C# 教程 /doc?token=private', 'Q1? x = y ../docs/a?token=private', 'guide?download&token=private',
  ];
  sourcesForPage.mockReturnValue([]);
  mockReadPage.mockReturnValue({ ...DOC, frontmatter: { ...DOC.frontmatter, sources } });
  const get = (search: string) => GET(new NextRequest('http://localhost/api/pages/a' + search), {
    params: Promise.resolve({ slug: ['a'] }),
  });
  const body = await (await get('?view=meta')).json();
  const labels = ['//example.org/docs/my%20file…', 'https://example.org…', 'C# 教程 /doc…', 'Q1? x = y ../docs/a…', 'guide…'];
  expect(body.frontmatter.sources).toEqual(labels);
  expect(body.sourceInfo).toEqual(labels.map(name => ({ kind: 'manual', name })));
  expect(JSON.stringify(body)).not.toMatch(/private|token|secret|words/);
  const full = await (await get('')).json();
  expect(full.frontmatter.sources).toEqual(sources);
  expect(full.sourceInfo).toEqual(body.sourceInfo);
});

it('信息接口只显示脱敏后的原件名，仍按完整文件名匹配页头', async () => {
  mockGetPage.mockReturnValue({ slug: 'a', title: 'A', tags: [] });
  const filename = 'download?token=private&file=a.pdf';
  const sources = [filename, '?&token=private', '#&access_token=private', '?download now&token=private', 'guide? print now&token=private'];
  sourcesForPage.mockReturnValue([{ id: 'one', subjectId: 's1', filename, metadataJson: '{}' }]);
  mockReadPage.mockReturnValue({ ...DOC, frontmatter: { ...DOC.frontmatter, sources } });
  const get = (search: string) => GET(new NextRequest('http://localhost/api/pages/a' + search), {
    params: Promise.resolve({ slug: ['a'] }),
  });
  const body = await (await get('?view=meta')).json();
  const labels = ['download…', '…', '…', '…', 'guide…'];
  expect(body.frontmatter.sources).toEqual(labels);
  expect(body.sourceInfo).toEqual([
    { kind: 'file', id: 'one', name: labels[0] }, ...labels.slice(1).map(name => ({ kind: 'manual', name })),
  ]);
  expect(JSON.stringify(body)).not.toMatch(/private|token|file=a/);
  const full = await (await get('')).json();
  expect(full.frontmatter.sources).toEqual(sources);
  expect(full.sourceInfo).toEqual(body.sourceInfo);
});

it('同一信息页里原件名、来源标题和手写查询的等号两侧都可能有空白', async () => {
  mockGetPage.mockReturnValue({ slug: 'a', title: 'A', tags: [] });
  const filename = 'download? signature = private.pdf';
  const sources = [filename, '? access_token = private', 'guide? token = private#fragment', 'Q1? x = y'];
  sourcesForPage.mockReturnValue([{
    id: 'one', subjectId: 's1', filename, metadataJson: JSON.stringify({ title: '研究 # code = private' }),
  }]);
  mockReadPage.mockReturnValue({ ...DOC, frontmatter: { ...DOC.frontmatter, sources } });
  const get = (search: string) => GET(new NextRequest('http://localhost/api/pages/a' + search), {
    params: Promise.resolve({ slug: ['a'] }),
  });
  const meta = await (await get('?view=meta')).json();
  expect(meta.frontmatter.sources).toEqual(['download…', '…', 'guide…', 'Q1? x = y']);
  expect(meta.sourceInfo[0]).toEqual({ kind: 'file', id: 'one', name: 'download…', title: '研究 …' });
  expect(JSON.stringify(meta)).not.toMatch(/token|signature|private/);
  const full = await (await get('')).json();
  expect(full.frontmatter.sources).toEqual(sources);
  expect(full.sourceInfo).toEqual(meta.sourceInfo);
});

it('省略简报自动文件名中的主题，页头声明与来源条目使用相同显示规则', async () => {
  mockGetPage.mockReturnValue({ slug: 'a', title: 'A', tags: [] });
  const filename = 'prompt-示例-https-aexample-guidetokenprivate-20261228-1632-v2.md';
  const topic = '示例 https://a.example/guide?token=private';
  const sources = [filename, 'raw/' + filename, topic];
  sourcesForPage.mockReturnValue([{
    id: 'p', subjectId: 's1', filename, metadataJson: JSON.stringify({ kind: 'prompt', topic, title: topic }),
  }]);
  mockReadPage.mockReturnValue({ ...DOC, frontmatter: { ...DOC.frontmatter, sources } });
  const get = (search: string) => GET(new NextRequest('http://localhost/api/pages/a' + search), {
    params: Promise.resolve({ slug: ['a'] }),
  });
  const meta = await (await get('?view=meta')).json();
  const title = '示例 https://a.example/guide…';
  const name = 'prompt-20261228-1632-v2.md';
  expect(meta.sourceInfo).toEqual([{ kind: 'prompt', name, id: 'p', title }]);
  expect(meta.frontmatter.sources).toEqual([name, 'raw/' + name, title]);
  expect(JSON.stringify(meta)).not.toMatch(/token|private/);
  const full = await (await get('')).json();
  expect(full.frontmatter.sources).toEqual(sources);
  expect(full.sourceInfo).toEqual(meta.sourceInfo);
});


it.each(['https://', '//', 'http://'])('用旧截断标题声明出处时，meta 的页头和来源都隐藏地址中的账号 %s', async prefix => {
  const { normalizeSourcePresentation } = await import('@/server/sources/source-presentation');
  mockGetPage.mockReturnValue({ slug: 'a', title: 'A', tags: [] });
  const get = (query: string) => GET(new NextRequest('http://localhost/api/pages/a' + query), {
    params: Promise.resolve({ slug: ['a'] }),
  });
  for (const identity of ['alice:private', 'alice:1234', 'alice']) {
    const topic = '中'.repeat(299 - prefix.length - identity.length) + ' ' + prefix + identity + '@example.org/doc';
    const { title } = normalizeSourcePresentation({ title: topic });
    const sources = [title!];
    mockReadPage.mockReturnValue({ ...DOC, frontmatter: { ...DOC.frontmatter, sources } });
    for (const raw of [topic, undefined]) {
      sourcesForPage.mockReturnValue([{
        id: 'p', subjectId: 's1', filename: 'brief.md', metadataJson: JSON.stringify({ kind: 'prompt', topic: raw, title }),
      }]);
      const meta = await (await get('?view=meta')).json();
      expect(JSON.stringify(meta)).not.toMatch(/alice|private/);
      expect(meta.sourceInfo).toEqual([expect.objectContaining({ kind: 'prompt', id: 'p' })]);
      expect(meta.frontmatter.sources).toEqual([expect.stringMatching(/^中+ …$/)]);
      const full = await (await get('')).json();
      expect(full.frontmatter.sources).toEqual(sources);
      expect(full.sourceInfo).toEqual(meta.sourceInfo);
    }
  }
});
