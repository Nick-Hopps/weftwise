'use client';
import { useState, useRef, useCallback, useEffect, useMemo } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUp, Check, StopCircle, TextQuote, X } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import { MessageList } from './message-list';
import { ChatToolbar } from './chat-toolbar';
import { useI18n } from '@/components/i18n-provider';
import { ConversationSwitcher } from './conversation-switcher';
import {
  createMessageStreamBatcher,
  type MessageStreamBatcher,
} from './message-stream-batcher';
import {
  chatMessageFromConversation,
  createOutgoingUserMessage,
} from './chat-message';
import { SaveToWikiButton } from './save-to-wiki-button';
import { PendingActionCard } from './pending-action-card';
import { replacePendingActions, upsertPendingAction } from './pending-action-state';
import {
  applyResetConfirmationDecision,
  resetIntentContext,
  type ResetConfirmationDecision,
  type ResetConfirmationState,
} from './reset-confirmation-state';
import { apiFetch, useApiFetch } from '@/lib/api-fetch';
import { createSSEParser } from '@/lib/sse-parser';
import { useUIStore } from '@/stores/ui-store';
import { useMotionPresence, type MotionProps } from '@/hooks/use-motion-presence';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import { cn } from '@/lib/cn';
import { wikiSlugFromPath } from '@/lib/route-params';
import { isImeComposing } from '@/lib/keyboard';
import { dispatchJobStarted, jobStartedDetailForAction } from '@/lib/job-started-event';
import { buildUserMessageReferences } from '@/lib/chat-reference';
import type { ChatMessage, Citation } from './chat-message';
import type {
  ConversationMessage,
  PendingActionView,
  SelectionAnchorInput,
  WebCitation,
  PendingActionResearchOverride,
} from '@/lib/contracts';

interface Passage {
  id: string;
  section: string | null;
  text: string;
  selection?: SelectionAnchorInput;
}

