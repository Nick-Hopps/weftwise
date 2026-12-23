'use client';

import { useEffect } from 'react';
import { SCROLLBAR_DRAG } from '@/lib/scroll-anchor';

/**
 * 浮层式自动隐藏滚动条。
 *
 * 原生竖向滚动条已在 globals.css 隐藏；这里维护一个共享的 `.sb-thumb` DOM 元素
 * （fixed 定位），监听捕获阶段的所有滚动事件，把 thumb 覆盖到「正在滚动」的容器
 * 右缘并 `opacity` 渐显；静止超过 IDLE_MS 渐隐。thumb 是真实元素，opacity 可过渡，
 * 所以能真正淡入淡出（原生 ::-webkit-scrollbar-thumb 做不到）。thumb 可拖拽。
 *
 * 渲染 null——纯副作用组件，挂在 <Providers> 内。
 */
const IDLE_MS = 800;
const INSET = 2; // 轨道上下留白
const MIN_THUMB = 28; // thumb 最小高度
const WIDTH = 8; // 与 .sb-thumb 宽度一致
const GAP = 2; // 距容器右缘

interface Metrics {
  top: number;
  left: number;
  thumbH: number;
  maxTravel: number;
  scrollRange: number;
}

export function ScrollbarAutohide() {
  useEffect(() => {
    const thumb = document.createElement('div');
    thumb.className = 'sb-thumb';
    thumb.setAttribute('aria-hidden', 'true');
    document.body.appendChild(thumb);

    let activeEl: Element | null = null;
    let idleTimer = 0;
    let frame = 0;
    let dragging = false;
    let hovering = false;
    let dragStartY = 0;
    let dragStartScrollTop = 0;
    let dragMetrics: Metrics | null = null;

    // 仅滑块可见时跟踪模态层的结构与可见性。同步事件也需消费尚未派发的记录。
    let modal: Element | null = null;
    let modalDirty = true;
    const observer = new MutationObserver(() => { modalDirty = true; });

    // 计算某容器的竖向滚动度量；不可滚动返回 null。
    const measure = (el: Element): Metrics | null => {
      // 共享滑块挂在 body 上。打开模态框后，底层编辑区的自动滚动不能盖住对比内容。
      if (!activeEl || modalDirty || observer.takeRecords().length) {
        modal = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]'))
          .findLast(node => !node.closest('[inert], [hidden], [aria-hidden="true"]')) ?? null;
        modalDirty = false;
      }
      if (modal && !modal.contains(el)) return null;
      const scrollH = el.scrollHeight;
      const clientH = el.clientHeight;
      const scrollRange = scrollH - clientH;
      if (clientH <= 0 || scrollRange <= 1) return null;

      const isRoot =
        el === document.scrollingElement || el === document.documentElement || el === document.body;
      const rect = isRoot
        ? { top: 0, right: window.innerWidth, height: window.innerHeight }
        : (() => {
            const r = el.getBoundingClientRect();
            return { top: r.top, right: r.right, height: r.height };
          })();

      const trackH = rect.height - INSET * 2;
      const thumbH = Math.max(MIN_THUMB, Math.min(trackH, (clientH / scrollH) * trackH));
      const maxTravel = trackH - thumbH;
      const ratio = scrollRange > 0 ? el.scrollTop / scrollRange : 0;
      return {
        top: rect.top + INSET + ratio * maxTravel,
        left: rect.right - WIDTH - GAP,
        thumbH,
        maxTravel,
        scrollRange,
      };
    };

    let last: Metrics | null = null;
    const draw = (m: Metrics) => {
      if (last?.thumbH !== m.thumbH) thumb.style.height = `${m.thumbH}px`;
      if (last?.top !== m.top || last.left !== m.left) {
        thumb.style.transform = `translate3d(${m.left}px, ${m.top}px, 0)`;
      }
      last = m;
    };

    const hide = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      thumb.removeAttribute('data-show');
      observer.disconnect();
      modal = null;
      activeEl = null;
    };

    // 侧栏收起或换列不一定触发 scroll。仅在滑块可见时跟踪实际容器，
    // 失活后立即撤下，不能等淡出定时器结束才把正文露出来。
    const follow = () => {
      frame = 0;
      if (!activeEl) return;
      const metrics = activeEl.isConnected && !activeEl.closest('[inert], [hidden]')
        ? measure(activeEl) : null;
      if (!metrics) {
        hovering = false;
        dragging = false;
        dragMetrics = null;
        thumb.removeAttribute('data-drag');
        thumb.hidden = true;
        hide();
        return;
      }
      draw(metrics);
      frame = requestAnimationFrame(follow);
    };

    const armIdle = () => {
      if (idleTimer) window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => {
        if (!dragging && !hovering) hide();
      }, IDLE_MS);
    };

    const onScroll = (e: Event) => {
      if (dragging) return; // 拖拽时由 pointer 逻辑驱动
      const node = e.target;
      const el =
        node instanceof Element ? node : document.scrollingElement ?? document.documentElement;
      if (!(el instanceof Element)) return;
      const m = measure(el);
      if (!m) return;
      if (!activeEl) {
        thumb.hidden = false;
        thumb.setAttribute('data-show', '1');
        observer.observe(document.body, {
          subtree: true, childList: true,
          attributeFilter: ['aria-modal', 'role', 'inert', 'hidden', 'aria-hidden'],
        });
      }
      activeEl = el;
      draw(m);
      if (!frame) frame = requestAnimationFrame(follow);
      armIdle();
    };

    const onThumbEnter = () => {
      hovering = true;
      if (idleTimer) window.clearTimeout(idleTimer);
    };
    const onThumbLeave = () => {
      hovering = false;
      armIdle();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (!activeEl) return;
      const m = measure(activeEl);
      if (!m) return;
      activeEl.dispatchEvent(new Event(SCROLLBAR_DRAG));
      dragging = true;
      dragMetrics = m;
      dragStartY = e.clientY;
      dragStartScrollTop = activeEl.scrollTop;
      thumb.setAttribute('data-drag', '1');
      try {
        thumb.setPointerCapture(e.pointerId);
      } catch {
        /* noop */
      }
      e.preventDefault();
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!dragging || !activeEl || !dragMetrics) return;
      const ratio = dragMetrics.maxTravel > 0 ? (e.clientY - dragStartY) / dragMetrics.maxTravel : 0;
      activeEl.dispatchEvent(new Event(SCROLLBAR_DRAG));
      activeEl.scrollTop = dragStartScrollTop + ratio * dragMetrics.scrollRange;
      const m = measure(activeEl);
      if (m) draw(m);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      dragMetrics = null;
      thumb.removeAttribute('data-drag');
      try {
        thumb.releasePointerCapture(e.pointerId);
      } catch {
        /* noop */
      }
      armIdle();
    };

    // capture=true 才能捕获到内层滚动容器（scroll 不冒泡），passive 避免阻塞滚动。
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    thumb.addEventListener('pointerenter', onThumbEnter);
    thumb.addEventListener('pointerleave', onThumbLeave);
    thumb.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);

    return () => {
      document.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      if (idleTimer) window.clearTimeout(idleTimer);
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      thumb.remove();
    };
  }, []);

  return null;
}
