'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import React, { useEffect, useRef, useState, memo, useMemo } from 'react';
import { ArrowUpRight, ChevronDown, Globe, Sparkles, TextQuote } from 'lucide-react';
import { renderMarkdown } from '@/lib/markdown-client';
import { cn } from '@/lib/cn';
import { toolActivityVerb } from '@/lib/tool-activity';
import { ToolActivityIcon } from '@/components/shared/tool-activity-icon';
import { withSubjectParam } from '@/lib/subject-nav';
import { citationHref } from '@/lib/wiki-citation';
import { displayTitleForSlug } from '@/lib/path-display';
import {
  didTouchGestureScrollUp,
  shouldPauseMessageFollowForWheel,
  updateMessageScrollFollowState,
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

// Memoize to prevent re-parsing on every streaming tick for unchanged messages
export const MarkdownText = memo(function MarkdownText({ content }: { content: string }) {
  // 与阅读页正文同管线：math 必须显式开启（renderMarkdown 缺省关闭）。
  const rendered = useMemo(() => renderMarkdown(content, undefined, { math: true }), [content]);
  return (
    <div className={cn(
      'min-w-0 max-w-full overflow-x-auto text-sm leading-[22px] text-foreground',
      '[&>h1]:text-lg [&>h1]:font-semibold [&>h1]:text-foreground [&>h1]:mt-3 [&>h1]:mb-1',
      '[&>h2]:text-base [&>h2]:font-semibold [&>h2]:text-foreground [&>h2]:mt-3 [&>h2]:mb-1',
      '[&>h3]:text-sm [&>h3]:font-semibold [&>h3]:text-foreground [&>h3]:mt-3 [&>h3]:mb-1',
      '[&>p]:mb-2',
      '[&>ul]:ml-4 [&>ul]:list-disc [&>ul]:mb-2',
      '[&>ol]:ml-4 [&>ol]:list-decimal [&>ol]:mb-2',
      '[&>pre]:bg-prose-code-bg [&>pre]:text-prose-code [&>pre]:rounded-md [&>pre]:p-3 [&>pre]:my-2 [&>pre]:overflow-x-auto [&>pre]:text-xs [&>pre]:font-mono',
      '[&_code]:bg-prose-code-bg [&_code]:text-prose-code [&_code]:rounded-sm [&_code]:px-1 [&_code]:text-xs [&_code]:font-mono',
      '[&>pre_code]:bg-transparent [&>pre_code]:p-0',
      '[&_a]:text-accent [&_a]:underline [&_a]:decoration-accent/40 [&_a]:underline-offset-4 [&_a]:hover:decoration-accent',
      '[&>blockquote]:border-l-2 [&>blockquote]:border-prose-quote [&>blockquote]:pl-3 [&>blockquote]:py-0.5 [&>blockquote]:my-2 [&>blockquote]:italic [&>blockquote]:text-foreground-secondary',
      '[&>table]:my-2 [&>table]:min-w-full [&>table]:table-fixed [&>table]:border-collapse [&>table]:text-xs',
      '[&_th]:break-words [&_th]:border [&_th]:border-border [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-semibold',
      '[&_td]:break-words [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1',
    )}>
      {rendered}
    </div>
  );
});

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
}: {
  message: ChatMessage;
  showStreaming: boolean;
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
            <p className="whitespace-pre-wrap text-sm text-foreground">{message.content}</p>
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
            <MarkdownText content={message.content} />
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

export function MessageList({ messages, isStreaming = false, hasPage = false, onSuggestionClick }: MessageListProps) {
  const { t } = useI18n();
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
    if (!list || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (!scrollFollowStateRef.current.followsBottom) return;
      list.scrollTop = list.scrollHeight;
      scrollFollowStateRef.current.previousScrollTop = list.scrollTop;
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [hasMessages]);

  useEffect(() => {
    const previousCount = previousMessageCountRef.current;
    if (messages.slice(previousCount).some((message) => message.role === 'user')) {
      scrollFollowStateRef.current.followsBottom = true;
    }
    previousMessageCountRef.current = messages.length;
    if (!messages.length || !scrollFollowStateRef.current.followsBottom) return;
    const frame = requestAnimationFrame(() => {
      const list = listRef.current;
      // 安排帧后用户仍可能用滚轮或触摸向上翻阅。
      if (!list || !scrollFollowStateRef.current.followsBottom) return;
      list.scrollTop = list.scrollHeight;
      scrollFollowStateRef.current.previousScrollTop = list.scrollTop;
    });
    return () => cancelAnimationFrame(frame);
  }, [messages, isStreaming]);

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
              className="flex min-h-9 items-center gap-1.5 rounded-md bg-accent-subtle px-2.5 py-2 text-left text-[13px] leading-snug text-accent-strong hover:bg-accent/15 focus-ring"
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
      onScroll={(event) => {
        scrollFollowStateRef.current = updateMessageScrollFollowState(
          scrollFollowStateRef.current,
          event.currentTarget,
        );
      }}
    >
      {messages.map((msg, idx) => {
        const isLast = idx === messages.length - 1;
        const showStreaming = isStreaming && isLast && msg.role === 'assistant';

        return (
          <MessageRow
            key={`${msg.role}-${idx}`}
            message={msg}
            showStreaming={showStreaming}
          />
        );
      })}
    </div>
  );
}
