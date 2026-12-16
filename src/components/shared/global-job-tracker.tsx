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
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api-fetch';
import type { TaskOverview, TaskSummary } from '@/lib/contracts';
import { JOB_STARTED_EVENT, type JobStartedEventDetail } from '@/lib/job-started-event';
import { shouldRefreshPageForCompletedJob } from './jobs-panel-state';

export const taskPageKey = ['task-center'] as const;
const overviewKey = ['job-overview'] as const;
function overviewChanged(previous: TaskOverview | undefined, next: TaskOverview | undefined) {
  return (
    previous &&
    next &&
    (previous.active !== next.active ||
      previous.recent !== next.recent ||
      previous.attention !== next.attention)
  );
}

async function refreshLists(client: QueryClient) {
  await Promise.all([taskPageKey, ['ingest-recent']].map((queryKey) => client.invalidateQueries({ queryKey })));
}

export async function refreshTasks(client: QueryClient) {
  const before = client.getQueryData<TaskOverview>(overviewKey);
  await client.invalidateQueries({ queryKey: overviewKey });
  // 可见状态变化由下方订阅统一刷新。失败、独立页面或更早的历史记录需要主动刷新。
  if (!overviewChanged(before, client.getQueryData<TaskOverview>(overviewKey))) await refreshLists(client);
}

interface Activity {
  data?: TaskOverview;
  loading: boolean;
  error: boolean;
  reload: () => void;
  notice: TaskSummary | null;
  dismiss: () => void;
  started?: string;
}

const Context = createContext<Activity>({
  loading: false,
  error: false,
  reload: () => {},
  notice: null,
  dismiss: () => {},
});
export const useTaskActivity = () => useContext(Context);

async function snapshot(signal: AbortSignal, tracked: string[]) {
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
  return { ...data, recovered, tracked };
}

/** 顶部、首页和反馈共用一次轮询。仅在页面实际展示进度、日志时订阅所选任务。 */
export function GlobalJobTracker({ children }: { children: ReactNode }) {
  const router = useRouter();
  const client = useQueryClient();
  const previous = useRef<TaskOverview>(undefined);
  const watched = useRef(new Set<string>());
  const [started, setStarted] = useState<string>();
  const [notice, setNotice] = useState<TaskSummary | null>(null);
  const { data, isLoading, isError, refetch, dataUpdatedAt } = useQuery({
    queryKey: overviewKey,
    queryFn: ({ signal }) => snapshot(signal, [...watched.current]),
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
    const finished = [...data.recovered, ...data.recent, ...data.attention].filter(
      (item) => ended.has(item.id) && watched.current.has(item.id),
    );
    for (const id of ended) watched.current.delete(id);
    for (const id of active) watched.current.add(id);
    setStarted((id) => (id && ended.has(id) ? undefined : id));
    setNotice((previous) => {
      const now = previous && data.recent.find((row) => row.id === previous.id);
      const prior =
        previous && !active.has(previous.id) && (!now || now.status === previous.status) ? previous : null;
      return (
        finished.find((item) => item.status === 'failed') ??
        (prior?.status === 'failed'
          ? prior
          : (finished.find(
              (item) => item.status === 'completed' && !['embed-index', 'reading-path'].includes(item.type),
            ) ?? prior))
      );
    });
    if (!finished.length) return;
    const keys = ['history'];
    if (finished.some((task) => task.status === 'completed'))
      keys.push('pages', 'page-detail', 'graph', 'subjects');
    if (finished.some((task) => task.type === 'ingest')) keys.push('sources');
    for (const key of keys) void client.invalidateQueries({ queryKey: [key] });
    if (
      finished.some(
        (task) => task.status === 'completed' && shouldRefreshPageForCompletedJob(task.type, task.status),
      )
    )
      router.refresh();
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
      notice,
      dismiss,
      reload,
    }),
    [data, isError, isLoading, started, notice, dismiss, reload],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
