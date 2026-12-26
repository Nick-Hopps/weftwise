'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import React, { useEffect, useRef, useState, memo } from 'react';
import { ArrowUpRight, ChevronDown, Globe, Sparkles, TextQuote } from 'lucide-react';
import { cn } from '@/lib/cn';
import { toolActivityVerb } from '@/lib/tool-activity';
import { ToolActivityIcon } from '@/components/shared/tool-activity-icon';
import { withSubjectParam } from '@/lib/subject-nav';
import { citationHref } from '@/lib/wiki-citation';
import { displayTitleForSlug } from '@/lib/path-display';
import { SCROLLBAR_DRAG } from '@/lib/scroll-anchor';
import {
  didScrollUpFromBottom,
  didTouchGestureScrollUp,
  shouldPauseMessageFollowForWheel,
  updateMessageScrollFollowState,
  type MessageScrollFollowState,
} from './message-scroll';
import type { UserMessageReference, WebCitation } from '@/lib/contracts';
import type { ChatMessage, Citation } from './chat-message';
import { MotionDisclosure } from '@/components/ui/motion-disclosure';
import { useI18n } from '@/components/i18n-provider';

export type { ChatMessage, Citation } from './chat-message';

interface MessageListProps {
  hasPage?: boolean;
  messages: ChatMessage[];
  isStreaming?: boolean;
  onSuggestionClick?: (suggestion: string) => void;
}

type Renderer = React.ComponentType<{ content: string }>;
let loadedRenderer: Renderer | undefined;

function PlainText({ content }: { content: string }) {
  return <p className="whitespace-pre-wrap text-sm text-foreground">{content}</p>;
}

// 打开面板就开始加载，和读者输入、历史恢复并行。切换会话仅复用组件，不保留消息。
function useMessageRenderer() {
  const [renderer, setRenderer] = useState(() => loadedRenderer);
  useEffect(() => {
    if (renderer) return;
    let active = true;
    import('./markdown-text').then(({ default: component }) => {
      loadedRenderer = component;
      if (active) setRenderer(() => component);
    }, () => {
      // 分包下载失败时仍可阅读原文。下次挂载重新请求。
      if (active) setRenderer(() => PlainText);
    });
    return () => { active = false; };
  }, [renderer]);
  return renderer;
}

/** 网页来源只显示域名作副行：搜索摘要不具备 wiki excerpt 的原文保证，不上屏。 */
function citationHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

// 单条消息来源列表的可折叠区块（wiki 页面 + 联网网页同区，图标区分）。
// 总数 > 3 → 默认折叠；<= 3 → 默认展开。
// 每条消息独立维护本地折叠状态，交互模式仿 layout/sidebar.tsx 现有的 "Sources" 分组折叠。
export const MessageCitations = memo(function MessageCitations({
  citations,
  webCitations = [],
}: {
  citations: Citation[];
  webCitations?: WebCitation[];
}) {
  const { t } = useI18n();
  const router = useRouter();
  const total = citations.length + webCitations.length;
  const [expanded, setExpanded] = useState(total <= 3);

  return (
    <div className="mt-3 pt-2 border-t border-border">
      <button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        aria-expanded={expanded}
        className="w-full flex items-center justify-between h-6 rounded-md text-xs font-medium text-foreground-tertiary hover:text-foreground transition-colors focus-ring"
      >
        <span className="flex items-center gap-1.5">
          <ChevronDown className={cn('h-3 w-3 transition-transform', !expanded && '-rotate-90')} />
          {t('chat.sources')}
        </span>
        <span className="tabular-nums text-xs font-normal normal-case tracking-normal">
          {total}
        </span>
      </button>
      <MotionDisclosure open={expanded}>
        <div className="mt-1.5 space-y-1.5">
          {citations.map((cite, cIdx) => (
            <button
              key={cIdx}
              onClick={() => router.push(citationHref(cite))}
              className="block w-full text-left rounded-sm px-2 py-1.5 bg-subtle hover:bg-accent-subtle transition-colors focus-ring"
            >
              <p className="text-xs font-medium text-accent-strong">
                {cite.subjectSlug ? `${cite.subjectSlug}:${cite.pageSlug}` : cite.pageSlug}
              </p>
              {cite.excerpt && (
                <p className="text-xs text-foreground-secondary mt-0.5 line-clamp-2">
                  {cite.excerpt}
                </p>
              )}
            </button>
          ))}
          {webCitations.map((cite) => (
            <a
              key={cite.url}
              href={cite.url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex w-full items-start gap-1.5 rounded-sm px-2 py-1.5 bg-subtle hover:bg-accent-subtle transition-colors focus-ring"
            >
              <Globe className="mt-0.5 h-3 w-3 shrink-0 text-foreground-tertiary" aria-hidden />
              <span className="min-w-0">
                <span className="block truncate text-xs font-medium text-accent-strong">
                  {cite.title}
                </span>
                <span className="mt-0.5 block truncate text-xs text-foreground-secondary">
                  {citationHostname(cite.url)}
                </span>
              </span>
            </a>
          ))}
        </div>
      </MotionDisclosure>
    </div>
  );
});

export function UserMessageReferenceCapsule({ references }: { references: UserMessageReference[] }) {
  const { t } = useI18n();
  const reference = references[0];

  if (!reference) return null;

  const rawSummary = reference.section?.trim() || reference.excerpt.replace(/\s+/g, ' ').trim();
  const summaryCharacters = Array.from(rawSummary);
  const summary =
    summaryCharacters.length > 36 ? `${summaryCharacters.slice(0, 35).join('').trimEnd()}…` : rawSummary;
  const file = 'sourceId' in reference;
  const title = file
    ? reference.sourceTitle
    : reference.pageTitle?.trim() || displayTitleForSlug(reference.pageSlug);
  const label = summary ? title + ' · ' + summary : title;
  const href = file
    ? withSubjectParam('/sources/' + encodeURIComponent(reference.sourceId), reference.subjectSlug)
    : citationHref(reference);

  return (
    <Link
      href={href}
      aria-label={t(file ? 'chat.openFileReference' : 'chat.openReference')}
      className="mb-2 inline-flex h-6 max-w-full items-center gap-1.5 overflow-hidden rounded-full border border-accent/20 bg-accent-subtle/60 px-2.5 text-[11px] font-medium text-accent-strong transition-colors hover:border-accent/35 hover:bg-accent-subtle focus-ring"
    >
      <TextQuote className="h-3 w-3 shrink-0" aria-hidden />
      <span className="truncate">{label}</span>
    </Link>
  );
}

function StreamingIndicator() {
  return (
    <span className="inline-flex gap-1 items-center ml-2 py-1">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="w-1 h-1 rounded-full bg-accent animate-pulse"
          style={{ animationDelay: `${i * 0.2}s` }}
        />
      ))}
    </span>
  );
}

