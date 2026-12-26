import { gunzipSync } from 'node:zlib';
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

  it('允许 gzip 的大目录解压后与原始 JSON 逐字节相同，保留主题、学习路线与 meta 位置', async () => {
    const pages = mocks.getAllPages();
    pages[2].summary = '位置与时间'.repeat(700);
    mocks.readReadingPath.mockReturnValue({ order: ['pitch', 'triads'], exists: true });
    const request = (encoding: string) => GET(new NextRequest('http://localhost/api/pages', {
      headers: { 'Accept-Encoding': encoding },
    }));
    const plain = await request('identity');
    const zipped = await request('br, GZip; q=0.8, identity;q=0.3');
    expect(mocks.getAllPages).toHaveBeenCalledWith('s1');
    expect(plain.headers.get('content-encoding')).toBeNull();
    expect(zipped.headers.get('content-encoding')).toBe('gzip');
    for (const response of [plain, zipped]) {
      expect(response.headers.get('vary')).toBe('Accept-Encoding');
      expect(response.headers.get('content-type')).toBe('application/json');
    }
    const expected = JSON.stringify([pages[2], pages[1], pages[3], pages[0], pages[4]]);
    expect(await plain.text()).toBe(expected);
    const bytes = Buffer.from(await zipped.arrayBuffer());
    expect(bytes.byteLength).toBeLessThan(Buffer.byteLength(expected));
    expect(gunzipSync(bytes)).toEqual(Buffer.from(expected));
  });

  it.each(['', 'br', 'x-gzip-test', 'gzip;q=0, *;q=1', 'gzip;q=0.1, identity;q=1', 'gzip;q=2'])(
    '不向未接受或不优先 gzip 的客户端发送压缩内容（%s）',
    async (encoding) => {
      mocks.getAllPages()[1].summary = '大目录'.repeat(1500);
      const res = await GET(new NextRequest('http://localhost/api/pages', {
        headers: { 'Accept-Encoding': encoding },
      }));
      expect(res.headers.get('content-encoding')).toBeNull();
      expect(res.headers.get('vary')).toBe('Accept-Encoding');
      expect(await res.json()).toHaveLength(5);
    },
  );

  it('没有编码声明的大目录保持原有 JSON，客户端明确禁用 identity 时小目录也能解码', async () => {
    const small = await GET(new NextRequest('http://localhost/api/pages', {
      headers: { 'Accept-Encoding': 'gzip, identity;q=0' },
    }));
    expect(small.headers.get('content-encoding')).toBe('gzip');
    expect(JSON.parse(gunzipSync(Buffer.from(await small.arrayBuffer())).toString())).toHaveLength(5);
    mocks.getAllPages()[1].summary = '大目录'.repeat(1500);
    const plain = await GET(new NextRequest('http://localhost/api/pages'));
    expect(plain.headers.get('content-encoding')).toBeNull();
    expect(await plain.json()).toHaveLength(5);
  });

  it.each([
    ['gzip, *;q=0', 'gzip'],
    ['*;q=0, gzip;q=0.5', 'gzip'],
    ['identity, gzip, *;q=0', null],
    ['*;q=0, gzip, identity;q=1', null],
    ['gzip, *;q=0.5', null],
  ] as const)('小目录区分通配符禁用与单独声明的 identity（%s）', async (encoding, expected) => {
    const response = await GET(new NextRequest('http://localhost/api/pages', {
      headers: { 'Accept-Encoding': encoding },
    }));
    expect(response.headers.get('content-encoding')).toBe(expected);
    const body = Buffer.from(await response.arrayBuffer());
    expect(JSON.parse((expected ? gunzipSync(body) : body).toString())).toHaveLength(5);
  });

  it('普通浏览器接受 gzip 时只压缩大目录', async () => {
    const request = () => GET(new NextRequest('http://localhost/api/pages', {
      headers: { 'Accept-Encoding': 'gzip, deflate, br' },
    }));
    const small = await request();
    expect(small.headers.get('content-encoding')).toBeNull();
    expect(await small.json()).toHaveLength(5);
    mocks.getAllPages()[1].summary = '大目录'.repeat(1500);
    expect((await request()).headers.get('content-encoding')).toBe('gzip');
  });
});
