'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import { fetchSubjects } from './subjects-api';

/** 与顶栏共享主题列表。界面展示名称，链接和请求继续使用 slug 与 ID。 */
export function useSubjectDirectory() {
  const { id, slug } = useCurrentSubject();
  const { data: subjects = [] } = useQuery({
    queryKey: ['subjects'],
    queryFn: fetchSubjects,
    staleTime: 30_000,
  });
  const byId = useMemo(() => new Map(subjects.map((s) => [s.id, s])), [subjects]);
  const name = (id && byId.get(id)?.name) || slug;
  return { id, slug, name, subjects, byId };
}
