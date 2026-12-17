import { ReadingLocationSchema, type ReadingDetail, type ReadingLocation } from '@/lib/contracts';
import { SCROLLBAR_DRAG } from '@/lib/scroll-anchor';
import { resumeLocation, SEARCH_LOCATION_EVENT, takeSearch } from '@/lib/reading-navigation';
import { takeReadingPosition } from './editor-state';
import { decodeRouteSegment } from '@/lib/route-params';
import {
  captureReadingSnapshot,
  type ReadingSnapshot,
  findSearchBlock,
  measureBody,
  relativePosition,
  restorePosition,
} from './reading-position';
import type { ReadingVisit } from './reading-visit';

export interface ReadingEntry {
  slug: string;
  subjectId?: string;
  resume: boolean;
  entered: boolean;
  comparing: boolean;
  covered: boolean;
  releaseTab?: () => void;
}

interface Options {
  root: HTMLElement;
  scroll: HTMLElement;
  content: string;
  subjectId: string;
  slug: string;
  bodyVersion: string;
  resume: boolean;
  entry: ReadingEntry;
  visit: ReadingVisit;
  onResume: (show: boolean) => void;
  flush: (leaving: boolean) => void;
}

/** 历史现场只属于这条浏览器记录。没有完成有效停留的瞬时访问，也能用后退键找回。 */
function remember(key: string, bodyVersion: string, snapshot: ReadingSnapshot) {
  try {
    history.replaceState(
      { ...history.state, weftwiseReading: { key, href: window.location.href, bodyVersion, ...snapshot } },
      '',
    );
  } catch {
    /* 浏览器限制写入频率或文档已切换时，仍保留服务端续读。 */
  }
}

