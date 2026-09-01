'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch, useApiFetch } from '@/lib/api-fetch';
import { createSSEParser } from '@/lib/sse-parser';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import type { ExplainCard, SelectionAnchorInput } from '@/lib/contracts';

/**
 * 深入解释卡片（P2）：某页卡片列表 + 选区流式生成 + 编辑/收起/删除。
 * 流式期间增量文本放本地 state（streamingText），done 后 invalidate 列表；
 * 例图异步落地经有界轮询刷新（imageQueued 后每 5s，最多 12 次）。
 */
export function useExplainCards(pageSlug: string | null) {
  const subject = useCurrentSubject();
  const subjectId = subject?.id ?? null;
  const api = useApiFetch();
  const queryClient = useQueryClient();
  const [streaming, setStreaming] = useState<{ card: ExplainCard; text: string } | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const queryKey = ['explain-cards', subjectId, pageSlug];
  const { data } = useQuery({
    queryKey,
    enabled: Boolean(subjectId && pageSlug),
    queryFn: async () => {
      const res = await api(`/api/explain-cards?pageSlug=${encodeURIComponent(pageSlug!)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as { cards: ExplainCard[] };
    },
  });

  useEffect(() => () => {
    if (pollRef.current) clearInterval(pollRef.current);
  }, []);

  const startImagePolling = useCallback(() => {
    if (pollRef.current) clearInterval(pollRef.current);
    let ticks = 0;
    pollRef.current = setInterval(() => {
      ticks += 1;
      queryClient.invalidateQueries({ queryKey });
      if (ticks >= 12 && pollRef.current) clearInterval(pollRef.current);
    }, 5_000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryClient, subjectId, pageSlug]);

  const explainSelection = useCallback(
    async (selection: SelectionAnchorInput) => {
      if (!subjectId || !pageSlug) return;
      const response = await apiFetch('/api/explain-cards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pageSlug, subjectId, selection }),
      });
      if (!response.ok || !response.body) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `HTTP ${response.status}`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const parser = createSSEParser();
      let text = '';
      let imageQueued = false;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          parser.push(decoder.decode(value, { stream: true }), ({ event, data }) => {
            if (event === 'card-created') {
              setStreaming({ card: (data as { card: ExplainCard }).card, text: '' });
            } else if (event === 'delta') {
              text += (data as { delta: string }).delta;
              setStreaming((s) => (s ? { ...s, text } : s));
            } else if (event === 'done') {
              imageQueued = (data as { imageQueued?: boolean }).imageQueued === true;
            } else if (event === 'error') {
              throw new Error((data as { message?: string }).message ?? 'generation failed');
            }
          });
        }
      } finally {
        setStreaming(null);
        queryClient.invalidateQueries({ queryKey });
        if (imageQueued) startImagePolling();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [subjectId, pageSlug, queryClient, startImagePolling],
  );

  const patchCard = useCallback(
    async (id: string, patch: { contentMd?: string; collapsed?: boolean }) => {
      const res = await apiFetch(`/api/explain-cards/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      queryClient.invalidateQueries({ queryKey });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queryClient, subjectId, pageSlug],
  );

  const removeCard = useCallback(
    async (id: string) => {
      const res = await apiFetch(`/api/explain-cards/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      queryClient.invalidateQueries({ queryKey });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queryClient, subjectId, pageSlug],
  );

  const mergeCard = useCallback(
    async (id: string) => {
      const res = await apiFetch(`/api/explain-cards/${id}/merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subjectId }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      // 正文已变：刷新卡片列表 + 页面缓存（页面组件由 router.refresh 承担，调用方负责）。
      queryClient.invalidateQueries({ queryKey });
      queryClient.invalidateQueries({ queryKey: ['pages'] });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queryClient, subjectId, pageSlug],
  );

  return {
    cards: data?.cards ?? [],
    streaming,
    explainSelection,
    patchCard,
    removeCard,
    mergeCard,
  };
}
