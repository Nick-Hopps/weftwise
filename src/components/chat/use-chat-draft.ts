'use client';

import { useCallback, useLayoutEffect, useState, type SetStateAction } from 'react';
import { z } from 'zod';
import { SelectionVersionSchema } from '@/lib/contracts';
import { type ChatPassage, MAX_USER_MESSAGE_REFERENCES } from '@/lib/chat-reference';

const messageSchema = z.object({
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
              sourceVersion: SelectionVersionSchema.optional(),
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
  limitReached: z.boolean().optional(),
});

type DraftMessage = z.infer<typeof messageSchema>;
const draftSchema = messageSchema.extend({ alternatives: z.array(messageSchema).optional() });

type Draft = z.infer<typeof draftSchema>;
type RejectedSelection = { slug: string; version?: string };

function clearRejectedSelection(message: DraftMessage, rejected?: RejectedSelection): DraftMessage {
  if (!rejected) return message;
  const target = message.refs.findLast((ref) => ref.page?.slug === rejected.slug && ref.selection);
  // 本稿最后选中的目标已过期时，不能悄悄把配图目标退回到更早的选择。
  const lostTarget = target?.selection?.sourceVersion === rejected.version;
  return {
    ...message,
    refs: message.refs.map((ref) =>
      ref.page?.slug === rejected.slug && (lostTarget || ref.selection?.sourceVersion === rejected.version)
        ? { ...ref, selection: undefined }
        : ref,
    ),
  };
}
const empty = (): Draft => ({ input: '', refs: [], includePage: true });

function draftKey(subjectId: string | null, conversationId: string | null) {
  return subjectId ? 'weftwise:ask:' + JSON.stringify([subjectId, conversationId]) : '';
}
function load(key: string): Draft {
  try {
    const value = key && sessionStorage.getItem(key);
    if (value) {
      const draft = draftSchema.parse(JSON.parse(value));
      // 旧草稿只知道文字与位置，没有原文版本，保留摘录但不沿用坐标。
      for (const message of [draft, ...(draft.alternatives ?? [])]) {
        for (const ref of message.refs) if (!ref.selection?.sourceVersion) delete ref.selection;
      }
      return draft;
    }
  } catch {
    /* 浏览器禁用存储或草稿格式已变更。 */
  }
  return empty();
}
function save(key: string, draft: Draft) {
  if (!key) return;
  try {
    if (!draft.input && !draft.refs.length && draft.includePage && !draft.alternatives?.length)
      sessionStorage.removeItem(key);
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
        draft: { ...draft, limitReached: false, refs: typeof value === 'function' ? value(draft.refs) : value },
      })),
    [],
  );
  const attach = useCallback(
    (ref: ChatPassage) =>
      update(({ key, draft }) => {
        // 再次选中同一块将它放到最后。超限时不给之前的引用留下隐式配图目标。
        const remaining = draft.refs.filter((item) => item.id !== ref.id);
        const limitReached = remaining.length >= MAX_USER_MESSAGE_REFERENCES;
        const refs = limitReached
          ? remaining.map((item) => ({ ...item, selection: undefined }))
          : [...remaining, ref];
        return { key, draft: { ...draft, refs, limitReached } };
      }),
    [],
  );

  const restoreFailed = useCallback(
    (failed: DraftMessage, rejected?: RejectedSelection) =>
      update(({ key, draft }) => {
        const restored = clearRejectedSelection(failed, rejected);
        const alternatives = draft.alternatives?.map((message) => clearRejectedSelection(message, rejected));
        // 输入和引用必须成对恢复。下一问已经开始时，将失败的原问题作为独立稿件留存。
        if (!draft.input && !draft.refs.length && draft.includePage === failed.includePage)
          return { key, draft: { ...restored, alternatives } };
        return {
          key,
          draft: {
            ...clearRejectedSelection(draft, rejected),
            alternatives: [restored, ...(alternatives ?? [])],
          },
        };
      }),
    [],
  );

  const switchDraft = () =>
    update((current) => {
      const { alternatives, ...message } = current.draft;
      if (!alternatives?.length) return current;
      const [next, ...rest] = alternatives;
      if (message.input || message.refs.length || message.includePage !== next.includePage) rest.push(message);
      return { key: current.key, draft: { ...next, alternatives: rest } };
    });

  const togglePage = () =>
    update(({ key, draft }) => ({ key, draft: { ...draft, includePage: !draft.includePage } }));
  // 首张审批卡或回答结束时服务端给出会话号，此时可能已经在写下一问。
  const adopt = useCallback(
    (id: string) => {
      save(key, empty());
      update((previous) => ({ ...previous, key: draftKey(subjectId, id) }));
    },
    [subjectId, key],
  );
  const resetDraft = useCallback(() => update({ key, draft: empty() }), [key]);
  return {
    ...state.draft,
    setInput,
    setRefs,
    attach,
    restoreFailed,
    switchDraft,
    togglePage,
    adopt,
    resetDraft,
  };
}
