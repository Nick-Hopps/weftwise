'use client';

import { prefersReducedMotion } from '@/lib/device-appearance';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { readingInset } from './use-reading-resize-anchor';
import { headingAtLine } from './reading-position';
import { useReadingDock } from '@/components/layout/reading-dock';
import { useDistinctState } from '@/hooks/use-distinct-state';
import { useMotionPresence } from '@/hooks/use-motion-presence';
import { Bookmark, ChevronDown, ListTree } from 'lucide-react';
import { cn } from '@/lib/cn';
import { decodeRouteSegment } from '@/lib/route-params';
import { followOutlineBy } from '@/lib/scroll-anchor';
import type { ArticleTocHeading } from '@/lib/article-toc';
import { useI18n } from '@/components/i18n-provider';

interface HeadingPosition {
  id: string;
  top: number;
}

const compactBar = 'sticky top-0 z-[9] border-b border-border-subtle bg-surface px-3 py-1 sm:px-8 lg:bg-surface/95 lg:backdrop-blur-md';

// 只滚动目录自身。scrollIntoView 会为每个祖先计算可见范围，包括整个阅读工作台。
function revealSection(panel: HTMLElement, outline = panel) {
  const link = outline.querySelector<HTMLElement>('[aria-current="location"]');
  if (!link) return;
  // 紧凑目录打开时带有缩放动画。按未缩放的布局坐标定位，长列表不会累积误差。
  if (link.offsetParent === panel) {
    const top = link.offsetTop - panel.scrollTop;
    const bottom = top + link.offsetHeight;
    if (top < 0) followOutlineBy(panel, top);
    else if (bottom > panel.clientHeight) followOutlineBy(panel, bottom - panel.clientHeight);
    return;
  }
  const bounds = panel.getBoundingClientRect();
  const rect = link.getBoundingClientRect();
  if (rect.top < bounds.top) followOutlineBy(panel, rect.top - bounds.top);
  else if (rect.bottom > bounds.bottom) followOutlineBy(panel, rect.bottom - bounds.bottom);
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
  return (headingAtLine(positions, threshold, p => p.top) ?? positions[0]).id;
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
  const [activeId, setActiveId] = useDistinctState(headings[0]?.id ?? '');

  useEffect(() => {
    setActiveId(headings[0]?.id ?? '');
    setOpen(false);
  }, [headings, setActiveId]);

  useEffect(() => {
    if (headings.length < 2) return;
    const article = containerRef.current;
    const scroller = useContainerScroll ? article : document.getElementById('main-content');
    if (!article || !scroller) return;

    // 只保留 ID，等高替换正文也不持有旧 DOM。仅在排版变化时重新过滤缺失的标题。
    const resolve = (id: string) => {
      const el = document.getElementById(id);
      return el && article.contains(el) ? el : null;
    };
    const entries = headings.map(({ id }) => ({
      id,
      get top() { return resolve(id)?.getBoundingClientRect().top ?? Infinity; },
    }));
    const collect = () => entries.filter(({ id }) => resolve(id));
    let positions = collect();
    let frame = 0;
    const update = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        // 与换栏位置补偿共用可读区起点，再为标题的 80px 滚动留白保留少量容差。
        const threshold = scroller.getBoundingClientRect().top + readingInset(article) + 88;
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
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      positions = collect();
      update();
    });
    observer?.observe(article);
    const layout = article.querySelector('.wiki-reading-layout');
    if (layout) observer?.observe(layout);

    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      observer?.disconnect();
    };
  }, [containerRef, headings, useContainerScroll, setActiveId]);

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
    const frame = requestAnimationFrame(() => document.getElementById(hash)?.scrollIntoView({ block: 'start' }));
    return () => cancelAnimationFrame(frame);
  }, [headings, managedAnchor]);

  useLayoutEffect(() => {
    if (!open) return;
    const menu = document.getElementById(menuId);
    if (menu) revealSection(menu);
  }, [open, menuId]);

  useEffect(() => {
    if (!slots) return;
    setOpen(false);
    const panel = slots.outline.closest<HTMLElement>('[role="tabpanel"]');
    if (!panel || panel.hidden) return;
    revealSection(panel, slots.outline);
  }, [activeId, slots]);

  const activeHeading = headings.find((heading) => heading.id === activeId) ?? headings[0];

  const navigate = useCallback((event: MouseEvent<HTMLAnchorElement>, heading: ArticleTocHeading) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    const target = document.getElementById(heading.id);
    if (!target) return;

    const reducedMotion = prefersReducedMotion();
    // 在抽屉退场前完成跳转，避免背景正文在过渡期间持续移动。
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
  }, [slots, setActiveId]);

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !open) return;
    event.preventDefault();
    setOpen(false);
    triggerRef.current?.focus();
  };

  if (slots) {
    const outline = createPortal(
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
    if (!slots.onNavigate || headings.length < 2) return outline;
    // 浮层不改变正文高度与锚点判定线。只留等高空位，不保留第二个可操作的目录。
    return (
      <>
        <div data-toc-spacer aria-hidden className={compactBar}><div className="h-11" /></div>
        {outline}
      </>
    );
  }
  if (headings.length < 2) return null;
  return (
    <div
      ref={rootRef}
      className={cn('wiki-article-toc-compact', compactBar)}
      onKeyDown={handleKeyDown}
    >
      <div className="relative mx-auto max-w-[var(--reading-max-width)]">
        <button
          ref={triggerRef}
          type="button"
          className="focus-ring flex h-11 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm text-foreground-secondary transition-colors hover:bg-subtle hover:text-foreground"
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
            className="absolute inset-x-0 top-full mt-1 max-h-[min(55dvh,420px)] overflow-y-auto overscroll-contain rounded-lg border border-border bg-elevated p-2 shadow-lg"
          >
            <TocLinks headings={headings} activeId={activeId} onNavigate={navigate} />
          </nav>
        )}
      </div>
    </div>
  );
}

