'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useApiFetch } from '@/lib/api-fetch';
import type { IngestPreview, JobStreamEvent } from '@/lib/contracts';
import type { JobStreamStatus } from './job-stream-logic';

const boundaries = new Set(['ingest:start', 'job:retrying', 'ingest:url-refreshed']);
const refreshEvents = new Set([
  'ingest:chunking',
  'ingest:resuming',
  'ingest:planning',
  'ingest:planned',
  'ingest:outline',
  'ingest:section',
  'ingest:saved',
  'ingest:reused',
  'ingest:saving',
]);

type LoadingPhase = 'page' | 'completed';
type PreviewSnapshot = IngestPreview & { loadingPlaceholder?: LoadingPhase };

export function useIngestPreview(
  jobId: string,
  subjectId: string | undefined,
  status: JobStreamStatus,
  events: JobStreamEvent[],
  cancelled: boolean,
  reconnect: number,
) {
  const api = useApiFetch();
  const [slug, select] = useState('');
  const [compare, setCompare] = useState(false);
  const boundary = events.findLastIndex((e) => boundaries.has(e.type));
  const revision = events.findLastIndex((e) => refreshEvents.has(e.type));
  const token = (index: number) => events[index]?.id ?? index;
  const early = status === 'streaming' && events.findLastIndex((e) => e.type === 'ingest:planned') <= boundary;
  const sources = compare || early;
  const enabled = !!subjectId && !cancelled && status !== 'idle';
  // SSE 一批只取最后一个里程碑。首读尚无数据时 refetch 会复用旧 Promise，
  // 因此以事件游标切换查询，旧请求的响应只能写回原来的版本。
  const scope = ['ingest-preview', jobId, subjectId, status, reconnect, token(boundary)] as const;
  const { data, isError, isPlaceholderData, refetch } = useQuery<PreviewSnapshot>({
    queryKey: [...scope, slug, sources, token(Math.max(boundary, revision))],
    enabled,
    gcTime: 0,
    retry: false,
    placeholderData: (prior, previous) => {
      if (!prior || !previous) return;
      const key = previous.queryKey;
      // 任务、主题或重连代次不同都不得沿用上一轮快照。
      if (key[0] !== scope[0] || key[1] !== scope[1] || key[2] !== scope[2] || key[4] !== scope[4]) return;
      if (key[5] !== scope[5]) return;
      if (key[3] === scope[3]) {
        if (key[scope.length] === slug) return prior;
        // 切篇时只保持目录和推荐顺序，不能把旧稿、图片或摘录交给另一篇。
        const cleared = { ...prior, body: '', headings: [], images: [], sources: [], links: [] };
        if (slug && prior.pages.some((p) => p.slug === slug)) {
          return { ...cleared, selected: slug, loadingPlaceholder: 'page' as const };
        }
        return { ...cleared, selected: null };
      }
      // 刚进入完成态但成稿快照尚未返回时，保留外壳并清空旧稿，不把它伪装成已发布成稿。
      if (scope[3] !== 'completed' || prior.status === 'completed') return;
      return { ...prior, body: '', headings: [], images: [], sources: [], links: [], loadingPlaceholder: 'completed' as const };
    },
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ subjectId: subjectId!, slug, sources: sources ? '1' : '0' });
      const response = await api('/api/jobs/' + encodeURIComponent(jobId) + '/preview?' + params, {
        cache: 'no-store',
        signal,
      });
      if (!response.ok) throw new Error('Preview unavailable');
      const snapshot = (await response.json()) as IngestPreview;
      if (!Array.isArray(snapshot.pages)) throw new Error('Invalid preview');
      return snapshot;
    },
  });
  const loadingPlaceholder = isPlaceholderData && !isError ? data?.loadingPlaceholder : undefined;
  let snapshot: IngestPreview | undefined;
  if (data) {
    if (data.loadingPlaceholder) {
      const copy: PreviewSnapshot = { ...data };
      delete copy.loadingPlaceholder;
      snapshot = copy;
    } else {
      snapshot = data;
    }
  }
  const loadingPage = loadingPlaceholder === 'page';
  const loadingCompleted = loadingPlaceholder === 'completed';
  return {
    preview:
      enabled && !isError && (loadingCompleted || (status === 'completed') === (snapshot?.status === 'completed'))
        ? snapshot
        : undefined,
    previewError: isError && !cancelled,
    loadingPage,
    loadingCompleted,
    reloadPreview: () => void refetch(),
    onSelect: select,
    onCompare: setCompare,
  };
}
