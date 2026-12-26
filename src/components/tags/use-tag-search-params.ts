'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { BEFORE_WORKSPACE_REFRESH, NAVIGATION_START } from '@/lib/workspace-navigation';

type SearchParamValue = string | string[] | null;
type PendingSearch = { from: string; params: URLSearchParams; timer?: number };

// 浏览器的历史额度还要留给导航。允许连续选四个条件，持续操作时每 900ms 恢复一次。
const WRITE_INTERVAL = 900;
const BURST_CREDIT = 3 * WRITE_INTERVAL;

/** Tags 两个视图共用的 URL 状态更新器，保留 Subject 与其他未知参数。 */
export function useTagSearchParams() {
  const route = useSearchParams().toString();
  const [searchParams, setSearchParams] = useState(() => new URLSearchParams(route));
  const [query, setQuery] = useState(searchParams.get('q') ?? '');
  const pending = useRef<PendingSearch | null>(null);
  const localAddress = useRef<string | null>(null);
  const refreshOrigin = useRef<string | null>(null);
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
    // 点击链接到收到服务端组件之间，地址栏仍指向标签页。跳转一开始就撤销旧任务。
    const leave = () => {
      cancel();
      localAddress.current = null;
      refreshOrigin.current = null;
    };
    let notification: PopStateEvent | null = null;
    const onPop = (event: PopStateEvent) => {
      if (event === notification) return;
      leave();
      restore();
    };
    const beforeRefresh = () => {
      refreshOrigin.current = window.location.href;
      if (localAddress.current !== window.location.href) return;
      // 只在显式刷新前让 App Router 读取地址。每次筛选时同步会触发第二次
      // 无法捕获的历史写入，还可能打断仍在等待中的导航。
      localAddress.current = null;
      notification = new PopStateEvent('popstate', { state: window.history.state });
      window.dispatchEvent(notification);
      notification = null;
    };
    window.addEventListener('popstate', onPop);
    window.addEventListener(NAVIGATION_START, leave);
    window.addEventListener(BEFORE_WORKSPACE_REFRESH, beforeRefresh);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener(NAVIGATION_START, leave);
      window.removeEventListener(BEFORE_WORKSPACE_REFRESH, beforeRefresh);
      leave();
    };
  }, [restore, cancel]);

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
      localAddress.current = url.href;
      setSearchParams(job.params);
    };
    write(true);
  }, []);

  // 本地筛选不触发路由渲染。再次进入 /tags 或刷新提交时，Next 给出的参数可能
  // 始终未变，因此要在提交后核对真实地址，跳过自己的写入与还在等待的输入。
  useLayoutEffect(() => {
    const from = window.location.href;
    const latest = localAddress.current;
    if (from === latest || pending.current?.from === from) return;
    if (refreshOrigin.current === from && latest) {
      // 只修复本页本次刷新回写。真正的导航、后退已在事件中清除标记。
      const params = pending.current?.from === latest ? pending.current.params : new URL(latest).searchParams;
      refreshOrigin.current = null;
      localAddress.current = null;
      cancel();
      pending.current = { from, params };
      flush();
      return;
    }
    const current = new URLSearchParams(window.location.search);
    if (current.toString() === route && (searchParams.toString() !== route || query !== (current.get('q') ?? ''))) {
      restore();
    }
  });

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
