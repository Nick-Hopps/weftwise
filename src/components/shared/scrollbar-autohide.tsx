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
    // 拖动已经立即绘制。取消捕获后，浏览器仍可能补发最后一次写入的滚动通知。
    const dragWrites = new WeakMap<Element, number>();

    const schedule = () => {
      if (activeEl && !frame) frame = requestAnimationFrame(follow);
    };
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    // 祖先平移、文字换行和图片加载可改变位置或内容高度，不一定改变容器自身尺寸。
    const placement = new MutationObserver(records => {
      if (records.some(record => record.target !== thumb)) schedule();
    });
    const layoutEvents = ['transitionend', 'load', 'error'] as const;
    // 字体替换能让正文重新换行，无需修改 DOM 或改变外层容器尺寸。
    const fonts = document.fonts;
    const fontEvents = ['loadingdone', 'loadingerror'] as const;
    const onLayoutChange = (event: Event) => {
      const target = event.target;
      if (!activeEl || !(target instanceof Element) || target === thumb) return;
      if (activeEl.contains(target) || target.contains(activeEl)) schedule();
    };
    const stopWatchingPlacement = () => {
      placement.disconnect();
      for (const type of layoutEvents) document.removeEventListener(type, onLayoutChange, true);
      for (const type of fontEvents) fonts?.removeEventListener(type, schedule);
    };

    // 仅滑块可见时跟踪模态层的结构与可见性。同步事件也需消费尚未派发的记录。
    let modal: Element | null = null;
    let modalDirty = true;
    const observer = new MutationObserver(() => {
      modalDirty = true;
      schedule();
    });

    // 计算某容器的竖向滚动度量；不可滚动返回 null。
    const measure = (el: Element): Metrics | null => {
      if (!el.isConnected || el.closest('[inert], [hidden], [aria-hidden="true"]')) return null;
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
      return {
        top: rect.top + INSET,
        left: rect.right - WIDTH - GAP,
        thumbH,
        maxTravel,
        scrollRange,
      };
    };

    const thumbTop = (m: Metrics, scrollTop: number) => m.top + scrollTop / m.scrollRange * m.maxTravel;
    let last: Pick<Metrics, 'top' | 'left' | 'thumbH'> | null = null;
    const draw = (m: Metrics, scrollTop: number) => {
      const top = thumbTop(m, scrollTop);
      if (last?.thumbH !== m.thumbH) thumb.style.height = `${m.thumbH}px`;
      if (last?.top !== top || last.left !== m.left) {
        thumb.style.transform = `translate3d(${m.left}px, ${top}px, 0)`;
      }
      last = { top, left: m.left, thumbH: m.thumbH };
    };

    const stopFollowing = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    };

    const hide = () => {
      releaseDrag?.();
      window.removeEventListener('blur', hide);
      window.removeEventListener('resize', schedule);
      hovering = false;
      if (idleTimer) window.clearTimeout(idleTimer);
      idleTimer = 0;
      stopFollowing();
      stopWatchingPlacement();
      thumb.removeAttribute('data-show');
      observer.disconnect();
      resize?.disconnect();
      modal = null;
      activeEl = null;
    };

    const deactivate = () => {
      thumb.hidden = true;
      hide();
    };

    function follow() {
      frame = 0;
      if (!activeEl) return;
      const metrics = measure(activeEl);
      if (!metrics) return deactivate();
      draw(metrics, activeEl.scrollTop);
      // 空闲悬停保留滑块，等滚动、大小或 DOM 变化再测量。
      if (idleTimer || releaseDrag) schedule();
    }

    const armIdle = () => {
      if (idleTimer) window.clearTimeout(idleTimer);
      else stopWatchingPlacement();
      idleTimer = window.setTimeout(() => {
        idleTimer = 0;
        if (releaseDrag) return;
        if (!hovering) return hide();
        stopFollowing();
        // 收尾时合入本帧尚未绘制的布局变化。
        follow();
        if (!activeEl) return;
        const attributeFilter = ['style', 'class', 'open'];
        placement.observe(activeEl, { subtree: true, characterData: true, attributeFilter });
        for (let node = activeEl.parentElement; node; node = node.parentElement) {
          placement.observe(node, { attributeFilter });
        }
        for (const type of layoutEvents) document.addEventListener(type, onLayoutChange, true);
        for (const type of fontEvents) fonts?.addEventListener(type, schedule);
      }, IDLE_MS);
      schedule();
    };

    const onScroll = (e: Event) => {
      const node = e.target;
      const el =
        node instanceof Element ? node : document.scrollingElement ?? document.documentElement;
      if (!(el instanceof Element)) return;
      const written = dragWrites.get(el);
      if (written !== undefined) dragWrites.delete(el);
      if (consumeOutlineScroll(el) || releaseDrag || (written !== undefined && written === el.scrollTop)) return;
      const m = measure(el);
      if (!m) {
        if (activeEl === el) deactivate();
        return;
      }
      if (!activeEl) {
        window.addEventListener('blur', hide);
        window.addEventListener('resize', schedule);
        thumb.hidden = false;
        thumb.setAttribute('data-show', '1');
        observer.observe(document.body, {
          subtree: true, childList: true,
          attributeFilter: ['aria-modal', 'role', 'inert', 'hidden', 'aria-hidden'],
        });
      }
      if (activeEl !== el) {
        resize?.disconnect();
        resize?.observe(el);
        activeEl = el;
      }
      draw(m, el.scrollTop);
      armIdle();
    };

    const onThumbEnter = () => {
      hovering = true;
    };
    const onThumbLeave = () => {
      hovering = false;
      if (activeEl) armIdle();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (!activeEl || releaseDrag) return;
      const el = activeEl;
      const metrics = measure(el);
      if (!metrics) return deactivate();
      el.dispatchEvent(new Event(SCROLLBAR_DRAG));
      const { pointerId, clientY } = e;
      // 记住按在滑块上的相对位置，内容增长时按新的滑块长度和行程换算。
      const grab = (clientY - thumbTop(metrics, el.scrollTop)) / metrics.thumbH;
      let previousY = clientY;
      // 仅拖动时跟踪发起手势的指针。系统取消和丢失捕获不一定伴随松手或移出。
      const move = (event: PointerEvent) => {
        if (event.pointerId !== pointerId) return;
        // 退场或打开模态框可与移动落在同一帧。先校验，再发阅读意图和写位置。
        const m = measure(el);
        if (!m) return deactivate();
        const before = el.scrollTop;
        const travel = event.clientY - m.top - grab * m.thumbH;
        const target = m.maxTravel > 0 ? travel / m.maxTravel * m.scrollRange : before;
        // 流式追加可能已把列表推到新底部，向下拖动时不能反向上跳。
        if ((event.clientY - previousY) * (target - before) > 0) el.scrollTop = target;
        previousY = event.clientY;
        const actual = el.scrollTop;
        if (actual !== before) dragWrites.set(el, actual);
        // 同步通知拖动后的真实位置，避免流式内容在原生 scroll 之前改变滚动上限。
        el.dispatchEvent(new CustomEvent<number>(SCROLLBAR_DRAG, { detail: actual - before }));
        draw(m, actual);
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
      schedule();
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
