'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useRouter } from 'next/navigation';
import { refreshWorkspace } from '@/lib/workspace-navigation';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api-fetch';
import type { TaskOverview, TaskSummary, TaskPage } from '@/lib/contracts';
import { taskIsActive } from '@/lib/task-search';
import { JOB_STARTED_EVENT, type JobStartedEventDetail } from '@/lib/job-started-event';
import { pruneTaskNotifications, shouldRefreshPageForCompletedJob } from './jobs-panel-state';

export const taskPageKey = ['task-center'] as const;
const overviewKey = ['job-overview'] as const;
type Snapshot = Awaited<ReturnType<typeof snapshot>>;
function overviewChanged(previous?: Snapshot, next?: Snapshot) {
  if (!previous || !next || previous === next) return false;
  if (
    previous.primaryActive !== next.primaryActive ||
    previous.recent !== next.recent ||
    previous.attention !== next.attention
  )
    return true;
  // 列表先看到排队，摘要两次都没有包含此记录时，第一次补查也可能已是终态。
  if (next.observedChange) return true;
  if (previous.recovered === next.recovered) return false;
  // 只比较仍在追踪的旧记录。用户关掉提示后停止补查，不代表任务被删除。
  const tracked = new Set(next.tracked);
  const current = new Map(next.recovered.map((item) => [item.id, item]));
  return previous.recovered.some((item) => {
    if (!tracked.has(item.id)) return false;
    const now = current.get(item.id);
    return (
      !now ||
      now.status !== item.status ||
      now.attemptCount !== item.attemptCount ||
      now.requiresAuth !== item.requiresAuth ||
      now.completedAt !== item.completedAt
    );
  });
}

async function refreshLists(client: QueryClient) {
  // React Query 会复用尚未有数据的首次请求。先取消旧读取，避免较早的响应覆盖刷新。
  await client.cancelQueries({
    queryKey: taskPageKey,
    type: 'active',
    predicate: (query) => query.state.data === undefined,
  });
  await Promise.all([taskPageKey, ['ingest-recent']].map((queryKey) => client.invalidateQueries({ queryKey })));
}

export async function refreshTasks(client: QueryClient) {
  const before = client.getQueryData<Snapshot>(overviewKey);
  await client.invalidateQueries({ queryKey: overviewKey });
  // 可见状态变化由下方订阅统一刷新。失败、独立页面或更早的历史记录需要主动刷新。
  if (!overviewChanged(before, client.getQueryData<Snapshot>(overviewKey))) await refreshLists(client);
}

interface Activity {
  data?: TaskOverview & Pick<Snapshot, 'recovered'>;
  loading: boolean;
  error: boolean;
  reload: () => void;
  notice: TaskSummary | null;
  dismiss: () => void;
  started?: string;
  observePage: (page: TaskPage) => void;
  observeReused: (id: string, status: 'pending' | 'running') => void;
}

const Context = createContext<Activity>({
  loading: false,
  error: false,
  reload: () => {},
  notice: null,
  dismiss: () => {},
  observePage: () => {},
  observeReused: () => {},
});
export const useTaskActivity = () => useContext(Context);

type Observation = Pick<TaskSummary, 'id' | 'status'> & { attemptCount?: number };

async function snapshot(signal: AbortSignal, tracked: string[], visible: Map<string, Observation>) {
  const response = await apiFetch('/api/jobs?view=overview', { signal });
  if (!response.ok) throw Error('Task overview ' + response.status);
  const data = (await response.json()) as TaskOverview;
  const known = new Set([...data.active, ...data.recent, ...data.attention].map((task) => task.id));
  const missing = tracked.filter((id) => !known.has(id));
  const recovered: TaskSummary[] = [];
  // 短任务可能在两次轮询间被挤出最近记录。只按已追踪的 ID 补查，不逐个回放 SSE。
  for (let i = 0; i < missing.length; i += 40) {
    const params = new URLSearchParams({ view: 'tracked' });
    for (const id of missing.slice(i, i + 40)) params.append('id', id);
    const extra = await apiFetch('/api/jobs?' + params, { signal });
    if (!extra.ok) throw Error('Task recovery ' + extra.status);
    recovered.push(...((await extra.json()) as TaskSummary[]));
  }
  // 补查发生在主摘要之后。期间刚重试的任务还要跟到下一轮。
  const active = [...data.active, ...recovered.filter(taskIsActive)];
  const current = new Map(active.map((item) => [item.id, item]));
  const observedChange = Array.from(visible.values()).some((item) => {
    const now = current.get(item.id);
    return !now || item.status !== now.status || (item.attemptCount !== undefined && item.attemptCount !== now.attemptCount);
  });
  return {
    ...data,
    active,
    // 单列原摘要和补查结果，补查刚确认了列表上相同的排队状态时无需重读。
    primaryActive: data.active,
    recovered,
    tracked,
    observedChange,
  };
}

