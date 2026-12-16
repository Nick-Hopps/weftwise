'use client';

import { useLayoutEffect, type RefObject } from 'react';
import { restoreViewportTop, viewportTopWithin } from '@/lib/scroll-anchor';

export function readingInset(root: HTMLElement | null) {
  return root?.querySelector('.wiki-article-toc-compact')?.getBoundingClientRect().height ?? 0;
}

/**
 * 面板过渡会逐帧改变行宽。记录最靠近阅读区上沿的正文块，扣掉吸顶目录，
 * 只在宽度或目录高度变化时补偿。正文重新挂载和来源对照各有自己的恢复流程。
 */
export function useReadingResizeAnchor(
  rootRef: RefObject<HTMLElement | null>,
  inColumn: boolean,
  content: string,
) {
  useLayoutEffect(() => {
    const root = rootRef.current;
    const scroll = inColumn ? root : document.getElementById('main-content');
    if (!root || !scroll || typeof ResizeObserver === 'undefined') return;

    const blocks = root.querySelectorAll<HTMLElement>('[data-md-block-start]');
    if (!blocks.length) return;
    let width = -1;
    let inset = 0;
    let anchor: { block: HTMLElement; offset: number } | undefined;
    const measure = () => {
      const nextWidth = root.getBoundingClientRect().width;
      const nextInset = readingInset(root);
      if (width !== nextWidth || inset !== nextInset) {
        width = nextWidth;
        inset = nextInset;
        if (anchor && anchor.block.isConnected) {
          restoreViewportTop(scroll, anchor.block, anchor.offset + inset);
          return;
        }
      }
      if (scroll.scrollTop <= 0) {
        anchor = undefined;
        return;
      }
      // 块按正文顺序排列。长文章每次滚动只读取对数级别的几何信息。
      const line = scroll.getBoundingClientRect().top + inset + 32;
      let lo = 0;
      let hi = blocks.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (blocks[mid].getBoundingClientRect().bottom <= line) lo = mid + 1;
        else hi = mid;
      }
      const block = blocks[lo];
      anchor = block ? { block, offset: viewportTopWithin(scroll, block) - inset } : undefined;
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    const toc = root.querySelector('.wiki-article-toc-compact');
    if (toc) observer.observe(toc);
    scroll.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      scroll.removeEventListener('scroll', measure);
    };
  }, [rootRef, inColumn, content]);
}
