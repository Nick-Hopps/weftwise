'use client';

import { useEffect, useState } from 'react';
import { distinguishPageTitles } from '@/lib/path-display';
import { useApiFetch } from '@/lib/api-fetch';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import type { WorkspaceSearchHit } from '@/lib/contracts';

export type SearchScope = 'all' | 'current';

export function useWikiSearch(query: string, scope: SearchScope, active = true) {
  const { id } = useCurrentSubject();
  const apiFetch = useApiFetch();
  const [attempt, setAttempt] = useState(0);
  const [response, setResponse] = useState<{
    key: string;
    results: WorkspaceSearchHit[];
    failed: boolean;
  }>();
  const q = query.trim();
  const key = JSON.stringify([id, q, scope, attempt]);
  useEffect(() => {
    // 退场时取消请求，但保留已显示的结果，避免弹窗在渐隐过程中塌缩。
    if (!active) return;
    setResponse(undefined);
    if (!id) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams(q ? { q, scope } : { recent: '1', scope });
        const res = await apiFetch('/api/search?' + params, { signal });
        if (!res.ok) throw new Error(String(res.status));
        const { results } = (await res.json()) as { results: WorkspaceSearchHit[] };
        if (signal.aborted) return;
        const titles = distinguishPageTitles(results.map((hit) => hit.page));
        setResponse({ key, results: results.map((hit, i) => ({ ...hit, page: titles[i] })), failed: false });
      } catch {
        if (!signal.aborted) setResponse({ key, results: [], failed: true });
      }
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [active, q, id, apiFetch, key, scope]);

  // 渲染时就隔离上一轮结果，避免防抖窗口内 Enter 打开旧页。
  const current = response?.key === key ? response : undefined;
  return {
    results: current?.results ?? [],
    isLoading: !!id && !current,
    failed: current?.failed,
    retry: () => setAttempt((value) => value + 1),
  };
}
