'use client';

import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { restoreViewportTop, viewportTopWithin } from '@/lib/scroll-anchor';

// 目录在容器或阅读布局的直接子级。停靠时不应为了确认它缺席而逐帧搜索整篇正文。
function compactToc(root: Element): Element | null {
  for (const child of root.children) {
    if (child.classList.contains('wiki-article-toc-compact')) return child;
    if (child.classList.contains('wiki-reading-layout')) return compactToc(child);
  }
  return null;
}

export function readingInset(root: HTMLElement | null) {
  return root ? compactToc(root)?.getBoundingClientRect().height ?? 0 : 0;
}

/**
 * 面板过渡会逐帧改变行宽。记录最靠近阅读区上沿的正文块，扣掉吸顶目录，
 * 切换来源对照还会重新挂载正文。先沿用换列前的锚点，等批注、图片重新占位后再跟踪新位置。
 */
export function useReadingResizeAnchor<T extends HTMLElement>(
  rootRef: RefObject<T | null>,
  inColumn: boolean,
  content: string,
  transfer: RefObject<{ start: string; top: number } | null>,
  ready = true,
) {
  // React 会先移除旧列，再清理父组件的 layout effect。用 ref 解绑时机读取仍在文档中的块。
  const beforeDetach = useRef<(() => void) | null>(null);
  const bindRoot = useCallback((node: T | null) => {
    if (!node) beforeDetach.current?.();
    rootRef.current = node;
  }, [rootRef]);
  // 跨断点自动切换滚动容器时没有按钮事件。从上一个容器带回最后可见的段落。
  const previous = useRef<{ start: string; top: number; content: string; inColumn: boolean } | null>(null);
  useLayoutEffect(() => {
    if (!ready) return;
    const root = rootRef.current;
    const scroll = inColumn ? root : document.getElementById('main-content');
    const last = previous.current;
    previous.current = null;
    const pending = transfer.current ?? (last?.content === content && last.inColumn !== inColumn ? last : null);
    transfer.current = null;
    if (!root || !scroll) return;

    const blocks = root.querySelectorAll<HTMLElement>('[data-md-block-start]');
    if (!blocks.length) return;
    let width = -1;
    let inset = 0;
    const initial = pending && Array.from(blocks).find(block => block.dataset.mdBlockStart === pending.start);
    let anchor = initial ? { block: initial, offset: pending.top } : undefined;
    let settling = !!initial;
    const sampleAnchor = (currentInset: number) => {
      if (scroll.scrollTop <= 0) {
        anchor = undefined;
        return;
      }
      // 块按正文顺序排列。长文章每次滚动只读取对数级别的几何信息。
      const line = scroll.getBoundingClientRect().top + currentInset + 32;
      let lo = 0;
      let hi = blocks.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (blocks[mid].getBoundingClientRect().bottom <= line) lo = mid + 1;
        else hi = mid;
      }
      const block = blocks[lo];
      anchor = block ? { block, offset: viewportTopWithin(scroll, block) - currentInset } : undefined;
    };

    let frame: number | undefined;
    let measuredTop = scroll.scrollTop;
    const measure = () => {
      // ResizeObserver 可能先于预约的滚动帧到达。仅当位置确实变化时才丢弃旧偏移。
      const top = scroll.scrollTop;
      const moved = frame !== undefined && top !== measuredTop;
      frame = undefined;
      measuredTop = top;
      const nextWidth = root.getBoundingClientRect().width;
      const nextInset = readingInset(root);
      if (settling || width !== nextWidth || inset !== nextInset) {
        width = nextWidth;
        inset = nextInset;
        if (!moved && anchor && anchor.block.isConnected) {
          restoreViewportTop(scroll, anchor.block, anchor.offset + inset);
          measuredTop = scroll.scrollTop;
          return;
        }
      }
      sampleAnchor(inset);
    };

    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      measure();
    });
    observer.observe(root);
    const layout = root.querySelector('.wiki-reading-layout');
    const release = () => {
      settling = false;
      if (layout) observer.unobserve?.(layout);
      window.removeEventListener('pointerdown', release);
      window.removeEventListener('keydown', release);
      scroll.removeEventListener('wheel', release);
    };
    let timer: number | undefined;
    if (settling) {
      if (layout) observer.observe(layout);
      window.addEventListener('pointerdown', release);
      window.addEventListener('keydown', release);
      scroll.addEventListener('wheel', release, { passive: true });
      timer = window.setTimeout(release, 1500);
    }
    const toc = compactToc(root);
    if (toc) observer.observe(toc);
    const onScroll = () => {
      if (frame === undefined) frame = requestAnimationFrame(measure);
    };
    scroll.addEventListener('scroll', onScroll, { passive: true });
    beforeDetach.current = () => {
      if (frame === undefined || transfer.current || !root.isConnected) return;
      // 此时列宽或目录高度可能已变，不能再把旧偏移补偿回即将移除的列。
      sampleAnchor(readingInset(root));
    };
    return () => {
      beforeDetach.current = null;
      if (frame !== undefined) cancelAnimationFrame(frame);
      const start = anchor?.block.dataset.mdBlockStart;
      if (anchor && start) previous.current = { start, top: anchor.offset, inColumn, content };
      clearTimeout(timer);
      release();
      observer.disconnect();
      scroll.removeEventListener('scroll', onScroll);
    };
  }, [rootRef, inColumn, content, transfer, ready]);
  return bindRoot;
}
