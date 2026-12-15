'use client';
import { useCallback, useRef } from 'react';
import { useApiFetch } from '@/lib/api-fetch';
import { useUIStore } from '@/stores/ui-store';
import type { EvidenceKind, EvidenceStrength } from '@/lib/contracts';

export interface AppendEvidencePayload {
  slug: string;
  subjectSlug?: string;
  kind: EvidenceKind;
  anchor?: string;
  /** 仅 `quiz-correct` 会被服务端采纳（决策 5 的不对称）。 */
  strength?: EvidenceStrength;
  detail?: unknown;
}

export interface AppendEvidenceResult {
  ok?: boolean;
}

/**
 * 追加一条掌握度证据。**best-effort**：返回是否已记录，失败不阻断阅读。
 *
 * 不用 `useMutation`：调用方自行控制保存提示，
 * 掌握度本身也是读时派生（`/api/mastery` 各自按需取）。
 *
 * **刻意不在这里碰 react-query**：本 hook 被 `<QuizBlock>` 使用，而 QuizBlock 出现在
 * `renderMarkdown` 的全部六个消费方里——在这里 `useQueryClient()` 会让正文渲染硬依赖
 * QueryClientProvider。需要失效缓存的调用方自己传 `onRecorded`。
 */
export function useAppendEvidence(
  onRecorded?: (result: AppendEvidenceResult) => void,
): (payload: AppendEvidencePayload) => Promise<boolean> {
  const apiFetch = useApiFetch();
  // 阅读题目带服务端确定的主题，其他入口沿用当前活动主题。
  const subjectId = useUIStore((s) => s.currentSubjectId);
  // ref 持有：调用方常传内联箭头函数，直接进依赖会让 callback 每次渲染都换身份。
  const onRecordedRef = useRef(onRecorded);
  onRecordedRef.current = onRecorded;

  return useCallback(
    (payload: AppendEvidencePayload) => {
      return apiFetch('/api/evidence', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, subjectId: payload.subjectSlug ? undefined : subjectId ?? undefined }),
      })
        .then(async (res) => {
          if (!res.ok) {
            console.error(`[evidence] ${payload.kind} → ${res.status}`);
            return false;
          }
          onRecordedRef.current?.((await res.json()) as AppendEvidenceResult);
          return true;
        })
        .catch((error) => {
          console.error('[evidence] request failed', error);
          return false;
        });
    },
    [apiFetch, subjectId],
  );
}
