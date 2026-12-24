'use client';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiFetch } from '@/lib/api-fetch';
import type { ReaderSettings, StylePrefs, TeachingStart } from '@/lib/contracts';

export function useProfile() {
  const apiFetch = useApiFetch();
  return useQuery({
    queryKey: ['profile'],
    // 新建、改名或删除主题后再打开设置时，主题列表必须重新读取。
    refetchOnMount: 'always',
    queryFn: async ({ signal }): Promise<ReaderSettings> => {
      const res = await apiFetch('/api/profile', { signal });
      if (!res.ok) throw new Error(`profile ${res.status}`);
      return res.json();
    },
  });
}

export function useUpdateProfile() {
  const apiFetch = useApiFetch();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (patch: {
      backgroundSummary?: string;
      teachingStarts?: TeachingStart[];
      stylePrefs?: StylePrefs;
      markOnboarded?: boolean;
    }) => {
      const res = await apiFetch('/api/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (res.status === 404) await qc.invalidateQueries({ queryKey: ['profile'] });
      if (!res.ok) throw new Error(`profile PUT ${res.status}`);
      return res.json() as Promise<ReaderSettings>;
    },
    onSuccess: async (data) => {
      await qc.cancelQueries({ queryKey: ['profile'] });
      qc.setQueryData(['profile'], data);
      qc.invalidateQueries({ queryKey: ['profile'] });
    },
  });
}
