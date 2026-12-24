'use client';

import { prefersReducedMotion } from '@/lib/device-appearance';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { readingInset } from './use-reading-resize-anchor';
import { useReadingDock } from '@/components/layout/reading-dock';
import { useMotionPresence } from '@/hooks/use-motion-presence';
import { Bookmark, ChevronDown, ListTree } from 'lucide-react';
import { cn } from '@/lib/cn';
import { decodeRouteSegment } from '@/lib/route-params';
import type { ArticleTocHeading } from '@/lib/article-toc';
import { useI18n } from '@/components/i18n-provider';

interface HeadingPosition {
  id: string;
  top: number;
}

function currentAnchor() {
  return decodeRouteSegment(window.location.hash.slice(1));
}

export function getActiveHeadingId(
  positions: HeadingPosition[],
  threshold: number,
  end?: { scrolled: boolean; anchor: string },
): string | null {
  if (positions.length === 0) return null;
  // 页尾的短章节可能永远达不到判定线。优先保留目录明确选择的可见章节。
  if (end) {
    const target = positions.find((p) => p.id === end.anchor);
    if (target && target.top >= threshold - 8) return target.id;
    if (end.scrolled) return positions[positions.length - 1].id;
  }
  let activeId = positions[0].id;
  for (const position of positions) {
    if (position.top > threshold) break;
    activeId = position.id;
  }
  return activeId;
}

interface ArticleTocProps {
  headings: ArticleTocHeading[];
  containerRef: RefObject<HTMLDivElement | null>;
  useContainerScroll?: boolean;
  managedAnchor?: boolean;
}

export function ArticleToc({ headings, containerRef, useContainerScroll = false, managedAnchor = false }: ArticleTocProps) {
  const { t } = useI18n();
  const dock = useReadingDock();
  const slots = useContainerScroll ? null : dock?.slots;
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const menu = useMotionPresence(open);
  const [activeId, setActiveId] = useState(headings[0]?.id ?? '');

  useEffect(() => {
    setActiveId(headings[0]?.id ?? '');
    setOpen(false);
  }, [headings]);

  useEffect(() => {
    if (headings.length < 2) return;
    const article = containerRef.current;
    const scroller = useContainerScroll ? article : document.getElementById('main-content');
    if (!article || !scroller) return;

    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // 与换栏位置补偿共用可读区起点，再为标题的 80px 滚动留白保留少量容差。
        const threshold = scroller.getBoundingClientRect().top + readingInset(article) + 88;
        const positions = headings.flatMap((heading) => {
          const element = document.getElementById(heading.id);
          return element ? [{ id: heading.id, top: element.getBoundingClientRect().top }] : [];
        });
        const atEnd = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 1;
        const next = getActiveHeadingId(
          positions,
          threshold,
          atEnd
            ? {
                scrolled: scroller.scrollTop > 0,
                anchor: currentAnchor(),
              }
            : undefined,
        );
        if (next) setActiveId(next);
      });
    };

    update();
    scroller.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(article);
    const layout = article.querySelector('.wiki-reading-layout');
    if (layout) observer?.observe(layout);

    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      observer?.disconnect();
    };
  }, [containerRef, headings, useContainerScroll]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [open]);

  useEffect(() => {
    if (managedAnchor || !headings.length || !window.location.hash) return;
    const hash = currentAnchor();
    if (!headings.some((heading) => heading.id === hash)) return;
    requestAnimationFrame(() => document.getElementById(hash)?.scrollIntoView({ block: 'start' }));
  }, [headings, managedAnchor]);

  useEffect(() => {
    if (!slots) return;
    setOpen(false);
    slots.outline.querySelector('[aria-current="location"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [activeId, slots]);

  const activeHeading = headings.find((heading) => heading.id === activeId) ?? headings[0];

  const navigate = (event: MouseEvent<HTMLAnchorElement>, heading: ArticleTocHeading) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    const target = document.getElementById(heading.id);
    if (!target) return;

    const reducedMotion = prefersReducedMotion();
    // 抽屉退场后紧凑目录重新占位，位置补偿会中断平滑滚动。先完成跳转再恢复布局。
    target.scrollIntoView({
      behavior: reducedMotion || slots?.onNavigate ? 'instant' : 'smooth',
      block: 'start',
    });
    const url = new URL(window.location.href);
    url.hash = heading.id;
    if (currentAnchor() !== heading.id) {
      window.history.pushState(null, '', url);
    }
    setActiveId(heading.id);
    slots?.onNavigate?.();
    setOpen(false);
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !open) return;
    event.preventDefault();
    setOpen(false);
    triggerRef.current?.focus();
  };

  if (slots) {
    return createPortal(
      <nav className="reader-outline" aria-label={t('wiki.toc.label')}>
        <div className="mb-3 flex items-center gap-2 text-xs font-medium text-foreground-tertiary">
          <ListTree className="h-4 w-4" aria-hidden />
          {t('wiki.toc.onThisPage')}
        </div>
        {headings.length ? (
          <TocLinks headings={headings} activeId={activeId} onNavigate={navigate} />
        ) : (
          <p className="py-4 text-sm text-foreground-tertiary">{t('context.emptyOutline')}</p>
        )}
      </nav>,
      slots.outline,
    );
  }
  if (headings.length < 2) return null;
  return (
    <div
      ref={rootRef}
      className="wiki-article-toc-compact sticky top-0 z-[9] border-b border-border-subtle bg-surface/95 px-3 py-1.5 backdrop-blur-md sm:px-8"
      onKeyDown={handleKeyDown}
    >
      <div className="relative mx-auto max-w-[var(--reading-max-width)]">
        <button
          ref={triggerRef}
          type="button"
          className="focus-ring flex h-10 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm text-foreground-secondary transition-colors hover:bg-subtle hover:text-foreground"
          aria-expanded={open}
          aria-controls={menuId}
          onClick={() => setOpen((value) => !value)}
        >
          <Bookmark className="h-[17px] w-[17px] shrink-0 fill-accent text-accent" aria-hidden />
          <span className="shrink-0 font-medium text-foreground">{t('wiki.toc.onThisPage')}</span>
          <span className="min-w-0 flex-1 truncate text-foreground-tertiary">{activeHeading.text}</span>
          <ChevronDown
            className={cn('h-4 w-4 shrink-0 transition-transform', open && 'rotate-180')}
            aria-hidden
          />
        </button>

        {menu.present && (
          <nav
            {...menu.props}
            data-motion="popover"
            id={menuId}
            aria-label={t('wiki.toc.label')}
            className="absolute inset-x-0 top-full mt-1 max-h-[min(55vh,420px)] overflow-y-auto rounded-lg border border-border bg-elevated p-2 shadow-lg"
          >
            <TocLinks headings={headings} activeId={activeId} onNavigate={navigate} />
          </nav>
        )}
      </div>
    </div>
  );
}

