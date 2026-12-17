'use client';

import { useLayoutEffect, useRef } from 'react';
import type { SelectionRect } from '@/hooks/use-text-selection';

/** 阅读选区、高亮及链接共用视口坐标。实际量取中英文宽度，内容展开后重新避让。 */
export function useReaderPopover<T extends HTMLElement>(anchor?: SelectionRect) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !anchor) return;
    const place = () => {
      const gap = 8;
      const half = el.offsetWidth / 2;
      const height = el.offsetHeight;
      const center = anchor.left + anchor.width / 2;
      const left = Math.max(gap + half, Math.min(center, window.innerWidth - gap - half));
      const above = anchor.top - gap - height;
      const below = anchor.top + anchor.height + gap;
      const room = window.innerHeight - height - gap;
      const top = above >= gap ? above : Math.max(gap, Math.min(below, room));
      el.style.left = left + 'px';
      el.style.top = top + 'px';
    };
    place();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(place);
    observer.observe(el);
    return () => observer.disconnect();
  }, [anchor]);
  return ref;
}
