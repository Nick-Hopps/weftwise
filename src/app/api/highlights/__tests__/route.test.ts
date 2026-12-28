import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const mockResolve = vi.fn();
const mockList = vi.fn();
const mockCreate = vi.fn();

vi.mock('@/server/middleware/auth', () => ({ requireAuth: () => null, requireCsrf: () => null }));
vi.mock('@/server/middleware/subject', () => ({
  resolveSubjectFromRequest: (req: unknown, opts?: unknown) => mockResolve(req, opts),
}));
const HighlightInputError = vi.hoisted(() => class HighlightInputError extends Error {});
vi.mock('@/server/services/highlight-service', () => ({
  listHighlights: (...a: unknown[]) => mockList(...a),
  createHighlight: (...a: unknown[]) => mockCreate(...a),
  HighlightInputError,
}));

import { GET, POST } from '../route';

const selection = {
  quote: 'TBN 基',
  section: '章节一',
  blockStart: 10,
  blockEnd: 42,
  occurrence: 0,
  color: 'orange',
};

function post(body: unknown) {
  return POST(new NextRequest('http://localhost/api/highlights', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  }));
}

beforeEach(() => {
  mockResolve.mockReset().mockReturnValue({ subject: { id: 's1', slug: 'general' }, error: null });
  mockList.mockReset().mockReturnValue([]);
  mockCreate.mockReset().mockReturnValue({ id: 'hl-1', color: 'orange' });
});

describe('GET /api/highlights', () => {
  it('返回该页高亮', async () => {
    mockList.mockReturnValue([{ id: 'hl-1' }]);
    const res = await GET(new NextRequest('http://localhost/api/highlights?pageSlug=topic'));
    expect(res.status).toBe(200);
    expect((await res.json()).highlights).toEqual([{ id: 'hl-1' }]);
    expect(mockList).toHaveBeenCalledWith('s1', 'topic');
  });

  it('缺 pageSlug → 400', async () => {
    const res = await GET(new NextRequest('http://localhost/api/highlights'));
    expect(res.status).toBe(400);
    expect(mockList).not.toHaveBeenCalled();
  });

  it('subject 缺失 → 透传 error', async () => {
    mockResolve.mockReturnValue({ subject: null, error: NextResponse.json({ error: 'x' }, { status: 400 }) });
    expect((await GET(new NextRequest('http://localhost/api/highlights?pageSlug=t'))).status).toBe(400);
    expect(mockList).not.toHaveBeenCalled();
  });
});

describe('POST /api/highlights', () => {
  it('happy path → 201 且落库', async () => {
    const res = await post({ pageSlug: 'topic', selection });
    expect(res.status).toBe(201);
    expect((await res.json()).highlight).toEqual({ id: 'hl-1', color: 'orange' });
    expect(mockCreate).toHaveBeenCalledWith({ id: 's1', slug: 'general' }, 'topic', selection);
  });

  it('非法颜色 → 400，不落库', async () => {
    const res = await post({ pageSlug: 'topic', selection: { ...selection, color: 'purple' } });
    expect(res.status).toBe(400);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('缺 occurrence → 400', async () => {
    const { occurrence: _drop, ...rest } = selection;
    expect((await post({ pageSlug: 'topic', selection: rest })).status).toBe(400);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('blockEnd <= blockStart → 400', async () => {
    const res = await post({ pageSlug: 'topic', selection: { ...selection, blockEnd: 10 } });
    expect(res.status).toBe(400);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('service 抛输入类错误（跨块 / meta 页 / 页不存在）→ 400 并回传消息', async () => {
    mockCreate.mockImplementation(() => {
      throw new HighlightInputError('Selection must fall within a single Markdown block.');
    });
    const res = await post({ pageSlug: 'topic', selection });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/single Markdown block/);
  });

  it('非输入类异常 → 500 且不回传内部消息（不泄露 vault 路径 / SQL 细节）', async () => {
    mockCreate.mockImplementation(() => {
      throw new Error('SQLITE_CONSTRAINT: /Users/somebody/vault/wiki/general/x.md');
    });
    const res = await post({ pageSlug: 'topic', selection });
    expect(res.status).toBe(500);
    expect((await res.json()).error).not.toMatch(/SQLITE_CONSTRAINT|vault/);
  });
});

it('高亮把原始正文指纹交给锚点校验', async () => {
  const current = { ...selection, sourceVersion: 'a'.repeat(64) };
  expect((await post({ pageSlug: 'topic', selection: current })).status).toBe(201);
  expect(mockCreate).toHaveBeenCalledWith(expect.any(Object), 'topic', current);
});

it('允许链接标签的可选位置，拒绝无效偏移', async () => {
  const current = { ...selection, linkPoint: { offset: 5, inset: 1 } };
  expect((await post({ pageSlug: 'topic', selection: current })).status).toBe(201);
  expect(mockCreate).toHaveBeenCalledWith(expect.anything(), 'topic', current);
  for (const linkPoint of [{ offset: -1, inset: 1 }, { offset: 2 }, { offset: 0, inset: 1.2 }]) {
    expect((await post({ pageSlug: 'topic', selection: { ...selection, linkPoint } })).status).toBe(400);
  }
  expect(mockCreate).toHaveBeenCalledTimes(1);
});


it('选区末尾的链接位置也按相同规则校验并透传', async () => {
  const linkPoint = { offset: 5, inset: 1, last: { offset: 9, inset: 0 } };
  const current = { ...selection, linkPoint };
  expect((await post({ pageSlug: 'topic', selection: current })).status).toBe(201);
  expect(mockCreate).toHaveBeenCalledWith(expect.anything(), 'topic', current);
  for (const last of [{ offset: -1, inset: 0 }, { offset: 9 }, { ...linkPoint }]) {
    const input = { ...selection, linkPoint: { ...linkPoint, last } };
    expect((await post({ pageSlug: 'topic', selection: input })).status).toBe(400);
  }
  expect(mockCreate).toHaveBeenCalledTimes(1);
});
