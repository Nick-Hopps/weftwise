'use client';

import { useCallback, useLayoutEffect, useRef } from 'react';

/** 只跟随发起本次手势的指针。松手、系统取消、窗口失焦、切换布局或关闭时立即收尾。 */
export function usePointerDrag(active: boolean) {
  const stop = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => stop.current?.(), [active]);

  return useCallback((
    pointerId: number,
    cursor: string,
    move: (event: PointerEvent) => void,
    finish?: () => void,
  ) => {
    if (!active) return;
    stop.current?.();
    const style = document.body.style;
    const previous = { cursor: style.cursor, userSelect: style.userSelect };
    const onMove = (event: PointerEvent) => {
      if (event.pointerId === pointerId) move(event);
    };
    const end = (event?: PointerEvent) => {
      if (event && event.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', onBlur);
      Object.assign(style, previous);
      stop.current = null;
      finish?.();
    };
    const onBlur = () => end();
    stop.current = end;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('blur', onBlur);
    style.userSelect = 'none';
    style.cursor = cursor;
  }, [active]);
}
