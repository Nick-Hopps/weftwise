'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';

type SearchParamValue = string | string[] | null;
type PendingSearch = { from: string; params: URLSearchParams; timer?: number };

/** Tags 两个视图共用的 URL 状态更新器，保留 Subject 与其他未知参数。 */
export function useTagSearchParams() {
  const pathname = usePathname();
  const route = useSearchParams().toString();
  const [searchParams, setSearchParams] = useState(() => new URLSearchParams(route));
  const [query, setQuery] = useState(searchParams.get('q') ?? '');
  const pending = useRef<PendingSearch | null>(null);

  const cancel = useCallback(() => {
    window.clearTimeout(pending.current?.timer);
    pending.current = null;
  }, []);

  const restore = useCallback(() => {
    cancel();
    const current = new URLSearchParams(window.location.search);
    setSearchParams((prev) => prev.toString() === current.toString() ? prev : current);
    setQuery(current.get('q') ?? '');
  }, [cancel]);

  useEffect(() => {
    window.addEventListener('popstate', restore);
    return () => {
      window.removeEventListener('popstate', restore);
      cancel();
    };
  }, [restore, cancel]);

  useEffect(() => {
    // 只接收和地址栏一致的路由变化。旧路由迟到时保留尚未写入的新字。
    if (pending.current?.from === window.location.href) return;
    if (new URLSearchParams(window.location.search).toString() === route) restore();
  }, [pathname, route, restore]);

  const flush = useCallback(() => {
    const job = pending.current;
    if (!job) return;
    window.clearTimeout(job.timer);
    const write = (retry: boolean) => {
      if (pending.current !== job || window.location.href !== job.from) return;
      const url = new URL(job.from);
      url.search = job.params.toString();
      try {
        // 保留当前历史条目的路由状态。筛选仅消费本地缓存，无需触发路由恢复和二次写入。
        window.history.replaceState(window.history.state, '', url);
        pending.current = null;
        setSearchParams(job.params);
      } catch (error) {
        // 限流时延后重试一次。持续失败也保留本地筛选，供下一次操作合并。
        if (retry && error instanceof DOMException && error.name === 'SecurityError') {
          job.timer = window.setTimeout(() => write(false), 1000);
        }
      }
    };
    write(true);
  }, []);

  const updateSearchParams = useCallback((updates: Record<string, SearchParamValue>) => {
    if ('q' in updates) setQuery(typeof updates.q === 'string' ? updates.q : '');
    const from = window.location.href;
    const next = new URLSearchParams(pending.current?.from === from ? pending.current.params : window.location.search);
    cancel();
    for (const [key, value] of Object.entries(updates)) {
      next.delete(key);
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item) next.append(key, item);
        }
      } else if (value) {
        next.set(key, value);
      }
    }
    pending.current = { from, params: next };
    if ('q' in updates && Object.keys(updates).length === 1) {
      pending.current.timer = window.setTimeout(flush, 350);
    } else {
      setSearchParams(next);
      flush();
    }
  }, [cancel, flush]);

  return { searchParams, updateSearchParams, query, flush };
}
