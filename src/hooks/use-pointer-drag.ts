'use client';

import { useCallback, useLayoutEffect, useRef } from 'react';

interface DragOptions {
  /** 仅用于已阻止默认选区、无子链接点击需求的手柄。 */
  capture?: HTMLElement;
  /** 有可点击子链接的触控区域沿用浏览器的隐式捕获，只在区域内临时禁选。 */
  styleTarget?: HTMLElement;
  /** 位移依赖起始视口尺寸时，旋转或调整窗口须中断本次手势。 */
  cancelOnResize?: boolean;
  /** 失焦或外层主动中断没有事件。仅 pointerup 表示用户正常松手。 */
  finish?: (event?: PointerEvent) => void;
}

function capturePointer(handle: HTMLElement | undefined, pointerId: number) {
  if (!handle?.setPointerCapture) return;
  try {
    handle.setPointerCapture(pointerId);
    if (handle.hasPointerCapture(pointerId)) return handle;
  } catch {
    // 触发手势的指针可能已经失效，仍可沿用窗口监听。
  }
}

/** 只跟随发起本次手势的指针。松手、系统取消、窗口失焦、切换布局或关闭时立即收尾。 */
export function usePointerDrag(active: boolean) {
  const stop = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => stop.current?.(), [active]);

  return useCallback((
    pointerId: number,
    cursor: string,
    move: (event: PointerEvent) => void,
    { capture, styleTarget, cancelOnResize, finish }: DragOptions = {},
  ) => {
    if (!active) return;
    stop.current?.();
    // 捕获成功时光标跟随手柄，避免整篇正文继承临时样式并重算。
    const handle = capturePointer(capture, pointerId);
    const style = (handle ?? styleTarget ?? document.body).style;
    const previous = { cursor: style.cursor, userSelect: style.userSelect };
    const onMove = (event: PointerEvent) => {
      if (event.pointerId === pointerId) move(event);
    };
    const end = (event?: PointerEvent) => {
      if (event && event.pointerId !== pointerId) return;
      if (event?.type === 'lostpointercapture' && event.target !== handle) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', cancel);
      if (cancelOnResize) window.removeEventListener('resize', cancel);
      handle?.removeEventListener('lostpointercapture', end);
      if (handle?.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      Object.assign(style, previous);
      stop.current = null;
      finish?.(event);
    };
    const cancel = () => end();
    stop.current = end;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('blur', cancel);
    if (cancelOnResize) window.addEventListener('resize', cancel);
    handle?.addEventListener('lostpointercapture', end);
    style.userSelect = 'none';
    style.cursor = cursor;
  }, [active]);
}