type Navigate = (event: MouseEvent<HTMLAnchorElement>, heading: ArticleTocHeading) => void;

function TocLinks({
  headings,
  activeId,
  onNavigate,
}: {
  headings: ArticleTocHeading[];
  activeId: string;
  onNavigate: Navigate;
}) {
  let chapter = 0;
  return (
    <ol className="space-y-0.5">
      {headings.map(heading => (
        <TocLink
          key={heading.id}
          heading={heading}
          chapter={heading.depth === 2 ? ++chapter : undefined}
          active={heading.id === activeId}
          onNavigate={onNavigate}
        />
      ))}
    </ol>
  );
}

// 滚动只改变新旧两个活动项。长目录其他行保留链接、样式和点击处理器。
const TocLink = memo(function TocLink({ heading, chapter, active, onNavigate }: {
  heading: ArticleTocHeading;
  chapter?: number;
  active: boolean;
  onNavigate: Navigate;
}) {
  return (
    <li>
      <a
        href={`#${encodeURIComponent(heading.id)}`}
        title={heading.text}
        aria-current={active ? 'location' : undefined}
        onClick={event => onNavigate(event, heading)}
        className={cn(
          'flex min-h-11 items-baseline gap-3 rounded-lg py-3 pr-2 text-[13px] leading-5 transition-colors focus-ring lg:min-h-0 lg:py-2',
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
        {chapter !== undefined && (
          <span
            aria-hidden
            className={cn(
              'w-[18px] shrink-0 font-mono text-[11px] font-medium tabular-nums',
              active ? 'text-accent' : 'text-foreground-tertiary',
            )}
          >
            {String(chapter).padStart(2, '0')}
          </span>
        )}
        <span className="line-clamp-2 [overflow-wrap:anywhere]">{heading.text}</span>
      </a>
    </li>
  );
});
