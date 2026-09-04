import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mockGet = vi.fn();
const mockSetColor = vi.fn();
const mockRemove = vi.fn();

vi.mock('@/server/middleware/auth', () => ({ requireAuth: () => null, requireCsrf: () => null }));
vi.mock('@/server/db/repos/highlights-repo', () => ({
  get: (...a: unknown[]) => mockGet(...a),
  setColor: (...a: unknown[]) => mockSetColor(...a),
  remove: (...a: unknown[]) => mockRemove(...a),
}));

import { PATCH, DELETE } from '../route';

const ctx = { params: Promise.resolve({ id: 'hl-1' }) };

function req(body?: unknown, method: 'PATCH' | 'DELETE' = 'PATCH') {
  return new NextRequest('http://localhost/api/highlights/hl-1', {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  mockGet.mockReset().mockReturnValue({ id: 'hl-1', color: 'orange' });
  mockSetColor.mockReset();
  mockRemove.mockReset();
});

describe('PATCH /api/highlights/[id]', () => {
  it('改色成功', async () => {
    const res = await PATCH(req({ color: 'blue' }), ctx);
    expect(res.status).toBe(200);
    expect(mockSetColor).toHaveBeenCalledWith('hl-1', 'blue');
  });

  it('非法颜色 → 400', async () => {
    expect((await PATCH(req({ color: 'purple' }), ctx)).status).toBe(400);
    expect(mockSetColor).not.toHaveBeenCalled();
  });

  it('多余字段 → 400（strict）', async () => {
    expect((await PATCH(req({ color: 'blue', pageSlug: 'x' }), ctx)).status).toBe(400);
    expect(mockSetColor).not.toHaveBeenCalled();
  });

  it('不存在 → 404，不改色', async () => {
    mockGet.mockReturnValue(null);
    expect((await PATCH(req({ color: 'blue' }), ctx)).status).toBe(404);
    expect(mockSetColor).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/highlights/[id]', () => {
  it('删除成功', async () => {
    const res = await DELETE(req(undefined, 'DELETE'), ctx);
    expect(res.status).toBe(200);
    expect(mockRemove).toHaveBeenCalledWith('hl-1');
  });

  it('不存在 → 404', async () => {
    mockGet.mockReturnValue(null);
    expect((await DELETE(req(undefined, 'DELETE'), ctx)).status).toBe(404);
    expect(mockRemove).not.toHaveBeenCalled();
  });
});
