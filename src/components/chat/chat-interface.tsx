'use client';
import { useState, useRef, useCallback, useEffect, useMemo, useLayoutEffect } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { refreshWorkspace } from '@/lib/workspace-navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUp, Check, FileText, Plus, StopCircle, TextQuote, X } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import { MessageList } from './message-list';
import { ChatToolbar } from './chat-toolbar';
import { useI18n } from '@/components/i18n-provider';
import { ConversationSwitcher } from './conversation-switcher';
import { createMessageStreamBatcher, type MessageStreamBatcher } from './message-stream-batcher';
import { chatMessageFromConversation, createOutgoingUserMessage } from './chat-message';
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
import { isImeComposing, isPlainEscape } from '@/lib/keyboard';
import { dispatchJobStarted, jobStartedDetailForAction } from '@/lib/job-started-event';
import {
  buildUserMessageReferences,
  MAX_USER_MESSAGE_REFERENCES,
  type ChatPassage as Passage,
} from '@/lib/chat-reference';
import { useChatDraft } from './use-chat-draft';
import type { ChatMessage, Citation } from './chat-message';
import type {
  ConversationMessage,
  PendingActionView,
  WebCitation,
  PendingActionResearchOverride,
} from '@/lib/contracts';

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
  pageAvailable?: boolean;
}

export function ChatInterface(props: ChatInterfaceProps = {}) {
  const subjectId = useUIStore((s) => s.currentSubjectId);
  return <ChatSession key={subjectId} {...props} />;
}

