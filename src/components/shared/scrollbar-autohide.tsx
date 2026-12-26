'use client';

import { useEffect } from 'react';
import { consumeOutlineScroll, SCROLLBAR_DRAG } from '@/lib/scroll-anchor';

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
    let releaseDrag: (() => void) | undefined;
    let hovering = false;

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
      releaseDrag?.();
      window.removeEventListener('blur', hide);
      hovering = false;
      if (idleTimer) window.clearTimeout(idleTimer);
      idleTimer = 0;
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
        if (!releaseDrag && !hovering) hide();
      }, IDLE_MS);
    };

    const onScroll = (e: Event) => {
      const node = e.target;
      const el =
        node instanceof Element ? node : document.scrollingElement ?? document.documentElement;
      if (!(el instanceof Element) || consumeOutlineScroll(el) || releaseDrag) return;
      const m = measure(el);
      if (!m) return;
      if (!activeEl) {
        window.addEventListener('blur', hide);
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
      if (activeEl) armIdle();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (!activeEl || releaseDrag) return;
      const el = activeEl;
      const metrics = measure(el);
      if (!metrics) return;
      el.dispatchEvent(new Event(SCROLLBAR_DRAG));
      const { pointerId, clientY } = e;
      const startTop = el.scrollTop;
      // 仅拖动时跟踪发起手势的指针。系统取消和丢失捕获不一定伴随松手或移出。
      const move = (event: PointerEvent) => {
        if (event.pointerId !== pointerId) return;
        const ratio = metrics.maxTravel > 0 ? (event.clientY - clientY) / metrics.maxTravel : 0;
        el.dispatchEvent(new Event(SCROLLBAR_DRAG));
        el.scrollTop = startTop + ratio * metrics.scrollRange;
        const m = measure(el);
        if (m) draw(m);
      };
      const end = (event: PointerEvent) => {
        if (event.pointerId !== pointerId) return;
        if (event.type !== 'pointerup') return hide();
        releaseDrag?.();
        armIdle();
      };
      releaseDrag = () => {
        releaseDrag = undefined;
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
        thumb.removeEventListener('lostpointercapture', end);
        thumb.removeAttribute('data-drag');
        try {
          thumb.releasePointerCapture(pointerId);
        } catch {
          /* 系统取消时指针可能已经失效。 */
        }
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
      thumb.addEventListener('lostpointercapture', end);
      thumb.setAttribute('data-drag', '1');
      try {
        thumb.setPointerCapture(pointerId);
      } catch {
        /* noop */
      }
      e.preventDefault();
    };

    // capture=true 才能捕获到内层滚动容器（scroll 不冒泡），passive 避免阻塞滚动。
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    thumb.addEventListener('pointerenter', onThumbEnter);
    thumb.addEventListener('pointerleave', onThumbLeave);
    thumb.addEventListener('pointerdown', onPointerDown);

    return () => {
      document.removeEventListener('scroll', onScroll, { capture: true });
      thumb.removeEventListener('pointerenter', onThumbEnter);
      thumb.removeEventListener('pointerleave', onThumbLeave);
      thumb.removeEventListener('pointerdown', onPointerDown);
      hide();
      thumb.remove();
    };
  }, []);

  return null;
}
