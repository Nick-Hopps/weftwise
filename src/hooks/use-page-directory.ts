'use client';
import { useQuery } from '@tanstack/react-query';
import { useApiFetch } from '@/lib/api-fetch';
import type { WikiPage } from '@/lib/contracts';
import { useCurrentSubject } from './use-current-subject';

/** 与侧栏共享目录。未打开的管理视图无需另外请求页面。 */
export function usePageDirectory(active = true) {
  const api = useApiFetch();
  const { id } = useCurrentSubject();
  return useQuery({
    queryKey: ['pages', id],
    enabled: !!id && active,
    staleTime: 30000,
    queryFn: async ({ signal }) => {
      const response = await api('/api/pages', { signal });
      if (!response.ok) throw new Error('Pages ' + response.status);
      return (await response.json()) as WikiPage[];
    },
  });
}
