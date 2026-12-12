'use client';

import { useEffect, useRef } from 'react';

const controls = 'a[href], button:enabled, input:enabled, textarea:enabled, select:enabled, [tabindex="0"]';
const modals: HTMLElement[] = [];

/** 例如候选列表上方的来源登录框。即使两个浮层各自 portal 到 body，也只激活顶层。 */
function syncModalStack() {
  const top = modals.at(-1);
  if (!top) return;
  for (const root of modals) {
    if (root !== top && !root.contains(top)) {
      root.dataset.covered = '';
      root.setAttribute('inert', '');
      root.setAttribute('aria-hidden', 'true');
    } else if (root.hasAttribute('data-covered')) {
      releaseCovered(root);
    }
  }
}

function releaseCovered(root: HTMLElement) {
  if (!root.hasAttribute('data-covered')) return;
  delete root.dataset.covered;
  if (root.dataset.motionState !== 'closing') {
    root.removeAttribute('inert');
    root.removeAttribute('aria-hidden');
  }
}

/** 按实际打开状态管理焦点。传入 onDismiss 时仅最上层处理 Esc，确认忙碌时可省略。 */
export function useDialogFocus<T extends HTMLElement = HTMLDivElement>(
  open: boolean,
  trap = true,
  onDismiss?: () => void,
) {
  const ref = useRef<T>(null);
  const dismiss = useRef(onDismiss);
  useEffect(() => { dismiss.current = onDismiss; }, [onDismiss]);

  useEffect(() => {
    const root = ref.current;
    if (!open || !root) return;
    const previous = document.activeElement;
    const items = () => Array.from(root.querySelectorAll<HTMLElement>(controls))
      .filter((el) => el.tabIndex >= 0 && !el.closest('[hidden],[inert]') && el.getClientRects().length > 0);
    const first = root.querySelector<HTMLElement>('[data-initial-focus]:not(:disabled)') ?? items()[0];
    if (!first) root.tabIndex = -1;
    (first ?? root).focus({ preventScroll: true });
    if (trap) {
      modals.push(root);
      syncModalStack();
    }
    const cycle = (event: KeyboardEvent) => {
      if (!trap || event.key !== 'Tab') return;
      const order = items();
      const start = order[0];
      const end = order[order.length - 1];
      if (!start || document.activeElement === (event.shiftKey ? start : end)) {
        event.preventDefault();
        ((event.shiftKey ? end : start) ?? root).focus();
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || !dismiss.current) return;
      if (modals.at(-1) !== root || root.closest('[hidden],[inert]')) return;
      event.preventDefault();
      dismiss.current();
    };
    root.addEventListener('keydown', cycle);
    if (trap) window.addEventListener('keydown', escape);
    return () => {
      root.removeEventListener('keydown', cycle);
      window.removeEventListener('keydown', escape);
      const restore = !trap || modals.at(-1) === root;
      if (trap) {
        const index = modals.indexOf(root);
        if (index !== -1) modals.splice(index, 1);
        releaseCovered(root);
        syncModalStack();
      }
      if (restore && previous instanceof HTMLElement && previous.isConnected && !previous.closest('[hidden],[inert]')) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [open, trap]);
  return ref;
}
