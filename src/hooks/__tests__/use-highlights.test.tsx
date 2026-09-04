// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageHighlight } from '@/lib/contracts';

const apiFetchMock = vi.hoisted(() => vi.fn());
const useApiFetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api-fetch', () => ({
  apiFetch: (...a: unknown[]) => apiFetchMock(...a),
  useApiFetch: () => useApiFetchMock,
}));
vi.mock('@/hooks/use-current-subject', () => ({
  useCurrentSubject: () => ({ id: 's1', slug: 'general' }),
}));

import { usePageHighlights } from '@/hooks/use-highlights';

const existing: PageHighlight = {
  id: 'hl-1',
  subjectId: 's1',
  pageSlug: 'page',
  color: 'orange',
  anchor: {
    start: 0, end: 10, markdown: '原文段落', prefix: '', suffix: '',
    quote: '原文', section: null, occurrence: 0,
  },
  createdAt: '2026-09-04T00:00:00.000Z',
  updatedAt: '2026-09-04T00:00:00.000Z',
};

function ok(body: unknown) {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}
function fail() {
  return { ok: false, status: 500, json: async () => ({}) } as unknown as Response;
}

let client: QueryClient;
function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const input = {
  quote: '新高亮',
  section: null,
  blockStart: 0,
  blockEnd: 10,
  occurrence: 0,
  color: 'green' as const,
};

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  apiFetchMock.mockReset();
  useApiFetchMock.mockReset().mockResolvedValue(ok({ highlights: [existing] }));
});
afterEach(cleanup);

describe('usePageHighlights', () => {
  it('创建成功：乐观行先出现，落地后由服务端结果替换', async () => {
    apiFetchMock.mockResolvedValue(ok({ highlight: { ...existing, id: 'hl-2', color: 'green' } }));
    const { result } = renderHook(() => usePageHighlights('page'), { wrapper });
    await waitFor(() => expect(result.current.highlights).toHaveLength(1));

    useApiFetchMock.mockResolvedValue(ok({ highlights: [existing, { ...existing, id: 'hl-2', color: 'green' }] }));
    await act(async () => {
      await result.current.createHighlight(input);
    });
    await waitFor(() => expect(result.current.highlights.map((h) => h.color)).toEqual(['orange', 'green']));
    expect(result.current.highlights.some((h) => h.id.startsWith('optimistic-'))).toBe(false);
  });

  it('创建失败：乐观行被撤掉，既有行不受影响', async () => {
    apiFetchMock.mockResolvedValue(fail());
    const { result } = renderHook(() => usePageHighlights('page'), { wrapper });
    await waitFor(() => expect(result.current.highlights).toHaveLength(1));

    await act(async () => {
      await result.current.createHighlight(input).catch(() => {});
    });
    await waitFor(() => expect(result.current.highlights).toEqual([existing]));
  });

  it('改色失败：颜色回到原值（定向回滚，不整体覆盖）', async () => {
    apiFetchMock.mockResolvedValue(fail());
    const { result } = renderHook(() => usePageHighlights('page'), { wrapper });
    await waitFor(() => expect(result.current.highlights).toHaveLength(1));

    await act(async () => {
      await result.current.recolorHighlight('hl-1', 'blue').catch(() => {});
    });
    await waitFor(() => expect(result.current.highlights[0].color).toBe('orange'));
  });

  it('并发两次创建其中一次失败：不吞掉另一次的乐观行', async () => {
    const { result } = renderHook(() => usePageHighlights('page'), { wrapper });
    await waitFor(() => expect(result.current.highlights).toHaveLength(1));

    // 第一次失败、第二次成功；服务端最终只多出成功那条。
    apiFetchMock
      .mockResolvedValueOnce(fail())
      .mockResolvedValueOnce(ok({ highlight: { ...existing, id: 'hl-3', color: 'blue' } }));
    useApiFetchMock.mockResolvedValue(ok({ highlights: [existing, { ...existing, id: 'hl-3', color: 'blue' }] }));

    await act(async () => {
      await Promise.all([
        result.current.createHighlight(input).catch(() => {}),
        result.current.createHighlight({ ...input, color: 'blue', quote: '另一条' }).catch(() => {}),
      ]);
    });
    await waitFor(() => expect(result.current.highlights.map((h) => h.id)).toEqual(['hl-1', 'hl-3']));
  });

  it('删除失败：该行回到列表', async () => {
    apiFetchMock.mockResolvedValue(fail());
    const { result } = renderHook(() => usePageHighlights('page'), { wrapper });
    await waitFor(() => expect(result.current.highlights).toHaveLength(1));

    await act(async () => {
      await result.current.removeHighlight('hl-1').catch(() => {});
    });
    await waitFor(() => expect(result.current.highlights).toEqual([existing]));
  });
});
