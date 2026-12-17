'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { receiveSearchTab, updateReadingList } from '@/lib/reading-navigation';
import type { ReadingDetail, ReadingList, ReadingScope, ReadingWrite } from '@/lib/contracts';
import { useApiFetch } from '@/lib/api-fetch';
import { useCurrentSubject } from './use-current-subject';
import { ReadingVisit } from '@/components/wiki/reading-visit';
import { trackReading, type ReadingEntry } from '@/components/wiki/reading-tracker';

interface Options {
  articleRef: RefObject<HTMLDivElement | null>;
  inColumn: boolean;
  covered?: boolean;
  slug: string;
  content: string;
  reading?: ReadingScope;
}

export function useReadingSession({ articleRef, inColumn, covered = false, slug, content, reading }: Options) {
  const { id } = useCurrentSubject();
  const subjectId = reading?.subjectId;
  const bodyVersion = reading?.bodyVersion;
  const resume = !!reading?.resume;
  const enabled = !!subjectId && id === subjectId;
  const client = useQueryClient();
  const api = useApiFetch();
  const queryKey = useMemo(() => ['reading-progress', subjectId, slug], [subjectId, slug]);
  // 同一地址刷新正文保留当前现场，切换主题、页面或入口才重新定位。
  const entry = useMemo<ReadingEntry>(
    () => ({ subjectId, slug, resume, entered: false, comparing: false, covered: false }),
    [subjectId, slug, resume],
  );
  const visit = useMemo(() => new ReadingVisit(entry.slug, bodyVersion ?? ''), [entry, bodyVersion]);
  const tracker = useRef<ReturnType<typeof trackReading> | null>(null);
  const active = useRef<ReadingVisit | null>(null);
  const [resumed, setResumed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<ReadingWrite['action'] | null>(null);

  const query = useQuery<ReadingDetail>({
    queryKey,
    enabled,
    // 分栏偏好或主题就绪后才启用。此时查询可能已挂载，必须重读本次访问的服务端进度。
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    refetchInterval: 30_000,
    queryFn: async ({ signal }) => {
      const res = await api('/api/reading-progress?slug=' + encodeURIComponent(slug), { signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    },
  });

  const send = useCallback(
    async (write: ReadingWrite, keepalive = false) => {
      if (active.current === visit && !keepalive) setSaving(true);
      try {
        const res = await api('/api/reading-progress', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ subjectId, write }),
          keepalive,
        });
        const result = await res.json();
        if (!res.ok && !(res.status === 409 && result.current)) throw new Error('HTTP ' + res.status);
        const detail: ReadingDetail = res.ok ? result : result.current;
        if (res.ok) visit.saved(detail);
        else visit.conflicted(detail);
        if (active.current === visit) setFailed(null);
        // 取消早于本次写入的查询。离开的旧实例只能要求新实例重取，不能覆写它的新位置。
        if (active.current === visit) {
          void client.cancelQueries({ queryKey });
          client.setQueryData(queryKey, detail);
        } else void client.invalidateQueries({ queryKey });
        const listKey = ['reading-progress-list', subjectId];
        const list = client.getQueryData<ReadingList>(listKey);
        if (active.current === visit && list && detail.record) {
          void client.cancelQueries({ queryKey: listKey });
          client.setQueryData(listKey, updateReadingList(list, detail.record));
        } else void client.invalidateQueries({ queryKey: listKey });
      } catch {
        visit.failed();
        if (active.current === visit) setFailed(write.action);
      } finally {
        if (active.current === visit) setSaving(false);
        // 后台没有下一次 tick。上一笔已确认后才有新 revision，冲突和失败由 visit 阻止补交。
        if (active.current !== visit || visit.paused) {
          const queued = visit.take(performance.now());
          if (queued) void send(queued, true);
        }
      }
    },
    [api, client, queryKey, subjectId, visit],
  );

  const flush = useCallback(
    (leaving: boolean) => {
      const write = visit.take(performance.now());
      if (write) void send(write, leaving);
    },
    [send, visit],
  );

  useLayoutEffect(() => {
    active.current = visit;
    setFailed(null);
    setSaving(false);
    setResumed(false);
    return () => {
      active.current = null;
    };
  }, [visit]);

  useLayoutEffect(() => {
    const root = articleRef.current;
    const scroll = inColumn ? root : document.getElementById('main-content');
    if (!enabled || !subjectId || !bodyVersion || !root || !scroll) return;
    const instance = trackReading({
      root,
      scroll,
      slug,
      content,
      subjectId,
      bodyVersion,
      resume,
      entry,
      visit,
      onResume: setResumed,
      flush,
    });
    tracker.current = instance;
    return () => {
      instance.destroy();
      tracker.current = null;
    };
  }, [articleRef, inColumn, content, enabled, subjectId, bodyVersion, slug, resume, entry, visit, flush]);

  useLayoutEffect(() => {
    tracker.current?.cover(covered);
  }, [covered, enabled, visit, inColumn]);

  // 跨标签定位只随本次文章访问创建，不随普通布局和对照列的切换销毁。
  useEffect(() => {
    if (!enabled || !subjectId) return;
    let disposed = false;
    void Promise.resolve().then(() => {
      if (disposed) return;
      entry.releaseTab = receiveSearchTab(subjectId, slug, (terms) => tracker.current?.locate(terms));
    });
    return () => {
      disposed = true;
      entry.releaseTab?.();
      entry.releaseTab = undefined;
    };
  }, [enabled, subjectId, slug, entry]);

  useLayoutEffect(() => {
    if (!enabled || !query.isFetchedAfterMount || !query.data) return;
    visit.receive(query.data);
    tracker.current?.enter(query.data);
  }, [enabled, visit, query.data, query.isFetchedAfterMount, inColumn]);

  useEffect(() => {
    if (!resumed) return;
    const timer = window.setTimeout(() => setResumed(false), 4500);
    return () => clearTimeout(timer);
  }, [resumed]);

  const [comparing, setComparing] = useState(false);
  const compare = useCallback((open: boolean) => {
    tracker.current?.compare(open);
    setComparing(open);
  }, []);

  function acknowledge() {
    const write = visit.confirm();
    if (write) void send(write);
  }

  return {
    record: query.data?.record,
    compare,
    comparing,
    stale: !!query.data && query.data.bodyVersion !== bodyVersion,
    error: query.isError || !!failed,
    saving,
    resumed,
    acknowledge,
    restart: () => {
      tracker.current?.restart();
      setResumed(false);
    },
    retry: () => {
      if (query.isError) void query.refetch();
      else if (failed === 'acknowledge') acknowledge();
      else {
        visit.retry();
        flush(false);
      }
    },
  };
}
