'use client';

import { useEffect, useRef } from 'react';

const controls = 'a[href], button:enabled, input:enabled, textarea:enabled, select:enabled, [tabindex="0"]';

/** 浮层使用自己的 Esc 策略。此处仅管理初始焦点、Tab 循环和关闭后的焦点恢复。 */
export function useDialogFocus<T extends HTMLElement = HTMLDivElement>(open: boolean, trap = true) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const root = ref.current;
    if (!open || !root) return;
    const previous = document.activeElement;
    const items = () => Array.from(root.querySelectorAll<HTMLElement>(controls))
      .filter((el) => el.tabIndex >= 0 && !el.closest('[hidden],[inert]') && el.getClientRects().length > 0);
    const first = root.querySelector<HTMLElement>('[data-initial-focus]') ?? items()[0];
    first?.focus({ preventScroll: true });
    const cycle = (event: KeyboardEvent) => {
      if (!trap || event.key !== 'Tab') return;
      const order = items();
      const start = order[0];
      const end = order[order.length - 1];
      if (start && document.activeElement === (event.shiftKey ? start : end)) {
        event.preventDefault();
        (event.shiftKey ? end : start).focus();
      }
    };
    root.addEventListener('keydown', cycle);
    return () => {
      root.removeEventListener('keydown', cycle);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [open, trap]);
  return ref;
}