function TocLinks({
  headings,
  activeId,
  onNavigate,
}: {
  headings: ArticleTocHeading[];
  activeId: string;
  onNavigate: (event: MouseEvent<HTMLAnchorElement>, heading: ArticleTocHeading) => void;
}) {
  let chapter = 0;
  return (
    <ol className="space-y-0.5">
      {headings.map((heading) => {
        const active = heading.id === activeId;
        return (
          <li key={heading.id}>
            <a
              href={`#${encodeURIComponent(heading.id)}`}
              title={heading.text}
              aria-current={active ? 'location' : undefined}
              onClick={(event) => onNavigate(event, heading)}
              className={cn(
                'flex items-baseline gap-3 rounded-lg py-2 pr-2 text-[13px] leading-5 transition-colors focus-ring',
                heading.depth === 2 ? 'pl-2.5 font-semibold' : heading.depth === 3 ? 'pl-9' : 'pl-12',
                heading.depth === 2
                  ? active
                    ? 'bg-accent-subtle text-accent-strong'
                    : 'text-foreground-secondary hover:bg-subtle hover:text-foreground'
                  : active
                    ? 'text-accent-strong font-medium'
                    : 'text-foreground-tertiary hover:bg-subtle hover:text-foreground-secondary',
              )}
            >
              {heading.depth === 2 && (
                <span
                  aria-hidden
                  className={cn(
                    'w-[18px] shrink-0 font-mono text-[11px] font-medium tabular-nums',
                    active ? 'text-accent' : 'text-foreground-tertiary',
                  )}
                >
                  {String(++chapter).padStart(2, '0')}
                </span>
              )}
              <span className="line-clamp-2 [overflow-wrap:anywhere]">{heading.text}</span>
            </a>
          </li>
        );
      })}
    </ol>
  );
}
