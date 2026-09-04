'use client';

import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch, useApiFetch } from '@/lib/api-fetch';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import type { HighlightColor, HighlightCreateInput, PageHighlight } from '@/lib/contracts';

/**
 * 某页的选中文本高亮：列表 + 创建 / 改色 / 删除。
 * 三个写操作都走乐观更新——高亮必须即点即见，等一趟往返再上色会让人以为没点上；
 * 失败则回滚到请求前的快照并 invalidate 让服务端结果覆盖。
 */
export function usePageHighlights(pageSlug: string | null) {
  const subject = useCurrentSubject();
  const subjectId = subject?.id ?? null;
  const api = useApiFetch();
  const queryClient = useQueryClient();

  const queryKey = ['highlights', subjectId, pageSlug];
  const { data } = useQuery({
    queryKey,
    enabled: Boolean(subjectId && pageSlug),
    queryFn: async () => {
      const res = await api(`/api/highlights?pageSlug=${encodeURIComponent(pageSlug!)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as { highlights: PageHighlight[] };
    },
  });

  const mutate = useCallback(
    async (
      optimistic: (rows: PageHighlight[]) => PageHighlight[],
      request: () => Promise<Response>,
    ) => {
      const previous = queryClient.getQueryData<{ highlights: PageHighlight[] }>(queryKey);
      queryClient.setQueryData<{ highlights: PageHighlight[] }>(queryKey, (old) => ({
        highlights: optimistic(old?.highlights ?? []),
      }));
      try {
        const res = await request();
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch (err) {
        if (previous) queryClient.setQueryData(queryKey, previous);
        throw err;
      } finally {
        queryClient.invalidateQueries({ queryKey });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queryClient, subjectId, pageSlug],
  );

  const createHighlight = useCallback(
    async (input: HighlightCreateInput) => {
      if (!pageSlug) return;
      const now = new Date().toISOString();
      // 乐观行用临时 id；服务端返回后 invalidate 会用真实行替换。
      const optimisticRow: PageHighlight = {
        id: `optimistic-${now}-${input.occurrence}`,
        subjectId: subjectId ?? '',
        pageSlug,
        color: input.color,
        anchor: {
          start: input.blockStart,
          end: input.blockEnd,
          markdown: '',
          prefix: '',
          suffix: '',
          quote: input.quote,
          section: input.section,
          occurrence: input.occurrence,
        },
        createdAt: now,
        updatedAt: now,
      };
      await mutate(
        (rows) => [...rows, optimisticRow],
        () => apiFetch('/api/highlights', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pageSlug, subjectId, selection: input }),
        }),
      );
    },
    [mutate, pageSlug, subjectId],
  );

  const recolorHighlight = useCallback(
    async (id: string, color: HighlightColor) => {
      await mutate(
        (rows) => rows.map((row) => (row.id === id ? { ...row, color } : row)),
        () => apiFetch(`/api/highlights/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ color }),
        }),
      );
    },
    [mutate],
  );

  const removeHighlight = useCallback(
    async (id: string) => {
      await mutate(
        (rows) => rows.filter((row) => row.id !== id),
        () => apiFetch(`/api/highlights/${id}`, { method: 'DELETE' }),
      );
    },
    [mutate],
  );

  return {
    highlights: data?.highlights ?? [],
    createHighlight,
    recolorHighlight,
    removeHighlight,
  };
}
