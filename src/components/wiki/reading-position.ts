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

export function capturePosition(root: HTMLElement, scroll: HTMLElement, content: string): ReadingLocation {
  const location: ReadingLocation = {
    ratio: fraction(scroll.scrollTop / Math.max(1, range(scroll))),
    headingId: null,
    block: null,
  };
  if (!location.ratio) return location;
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
  if (!block) return location;
  const { top, height } = block.getBoundingClientRect();
  // 上方仍是标题区或很长的解释卡片时，避免恢复到视口外尚未读到的段落。
  if (top > line + 48) return location;
  for (const heading of root.querySelectorAll<HTMLElement>(headingSelector)) {
    if (heading.getBoundingClientRect().top > Math.max(line, top)) break;
    location.headingId = heading.id && heading.id.length <= 512 ? heading.id : null;
  }
  const hash = signature(block, content);
  if (hash && height > 0)
    location.block = {
      start: Number(block.dataset.mdBlockStart),
      signature: hash,
      offset: fraction((line - top) / height),
    };
  return location;
}

export function restorePosition(
  root: HTMLElement,
  scroll: HTMLElement,
  content: string,
  location: ReadingLocation,
  sameVersion: boolean,
) {
  const { block, headingId, ratio } = location;
  let element: HTMLElement | undefined;
  let offset = 0;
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
    if (element) offset = block.offset;
  }
  if (!element && headingId)
    element = Array.from(root.querySelectorAll<HTMLElement>(headingSelector)).find((h) => h.id === headingId);
  const rect = element?.getBoundingClientRect();
  const top = rect
    ? scroll.scrollTop + rect.top + offset * rect.height - lineAt(root, scroll)
    : ratio * range(scroll);
  scroll.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
}

export function findSearchBlock(root: HTMLElement, terms: string[]) {
  const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  const words = terms.map(normalize).filter(Boolean);
  let best: HTMLElement | null = null,
    rank = words.length;
  for (const block of root.querySelectorAll<HTMLElement>(blockSelector)) {
    const text = normalize(visibleTextOf(block));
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
