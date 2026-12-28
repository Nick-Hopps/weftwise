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
/** 稳定空数组：query 未落地时每次新建 `[]` 会让上色层 effect 每渲染重跑一遍。 */
const NO_HIGHLIGHTS: PageHighlight[] = [];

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

  /**
   * 乐观写入 + 失败**定向**回滚。
   * - 写前 `cancelQueries`：在飞的 GET 若晚于乐观写入 resolve，会把乐观行整体
   *   覆盖掉，高亮先出现再消失——正是「即点即见」要避免的观感。
   * - 回滚用逆操作而非整体快照：并发两次写时，后一次的快照已含前一次的乐观行，
   *   还原快照会同时写回幽灵行并丢掉另一次的乐观行。
   */
  const mutate = useCallback(
    async (
      optimistic: (rows: PageHighlight[]) => PageHighlight[],
      rollback: (rows: PageHighlight[]) => PageHighlight[],
      request: () => Promise<Response>,
    ) => {
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<{ highlights: PageHighlight[] }>(queryKey, (old) => ({
        highlights: optimistic(old?.highlights ?? []),
      }));
      try {
        const res = await request();
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch (err) {
        queryClient.setQueryData<{ highlights: PageHighlight[] }>(queryKey, (old) => ({
          highlights: rollback(old?.highlights ?? []),
        }));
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
      // 乐观行用一次性临时 id：既是 React key，也是失败时定向回滚的凭据
      // （并发两次创建各有自己的 id，互不牵连）。
      const tempId = `optimistic-${now}-${Math.random().toString(36).slice(2, 8)}`;
      const optimisticRow: PageHighlight = {
        id: tempId,
        subjectId: subjectId ?? '',
        pageSlug,
        color: input.color,
        anchor: {
          start: input.blockStart,
          end: input.blockEnd,
          // 乐观行的 markdown 无从得知（客户端只有渲染文本，没有 canonical 源码）。
          // 它只在上色层做定位，第一级靠 offset 命中；服务端返回后即被真实行替换。
          // 注意：该占位值不满足 PersistedTextRangeAnchorSchema（markdown.min(1)），
          // 客户端从不 parse 缓存行，若将来要 parse 必须先补齐这里。
          markdown: '',
          prefix: '',
          suffix: '',
          quote: input.quote,
          section: input.section,
          occurrence: input.occurrence,
          ...(input.linkPoint && { linkPoint: input.linkPoint }),
        },
        createdAt: now,
        updatedAt: now,
      };
      await mutate(
        (rows) => [...rows, optimisticRow],
        (rows) => rows.filter((row) => row.id !== tempId),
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
      const previousColor = queryClient
        .getQueryData<{ highlights: PageHighlight[] }>(queryKey)
        ?.highlights.find((row) => row.id === id)?.color;
      await mutate(
        (rows) => rows.map((row) => (row.id === id ? { ...row, color } : row)),
        (rows) => (previousColor
          ? rows.map((row) => (row.id === id ? { ...row, color: previousColor } : row))
          : rows),
        () => apiFetch(`/api/highlights/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ color }),
        }),
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mutate, queryClient, subjectId, pageSlug],
  );

  const removeHighlight = useCallback(
    async (id: string) => {
      const removed = queryClient
        .getQueryData<{ highlights: PageHighlight[] }>(queryKey)
        ?.highlights.find((row) => row.id === id);
      await mutate(
        (rows) => rows.filter((row) => row.id !== id),
        // 回滚按原位插回，避免删除失败后行序跳动。
        (rows) => (removed && !rows.some((row) => row.id === id)
          ? [...rows, removed].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          : rows),
        () => apiFetch(`/api/highlights/${id}`, { method: 'DELETE' }),
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mutate, queryClient, subjectId, pageSlug],
  );

  return {
    highlights: data?.highlights ?? NO_HIGHLIGHTS,
    count: data?.highlights.length,
    createHighlight,
    recolorHighlight,
    removeHighlight,
  };
}
