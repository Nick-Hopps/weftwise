'use client';
import { useQuery } from '@tanstack/react-query';
import { useApiFetch } from '@/lib/api-fetch';
import type { SourceListEntry } from '@/lib/contracts';
import { useCurrentSubject } from './use-current-subject';

export function useSourceDirectory({ cachedOnly = false }: { cachedOnly?: boolean } = {}) {
  const { id } = useCurrentSubject();
  const api = useApiFetch();
  return useQuery({
    queryKey: ['sources', id],
    enabled: !!id && !cachedOnly,
    staleTime: 30000,
    queryFn: async ({ signal }) => {
      const res = await api('/api/sources', { signal });
      if (!res.ok) throw new Error('Sources ' + res.status);
      return ((await res.json()) as { sources: SourceListEntry[] }).sources;
    },
  });
}
