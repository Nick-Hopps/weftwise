'use client';

import { useLayoutEffect } from 'react';

// 缩短或重新折行时仅跟随末尾光标，选区和中段编辑交给系统。
export function revealDraftEnd(field: Element) {
  if (
    field instanceof HTMLTextAreaElement && field === document.activeElement &&
    field.selectionStart === field.value.length
  ) {
    field.scrollTop = field.scrollHeight;
  }
}

/** 等滚动区适配键盘之后，只补足仍被遮住的距离。编辑器内部自行跟踪光标。 */
export function revealField(panel: Element, field: Element, direction: 'both' | 'down' = 'both') {
  if (!field.isConnected || field !== document.activeElement) return;
  // 提纲与主题弹窗在空间充足时固定首尾，短屏则改为整窗滚动。
  const body = panel.matches('.form-dialog') ? field.parentElement?.closest('.overflow-y-auto') : null;
  const scroller = body && panel.contains(body) && body.scrollHeight > body.clientHeight ? body : panel;
  const bounds = scroller.getBoundingClientRect();
  const rect = field.getBoundingClientRect();
  // 迟到的提示只会把字段往下推，不要把已经露出末行的滚动区拉回去。
  const margin = Math.min(8, Math.max(0, (bounds.height - rect.height) / 2));
  if (direction === 'both' && (rect.top < bounds.top || rect.height > bounds.height)) {
    scroller.scrollTop += rect.top - bounds.top - margin;
  } else if (rect.bottom > bounds.bottom) {
    scroller.scrollTop += rect.bottom - bounds.bottom + margin;
  }
  return scroller;
}

/**
 * 软键盘可能只改变 visualViewport，浏览器还会平移它来露出光标。
 * 只调整可见区域里的浮层或正在编辑的主栏，保留背后的正文尺寸与阅读锚点。
 */
export function useMobileViewport(active: boolean) {
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) return;
    const root = document.documentElement;
    let frame = 0;
    let revealFrame = 0;
    let settleTimer = 0;
    let intent: AbortController | undefined;
    const cancelReveal = () => {
      cancelAnimationFrame(revealFrame);
      window.clearTimeout(settleTimer);
      intent?.abort();
      intent = undefined;
    };
    let lastField: Element | null = null;
    let lastHeight = 0;
    let lastWidth = 0;
    // 轻触时输入框可能先失焦，随后浏览器才派发 click。
    // 键盘还在时保留原区域，避免按钮在这两个事件之间移动或消失。
    let editingPanel: Element | null = null;
    const setEditingPanel = (next: Element | null) => {
      // 重新唤起问答时面板会主动解除提纲布局。下一帧可能已经再次开始编辑。
      if (next === editingPanel && (!next || next.hasAttribute('data-keyboard-editing'))) return;
      editingPanel?.removeAttribute('data-keyboard-editing');
      editingPanel = next;
      next?.setAttribute('data-keyboard-editing', '');
    };
    const clear = () => {
      setEditingPanel(null);
      if (!root.hasAttribute('data-viewport-reduced')) return;
      delete root.dataset.viewportReduced;
      delete root.dataset.viewportShort;
      root.style.removeProperty('--visible-height');
      root.style.removeProperty('--visible-top');
    };
    const update = () => {
      frame = 0;
      const { scale, height, width, offsetTop } = viewport;
      const diff = window.innerHeight - height;
      const field = document.activeElement;
      // Safari 横屏切换可同时缩小 innerHeight、移动文档，甚至暂报负高度。
      // 保留浏览器实际滚过的距离。仅在输入时为最短窗口留出一行。
      const typing = field?.matches('input, textarea, [contenteditable="true"]');
      if (Math.abs(scale - 1) > 0.01 || (height <= 0 && !typing)) {
        cancelReveal();
        lastField = null;
        return clear();
      }
      const main = diff <= 1 || field?.closest('[role="dialog"]') ? null : field?.closest('#main-content');
      if (diff <= 1) {
        clear();
      } else {
        if (field && typing) setEditingPanel(field.closest('.chat-pending, .settings-nav'));
        else if (editingPanel && !editingPanel.isConnected) setEditingPanel(null);
        const top = Math.max(0, Math.min(Math.max(window.scrollY, diff), offsetTop));
        const mode = main ? 'inline' : 'overlay';
        if (root.dataset.viewportReduced !== mode) root.dataset.viewportReduced = mode;
        // 主题菜单随内容收缩，不能用 size 容器。按实际剩余高度切换分栏。
        root.toggleAttribute('data-viewport-short', height < 184);
        root.style.setProperty('--visible-height', (typing ? Math.max(44, height) : height) + 'px');
        root.style.setProperty('--visible-top', top + 'px');
      }
      // 不追随浏览器平移或手动滚动，避免用户想滑到下方按钮时被拉回输入框。
      const sameField = field === lastField;
      if (!sameField || height !== lastHeight || width !== lastWidth) {
        cancelReveal();
        lastField = field;
        lastHeight = height;
        lastWidth = width;
        // 即便键盘已收起，弹窗内的正文或分类栏下方的设置区也可能遮住末行。
        const panel = main ?? (diff > 1
          ? field?.closest('.settings-panel, .form-dialog, .chat-pending')
          : field instanceof HTMLTextAreaElement && field.closest('.settings-panel, .form-dialog'));
        if (panel && field && typing && !field.closest('.workspace-editor')) {
          revealFrame = requestAnimationFrame(() => {
            revealDraftEnd(field);
            const scroller = revealField(panel, field);
            if (!scroller || !(field instanceof HTMLTextAreaElement)) return;
            // 浏览器可能在布局稳定后才滚动光标和外层面板。只补查一次，用户操作优先。
            intent = new AbortController();
            for (const type of ['pointerdown', 'touchmove', 'wheel', 'keydown']) {
              document.addEventListener(type, cancelReveal, { capture: true, passive: true, signal: intent.signal });
            }
            // Chromium 的聚焦滚动可能在补查时仍在运行。等连续 40ms 没有滚动再处理，最多跟随 240ms。
            const deadline = performance.now() + 240;
            let quietAt = 0;
            scroller.addEventListener('scroll', () => { quietAt = performance.now() + 40; }, {
              passive: true,
              signal: intent.signal,
            });
            const settle = () => {
              const remaining = Math.min(deadline, quietAt) - performance.now();
              if (remaining > 0) {
                settleTimer = window.setTimeout(settle, Math.ceil(remaining));
                return;
              }
              cancelReveal();
              if (field.selectionStart !== field.value.length) return;
              revealDraftEnd(field);
              revealField(panel, field);
            };
            settleTimer = window.setTimeout(settle, 80);
          });
        } else if ((sameField || height <= 52) && field instanceof HTMLTextAreaElement && field.closest('.chat-input')) {
          // 旋转后 Chrome 还可能收起键盘。
          revealFrame = requestAnimationFrame(() => revealDraftEnd(field));
        }
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    viewport.addEventListener('resize', schedule);
    viewport.addEventListener('scroll', schedule);
    window.addEventListener('resize', schedule);
    document.addEventListener('focusin', schedule);
    document.addEventListener('focusout', schedule);
    return () => {
      cancelAnimationFrame(frame);
      cancelReveal();
      viewport.removeEventListener('resize', schedule);
      viewport.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('focusin', schedule);
      document.removeEventListener('focusout', schedule);
      clear();
    };
  }, [active]);
}
