'use client';

import { useCallback, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useApiFetch } from '@/lib/api-fetch';
import type { MasteryVerdict } from '@/lib/contracts';
import type { QuizEvidenceRecord } from '@/components/wiki/quiz-block';

const EMPTY_GRADES: QuizEvidenceRecord[] = [];

/** 单页掌握度的共享缓存键：阅读页历史自评与「信息」Tab 共用，避免重复请求。 */
export function pageMasteryKey(subjectId: string | null | undefined, slug: string) {
  return ['mastery', subjectId, slug] as const;
}

/**
 * 按需读取单页掌握度（`GET /api/mastery?slug=`）。
 * 只在阅读页和「信息」Tab 使用；QuizBlock 不经过这里，仍不依赖 React Query。
 */
export function usePageMastery(subjectId: string | null | undefined, slug: string, enabled: boolean) {
  const apiFetch = useApiFetch();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: pageMasteryKey(subjectId, slug),
    enabled: Boolean(subjectId) && enabled,
    queryFn: async ({ signal, queryKey: [, id, page] }) => {
      // 切换主题不会终止已排队的重试，显式沿用缓存键中的身份。
      if (!id) throw new Error('mastery subject unavailable');
      const params = new URLSearchParams({ slug: page, subjectId: id });
      const res = await apiFetch(`/api/mastery?${params}`, { signal });
      if (!res.ok) throw new Error(`mastery ${res.status}`);
      const body = (await res.json()) as { mastery?: MasteryVerdict };
      if (!body.mastery) throw new Error('mastery unavailable');
      return body.mastery;
    },
  });
  const mastery = query.data;
  const previousGrades = useMemo<QuizEvidenceRecord[]>(
    () => {
      const grades = (mastery?.recent ?? []).flatMap<QuizEvidenceRecord>((row) =>
        row.kind === 'quiz-correct' || row.kind === 'quiz-wrong'
          ? [{ anchor: row.anchor, questionFingerprint: row.questionFingerprint, kind: row.kind, createdAt: row.createdAt }]
          : [],
      );
      return grades.length ? grades : EMPTY_GRADES;
    },
    [mastery],
  );
  const invalidate = useCallback(() => {
    if (!subjectId) return;
    void queryClient.invalidateQueries({ queryKey: pageMasteryKey(subjectId, slug) });
    void queryClient.invalidateQueries({ queryKey: ['mastery-due', subjectId] });
  }, [queryClient, subjectId, slug]);
  return { ...query, mastery, previousGrades, invalidate };
}
