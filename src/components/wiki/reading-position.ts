import type { ReadingLocation } from '@/lib/contracts';
import { fnv1a } from '@/lib/stable-hash';
import { visibleTextOf } from '@/lib/selection-text';
import { readingInset } from './use-reading-resize-anchor';

const blockSelector = '.wiki-prose [data-md-block-start][data-md-block-end]';
const headingSelector = '.wiki-prose :is(h2,h3,h4)[id]';
const fraction = (n: number) => Math.min(1, Math.max(0, n));
const range = (scroll: HTMLElement) => Math.max(0, scroll.scrollHeight - scroll.clientHeight);
const lineAt = (root: HTMLElement, scroll: HTMLElement) =>
  scroll.getBoundingClientRect().top + readingInset(root) + 32;

function signature(block: HTMLElement, content: string) {
  const start = Number(block.dataset.mdBlockStart),
    end = Number(block.dataset.mdBlockEnd);
  if (
    !Number.isSafeInteger(start) ||
    start < 0 ||
    !Number.isSafeInteger(end) ||
    end <= start ||
    end > content.length
  )
    return null;
  return fnv1a(content.slice(start, end).replace(/\r\n?/g, '\n').trim());
}

/** 换列前的轻量兜底。滚动期间不必每帧遍历所有段落。 */
export function relativePosition(scroll: HTMLElement): ReadingLocation {
  return { ratio: fraction(scroll.scrollTop / Math.max(1, range(scroll))), headingId: null, block: null };
}

/** 以整页高度兜底（含文末），判定是否读完则只看正文。 */
export function measureBody(root: HTMLElement, scroll: HTMLElement) {
  const prose = root.querySelector('.wiki-prose');
  const bottom = prose
    ? prose.getBoundingClientRect().bottom - scroll.getBoundingClientRect().top + scroll.scrollTop
    : scroll.scrollHeight;
  const limit = bottom - scroll.clientHeight;
  if (limit <= 0) return { scrollable: false, progress: 100 };
  return { scrollable: true, progress: fraction(scroll.scrollTop / limit) * 100 };
}

const maxBlockGap = 48;

export interface ReadingSnapshot {
  location: ReadingLocation;
  /** 段前留白只在当前历史条目恢复，不进入跨设备进度。 */
  blockGap?: number;
}

/** 正文标题按阅读顺序排列。每次取实时坐标，避免图片或分栏改变排版后使用旧高度。 */
export function headingAtLine<T>(headings: ArrayLike<T>, line: number, topOf: (heading: T) => number) {
  let lo = 0;
  let hi = headings.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (topOf(headings[mid]) <= line) lo = mid + 1;
    else hi = mid;
  }
  return lo ? headings[lo - 1] : undefined;
}

export function capturePosition(root: HTMLElement, scroll: HTMLElement, content: string): ReadingLocation {
  return captureReadingSnapshot(root, scroll, content).location;
}

export function captureReadingSnapshot(
  root: HTMLElement,
  scroll: HTMLElement,
  content: string,
): ReadingSnapshot {
  const location = relativePosition(scroll);
  if (!location.ratio) return { location };
  const line = lineAt(root, scroll);
  const blocks = root.querySelectorAll<HTMLElement>(blockSelector);
  let lo = 0,
    hi = blocks.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (blocks[mid].getBoundingClientRect().bottom <= line) lo = mid + 1;
    else hi = mid;
  }
  const block = blocks[lo];
  if (!block) return { location };
  const { top, height } = block.getBoundingClientRect();
  // 上方仍是标题区或很长的解释卡片时，避免恢复到视口外尚未读到的段落。
  if (top > line + maxBlockGap) return { location };
  const heading = headingAtLine(
    root.querySelectorAll<HTMLElement>(headingSelector), Math.max(line, top), el => el.getBoundingClientRect().top,
  );
  if (heading?.id && heading.id.length <= 512) location.headingId = heading.id;
  const hash = signature(block, content);
  if (hash && height > 0)
    location.block = {
      start: Number(block.dataset.mdBlockStart),
      signature: hash,
      offset: fraction((line - top) / height),
    };
  return location.block && top > line ? { location, blockGap: top - line } : { location };
}

export function restorePosition(
  root: HTMLElement,
  scroll: HTMLElement,
  content: string,
  location: ReadingLocation,
  sameVersion: boolean,
  blockGap = 0,
) {
  const { block, headingId, ratio } = location;
  let element: HTMLElement | undefined;
  let offset = 0;
  let gap = 0;
  if (block) {
    const blocks = Array.from(root.querySelectorAll<HTMLElement>(blockSelector));
    if (sameVersion)
      element = blocks.find(
        (el) => Number(el.dataset.mdBlockStart) === block.start && signature(el, content) === block.signature,
      );
    if (!element) {
      const matches = blocks.filter((el) => signature(el, content) === block.signature);
      if (matches.length === 1) element = matches[0];
    }
    if (element) {
      offset = block.offset;
      if (offset === 0 && Number.isFinite(blockGap) && blockGap > 0 && blockGap <= maxBlockGap) gap = blockGap;
    }
  }
  if (!element && headingId)
    element = Array.from(root.querySelectorAll<HTMLElement>(headingSelector)).find((h) => h.id === headingId);
  const rect = element?.getBoundingClientRect();
  const top = rect
    ? scroll.scrollTop + rect.top + offset * rect.height - gap - lineAt(root, scroll)
    : ratio * range(scroll);
  scroll.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
}

export function findSearchBlock(root: HTMLElement, terms: string[]) {
  const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  const words = terms.map(normalize).filter(Boolean);
  let best: HTMLElement | null = null,
    rank = words.length;
  for (const block of root.querySelectorAll<HTMLElement>(blockSelector)) {
    // 搜索不揭示折叠答案，也不选中被文章标题替代的首个 H1。高亮仍保留原有完整坐标。
    if (block.matches('.wiki-prose > h1:first-child') || block.closest('[hidden]')) continue;
    let visible = block;
    if (block.querySelector('[hidden]')) {
      visible = block.cloneNode(true) as HTMLElement;
      visible.querySelectorAll('[hidden]').forEach((el) => el.remove());
    }
    const text = normalize(visibleTextOf(visible));
    for (let i = 0; i < rank; i++) {
      if (!text.includes(words[i])) continue;
      if (i === 0) return block;
      best = block;
      rank = i;
      break;
    }
  }
  return best;
}
