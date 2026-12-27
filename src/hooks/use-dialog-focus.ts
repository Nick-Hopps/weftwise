'use client';

import { isPlainEscape } from '@/lib/keyboard';
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

const controls = 'a[href], button:enabled, input:enabled, textarea:enabled, select:enabled, [tabindex="0"]';
const initial = '[data-initial-focus]:not(:disabled)';

/** 侧栏、加载占位与表单连续切换时，只把焦点还给最初的入口一次。 */
export type DialogFocusSession = { root: HTMLElement; opener: Element | null };
const modals: DialogFocusSession[] = [];

/** 例如候选列表上方的来源登录框。即使两个浮层各自 portal 到 body，也只激活顶层。 */
function syncModalStack() {
  const top = modals.at(-1)?.root;
  if (!top) return;
  for (const { root } of modals) {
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
  session?: RefObject<DialogFocusSession | null>,
) {
  const ref = useRef<T>(null);
  const dismiss = useRef(onDismiss);
  useEffect(() => { dismiss.current = onDismiss; }, [onDismiss]);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!open || !root || !session) return;
    const leaving = session.current ?? modals.at(-1);
    if (!leaving || leaving.root === root) return;
    // 只接管同一轮提交中退出的弹层。还在显示的下层弹窗保留自己的返回目标。
    if (leaving.root.isConnected && leaving.root.dataset.motionState !== 'closing') return;
    session.current = { root, opener: leaving.opener };
    leaving.opener = null;
    root.querySelector<HTMLElement>(initial)?.focus({ preventScroll: true });
  }, [open, session]);

  useEffect(() => {
    const root = ref.current;
    if (!open || !root) return;
    const entry = session?.current?.root === root ? session.current : { root, opener: document.activeElement };
    if (session) session.current = entry;
    const items = () => Array.from(root.querySelectorAll<HTMLElement>(controls))
      .filter((el) => el.tabIndex >= 0 && !el.closest('[hidden],[inert]') && el.getClientRects().length > 0);
    const first = root.querySelector<HTMLElement>(initial) ?? items()[0];
    if (!first) root.tabIndex = -1;
    (first ?? root).focus({ preventScroll: true });
    if (trap) {
      modals.push(entry);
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
      if (!isPlainEscape(event) || !dismiss.current) return;
      if (modals.at(-1) !== entry || root.closest('[hidden],[inert]')) return;
      event.preventDefault();
      dismiss.current();
    };
    root.addEventListener('keydown', cycle);
    if (trap) window.addEventListener('keydown', escape);
    return () => {
      root.removeEventListener('keydown', cycle);
      window.removeEventListener('keydown', escape);
      const restore = !trap || modals.at(-1) === entry;
      if (trap) {
        const index = modals.indexOf(entry);
        if (index !== -1) modals.splice(index, 1);
        releaseCovered(root);
        syncModalStack();
      }
      if (session?.current === entry) session.current = null;
      const previous = entry.opener;
      if (restore && previous instanceof HTMLElement && previous.isConnected && !previous.closest('[hidden],[inert]')) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [open, trap, session]);
  return ref;
}
