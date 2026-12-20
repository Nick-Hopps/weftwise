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
  const { data, isError, refetch } = useQuery<IngestPreview>({
    queryKey: [...scope, slug, sources, token(Math.max(boundary, revision))],
    enabled,
    gcTime: 0,
    retry: false,
    placeholderData: (prior, query) => {
      if (!prior || !query || !scope.every((v, i) => query.queryKey[i] === v)) return;
      if (query.queryKey[scope.length] === slug) return prior;
      // 切篇时只保持目录和推荐顺序，不能把旧稿、图片或摘录交给另一篇。
      return { ...prior, selected: null, body: '', headings: [], images: [], sources: [], links: [] };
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
  return {
    preview: enabled && !isError && (status === 'completed') === (data?.status === 'completed') ? data : undefined,
    previewError: isError && !cancelled,
    reloadPreview: () => void refetch(),
    onSelect: select,
    onCompare: setCompare,
  };
}