/** 顶部、首页和反馈共用一次轮询。仅在页面实际展示进度、日志时订阅所选任务。 */
export function GlobalJobTracker({ children }: { children: ReactNode }) {
  const router = useRouter();
  const client = useQueryClient();
  const previous = useRef<Snapshot>(undefined);
  const watched = useRef(new Set<string>());
  // 同次认领的终态只通知一次。已关闭的提示不能因迟到的列表响应再次出现。
  const notified = useRef(new Map<string, { attempt: number; status: TaskSummary['status'] }>());
  // 仅接收实际返回的新一页。补查后即消费观察记录，避免慢刷新期间把缓存里的
  // 同一次排队当成另一轮重试，反复提示终态或取消正在刷新的请求。
  const observations = useRef(new Map<string, Observation>());
  // 批量上传的快回执可能早于标签挂载。下一次摘要带上这些 ID，缺席时一并补查。
  // 复用任务不发布启动事件，也不改变首页正在展示的采集。
  const observeReused = useCallback((id: string, status: 'pending' | 'running') => {
    observations.current.set(id, { id, status });
  }, []);
  const observePage = useCallback((page: TaskPage) => {
    for (const item of page.selected ? [page.selected, ...page.items] : page.items) {
      if (taskIsActive(item)) observations.current.set(item.id, item);
      else observations.current.delete(item.id);
    }
  }, []);
  const [started, setStarted] = useState<string>();
  const [notice, setNotice] = useState<TaskSummary | null>(null);
  const { data, isLoading, isError, refetch, dataUpdatedAt } = useQuery({
    queryKey: overviewKey,
    queryFn: async ({ signal }) => {
      // 保留未关闭的失败提示直至用户处理。只核对状态，不再按新完成的任务提醒。
      const visible = new Map(observations.current);
      const ids = new Set([...watched.current, ...visible.keys()]);
      if (notice?.status === 'failed') ids.add(notice.id);
      const result = await snapshot(signal, [...ids], visible);
      if (!signal.aborted) {
        for (const [id, item] of visible) {
          watched.current.add(id);
          // 查询期间新到的同状态回执也要留给下一轮，尤其是没有轮次号的复用任务。
          if (observations.current.get(id) === item) observations.current.delete(id);
        }
      }
      return result;
    },
    staleTime: 2_000,
    refetchInterval: 5_000,
    retry: false,
  });
  useEffect(() => {
    const track = (e: Event) => {
      const { jobId, type } = (e as CustomEvent<JobStartedEventDetail>).detail;
      watched.current.add(jobId);
      setNotice((prev) => (prev?.id === jobId ? null : prev));
      if (type === 'ingest') setStarted(jobId);
      void client.cancelQueries({ queryKey: overviewKey }).then(() => refreshTasks(client));
    };
    window.addEventListener(JOB_STARTED_EVENT, track);
    return () => window.removeEventListener(JOB_STARTED_EVENT, track);
  }, [client]);

  useEffect(() => {
    if (!data) return;
    // React Query 对未变的数组保留引用。只在摘要变化时刷新当前筛选，避免重复读取整段历史。
    const prior = previous.current;
    previous.current = data;
    if (overviewChanged(prior, data)) void refreshLists(client);
    const active = new Set(data.active.map((item) => item.id));
    const ended = new Set(data.tracked.filter((id) => !active.has(id)));
    const terminal = [
      ...data.recovered.filter((item) => !taskIsActive(item)),
      ...data.recent,
      ...data.attention,
    ];
    pruneTaskNotifications(
      notified.current,
      active,
      terminal,
      observations.current,
      client.isFetching({ queryKey: taskPageKey }) > 0,
    );
    const finished = terminal.filter((item) => {
      if (!ended.has(item.id) || !watched.current.has(item.id)) return false;
      const last = notified.current.get(item.id);
      if (
        last &&
        (last.attempt > item.attemptCount ||
          (last.attempt === item.attemptCount && last.status === item.status))
      )
        return false;
      notified.current.set(item.id, { attempt: item.attemptCount, status: item.status });
      return true;
    });
    for (const id of ended) watched.current.delete(id);
    for (const id of active) watched.current.add(id);
    setStarted((id) => (id && ended.has(id) ? undefined : id));
    setNotice((previous) => {
      const now = previous && terminal.find((row) => row.id === previous.id);
      const prior =
        previous && !active.has(previous.id) && (now ? now.status === previous.status : !ended.has(previous.id))
          ? (now ?? previous)
          : null;
      return (
        finished.find((item) => item.status === 'failed') ??
        (prior?.status === 'failed'
          ? prior
          : (finished.find(
              (item) => item.status === 'completed' && !['embed-index', 'reading-path', 'subject-description'].includes(item.type),
            ) ?? prior))
      );
    });
    const completed = finished.some((task) => task.status === 'completed');
    // 两次轮询间完成的简介可能未被追踪。其他完成任务已触发刷新时无需重复请求。
    if (!completed && prior && data.recent.some((item) =>
      item.type === 'subject-description' && item.status === 'completed' &&
      !prior.recent.some((old) => old.id === item.id && old.status === 'completed'),
    )) void client.invalidateQueries({ queryKey: ['subjects'] });
    if (!finished.length) return;
    const keys = ['history'];
    if (completed) keys.push('pages', 'page-detail', 'graph', 'subjects');
    if (finished.some((task) => task.type === 'ingest')) keys.push('sources');
    for (const key of keys) void client.invalidateQueries({ queryKey: [key] });
    if (
      finished.some(
        (task) => task.status === 'completed' && shouldRefreshPageForCompletedJob(task.type, task.status),
      )
    )
      refreshWorkspace(router);
  }, [data, dataUpdatedAt, client, router]);

  useEffect(() => {
    if (notice?.status !== 'completed') return;
    const timer = setTimeout(() => setNotice(null), 4500);
    return () => clearTimeout(timer);
  }, [notice]);
  const dismiss = useCallback(() => setNotice(null), []);
  const reload = useCallback(() => void refetch(), [refetch]);
  const value = useMemo(
    () => ({
      data,
      error: isError,
      loading: isLoading,
      started,
      observePage,
      observeReused,
      notice,
      dismiss,
      reload,
    }),
    [data, isError, isLoading, started, notice, dismiss, reload, observePage, observeReused],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
