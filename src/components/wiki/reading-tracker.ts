import { ReadingLocationSchema, type ReadingDetail, type ReadingLocation } from '@/lib/contracts';
import { receiveSearchTab, resumeLocation, SEARCH_LOCATION_EVENT, takeSearch } from '@/lib/reading-navigation';
import { takeReadingPosition } from './editor-state';
import { decodeRouteSegment } from '@/lib/route-params';
import { capturePosition, findSearchBlock, measureBody, restorePosition } from './reading-position';
import type { ReadingVisit } from './reading-visit';

interface Options {
  root: HTMLElement;
  scroll: HTMLElement;
  content: string;
  subjectId: string;
  slug: string;
  bodyVersion: string;
  resume: boolean;
  entry: { entered: boolean; comparing: boolean };
  visit: ReadingVisit;
  onResume: (show: boolean) => void;
  flush: (leaving: boolean) => void;
}

/** 历史现场只属于这条浏览器记录。没有完成有效停留的瞬时访问，也能用后退键找回。 */
function remember(key: string, bodyVersion: string, location: ReadingLocation) {
  try {
    history.replaceState(
      { ...history.state, weftwiseReading: { key, href: window.location.href, bodyVersion, location } },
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
  let changed = false;
  let idle: number | undefined;
  let sample: number | undefined;
  let flash: number | undefined;
  let stopResize: number | undefined;
  let observer: ResizeObserver | undefined;
  let marked: HTMLElement | null = null;
  const time = () => performance.now();
  const active = () => location.pathname + location.search === route;
  const snapshot = () => capturePosition(root, scroll, content);
  const measure = () => measureBody(root, scroll);

  function update() {
    clearTimeout(sample);
    sample = undefined;
    if (!changed) return;
    changed = false;
    const position = snapshot();
    visit.observe(position, measure(), true);
    if (active()) remember(key, bodyVersion, position);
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

  function restore(position: ReadingLocation, version: string) {
    positionUntilStable(() => restorePosition(root, scroll, content, position, bodyVersion === version));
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
      restore(previous.data, state.bodyVersion);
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
    releaseTab?.();
    cancelPositioning();
    intentUntil = time() + 1200;
  };
  const keyboard = (event: KeyboardEvent) => {
    if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)) intent();
  };
  const click = (event: MouseEvent) => {
    const a = event.target instanceof Element && event.target.closest('a');
    if (!a) return;
    update();
    if (a.hash && a.pathname === location.pathname) intent();
  };
  const moved = () => {
    if (document.hidden || time() >= intentUntil || !active()) return;
    intentUntil = time() + 350;
    changed = true;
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
    changed = false;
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
    if (document.hidden || entry.comparing) leave();
    else visit.visible(true, time());
  };
  visit.visible(!document.hidden && !entry.comparing, time());
  enter();
  const releaseTab = receiveSearchTab(subjectId,slug,terms=>{
    if(active())search(terms);
  });
  // 无主动移动时只检查正文是否仍然能放进一屏，无需重新找段落、计算指纹。
  const beginning: ReadingLocation = { ratio: 0, headingId: null, block: null };
  const tick = window.setInterval(() => {
    if (document.hidden || entry.comparing) return;
    update();
    visit.observe(beginning, measure(), false);
    if (idle === undefined) flush(false);
  }, 1000);
  scroll.addEventListener('scroll', moved, { passive: true });
  const inputs = ['wheel', 'pointerdown', 'touchmove'] as const;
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
    compare(open: boolean) {
      entry.comparing = open;
      visibility();
    },
    restart() {
      intent();
      scroll.scrollTo({ top: 0, behavior: 'instant' });
      changed = true;
      update();
    },
    destroy() {
      releaseTab?.();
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
