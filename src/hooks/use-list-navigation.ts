'use client';

import { useCallback, type MouseEvent } from 'react';
import { useRouter } from 'next/navigation';

/** 长列表共用一次路由订阅。只接管站内链接的普通点击，保留长按、修饰键和键盘语义。 */
export function useListNavigation(onNavigate?: () => void) {
  const router = useRouter();
  return useCallback((event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.currentTarget;
    const href = link.getAttribute('href');
    if (!href || link.target || link.hasAttribute('download') || link.origin !== location.origin) return;
    event.preventDefault();
    router.push(href);
    onNavigate?.();
  }, [onNavigate, router]);
}