function ChatSession({
  variant = 'standalone',
  hideHeader = false,
  pageAvailable = true,
}: ChatInterfaceProps = {}) {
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
  const currentPageSlug = pageAvailable ? (wikiSlugFromPath(pathname ?? '') ?? undefined) : undefined;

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
  const {
    input,
    refs,
    includePage,
    setInput,
    setRefs,
    attach,
    limitReached,
    alternatives,
    restoreFailed,
    switchDraft,
    togglePage,
    adopt,
    resetDraft,
  } = useChatDraft(ctxSubjectId, currentConversationId);
  const currentTitle = pageContent?.title || currentPageSlug || '';
  const attachedPage = includePage ? currentPageSlug : undefined;
  const pendingQuestion = useUIStore((s) => s.pendingChatQuestion);
  const setBusy = useUIStore((s) => s.setAskAiBusy);
  const passages = useMemo(
    () =>
      pageContent?.content && currentPageSlug
        ? parsePassages(pageContent.content, currentTitle).map((p) => ({
            ...p,
            id: JSON.stringify([currentPageSlug, p.id]),
            page: { slug: currentPageSlug, title: currentTitle },
          }))
        : [],
    [pageContent, currentPageSlug, currentTitle],
  );
  const canRef = canReference && passages.length > 0 && refs.length < MAX_USER_MESSAGE_REFERENCES;
  const [pickerOpen, setPickerOpen] = useState(false);
  const picker = useMotionPresence(pickerOpen && canReference);
  const [composerFocused, setComposerFocused] = useState(false);
  useEffect(() => setPickerOpen(false), [ctxSubjectId, currentPageSlug, currentConversationId]);

  useEffect(() => {
    if (variant !== 'embedded' || !pendingQuestion || pendingQuestion.subjectId !== ctxSubjectId) return;
    if (useUIStore.getState().pendingChatQuestion !== pendingQuestion) return;
    useUIStore.setState({ pendingChatQuestion: null });
    setInput((previous) => (previous ? previous + '\n' + pendingQuestion.text : pendingQuestion.text));
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [variant, pendingQuestion, ctxSubjectId, setInput]);

  useEffect(() => {
    if (variant !== 'embedded' || !pendingChatReference) return;
    const ref = consumePendingChatReference();
    if (!ref) return;
    const page = ref.source
      ? undefined
      : (ref.page ?? (currentPageSlug ? { slug: currentPageSlug, title: currentTitle } : undefined));
    if (!page && !ref.source) return;
    const id = JSON.stringify([
      page?.slug,
      ref.source?.id,
      ref.id,
      ref.selection?.blockStart,
      ref.selection?.blockEnd,
      ref.selection?.sourceVersion,
    ]);
    attach({ ...ref, id, page });
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [variant, pendingChatReference, currentPageSlug, currentTitle, consumePendingChatReference, attach]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [resetConfirmationState, setResetConfirmationState] = useState<ResetConfirmationState>('idle');
  const [pendingActions, setPendingActions] = useState<PendingActionView[]>([]);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const pendingDecision = useRef<symbol | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const readerRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);
  const streamBatcherRef = useRef<MessageStreamBatcher | null>(null);
  // 记录「当前内存消息所属的会话 id」——防止 done 设置新 id 后再重拉覆盖流式消息
  const loadedConversationIdRef = useRef<string | null>(null);

  const cancelStream = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    readerRef.current?.cancel().catch(() => {});
    readerRef.current = null;
    streamBatcherRef.current?.cancel();
    streamBatcherRef.current = null;
  }, []);

  useLayoutEffect(
    () => () => {
      pendingDecision.current = null;
      cancelStream();
    },
    [cancelStream],
  );
  useEffect(() => {
    if (variant !== 'embedded') return;
    setBusy(isLoading);
    return () => setBusy(false);
  }, [variant, isLoading, setBusy]);

  const [restoreState, setRestoreState] = useState<'loading' | 'failed' | 'ready'>('ready');
  const [historyAttempt, retryHistory] = useState(0);
  // 首张审批卡或 done 会把当前流绑定到服务端新编号。主动切换立即失效旧编号、
  // 旧审批及恢复请求，A → B → A 快速往返也必须重新加载 A。
  useLayoutEffect(() => {
    if (currentConversationId && currentConversationId === loadedConversationIdRef.current) return;
    loadedConversationIdRef.current = null;
    pendingDecision.current = null;
    cancelStream();
    setIsLoading(false);
    setBusyActionId(null);
    setMessages([]);
    setPendingActions([]);
    setResetConfirmationState('idle');
    if (!currentConversationId || !ctxSubjectId) {
      setRestoreState('ready');
      return;
    }
    setRestoreState('loading');
    const controller = new AbortController();
    const { signal } = controller;
    const id = encodeURIComponent(currentConversationId);
    void (async () => {
      try {
        const [history, approvals] = await Promise.all([
          apiFetchClient('/api/conversations/' + id, { signal }),
          apiFetchClient('/api/pending-actions?conversationId=' + id, { signal }),
        ]);
        if (signal.aborted) return;
        if (!history.ok || !approvals.ok) throw new Error('Conversation unavailable');
        const [data, actions] = await Promise.all([
          history.json() as Promise<{ messages: ConversationMessage[] }>,
          approvals.json() as Promise<{ actions: PendingActionView[] }>,
        ]);
        if (signal.aborted) return;
        const pending = replacePendingActions(actions.actions);
        setMessages(data.messages.map(chatMessageFromConversation));
        setPendingActions(pending);
        loadedConversationIdRef.current = currentConversationId;
        setRestoreState('ready');
      } catch {
        if (!signal.aborted) setRestoreState('failed');
      }
    })();
    return () => controller.abort();
  }, [currentConversationId, ctxSubjectId, apiFetchClient, cancelStream, historyAttempt]);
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
  const performReset = useCallback(
    async (subjectId: string | null, signal: AbortSignal) => {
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
          ['subjects', 'pages', 'page-detail', 'graph', 'search', 'jobs', 'backlinks', 'context', 'frontmatter'].map(
            (key) => queryClient.invalidateQueries({ queryKey: [key] }),
          ),
        );
        if (!active()) return;
        refreshWorkspace(router);
        updateLastAssistant((msg) => ({
          ...msg,
          content: t('chat.reset.completed'),
        }));
      } catch (err) {
        if (!active()) return;
        const msg = err instanceof Error ? err.message : String(err);
        updateLastAssistant((m) => ({ ...m, content: t('chat.reset.failed', { error: msg }) }));
      }
    },
    [queryClient, router, t],
  );

  const handlePendingAction = useCallback(
    async (actionId: string, decision: 'approve' | 'reject', override?: PendingActionResearchOverride) => {
      const subjectId = useUIStore.getState().currentSubjectId;
      if (!subjectId || subjectId !== ctxSubjectId || pendingDecision.current) return;
      const action = pendingActions.find((item) => item.actionId === actionId);
      if (
        !action ||
        !currentConversationId ||
        action.conversationId !== currentConversationId ||
        useUIStore.getState().currentConversationId !== currentConversationId
      )
        return;
      const decisionId = Symbol(actionId);
      pendingDecision.current = decisionId;
      const relevant = () => {
        const ui = useUIStore.getState();
        if (pendingDecision.current !== decisionId || ui.currentSubjectId !== subjectId) return false;
        return ui.currentConversationId === action.conversationId;
      };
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
        if (!relevant()) return;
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
            ['pages', 'page-detail', 'graph', 'search', 'backlinks', 'context', 'frontmatter', 'history'].map(
              (key) => queryClient.invalidateQueries({ queryKey: [key] }),
            ),
          );
        refreshWorkspace(router);
        }
      } catch (error) {
        if (!relevant()) return;
        const message = error instanceof Error ? error.message : 'Action request failed.';
        setPendingActions((current) =>
          current.map((action) =>
            action.actionId === actionId
              ? { ...action, error: { code: 'ACTION_REQUEST_FAILED', message } }
              : action,
          ),
        );
      } finally {
        if (pendingDecision.current === decisionId) {
          pendingDecision.current = null;
          setBusyActionId(null);
        }
      }
    },
    [apiFetchClient, pendingActions, queryClient, router, ctxSubjectId, currentConversationId],
  );

  const sendMessage = useCallback(async () => {
    const question = input.trim();
    const subjectId = useUIStore.getState().currentSubjectId;
    if (
      restoreState !== 'ready' ||
      !question ||
      isLoading ||
      !subjectId ||
      subjectId !== ctxSubjectId ||
      currentConversationId !== useUIStore.getState().currentConversationId
    )
      return;
    setInput('');
    setRefs([]);
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
    const userReferences = buildUserMessageReferences(refs, { subjectSlug: ctxSubjectSlug });
    const backendQuestion = userReferences.length
      ? 'Use the following excerpts as context:\n' +
        userReferences
          .map((ref) => {
            const title = 'sourceId' in ref ? ref.sourceTitle : ref.pageTitle || ref.pageSlug;
            return '> [' + [title, ref.section].filter(Boolean).join(' · ') + '] ' + ref.excerpt;
          })
          .join('\n') +
        '\n\nQuestion: ' +
        question
      : question;
    setIsLoading(true);
    setMessages((prev) => [
      ...prev,
      createOutgoingUserMessage(question, userReferences),
      { role: 'assistant', content: '', citations: [] },
    ]);
    const controller = new AbortController();
    abortRef.current = controller;
    // 即使 fetch 忽略取消，或用户已经回到原主题，旧流也不得写入新会话。
    const active = () =>
      abortRef.current === controller &&
      !controller.signal.aborted &&
      useUIStore.getState().currentSubjectId === subjectId;
    let streamBatcher: MessageStreamBatcher | null = null;

    try {
      const queryBody: Record<string, unknown> = {
        question: backendQuestion,
        userQuestion: question,
      };
      if (userReferences.length > 0) {
        queryBody.messageReferences = userReferences.map((ref) => ({
          ...('sourceId' in ref ? { sourceId: ref.sourceId } : { pageSlug: ref.pageSlug }),
          section: ref.section,
          excerpt: ref.excerpt,
        }));
      }
      const intentContext = resetIntentContext(resetConfirmationState);
      if (intentContext) queryBody.intentContext = intentContext;
      const structuredSelection = attachedPage
        ? refs.findLast((ref) => ref.page?.slug === attachedPage && ref.selection)?.selection
        : undefined;
      if (structuredSelection) queryBody.selection = structuredSelection;
      if (attachedPage) queryBody.pageSlug = attachedPage;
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
        const body = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
        if (!active()) return;
        const unavailable = body.code === 'REFERENCE_UNAVAILABLE';
        const stale = body.code === 'SELECTION_CHANGED';
        restoreFailed(
          { input, includePage, refs },
          stale && attachedPage ? { slug: attachedPage, version: structuredSelection?.sourceVersion } : undefined,
        );
        const errMsg = stale
          ? t('chat.selectionChanged')
          : unavailable
            ? t('chat.missingReference')
            : (body.error ?? `Error: HTTP ${response.status}`);
        updateLastAssistant((msg) => ({ ...msg, content: errMsg }));
        return;
      }

      // 服务端先创建会话，再发审批卡。首轮即使在 done 前中断，也必须把卡片留在所属会话。
      const bindConversation = (id: string) => {
        const previous = useUIStore.getState().currentConversationId;
        loadedConversationIdRef.current = id;
        if (previous === id) return;
        pendingDecision.current = null;
        setBusyActionId(null);
        setPendingActions((items) => items.filter((item) => item.conversationId === id));
        adopt(id);
        setCurrentConversation(id);
      };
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
              const action = data as PendingActionView;
              if (!action.conversationId) return;
              bindConversation(action.conversationId);
              setPendingActions((current) => upsertPendingAction(current, action));
            } else if (event === 'reset-confirmation') {
              const decision = (data as { decision: ResetConfirmationDecision }).decision;
              const transition = applyResetConfirmationDecision(resetConfirmationState, decision);
              setResetConfirmationState(transition.state);
              shouldResetAfterStream = transition.shouldReset;
            } else if (event === 'error') {
              const message = (data as { error?: unknown }).error;
              const detail = typeof message === 'string' ? message : 'Query failed';
              fullContent = fullContent ? `${fullContent}\n\nError: ${detail}` : `Error: ${detail}`;
              streamBatcher?.push(fullContent);
            } else if (event === 'done') {
              const convId = (data as { conversationId?: string }).conversationId;
              if (convId) {
                bindConversation(convId);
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
  }, [
    t,
    restoreState,
    input,
    isLoading,
    resetConfirmationState,
    performReset,
    attachedPage,
    ctxSubjectSlug,
    ctxSubjectId,
    currentConversationId,
    refs,
    includePage,
    restoreFailed,
    adopt,
    setInput,
    setRefs,
    setCurrentConversation,
    queryClient,
  ]);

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
    pendingDecision.current = null;
    setBusyActionId(null);
    if (!currentConversationId) resetDraft();
    setPickerOpen(false);
    setResetConfirmationState('idle');
    loadedConversationIdRef.current = null;
    setCurrentConversation(null);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [currentConversationId, resetDraft, handleStop, isLoading, setCurrentConversation]);

  const containerClass =
    variant === 'embedded'
      ? 'flex flex-col h-full bg-surface overflow-hidden'
      : 'flex flex-col h-full bg-surface rounded-md border border-border overflow-hidden';

  return (
    <div
      className={containerClass}
      onKeyDown={(event) => {
        if (!pickerOpen || !isPlainEscape(event.nativeEvent)) return;
        event.preventDefault();
        setPickerOpen(false);
        textareaRef.current?.focus();
      }}
    >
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
        saveAction={
          <SaveToWikiButton
            answer={!isLoading && lastAssistantMessage?.content ? lastAssistantMessage.content : null}
            citations={lastAssistantMessage?.citations ?? []}
            webCitations={lastAssistantMessage?.webCitations ?? []}
            disabled={isLoading}
          />
        }
      />

      {restoreState !== 'ready' ? (
        <div
          role={restoreState === 'failed' ? 'alert' : 'status'}
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-5 text-center text-sm text-foreground-secondary"
        >
          {restoreState === 'loading' ? t('common.loading') : t('chat.restoreFailed')}
          {restoreState === 'failed' && (
            <button
              type="button"
              className="focus-ring rounded text-link"
              onClick={() => retryHistory((v) => v + 1)}
            >
              {t('common.retry')}
            </button>
          )}
        </div>
      ) : (
        // 首答绑定编号时沿用当前列表。主动切换会话由上面的恢复流程清空或卸载列表。
        <MessageList
          messages={messages}
          isStreaming={isLoading}
          hasPage={!!attachedPage}
          onSuggestionClick={(s) => {
            setInput(s);
            textareaRef.current?.focus();
          }}
        />
      )}

      {pendingActions.length > 0 && (
        <div className="chat-pending max-h-72 space-y-2 overflow-y-auto border-t border-border px-3 py-2">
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

      <div
        className="chat-composer relative shrink-0 p-3 pt-2"
        data-has-extras={pendingActions.length > 0 || limitReached || !!alternatives?.length ? '' : undefined}
      >
        {limitReached && (
          <p role="alert" className="mb-2 text-xs text-warning">
            {t('chat.referenceLimit', { count: MAX_USER_MESSAGE_REFERENCES })}
          </p>
        )}
        {!!alternatives?.length && (
          <div className="chat-draft-switch mb-2 flex items-center justify-between gap-2 text-xs text-foreground-secondary">
            <span>{t('chat.draftAvailable')}</span>
            <button
              type="button"
              className="focus-ring shrink-0 rounded px-2 py-1 text-link hover:bg-subtle"
              onClick={() => {
                switchDraft();
                textareaRef.current?.focus();
              }}
            >
              {t('chat.switchDraft')}
            </button>
          </div>
        )}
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
            'chat-input overflow-hidden rounded-xl border bg-canvas transition-[border-color,box-shadow] duration-fast ease-standard',
            composerFocused ? 'border-accent ring-[3px] ring-accent/10' : 'border-border',
          )}
        >
          {canReference && (
            <button
              type="button"
              onClick={togglePage}
              aria-label={t(includePage ? 'chat.detachPage' : 'chat.attachPage')}
              title={includePage ? currentTitle : t('chat.attachPage')}
              className="focus-ring ml-2.5 mt-2.5 inline-flex max-w-[calc(100%-20px)] items-center gap-1.5 rounded-md bg-accent-subtle px-2 py-1 text-xs text-accent-strong hover:bg-accent/15"
            >
              {includePage ? (
                <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden />
              ) : (
                <Plus className="h-3.5 w-3.5" aria-hidden />
              )}
              <span className="truncate">{includePage ? currentTitle : t('chat.attachPage')}</span>
              {includePage && <X className="h-3 w-3 shrink-0" aria-hidden />}
            </button>
          )}
          {refs.length > 0 && (
            <div className="chat-references flex max-h-[min(100px,14dvh)] flex-wrap gap-1.5 overflow-y-auto px-2.5 pt-2.5">
              {refs.map((r) => (
                <span
                  key={r.id}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-accent/25 bg-accent-subtle py-1 pl-2 pr-1"
                >
                  <TextQuote className="h-3 w-3 shrink-0 text-accent" />
                  <span title={r.text} className="min-w-0 truncate text-[11px] font-medium text-accent-strong">
                    {r.source?.title ?? r.page?.title} · {r.section ?? t('reader.selection')} · {r.text}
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

          <div className="chat-actions flex items-center justify-between px-2 pb-2 pt-0.5">
            <button
              type="button"
              aria-expanded={pickerOpen}
              onClick={(event) => {
                if (!canRef) return;
                // WebKit 轻触按钮时默认不聚焦，Escape 会跳过引用列表直接关闭问答。
                event.currentTarget.focus({ preventScroll: true });
                setPickerOpen((o) => !o);
              }}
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
                disabled={restoreState !== 'ready' || !ctxSubjectId || !input.trim()}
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
      <div
        {...motion}
        data-motion="popover"
        className="absolute bottom-[calc(100%-8px)] left-3 right-3 z-sheet overflow-hidden rounded-lg border border-border bg-surface shadow-md"
      >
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