const MessageRow = memo(function MessageRow({
  message,
  showStreaming,
  MarkdownText,
}: {
  message: ChatMessage;
  showStreaming: boolean;
  MarkdownText?: Renderer;
}) {
  const { t } = useI18n();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className={cn(
        'text-[10px] font-medium uppercase tracking-wider',
        message.role === 'user' ? 'text-foreground-tertiary' : 'text-accent-strong',
      )}>
        {message.role === 'user' ? t('chat.you') : t('chat.wiki')}
      </span>
      <div className={cn(
        'min-w-0 break-words text-sm leading-relaxed',
        message.role === 'user' ? 'rounded-xl bg-canvas px-3.5 py-2.5' : 'pl-0.5',
      )}>
        {message.role === 'user' ? (
          <>
            {message.references && message.references.length > 0 && (
              <div className="flex max-h-32 flex-col items-start overflow-y-auto">
                {message.references.map((reference, index) => (
                  <UserMessageReferenceCapsule key={index} references={[reference]} />
                ))}
              </div>
            )}
            <PlainText content={message.content} />
          </>
        ) : (
          <>
            {message.activity && message.activity.length > 0 && (
              <ul className="mb-1.5 space-y-0.5">
                {message.activity.map((activity, index) => (
                  <li
                    key={index}
                    className="flex items-center gap-1.5 font-mono text-[11px] text-foreground-tertiary"
                  >
                    <ToolActivityIcon tool={activity.tool} className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">
                      {toolActivityVerb(activity.tool)}
                      {activity.label ? `: ${activity.label}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {MarkdownText
              ? <MarkdownText content={message.content} />
              : !showStreaming && <span>{t('common.loading')}</span>}
          </>
        )}
        {showStreaming && <StreamingIndicator />}

        {message.role === 'assistant'
          && ((message.citations?.length ?? 0) > 0 || (message.webCitations?.length ?? 0) > 0) && (
          <MessageCitations
            citations={message.citations ?? []}
            webCitations={message.webCitations ?? []}
          />
        )}
      </div>
    </div>
  );
});

function followBottom(list: HTMLElement, state: MessageScrollFollowState) {
  if (!state.followsBottom) return;
  // 共享滑块同步写入 scrollTop。浏览器可能下一帧才派发 scroll。
  if (didScrollUpFromBottom(state.previousScrollTop, list)) {
    state.followsBottom = false;
    state.previousScrollTop = list.scrollTop;
    return;
  }
  list.scrollTop = list.scrollHeight;
  state.previousScrollTop = list.scrollTop;
}

export function MessageList({ messages, isStreaming = false, hasPage = false, onSuggestionClick }: MessageListProps) {
  const { t } = useI18n();
  const MarkdownText = useMessageRenderer();
  const suggestions = hasPage ? [
    t('chat.suggestion.summarize'),
    t('chat.suggestion.related'),
    t('chat.suggestion.takeaways'),
  ] : [
    t('chat.suggestion.start'),
    t('chat.suggestion.core'),
    t('chat.suggestion.map'),
  ];
  const listRef = useRef<HTMLDivElement>(null);
  const scrollFollowStateRef = useRef({
    followsBottom: true,
    previousScrollTop: 0,
  });
  const previousTouchYRef = useRef<number | null>(null);
  const previousMessageCountRef = useRef(0);
  const hasMessages = messages.length > 0;

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const recordPosition = (event: Event) => {
      const delta = event.type === SCROLLBAR_DRAG && event instanceof CustomEvent && typeof event.detail === 'number'
        ? event.detail : 0;
      scrollFollowStateRef.current = updateMessageScrollFollowState(scrollFollowStateRef.current, list, delta);
    };
    // 拖回底部与追加回答可能发生在同一帧，先记录拖动时的底部。
    list.addEventListener(SCROLLBAR_DRAG, recordPosition);
    list.addEventListener('scroll', recordPosition, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null
      : new ResizeObserver(() => followBottom(list, scrollFollowStateRef.current));
    observer?.observe(list);
    return () => {
      list.removeEventListener(SCROLLBAR_DRAG, recordPosition);
      list.removeEventListener('scroll', recordPosition);
      observer?.disconnect();
    };
  }, [hasMessages]);

  useEffect(() => {
    const previousCount = previousMessageCountRef.current;
    if (!messages.length || messages.slice(previousCount).some((message) => message.role === 'user')) {
      scrollFollowStateRef.current = {
        followsBottom: true,
        previousScrollTop: listRef.current?.scrollTop ?? 0,
      };
    }
    previousMessageCountRef.current = messages.length;
    if (!messages.length || !scrollFollowStateRef.current.followsBottom) return;
    const frame = requestAnimationFrame(() => {
      const list = listRef.current;
      if (list) followBottom(list, scrollFollowStateRef.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [messages, isStreaming, MarkdownText]);

  if (!hasMessages) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-start overflow-y-auto overscroll-contain px-6 py-7">
        <div className="mb-3 flex shrink-0 items-center text-accent">
          <Sparkles className="h-6 w-6" aria-hidden />
        </div>
        <p className="mb-1 text-base font-semibold text-foreground">{t('chat.intro')}</p>
        <p className="mb-4 text-[13px] leading-relaxed text-foreground-secondary">
          {t(hasPage?'chat.introPage':'chat.introSubject')}
        </p>
        <div className="flex flex-wrap gap-2">
          {suggestions.map((suggestion) => (
            <button
              key={suggestion}
              onClick={() => onSuggestionClick?.(suggestion)}
              className="flex min-h-11 items-center gap-1.5 rounded-md bg-accent-subtle px-2.5 py-2 text-left text-[13px] leading-snug text-accent-strong hover:bg-accent/15 focus-ring lg:min-h-9"
            >
              {suggestion}
              <ArrowUpRight className="h-4 w-4 shrink-0 text-accent" aria-hidden />
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div
      ref={listRef}
      data-ask-ai-message-list
      aria-busy={!MarkdownText || undefined}
      className="min-w-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-4"
      onWheel={(event) => {
        if (shouldPauseMessageFollowForWheel(event.deltaY)) {
          scrollFollowStateRef.current.followsBottom = false;
        }
      }}
      onTouchStart={(event) => {
        previousTouchYRef.current = event.touches[0]?.clientY ?? null;
      }}
      onTouchMove={(event) => {
        const currentY = event.touches[0]?.clientY;
        const previousY = previousTouchYRef.current;
        if (currentY === undefined) return;
        if (previousY !== null && didTouchGestureScrollUp(previousY, currentY)) {
          scrollFollowStateRef.current.followsBottom = false;
        }
        previousTouchYRef.current = currentY;
      }}
      onTouchEnd={() => {
        previousTouchYRef.current = null;
      }}
      onTouchCancel={() => {
        previousTouchYRef.current = null;
      }}
    >
      <MessageRows
        listRef={listRef}
        followRef={scrollFollowStateRef}
        messages={messages}
        isStreaming={isStreaming}
        MarkdownText={MarkdownText}
      />
    </div>
  );
}

interface MessageRowsProps {
  listRef: React.RefObject<HTMLDivElement | null>;
  followRef: React.RefObject<MessageScrollFollowState>;
  messages: ChatMessage[];
  isStreaming: boolean;
  MarkdownText?: Renderer;
}

// 旧消息重排后，滚动上限可能已收紧。新消息插入后就无法区分收紧与主动上翻。
class MessageRows extends React.PureComponent<MessageRowsProps> {
  getSnapshotBeforeUpdate() {
    const list = this.props.listRef.current;
    const state = this.props.followRef.current;
    if (!list || list.scrollTop === state.previousScrollTop) return null;
    return updateMessageScrollFollowState(state, list);
  }

  componentDidUpdate(_previous: MessageRowsProps, _state: unknown, snapshot?: MessageScrollFollowState | null) {
    if (snapshot) this.props.followRef.current = snapshot;
  }

  render() {
    const { messages, isStreaming, MarkdownText } = this.props;
    return messages.map((msg, idx) => {
      const isLast = idx === messages.length - 1;
      const showStreaming = isStreaming && isLast && msg.role === 'assistant';

      return (
        <MessageRow
          key={`${msg.role}-${idx}`}
          message={msg}
          showStreaming={showStreaming}
          MarkdownText={MarkdownText}
        />
      );
    });
  }
}