export function trackReading({
  root,
  scroll,
  content,
  subjectId,
  slug,
  bodyVersion,
  resume,
  visit,
  entry,
  flush,
  onResume,
}: Options) {
  const key = JSON.stringify([subjectId, slug]);
  const route = location.pathname + location.search;
  let intentUntil = 0;
  let pending: { position: ReadingLocation; body: ReturnType<typeof measureBody> } | undefined;
  let idle: number | undefined;
  let sample: number | undefined;
  let flash: number | undefined;
  let stopResize: number | undefined;
  let observer: ResizeObserver | undefined;
  let marked: HTMLElement | null = null;
  const time = () => performance.now();
  const active = () => location.pathname + location.search === route;
  const snapshot = () => captureReadingSnapshot(root, scroll, content);
  const measure = () => measureBody(root, scroll);

  function update() {
    clearTimeout(sample);
    sample = undefined;
    if (!pending) return;
    // React 有可能已经移除了旧列。此时矩形为零，绝不能当作一屏读完。
    const current = root.isConnected && scroll.isConnected ? snapshot() : { location: pending.position };
    visit.observe(current.location, pending.body, true);
    pending = undefined;
    if (active()) remember(key, bodyVersion, current);
  }

  function cancelPositioning() {
    observer?.disconnect();
    clearTimeout(stopResize);
    entry.entered = true;
  }

  function positionUntilStable(apply: () => void) {
    apply();
    // 字体、图片和批注可能在导航之后才占位。用户接手即停止补偿。
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(apply);
      observer.observe(root.querySelector('.wiki-reading-layout') ?? root);
      stopResize = window.setTimeout(() => observer?.disconnect(), 2500);
    }
  }

  function restore(position: ReadingLocation, version: string, blockGap?: number) {
    positionUntilStable(() => {
      restorePosition(root, scroll, content, position, bodyVersion === version, blockGap);
      if (active()) remember(key, bodyVersion, snapshot());
    });
  }

  function unmark() {
    clearTimeout(flash);
    marked?.removeAttribute('data-reading-match');
    marked = null;
  }

  function search(terms: string[]) {
    intentUntil = 0;
    onResume(false);
    unmark();
    cancelPositioning();
    marked = findSearchBlock(root, terms);
    if (!marked) {
      scroll.scrollTo({ top: 0, behavior: 'instant' });
      return;
    }
    const match = marked;
    positionUntilStable(() => {
      const rect = match.getBoundingClientRect();
      const offset = Math.max(64, (scroll.clientHeight - rect.height) / 2);
      scroll.scrollTo({
        top: Math.max(0, rect.top - scroll.getBoundingClientRect().top + scroll.scrollTop - offset),
        behavior: 'instant',
      });
      if (active()) remember(key, bodyVersion, snapshot());
    });
    match.setAttribute('data-reading-match', '');
    flash = window.setTimeout(unmark, 2200);
  }

  function enter(detail?: ReadingDetail) {
    if (entry.entered || !active()) return;
    const state = history.state?.weftwiseReading;
    const previous =
      state?.key === key && state.href === location.href && ReadingLocationSchema.safeParse(state.location);
    if (previous && previous.success) {
      cancelPositioning();
      restore(previous.data, state.bodyVersion, state.blockGap);
      return;
    }
    const anchor = decodeRouteSegment(location.hash.slice(1));
    const target = anchor && document.getElementById(anchor);
    if (target && root.contains(target)) {
      cancelPositioning();
      restore({ ratio: 0, headingId: anchor, block: null }, bodyVersion);
      return;
    }
    const terms = takeSearch(subjectId, slug);
    if (terms) {
      search(terms);
      return;
    }
    const edited = takeReadingPosition('reader', subjectId, slug);
    if (edited) {
      cancelPositioning();
      restore(edited, '');
      return;
    }
    if (resume && !detail) return;
    cancelPositioning();
    const position = resumeLocation(resume, detail?.record ?? null);
    if (position && position.ratio > 0 && detail?.record && detail.bodyVersion === bodyVersion) {
      restore(position, detail.record.locationVersion);
      onResume(true);
    } else if (scroll.scrollTop !== 0) scroll.scrollTo({ top: 0, behavior: 'instant' });
  }

  const intent = () => {
    entry.releaseTab?.();
    cancelPositioning();
    intentUntil = time() + 1200;
  };
  const keyboard = (event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return;
    const target = event.target;
    if (target instanceof Element && target !== document.body && target !== document.documentElement) {
      if (
        !scroll.contains(target) ||
        target.closest(
          'input,textarea,select,button,[role="textbox"],[contenteditable]:not([contenteditable="false"])',
        )
      )
        return;
    }
    if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)) intent();
  };
  const click = (event: MouseEvent) => {
    const a = event.target instanceof Element && event.target.closest('a');
    if (!a) return;
    update();
    if (a.hash && a.pathname === location.pathname) intent();
  };
  const moved = () => {
    if (document.hidden || visit.paused || time() >= intentUntil || !active()) return;
    intentUntil = time() + 350;
    if (!root.isConnected || !scroll.isConnected) return;
    pending = { position: relativePosition(scroll), body: measure() };
    sample ??= window.setTimeout(update, 100);
    clearTimeout(idle);
    idle = window.setTimeout(() => {
      update();
      idle = undefined;
      flush(false);
    }, 500);
  };
  const pop = () => {
    if (!active()) return;
    unmark();
    onResume(false);
    intentUntil = 0;
    pending = undefined;
    cancelPositioning();
    entry.entered = false;
    enter();
  };
  const searchHere = () => {
    if (!active()) return;
    const terms = takeSearch(subjectId, slug);
    if (!terms) return;
    update();
    remember(key, bodyVersion, snapshot());
    history.pushState(null, '', route);
    search(terms);
  };
  const leave = () => {
    update();
    visit.visible(false, time());
    flush(true);
  };
  const visibility = () => {
    if (document.hidden || entry.comparing || entry.covered) leave();
    else visit.visible(true, time());
  };
  visit.visible(!document.hidden && !entry.comparing && !entry.covered, time());
  enter();
  // 无主动移动时只检查正文是否仍然能放进一屏，无需重新找段落、计算指纹。
  const beginning: ReadingLocation = { ratio: 0, headingId: null, block: null };
  const tick = window.setInterval(() => {
    if (document.hidden || visit.paused) return;
    update();
    visit.observe(beginning, measure(), false);
    if (idle === undefined) flush(false);
  }, 1000);
  scroll.addEventListener('scroll', moved, { passive: true });
  const inputs = ['wheel', 'pointerdown', 'touchmove', SCROLLBAR_DRAG] as const;
  for (const type of inputs) scroll.addEventListener(type, intent, { passive: true });
  document.addEventListener('click', click, true);
  document.addEventListener('keydown', keyboard);
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', leave);
  window.addEventListener('pageshow', visibility);
  window.addEventListener('popstate', pop);
  window.addEventListener(SEARCH_LOCATION_EVENT, searchHere);
  return {
    enter,
    locate(terms: string[]) {
      if (active()) search(terms);
    },
    cover(covered: boolean) {
      entry.covered = covered;
      visibility();
    },
    compare(open: boolean) {
      entry.comparing = open;
      visibility();
    },
    restart() {
      intent();
      scroll.scrollTo({ top: 0, behavior: 'instant' });
      pending = { position: relativePosition(scroll), body: measure() };
      update();
    },
    destroy() {
      leave();
      unmark();
      observer?.disconnect();
      clearTimeout(stopResize);
      clearInterval(tick);
      clearTimeout(idle);
      scroll.removeEventListener('scroll', moved);
      for (const type of inputs) scroll.removeEventListener(type, intent);
      document.removeEventListener('click', click, true);
      document.removeEventListener('keydown', keyboard);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', visibility);
      window.removeEventListener('popstate', pop);
      window.removeEventListener(SEARCH_LOCATION_EVENT, searchHere);
    },
  };
}
