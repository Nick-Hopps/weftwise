import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  getAllPages: vi.fn(),
  readReadingPath: vi.fn(),
}));

vi.mock('@/server/middleware/auth', () => ({ requireAuth: () => null }));
vi.mock('@/server/middleware/subject', () => ({
  resolveSubjectFromRequest: () => ({ subject: { id: 's1', slug: 'music' }, error: null }),
}));
vi.mock('@/server/db/repos/pages-repo', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAllPages: (...args: unknown[]) => mocks.getAllPages(...args),
}));
vi.mock('@/server/reading-path/store', () => ({
  readReadingPath: (...args: unknown[]) => mocks.readReadingPath(...args),
}));

import { GET } from '../route';

const page = (slug: string, title: string, tags: string[] = []) => ({ slug, title, tags, summary: '' });

beforeEach(() => {
  mocks.getAllPages.mockReturnValue([
    page('index', '基础乐理 — 索引', ['meta']),
    page('triads', '三和弦'),
    page('pitch', '音名'),
    page('intervals', '音程'),
    page('log', '基础乐理 — 变更日志', ['meta']),
  ]);
  mocks.readReadingPath.mockReturnValue({ order: [], exists: false });
});

async function slugs(): Promise<string[]> {
  const res = await GET(new NextRequest('http://localhost/api/pages'));
  return ((await res.json()) as Array<{ slug: string }>).map((p) => p.slug);
}

describe('GET /api/pages', () => {
  it('内容页按学习路线清单排列，meta 页排在最后，清单中的失效 slug 忽略', async () => {
    mocks.readReadingPath.mockReturnValue({ order: ['pitch', 'gone', 'intervals', 'triads'], exists: true });
    expect(await slugs()).toEqual(['pitch', 'intervals', 'triads', 'index', 'log']);
    expect(mocks.readReadingPath).toHaveBeenCalledWith('music');
  });

  it('无清单时内容页保持仓库原顺序（按标题），不在清单的页按标题追加', async () => {
    const out = await slugs();
    expect(out.slice(-2)).toEqual(['index', 'log']);
    expect(new Set(out.slice(0, 3))).toEqual(new Set(['triads', 'pitch', 'intervals']));
    mocks.readReadingPath.mockReturnValue({ order: ['intervals'], exists: true });
    expect((await slugs())[0]).toBe('intervals');
  });
});
