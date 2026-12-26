'use client';

import { useLayoutEffect } from 'react';

/** 等滚动区适配键盘之后，只补足仍被遮住的距离。编辑器内部自行跟踪光标。 */
function revealField(scroller: Element, field: Element) {
  if (!field.isConnected || field !== document.activeElement) return;
  const bounds = scroller.getBoundingClientRect();
  const rect = field.getBoundingClientRect();
  const margin = Math.min(8, Math.max(0, (bounds.height - rect.height) / 2));
  if (rect.top < bounds.top || rect.height > bounds.height) {
    scroller.scrollTop += rect.top - bounds.top - margin;
  } else if (rect.bottom > bounds.bottom) {
    scroller.scrollTop += rect.bottom - bounds.bottom + margin;
  }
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
    let lastField: Element | null = null;
    let lastHeight = 0;
    let lastWidth = 0;
    const clear = () => {
      if (!root.hasAttribute('data-viewport-reduced')) return;
      delete root.dataset.viewportReduced;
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
        cancelAnimationFrame(revealFrame);
        lastField = null;
        return clear();
      }
      const main = diff <= 1 || field?.closest('[role="dialog"]') ? null : field?.closest('#main-content');
      if (diff <= 1) {
        clear();
      } else {
        const top = Math.max(0, Math.min(Math.max(window.scrollY, diff), offsetTop));
        const mode = main ? 'inline' : 'overlay';
        if (root.dataset.viewportReduced !== mode) root.dataset.viewportReduced = mode;
        root.style.setProperty('--visible-height', (typing ? Math.max(44, height) : height) + 'px');
        root.style.setProperty('--visible-top', top + 'px');
      }
      // 不追随浏览器平移或手动滚动，避免用户想滑到下方按钮时被拉回输入框。
      const sameField = field === lastField;
      if (!sameField || height !== lastHeight || width !== lastWidth) {
        cancelAnimationFrame(revealFrame);
        lastField = field;
        lastHeight = height;
        lastWidth = width;
        const scroller = main ?? (diff > 1 && field?.closest('.settings-panel, .subject-dialog'));
        if (scroller && field && typing && !field.closest('.workspace-editor')) {
          revealFrame = requestAnimationFrame(() => revealField(scroller, field));
        } else if ((sameField || height <= 52) && field instanceof HTMLTextAreaElement && field.closest('.chat-input')) {
          // 旋转后草稿重新折行，Chrome 还可能收起键盘。只跟随末尾光标，选区和中段交给系统。
          revealFrame = requestAnimationFrame(() => {
            if (field === document.activeElement && field.selectionStart === field.value.length) {
              field.scrollTop = field.scrollHeight;
            }
          });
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
      cancelAnimationFrame(revealFrame);
      viewport.removeEventListener('resize', schedule);
      viewport.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('focusin', schedule);
      document.removeEventListener('focusout', schedule);
      clear();
    };
  }, [active]);
}
