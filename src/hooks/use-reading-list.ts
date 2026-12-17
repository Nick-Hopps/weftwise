'use client';

import { useQuery } from '@tanstack/react-query';
import { useApiFetch } from '@/lib/api-fetch';
import type { ReadingList } from '@/lib/contracts';
import { useCurrentSubject } from './use-current-subject';

/** 侧栏和首页共用 P3 的单份轻量清单。跨主题导航时，等当前身份与服务端页面一致再请求。 */
export function useReadingList(subjectId: string | null, active = true, initialData?: ReadingList) {
  const { id } = useCurrentSubject();
  const api = useApiFetch();
  return useQuery({
    queryKey: ['reading-progress-list', subjectId],
    enabled: !!subjectId && id === subjectId && active,
    initialData,
    initialDataUpdatedAt: 0,
    staleTime: 15_000,
    refetchOnWindowFocus: 'always',
    refetchInterval: 30_000,
    queryFn: async ({ signal }) => {
      const response = await api('/api/reading-progress', { signal });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return (await response.json()) as ReadingList;
    },
  });
}
