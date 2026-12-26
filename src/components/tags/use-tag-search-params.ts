'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';

type SearchParamValue = string | string[] | null;
type PendingSearch = { from: string; params: URLSearchParams; timer?: number };

// 每次筛选还会有一次路由写入。允许连续选四个条件，持续操作时每 900ms 恢复一次。
const WRITE_INTERVAL = 900;
const BURST_CREDIT = 3 * WRITE_INTERVAL;

/** Tags 两个视图共用的 URL 状态更新器，保留 Subject 与其他未知参数。 */
export function useTagSearchParams() {
  const pathname = usePathname();
  const route = useSearchParams().toString();
  const [searchParams, setSearchParams] = useState(() => new URLSearchParams(route));
  const [query, setQuery] = useState(searchParams.get('q') ?? '');
  const pending = useRef<PendingSearch | null>(null);
  const nextWriteAt = useRef(-BURST_CREDIT);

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
      const now = performance.now();
      if (now < nextWriteAt.current) {
        job.timer = window.setTimeout(() => write(retry), Math.ceil(nextWriteAt.current - now));
        return;
      }
      nextWriteAt.current = Math.max(nextWriteAt.current, now - BURST_CREDIT) + WRITE_INTERVAL;
      const url = new URL(job.from);
      url.search = job.params.toString();
      try {
        // 先保留当前条目，避免写入被限流时 App Router 已开始恢复路由。
        window.history.replaceState(window.history.state, '', url);
      } catch (error) {
        // 限流时延后重试一次。持续失败也保留本地筛选，供下一次操作合并。
        if (retry && error instanceof DOMException && error.name === 'SecurityError') {
          job.timer = window.setTimeout(() => write(false), 1000);
        }
        return;
      }
      pending.current = null;
      setSearchParams(job.params);
      // 沿用原条目时 Next 会跳过地址同步。成功后让路由读取新地址，
      // 否则切换语言等操作触发 refresh 时会用旧筛选覆盖当前条目。
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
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
