'use client';

import { useCallback, useEffect, useRef, useState, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch, useApiFetch } from '@/lib/api-fetch';
import { createSSEParser } from '@/lib/sse-parser';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import { useI18n } from '@/components/i18n-provider';
import { createMessageStreamBatcher } from '@/components/chat/message-stream-batcher';
import type { ExplainCard, ExplainCardPatch, SelectionAnchorInput } from '@/lib/contracts';

/**
 * 深入解释卡片（P2）：某页卡片列表 + 选区流式生成 + 编辑/收起/删除。
 * 增量文本按帧合并，创建和完成直接写入查询缓存，done 后 invalidate 列表；
 * 例图异步落地经有界轮询刷新（imageQueued 后每 5s，最多 12 次）。
 */
export function useExplainCards(pageSlug: string | null, subjectSlug?: string) {
  // 同名页导航时 RSC 和工作区状态可能分两次到达。在两者一致前不发请求。
  const subject = useCurrentSubject();
  const { t } = useI18n();
  const subjectId = !subjectSlug || subjectSlug === subject.slug ? subject.id : null;
  const api = useApiFetch();
  const queryClient = useQueryClient();
  const [streaming, setStreaming] = useState<{ card: ExplainCard; text: string } | null>(null);
  const [generating, setGenerating] = useState(false);
  const [stoppedId, setStoppedId] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const queryKey = useMemo(() => ['explain-cards', subjectId, pageSlug], [subjectId, pageSlug]);

  const { data, isError, refetch } = useQuery({
    queryKey,
    enabled: Boolean(subjectId && pageSlug),
    queryFn: async ({ signal }) => {
      const res = await api('/api/explain-cards?pageSlug=' + encodeURIComponent(pageSlug!), { signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return (await res.json()) as { cards: ExplainCard[] };
    },
    // 另一个标签页生成中，或停止后的 GET 比服务器收到断开更早。
    refetchInterval: (query) =>
      query.state.data?.cards.some(
        (card) =>
          card.status === 'generating' &&
          card.id !== streaming?.card.id &&
          !card.recoverable,
      )
        ? 2_000
        : false,
  });

  useEffect(() => {
    setStreaming(null);
    setStoppedId(null);
    setGenerating(false);
    return () => {
      active.current?.abort();
      active.current = null;
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [queryKey]);

  const startImagePolling = useCallback(() => {
    if (pollRef.current) clearInterval(pollRef.current);
    let ticks = 0;
    pollRef.current = setInterval(() => {
      ticks += 1;
      void queryClient.invalidateQueries({ queryKey });
      if (ticks >= 12 && pollRef.current) clearInterval(pollRef.current);
    }, 5_000);
  }, [queryClient, queryKey]);

  const generate = useCallback(
    async (input: { selection: SelectionAnchorInput } | { retryCardId: string }) => {
      if (active.current || !subjectId || !pageSlug) return;
      const controller = new AbortController();
      const { signal } = controller;
      active.current = controller;
      if ('retryCardId' in input) {
        const current = queryClient.getQueryData<{ cards: ExplainCard[] }>(queryKey);
        const previous = current?.cards.find(
          (card) => card.id === input.retryCardId && card.status === 'failed',
        );
        if (previous) setStreaming({ card: { ...previous, status: 'generating', collapsed: false }, text: '' });
      }
      setStoppedId(null);
      setGenerating(true);
      let imageQueued = false;
      // 列表仍在加载或切回页面时，流的第一帧和终态都要立即可见。
      const receive = (card: ExplainCard) => {
        if (card.subjectId !== subjectId || card.pageSlug !== pageSlug) return;
        queryClient.setQueryData<{ cards: ExplainCard[] }>(queryKey, (old) => {
          const cards = new Map((old?.cards ?? []).map((item) => [item.id, item]));
          cards.set(card.id, card);
          return { cards: Array.from(cards.values()) };
        });
      };
      try {
        const response = await apiFetch('/api/explain-cards', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pageSlug, subjectId, ...input }),
          signal,
        });
        if (signal.aborted) {
          await response.body?.cancel();
          return;
        }
        if (!response.ok || !response.body) {
          const body = (await response.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error ?? 'HTTP ' + response.status);
        }
        const reader = response.body.getReader();
        let text = '';
        const batcher = createMessageStreamBatcher(content => {
          if (active.current !== controller || signal.aborted) return;
          setStreaming(s => s ? { ...s, text: content } : s);
        });
        const stopReader = () => {
          batcher.cancel();
          void reader.cancel().catch(() => {});
        };
        signal.addEventListener('abort', stopReader, { once: true });
        const decoder = new TextDecoder();
        const parser = createSSEParser();
        let completed = false;
        let error: Error | null = null;
        try {
          while (!signal.aborted) {
            const { done, value } = await reader.read();
            if (signal.aborted || done) break;
            parser.push(decoder.decode(value, { stream: true }), ({ event, data }) => {
              // 一个数据块可能包含多帧，只接受首个终态。
              if (completed || error) return;
              if (event === 'card-created') {
                const { card } = data as { card: ExplainCard };
                receive(card);
                setStreaming({ card, text: '' });
              } else if (event === 'delta') {
                text += (data as { delta: string }).delta;
                batcher.push(text);
              } else if (event === 'done') {
                const { card } = data as { card?: ExplainCard };
                if (card) receive(card);
                completed = true;
                imageQueued = (data as { imageQueued?: boolean }).imageQueued === true;
              } else if (event === 'error') {
                // parser 会捕获回调内的异常，在帧解析外报告给操作入口。
                error = new Error((data as { message?: string }).message ?? 'Generation failed');
              }
            });
            if (completed || error) {
              // 服务端已结算。结束本地流态和排队绘制，不等连接 EOF。
              stopReader();
              if (error) throw error;
              break;
            }
          }
          if (!signal.aborted && !completed) throw new Error('Incomplete explanation stream');
        } finally {
          batcher.cancel();
          signal.removeEventListener('abort', stopReader);
          reader.releaseLock();
        }
      } catch (error) {
        if (!signal.aborted) throw error;
      } finally {
        if (active.current === controller) {
          active.current = null;
          setGenerating(false);
          setStreaming(null);
          if (imageQueued) startImagePolling();
        }
        void queryClient.invalidateQueries({ queryKey });
      }
    },
    [subjectId, pageSlug, queryClient, queryKey, startImagePolling],
  );

  const stop = useCallback(() => {
    setStoppedId(streaming?.card.id ?? null);
    active.current?.abort();
  }, [streaming?.card.id]);
  const explainSelection = useCallback(
    (selection: SelectionAnchorInput) => generate({ selection }),
    [generate],
  );
  const retryCard = useCallback((retryCardId: string) => generate({ retryCardId }), [generate]);

  const collapseAll = useCallback(
    async (collapsed: boolean) => {
      if (!subjectId || !pageSlug) return;
      const res = await apiFetch('/api/explain-cards', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subjectId, pageSlug, collapsed }),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      await queryClient.invalidateQueries({ queryKey });
    },
    [subjectId, pageSlug, queryClient, queryKey],
  );

  const patchCard = useCallback(
    async (id: string, patch: ExplainCardPatch) => {
      const res = await apiFetch(`/api/explain-cards/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (res.status === 409) {
        void queryClient.invalidateQueries({ queryKey });
        throw new Error(t(patch.contentMd === undefined ? 'explainCard.saveError' : 'explainCard.changed'));
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      queryClient.invalidateQueries({ queryKey });
    },
    [queryClient, queryKey, t],
  );

  const removeCard = useCallback(
    async (id: string) => {
      const res = await apiFetch(`/api/explain-cards/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      queryClient.invalidateQueries({ queryKey });
    },
    [queryClient, queryKey],
  );

  const mergeCard = useCallback(
    async (id: string) => {
      const card = data?.cards.find((item) => item.id === id);
      if (!subjectId || !card || card.status !== 'ready' || card.pageSlug !== pageSlug)
        throw new Error(t('explainCard.mergeChanged'));
      const base = { pageSlug: card.pageSlug, contentMd: card.contentMd };
      const res = await apiFetch(`/api/explain-cards/${id}/merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subjectId, base }),
      });
      if (res.status === 409) {
        void queryClient.invalidateQueries({ queryKey });
        throw new Error(t('explainCard.mergeChanged'));
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      // 正文已变：刷新卡片列表 + 页面缓存（页面组件由 router.refresh 承担，调用方负责）。
      queryClient.invalidateQueries({ queryKey });
      queryClient.invalidateQueries({ queryKey: ['pages'] });
      const result = await res.json().catch(() => null);
      return result?.cardRetained === true;
    },
    [data, pageSlug, queryClient, queryKey, subjectId, t],
  );

  return {
    cards: subjectId && pageSlug ? (data?.cards ?? []) : [],
    count: data?.cards.length,
    isError,
    refetch,
    streaming:
      streaming && streaming.card.subjectId === subjectId && streaming.card.pageSlug === pageSlug
        ? streaming
        : null,
    generating,
    stop,
    stoppedId,
    retryCard,
    collapseAll,
    explainSelection,
    patchCard,
    removeCard,
    mergeCard,
  };
}
