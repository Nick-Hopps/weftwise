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
      // 不追随双指缩放，忽略 CSS 像素取整误差和旋转期间的无效读数。
      if (Math.abs(scale - 1) > 0.01 || height <= 0 || diff <= 1) return clear();

      const field = document.activeElement;
      const inline = field?.closest('#main-content') && !field.closest('[role="dialog"]');
      const mode = inline ? 'inline' : 'overlay';
      if (root.dataset.viewportReduced !== mode) root.dataset.viewportReduced = mode;
      root.style.setProperty('--visible-height', height + 'px');
      root.style.setProperty('--visible-top', Math.max(0, Math.min(diff, offsetTop)) + 'px');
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
