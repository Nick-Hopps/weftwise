import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { serializeWikiDocument } from '@/server/wiki/markdown';
import type { WikiDocument } from '@/lib/contracts';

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
