'use client';

import { createPortal } from 'react-dom';
import { measureBody } from './reading-position';
import { useReadingDock } from '@/components/layout/reading-dock';
import { useDistinctState } from '@/hooks/use-distinct-state';
import { useI18n } from '@/components/i18n-provider';
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

export function calculateReadingProgress(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
): number {
  const available = scrollHeight - clientHeight;
  if (available <= 0) return 100;
  return Math.min(100, Math.max(0, (scrollTop / available) * 100));
}

interface ReadingProgressProps {
  containerRef: RefObject<HTMLDivElement | null>;
  useContainerScroll?: boolean;
}

export function ReadingProgress({ containerRef, useContainerScroll = false }: ReadingProgressProps) {
  const { t } = useI18n();
  const slots = useReadingDock()?.slots;
  const showPanel = !!slots && !useContainerScroll;
  const line = useRef<HTMLDivElement>(null);
  const latest = useRef(0);
  const [progress, setProgress] = useDistinctState(0);

  // 目录关闭时只移动顶线。重新打开时在绘制前补齐数值和无障碍进度。
  useLayoutEffect(() => {
    if (showPanel) setProgress(latest.current);
  }, [showPanel, setProgress]);

  useEffect(() => {
    const article = containerRef.current;
    const scroller = useContainerScroll ? article : document.getElementById('main-content');
    if (!article || !scroller) return;

    let frame = 0;
    const update = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const next = measureBody(article, scroller).progress;
        if (latest.current === next) return;
        latest.current = next;
        if (line.current) line.current.style.transform = `scaleX(${next / 100})`;
        if (showPanel) setProgress(next);
      });
    };

    update();
    // 入场结束再确认一次范围，动画造成的可滚动高度变化不一定触发 resize。
    const afterEntry = (event: AnimationEvent) => {
      if (event.target === article) update();
    };
    article.addEventListener('animationend', afterEntry);
    article.addEventListener('animationcancel', afterEntry);
    scroller.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(article);
    // 对照时滚动列本身高度不变，批注和图片会改变内部排版高度。
    const layout = article.querySelector('.wiki-reading-layout');
    if (layout) observer?.observe(layout);

    return () => {
      cancelAnimationFrame(frame);
      article.removeEventListener('animationend', afterEntry);
      article.removeEventListener('animationcancel', afterEntry);
      scroller.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      observer?.disconnect();
    };
  }, [containerRef, useContainerScroll, showPanel, setProgress]);

  return (
    <>
      {showPanel &&
        createPortal(
          <div className="space-y-3 border-t border-border-subtle px-6 py-5">
            <div className="flex justify-between text-xs text-foreground-tertiary">
              <span>{t('context.progress')}</span>
              <span className="tabular-nums">{Math.round(progress)}%</span>
            </div>
            <div
              role="progressbar"
              aria-label={t('context.progress')}
              aria-valuenow={Math.round(progress)}
              className="h-1 overflow-hidden rounded-full bg-subtle"
            >
              <div className="h-full origin-left rounded-full bg-accent" style={{ transform: `scaleX(${progress / 100})` }} />
            </div>
          </div>,
          slots.progress,
        )}
      <div className="sticky top-0 z-10 h-0 w-full" data-reading-progress aria-hidden>
        <div className="h-0.5 w-full bg-transparent">
          <div
            ref={line}
            className="h-full origin-left bg-accent lg:transition-transform lg:duration-fast lg:ease-standard"
            style={{ transform: 'scaleX(0)' }}
          />
        </div>
      </div>
    </>
  );
}
