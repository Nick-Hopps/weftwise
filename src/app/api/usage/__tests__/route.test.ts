import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  usageReport: vi.fn((options?: unknown) => {
    void options;
    return { rows: [], trend: [] };
  }),
  getSubject: vi.fn(),
}));

vi.mock('@/server/middleware/auth', () => ({ requireAuth: () => null }));
vi.mock('@/server/db/repos/usage-repo', () => ({
  usageReport: (options: unknown) => mocks.usageReport(options),
}));
vi.mock('@/server/db/repos/subjects-repo', () => ({
  getById: (id: unknown) => mocks.getSubject(id),
}));

import { GET } from '../route';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSubject.mockImplementation((id: string) => id === 's1' ? { id: 's1' } : null);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('GET /api/usage', () => {
  it('当天按服务器本地零点起算，并保留项目过滤', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 2, 8, 16, 45));
    const response = await GET(new NextRequest('http://localhost/api/usage?window=today&subjectId=s1'));
    expect(await response.json()).toMatchObject({ window: 'today', subjectId: 's1' });
    expect(mocks.usageReport).toHaveBeenCalledWith({
      sinceMs: new Date(2026, 2, 8).getTime(),
      untilMs: Date.now(),
      hourly: true,
      subjectId: 's1',
    });
  });

  it.each([
    ['?window=7d', '7d', 7],
    ['?window=30d', '30d', 30],
    ['', '30d', 30],
    ['?window=unknown', '30d', 30],
  ] as const)('保留滚动窗口及默认值 %s', async (query, window, days) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 2, 8, 16, 45));
    const response = await GET(new NextRequest('http://localhost/api/usage' + query));
    expect((await response.json()).window).toBe(window);
    expect(mocks.usageReport).toHaveBeenCalledWith({
      sinceMs: Date.now() - days * 86_400_000,
      untilMs: Date.now(),
      hourly: false,
    });
  });

  it('把有效 subjectId 与时间窗口传给 repo', async () => {
    const response = await GET(new NextRequest('http://localhost/api/usage?window=7d&subjectId=s1'));
    expect(response.status).toBe(200);
    expect(mocks.usageReport).toHaveBeenCalledWith({
      sinceMs: expect.any(Number),
      untilMs: expect.any(Number),
      hourly: false,
      subjectId: 's1',
    });
    expect((await response.json()).subjectId).toBe('s1');
  });

  it('缺省 subjectId 时查询全部项目', async () => {
    await GET(new NextRequest('http://localhost/api/usage?window=all'));
    expect(mocks.getSubject).not.toHaveBeenCalled();
    expect(mocks.usageReport).toHaveBeenCalledWith({ sinceMs: undefined, untilMs: expect.any(Number), hourly: false });
  });

  it('未知 subjectId 返回 400 且不查用量', async () => {
    const response = await GET(new NextRequest('http://localhost/api/usage?subjectId=missing'));
    expect(response.status).toBe(400);
    expect(mocks.usageReport).not.toHaveBeenCalled();
  });
});
