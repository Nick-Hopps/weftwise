'use client';

import { useLayoutEffect } from 'react';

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
    const clear = () => {
      if (!root.hasAttribute('data-viewport-reduced')) return;
      delete root.dataset.viewportReduced;
      root.style.removeProperty('--visible-height');
      root.style.removeProperty('--visible-top');
    };
    const update = () => {
      frame = 0;
      const { scale, height, offsetTop } = viewport;
      const diff = window.innerHeight - height;
      const field = document.activeElement;
      // Safari 横屏切换可同时缩小 innerHeight、移动文档，甚至暂报负高度。
      // 保留浏览器实际滚过的距离。仅在输入时为最短窗口留出一行。
      const typing = field?.matches('input, textarea, [contenteditable="true"]');
      if (Math.abs(scale - 1) > 0.01 || diff <= 1 || (height <= 0 && !typing)) return clear();
      const top = Math.max(0, Math.min(Math.max(window.scrollY, diff), offsetTop));
      const inline = field?.closest('#main-content') && !field.closest('[role="dialog"]');
      const mode = inline ? 'inline' : 'overlay';
      if (root.dataset.viewportReduced !== mode) root.dataset.viewportReduced = mode;
      root.style.setProperty('--visible-height', (typing ? Math.max(44, height) : height) + 'px');
      root.style.setProperty('--visible-top', top + 'px');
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
      viewport.removeEventListener('resize', schedule);
      viewport.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('focusin', schedule);
      document.removeEventListener('focusout', schedule);
      clear();
    };
  }, [active]);
}
