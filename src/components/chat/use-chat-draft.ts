'use client';

import { useCallback, useLayoutEffect, useState, type SetStateAction } from 'react';
import { z } from 'zod';
import { type ChatPassage, MAX_USER_MESSAGE_REFERENCES } from '@/lib/chat-reference';

const draftSchema = z.object({
  input: z.string(),
  refs: z
    .array(
      z
        .object({
          id: z.string(),
          section: z.string().nullable(),
          text: z.string(),
          page: z.object({ slug: z.string(), title: z.string() }).optional(),
          source: z.object({ id: z.string(), title: z.string() }).optional(),
          selection: z
            .object({
              quote: z.string(),
              section: z.string().nullable(),
              blockStart: z.number(),
              blockEnd: z.number(),
            })
            .optional(),
        })
        .refine((r) => !!r.page !== !!r.source),
    )
    .max(MAX_USER_MESSAGE_REFERENCES),
  includePage: z.boolean(),
});

type Draft = z.infer<typeof draftSchema>;
const empty = (): Draft => ({ input: '', refs: [], includePage: true });

function draftKey(subjectId: string | null, conversationId: string | null) {
  return subjectId ? 'weftwise:ask:' + JSON.stringify([subjectId, conversationId]) : '';
}
function load(key: string): Draft {
  try {
    const value = key && sessionStorage.getItem(key);
    if (value) return draftSchema.parse(JSON.parse(value));
  } catch {
    /* 浏览器禁用存储或草稿格式已变更。 */
  }
  return empty();
}
function save(key: string, draft: Draft) {
  if (!key) return;
  try {
    if (!draft.input && !draft.refs.length && draft.includePage) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(draft));
  } catch {
    /* 存储不可用时仍允许本次输入。 */
  }
}

/** 草稿只留在这个标签页。将身份和草稿一起切换，避免渲染过渡时写进另一条会话。 */
export function useChatDraft(subjectId: string | null, conversationId: string | null) {
  const key = draftKey(subjectId, conversationId);
  const [state, update] = useState(() => ({ key, draft: load(key) }));
  if (state.key !== key) update({ key, draft: load(key) });
  useLayoutEffect(() => {
    save(state.key, state.draft);
  }, [state]);

  const setInput = useCallback(
    (value: SetStateAction<string>) =>
      update(({ key, draft }) => ({
        key,
        draft: { ...draft, input: typeof value === 'function' ? value(draft.input) : value },
      })),
    [],
  );
  const setRefs = useCallback(
    (value: SetStateAction<ChatPassage[]>) =>
      update(({ key, draft }) => ({
        key,
        draft: { ...draft, refs: typeof value === 'function' ? value(draft.refs) : value },
      })),
    [],
  );
  const togglePage = () =>
    update(({ key, draft }) => ({ key, draft: { ...draft, includePage: !draft.includePage } }));
  // 首轮生成结束后服务端才会给出会话号，此时输入框可能已经在写下一问。
  const adopt = useCallback(
    (id: string) => {
      save(key, empty());
      update((previous) => ({ ...previous, key: draftKey(subjectId, id) }));
    },
    [subjectId, key],
  );
  const resetDraft = useCallback(() => update({ key, draft: empty() }), [key]);
  return { ...state.draft, setInput, setRefs, togglePage, adopt, resetDraft };
}