/** Split a page's markdown into referenceable passages, tagged by section. */
function parsePassages(content: string, title: string): Passage[] {
  const lines = content.replace(/\r/g, '').split('\n');
  const out: Passage[] = [];
  let section = title;
  let buf: string[] = [];
  const clean = (s: string) =>
    s
      .replace(/\[\[([^\]|]*)\|?([^\]]*)\]\]/g, (_m, a, b) => b || a)
      .replace(/[*`_>#]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  const flush = () => {
    const raw = clean(buf.join(' '));
    buf = [];
    if (raw.length >= 24) out.push({ id: String(out.length), section, text: raw });
  };
  for (const line of lines) {
    const h = line.match(/^#{1,3}\s+(.*)/);
    if (h) {
      flush();
      section = clean(h[1]) || section;
      continue;
    }
    if (line.trim() === '') {
      flush();
      continue;
    }
    if (/^\s*[-*]\s/.test(line)) {
      flush();
      buf.push(line.replace(/^\s*[-*]\s/, ''));
      flush();
      continue;
    }
    buf.push(line);
  }
  flush();
  return out.slice(0, 40);
}

// SSE 解析抽到 lib/sse-parser.ts（/api/query 与 /api/explain-cards 共用单一实现）。

interface ChatInterfaceProps {
  variant?: 'standalone' | 'embedded';
  hideHeader?: boolean;
}

export function ChatInterface({ variant = 'standalone', hideHeader = false }: ChatInterfaceProps = {}) {
  const { t } = useI18n();
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const currentConversationId = useUIStore((s) => s.currentConversationId);
  const setCurrentConversation = useUIStore((s) => s.setCurrentConversation);
  const pendingChatReference = useUIStore((s) => s.pendingChatReference);
  const consumePendingChatReference = useUIStore((s) => s.consumePendingChatReference);
  const apiFetchClient = useApiFetch();

  // 阅读页和编辑页都引用当前主题中已保存的正文。
  const currentPageSlug = wikiSlugFromPath(pathname ?? '') ?? undefined;

  // Referenceable passages from the open page (context-panel chat only).
  const { id: ctxSubjectId, slug: ctxSubjectSlug } = useCurrentSubject();
  const canReference = variant === 'embedded' && !!currentPageSlug;
  const { data: pageContent } = useQuery({
    queryKey: ['page-detail', ctxSubjectId, currentPageSlug],
    queryFn: async () => {
      if (!currentPageSlug) return null;
      const res = await apiFetchClient(`/api/pages/${currentPageSlug}`);
      if (!res.ok) throw new Error('Page ' + res.status);
      return (await res.json()) as { title: string; content: string };
    },
    enabled: canReference && !!ctxSubjectId,
    staleTime: 30_000,
  });
  const passages = useMemo(
    () =>
      pageContent?.content
        ? parsePassages(pageContent.content, pageContent.title ?? currentPageSlug ?? '')
        : [],
    [pageContent, currentPageSlug],
  );
  const canRef = canReference && passages.length > 0;
  const [refs, setRefs] = useState<Passage[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const picker = useMotionPresence(pickerOpen && canReference);
  const [composerFocused, setComposerFocused] = useState(false);
  // 页面身份包含主题。用 ref 区分切页和初次挂载，保留从选区刚送来的引用。
  const prevPage = useRef({ subjectId: ctxSubjectId, slug: currentPageSlug });
  useEffect(() => {
    if (prevPage.current.subjectId === ctxSubjectId && prevPage.current.slug === currentPageSlug) return;
    prevPage.current = { subjectId: ctxSubjectId, slug: currentPageSlug };
    setRefs([]);
    setPickerOpen(false);
  }, [ctxSubjectId, currentPageSlug]);

  // 选中正文文本点「Ask AI」→ ui-store 信箱 → 这里 pin 进引用并聚焦。
  // 仅 embedded（右侧面板）变体消费，避免命令面板等其它实例抢占。
  useEffect(() => {
    if (variant !== 'embedded') return;
    if (!pendingChatReference) return;
    const ref = consumePendingChatReference();
    if (!ref) return;
    setRefs((prev) => {
      const withoutAnchoredSelection = ref.selection
        ? prev.filter((item) => !item.selection)
        : prev;
      return withoutAnchoredSelection.some((x) => x.id === ref.id)
        ? withoutAnchoredSelection
        : [...withoutAnchoredSelection, {
            id: ref.id,
            section: ref.section,
            text: ref.text,
            selection: ref.selection,
          }];
    });
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [variant, pendingChatReference, consumePendingChatReference]);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [resetConfirmationState, setResetConfirmationState] =
    useState<ResetConfirmationState>('idle');
  const [pendingActions, setPendingActions] = useState<PendingActionView[]>([]);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const readerRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);
  const streamBatcherRef = useRef<MessageStreamBatcher | null>(null);
  // 记录「当前内存消息所属的会话 id」——防止 done 设置新 id 后再重拉覆盖流式消息
  const loadedConversationIdRef = useRef<string | null>(null);
  const loadedSubjectIdRef = useRef<string | null>(null);

  // 监听 conversation/subject 变化：并行恢复消息与审批操作；切换时取消旧请求。
  // 注意：done 事件会先把 loadedConversationIdRef 设为新 id，再 setCurrentConversation
  // 这样 useEffect 进来时 ref === currentConversationId，跳过重拉，避免覆盖流式消息
  useEffect(() => {
    const controller = new AbortController();
    if (
      currentConversationId === loadedConversationIdRef.current
      && ctxSubjectId === loadedSubjectIdRef.current
    ) return; // 自身 done 设置/未变，跳过重拉
    setResetConfirmationState('idle');
    if (!currentConversationId) {
      setMessages([]);
      setPendingActions([]);
      loadedConversationIdRef.current = null;
      loadedSubjectIdRef.current = ctxSubjectId ?? null;
      return;
    }
    (async () => {
      try {
        const [messagesResponse, actionsResponse] = await Promise.all([
          apiFetchClient(`/api/conversations/${currentConversationId}`, {
            signal: controller.signal,
          }),
          apiFetchClient(
            `/api/pending-actions?conversationId=${encodeURIComponent(currentConversationId)}`,
            { signal: controller.signal },
          ),
        ]);
        if (controller.signal.aborted) return;
        const messagesData = messagesResponse.ok
          ? await messagesResponse.json() as { messages: ConversationMessage[] }
          : { messages: [] };
        const actionsData = actionsResponse.ok
          ? await actionsResponse.json() as { actions: PendingActionView[] }
          : { actions: [] };
        if (controller.signal.aborted) return;
        setMessages(messagesData.messages.map(chatMessageFromConversation));
        setPendingActions(replacePendingActions(actionsData.actions));
        loadedConversationIdRef.current = currentConversationId;
        loadedSubjectIdRef.current = ctxSubjectId ?? null;
      } catch (error) {
        if ((error as Error).name === 'AbortError') return;
        setMessages([]);
        setPendingActions([]);
        loadedConversationIdRef.current = currentConversationId;
        loadedSubjectIdRef.current = ctxSubjectId ?? null;
      }
    })();
    return () => controller.abort();
  }, [currentConversationId, ctxSubjectId, apiFetchClient]);

  const lastAssistantMessage = messages.findLast((message) => message.role === 'assistant') ?? null;

  const updateLastAssistant = (updater: (msg: ChatMessage) => ChatMessage) => {
    setMessages((prev) => {
      const idx = prev.findLastIndex((m) => m.role === 'assistant');
      if (idx === -1) return prev;
      const next = [...prev];
      next[idx] = updater(next[idx]);
      return next;
    });
  };

  // 确认绑定发问时的主题，绝不能从晚到的响应中重新选择重置目标。
  const performReset = useCallback(async (subjectId: string | null, signal: AbortSignal) => {
    const active = () => !signal.aborted && useUIStore.getState().currentSubjectId === subjectId;
    if (!active()) return;
    try {
      // 缺少主题会触发全局重置，必须拒绝。
      if (!subjectId) {
        throw new Error(t('chat.save.subjectLoading'));
      }
      const res = await apiFetch('/api/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subjectId }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      await Promise.all(
        ['pages', 'page-detail', 'graph', 'search', 'jobs', 'backlinks', 'context', 'frontmatter']
          .map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
      );
      if (!active()) return;
      router.refresh();
      updateLastAssistant((msg) => ({
        ...msg,
        content: t('chat.reset.completed'),
      }));
    } catch (err) {
      if (!active()) return;
      const msg = err instanceof Error ? err.message : String(err);
      updateLastAssistant((m) => ({ ...m, content: t('chat.reset.failed', { error: msg }) }));
    }
  }, [queryClient, router, t]);

  const handlePendingAction = useCallback(async (
    actionId: string,
    decision: 'approve' | 'reject',
    override?: PendingActionResearchOverride,
  ) => {
    const subjectId = useUIStore.getState().currentSubjectId;
    if (!subjectId || busyActionId) return;
    setBusyActionId(actionId);
    try {
      const response = await apiFetchClient(`/api/pending-actions/${actionId}/${decision}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subjectId,
          ...(decision === 'approve' && override ? { payloadOverride: override } : {}),
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        action?: PendingActionView;
        error?: string;
        code?: string;
      };
      if (data.action) {
        setPendingActions((current) => upsertPendingAction(current, data.action!));
      }
      if (!response.ok) {
        throw new Error(data.error ?? `HTTP ${response.status}`);
      }
      if (!data.action) return;

      const startedJob = jobStartedDetailForAction(data.action);
      if (startedJob) dispatchJobStarted(startedJob);
      if (decision === 'approve' && data.action.kind === 'page-change') {
        await Promise.all(
          ['pages', 'page-detail', 'graph', 'search', 'backlinks', 'context', 'frontmatter', 'history']
            .map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
        );
        router.refresh();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Action request failed.';
      setPendingActions((current) => current.map((action) =>
        action.actionId === actionId
          ? { ...action, error: { code: 'ACTION_REQUEST_FAILED', message } }
          : action,
      ));
    } finally {
      setBusyActionId(null);
    }
  }, [apiFetchClient, busyActionId, queryClient, router]);

  const sendMessage = useCallback(async () => {
    const question = input.trim();
    if (!question || isLoading) return;
    setInput('');
    if (textareaRef.current) textareaRef.current.style.height = 'auto';

    // Pinned passages travel as extra context to the model, then clear.
    const sentRefs = refs;
    setRefs([]);
    const backendQuestion = sentRefs.length
      ? `Use these excerpts from "${pageContent?.title ?? currentPageSlug}" as context:\n${sentRefs
          .map((r) => `> [${r.section ?? 'Selection'}] ${r.text}`)
          .join('\n')}\n\nQuestion: ${question}`
      : question;
    const userReferences = currentPageSlug
      ? buildUserMessageReferences(sentRefs, {
          pageSlug: currentPageSlug,
          pageTitle: pageContent?.title ?? currentPageSlug,
          subjectSlug: ctxSubjectSlug,
        })
      : [];

    setIsLoading(true);
    setMessages((prev) => [...prev, createOutgoingUserMessage(question, userReferences)]);
    setMessages((prev) => [...prev, { role: 'assistant', content: '', citations: [] }]);
    const subjectId = useUIStore.getState().currentSubjectId;
    const controller = new AbortController();
    abortRef.current = controller;
    // 即使 fetch 忽略取消，或用户已经回到原主题，旧流也不得写入新会话。
    const active = () => abortRef.current === controller && !controller.signal.aborted
      && useUIStore.getState().currentSubjectId === subjectId;
    let streamBatcher: MessageStreamBatcher | null = null;

    try {
      const queryBody: Record<string, unknown> = {
        question: backendQuestion,
        userQuestion: question,
      };
      if (userReferences.length > 0) {
        queryBody.messageReferences = userReferences.map(({ section, excerpt }) => ({
          section,
          excerpt,
        }));
      }
      const intentContext = resetIntentContext(resetConfirmationState);
      if (intentContext) queryBody.intentContext = intentContext;
      const structuredSelection = sentRefs.find((ref) => ref.selection)?.selection;
      if (structuredSelection) queryBody.selection = structuredSelection;
      if (currentPageSlug) queryBody.pageSlug = currentPageSlug;
      if (subjectId) queryBody.subjectId = subjectId;
      const conversationId = useUIStore.getState().currentConversationId;
      if (conversationId) queryBody.conversationId = conversationId;

      const response = await apiFetch('/api/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(queryBody),
        signal: controller.signal,
      });
      if (!active()) {
        await response.body?.cancel();
        return;
      }

      if (!response.ok || !response.body) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        if (!active()) return;
        const errMsg = body.error ?? `Error: HTTP ${response.status}`;
        updateLastAssistant((msg) => ({ ...msg, content: errMsg }));
        return;
      }

      const reader = response.body.getReader();
      readerRef.current = reader;
      const decoder = new TextDecoder();
      const parser = createSSEParser();
      let fullContent = '';
      let shouldResetAfterStream = false;
      streamBatcher = createMessageStreamBatcher((content) => {
        if (active()) updateLastAssistant((message) => ({ ...message, content }));
      });
      streamBatcherRef.current = streamBatcher;

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (!active()) return;
          if (done) break;
          const chunk = decoder.decode(value, { stream: true });
          parser.push(chunk, ({ event, data }) => {
            if (event === 'answer-delta') {
              const delta = (data as { delta: string }).delta;
              fullContent += delta;
              streamBatcher?.push(fullContent);
            } else if (event === 'tool-call') {
              const { toolName, args } = data as { toolName: string; args: string };
              updateLastAssistant((msg) => ({
                ...msg,
                activity: [...(msg.activity ?? []), { tool: toolName, label: args }],
              }));
            } else if (event === 'citations') {
              const { citations, webCitations } = data as {
                citations: Citation[];
                webCitations?: WebCitation[];
              };
              updateLastAssistant((msg) => ({
                ...msg,
                citations,
                webCitations: webCitations ?? [],
              }));
            } else if (event === 'pending-action') {
              setPendingActions((current) =>
                upsertPendingAction(current, data as PendingActionView),
              );
            } else if (event === 'reset-confirmation') {
              const decision = (data as { decision: ResetConfirmationDecision }).decision;
              const transition = applyResetConfirmationDecision(
                resetConfirmationState,
                decision,
              );
              setResetConfirmationState(transition.state);
              shouldResetAfterStream = transition.shouldReset;
            } else if (event === 'error') {
              const message = (data as { error?: unknown }).error;
              const detail = typeof message === 'string' ? message : 'Query failed';
              fullContent = fullContent
                ? `${fullContent}\n\nError: ${detail}`
                : `Error: ${detail}`;
              streamBatcher?.push(fullContent);
            } else if (event === 'done') {
              const convId = (data as { conversationId?: string }).conversationId;
              if (convId) {
                // 先同步 ref，使随后 useEffect 因 ref === currentConversationId 而跳过重拉
                loadedConversationIdRef.current = convId;
                loadedSubjectIdRef.current = subjectId ?? null;
                if (convId !== useUIStore.getState().currentConversationId) {
                  setCurrentConversation(convId);
                }
                queryClient.invalidateQueries({ queryKey: ['conversations'] });
              }
            }
          });
        }
      } finally {
        reader.releaseLock();
        if (readerRef.current === reader) readerRef.current = null;
      }
      streamBatcher.flush();
      if (shouldResetAfterStream) await performReset(subjectId, controller.signal);
    } catch (err) {
      streamBatcher?.cancel();
      if (!active()) return;
      if ((err as Error).name === 'AbortError') {
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          if (last?.role === 'assistant' && !last.content) return prev.slice(0, -1);
          return prev;
        });
        return;
      }
      const errMsg = err instanceof Error ? err.message : 'Something went wrong';
      updateLastAssistant((msg) => ({ ...msg, content: errMsg }));
    } finally {
      if (streamBatcherRef.current === streamBatcher) streamBatcherRef.current = null;
      if (abortRef.current === controller) {
        abortRef.current = null;
        setIsLoading(false);
      }
    }
  }, [input, isLoading, resetConfirmationState, performReset, currentPageSlug, ctxSubjectSlug, refs, pageContent, setCurrentConversation, queryClient]);

  const cancelStream = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    readerRef.current?.cancel().catch(() => {});
    readerRef.current = null;
    streamBatcherRef.current?.cancel();
    streamBatcherRef.current = null;
  }, []);

  // 面板隐藏时仍可接收同主题回答，换主题或卸载时才取消。
  useEffect(() => {
    setIsLoading(false);
    return cancelStream;
  }, [ctxSubjectId, cancelStream]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposing(e)) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  const handleStop = useCallback(() => {
    cancelStream();
    setMessages((prev) => {
      const last = prev.at(-1);
      return last?.role === 'assistant' && !last.content ? prev.slice(0, -1) : prev;
    });
    setIsLoading(false);
  }, [cancelStream]);

  const handleClear = useCallback(() => {
    if (isLoading) handleStop();
    setMessages([]);
    setResetConfirmationState('idle');
  }, [handleStop, isLoading]);

  const handleNewConversation = useCallback(() => {
    if (isLoading) handleStop();
    setMessages([]);
    setPendingActions([]);
    setRefs([]);
    setPickerOpen(false);
    setResetConfirmationState('idle');
    loadedConversationIdRef.current = null;
    loadedSubjectIdRef.current = ctxSubjectId ?? null;
    setCurrentConversation(null);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [ctxSubjectId, handleStop, isLoading, setCurrentConversation]);

  const containerClass =
    variant === 'embedded'
      ? 'flex flex-col h-full bg-surface overflow-hidden'
      : 'flex flex-col h-full bg-surface rounded-md border border-border overflow-hidden';

  return (
    <div className={containerClass} onKeyDown={(event) => {
      if (!pickerOpen || event.key !== 'Escape' || event.nativeEvent.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      setPickerOpen(false);
      textareaRef.current?.focus();
    }}>
      {!hideHeader && (
        <div className="flex h-10 shrink-0 items-center px-4 border-b border-border">
          <h2 className="text-sm font-semibold text-foreground">{t('chat.title')}</h2>
        </div>
      )}

      <ChatToolbar
        conversationSwitcher={<ConversationSwitcher />}
        canClear={messages.length > 0}
        onClear={handleClear}
        onNewConversation={handleNewConversation}
        saveAction={(
          <SaveToWikiButton
            answer={!isLoading && lastAssistantMessage?.content
              ? lastAssistantMessage.content
              : null}
            citations={lastAssistantMessage?.citations ?? []}
            webCitations={lastAssistantMessage?.webCitations ?? []}
            disabled={isLoading}
          />
        )}
      />

      <MessageList
        key={currentConversationId ?? 'none'}
        messages={messages}
        isStreaming={isLoading}
        hasPage={!!currentPageSlug}
        onSuggestionClick={(s) => {
          setInput(s);
          textareaRef.current?.focus();
        }}
      />

      {pendingActions.length > 0 && (
        <div className="max-h-72 space-y-2 overflow-y-auto border-t border-border px-3 py-2">
          {pendingActions.map((action) => (
            <PendingActionCard
              key={action.actionId}
              action={action}
              busy={busyActionId === action.actionId}
              onApprove={(actionId, override) => void handlePendingAction(actionId, 'approve', override)}
              onReject={(actionId) => void handlePendingAction(actionId, 'reject')}
            />
          ))}
        </div>
      )}

      <div className="relative shrink-0 p-3 pt-2">
        {picker.present && canReference && (
          <ReferencePicker
            motion={picker.props}
            passages={passages}
            selected={refs}
            onPick={(p) => {
              setRefs((r) => (r.some((x) => x.id === p.id) ? r : [...r, p]));
              setPickerOpen(false);
              textareaRef.current?.focus();
            }}
            onClose={() => setPickerOpen(false)}
          />
        )}

        {/* Composer — one rounded surface holding references, the field, and the
            action row, with a focus ring on the whole container. */}
        <div
          className={cn(
            'overflow-hidden rounded-xl border bg-canvas transition-[border-color,box-shadow] duration-fast ease-standard',
            composerFocused
              ? 'border-accent ring-[3px] ring-accent/10'
              : 'border-border',
          )}
        >
          {refs.length > 0 && (
            <div className="flex flex-wrap gap-1.5 px-2.5 pt-2.5">
              {refs.map((r) => (
                <span
                  key={r.id}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-accent/25 bg-accent-subtle py-1 pl-2 pr-1"
                >
                  <TextQuote className="h-3 w-3 shrink-0 text-accent" />
                  <span title={r.text} className="max-w-[170px] truncate text-[11px] font-medium text-accent-strong">
                    {r.section ?? t('reader.selection')} · {r.text}
                  </span>
                  <button
                    type="button"
                    onClick={() => setRefs((rs) => rs.filter((x) => x.id !== r.id))}
                    aria-label={t('chat.removeReference')}
                    className="inline-flex rounded-sm p-0.5 text-accent-strong hover:bg-accent/10"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <textarea
            ref={textareaRef}
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              e.target.style.height = 'auto';
              e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px`;
            }}
            onKeyDown={handleKeyDown}
            onFocus={() => setComposerFocused(true)}
            onBlur={() => setComposerFocused(false)}
            data-initial-focus
            aria-label={t('chat.placeholder')}
            placeholder={t('chat.placeholder')}
            rows={2}
            className="block w-full resize-none border-0 bg-transparent px-3.5 pb-1 pt-3 text-base leading-6 sm:text-sm text-foreground placeholder:text-input-placeholder focus:outline-none"
          />

          <div className="flex items-center justify-between px-2 pb-2 pt-0.5">
            <button
              type="button"
              aria-expanded={pickerOpen}
              onClick={() => canRef && setPickerOpen((o) => !o)}
              disabled={!canRef}
              title={canRef ? undefined : t('chat.referenceUnavailable')}
              className={cn(
                'inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 text-xs transition-colors focus-ring',
                canRef
                  ? 'text-foreground-secondary hover:bg-subtle'
                  : 'cursor-not-allowed text-foreground-tertiary opacity-60',
                pickerOpen && 'bg-subtle',
              )}
            >
              <TextQuote className="h-3.5 w-3.5" />
              <span>{t('chat.reference')}</span>
            </button>

            {isLoading ? (
              <IconButton
                intent="danger"
                aria-label={t('chat.stopGenerating')}
                data-tip={t('chat.stop')}
                onClick={handleStop}
                className="tip tip-l rounded-full"
              >
                <StopCircle />
              </IconButton>
            ) : (
              <IconButton
                intent="primary"
                aria-label={t('chat.send')}
                data-tip={t('chat.sendShortcut')}
                onClick={sendMessage}
                disabled={!input.trim()}
                className="tip tip-l rounded-full"
              >
                <ArrowUp />
              </IconButton>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Popover listing the current page's passages to attach as chat references. */
function ReferencePicker({
  motion,
  passages,
  selected,
  onPick,
  onClose,
}: {
  motion: MotionProps;
  passages: Passage[];
  selected: Passage[];
  onPick: (p: Passage) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <>
      {!motion.inert && <div onClick={onClose} className="fixed inset-0 z-overlay" aria-hidden />}
      <div {...motion} data-motion="popover" className="absolute bottom-[calc(100%-8px)] left-3 right-3 z-sheet overflow-hidden rounded-lg border border-border bg-surface shadow-md">
        <div className="border-b border-border px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-foreground-tertiary">
          {t('chat.referenceFromPage')}
        </div>
        <div className="max-h-56 overflow-y-auto p-1">
          {passages.map((p) => {
            const on = selected.some((x) => x.id === p.id);
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => onPick(p)}
                disabled={on}
                className={cn(
                  'flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-left',
                  on ? 'opacity-55' : 'hover:bg-subtle',
                )}
              >
                {on ? (
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                ) : (
                  <TextQuote className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                )}
                <span className="min-w-0">
                  <span className="mb-0.5 block text-[11px] font-semibold text-foreground-secondary">
                    {p.section}
                  </span>
                  <span className="block text-xs text-foreground line-clamp-2">{p.text}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}
