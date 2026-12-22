import type {
  ExplainCard,
  ExplainCardStatus,
  HighlightColor,
  PageHighlight,
  PersistedMarkdownBlockAnchor,
} from './contracts';
import { resolveBlockStart } from './block-anchor-resolve';

/** 点击批注清单后短暂描边的类名；只加在块/卡槽/色带上，不动正文文本节点。 */
export const NOTE_FLASH_CLASS = 'reading-note-flash';

export type ReadingNote =
  | {
      kind: 'highlight';
      id: string;
      start: number;
      quote: string;
      section: string | null;
      color: HighlightColor;
      anchor: PersistedMarkdownBlockAnchor;
    }
  | {
      kind: 'explain';
      id: string;
      start: number;
      quote: string;
      section: string | null;
      status: ExplainCardStatus;
      collapsed: boolean;
      anchor: PersistedMarkdownBlockAnchor;
    };

/**
 * 将本页高亮与解释卡合并成按正文位置排序的清单，未锚定解释卡单独收集。
 * `detachedIds` 由解释卡挂载层按真实块匹配结果提供。
 */
export function buildReadingNotes(
  highlights: readonly PageHighlight[],
  cards: readonly ExplainCard[],
  detachedIds?: ReadonlySet<string>,
): { anchored: ReadingNote[]; unanchored: ReadingNote[] } {
  const anchored: ReadingNote[] = [];
  const unanchored: ReadingNote[] = [];
  for (const highlight of highlights) {
    anchored.push({
      kind: 'highlight',
      id: highlight.id,
      start: highlight.anchor.start,
      quote: highlight.anchor.quote,
      section: highlight.anchor.section,
      color: highlight.color,
      anchor: highlight.anchor,
    });
  }
  for (const card of cards) {
    const note: ReadingNote = {
      kind: 'explain',
      id: card.id,
      start: card.anchor.start,
      quote: card.quote,
      section: card.section ?? card.anchor.section,
      status: card.status,
      collapsed: card.collapsed,
      anchor: card.anchor,
    };
    if (detachedIds?.has(card.id)) unanchored.push(note);
    else anchored.push(note);
  }
  anchored.sort(compareNotes);
  unanchored.sort(compareNotes);
  return { anchored, unanchored };
}

function compareNotes(a: ReadingNote, b: ReadingNote) {
  return (
    a.start - b.start ||
    (a.kind === b.kind ? 0 : a.kind === 'highlight' ? -1 : 1) ||
    a.id.localeCompare(b.id)
  );
}

function escapeAttribute(value: string) {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}

/** 找到清单项在正文中的定位节点：颜色带 → 对应块，解释卡 → 稳定卡槽。 */
export function findNoteTarget(container: HTMLElement, note: ReadingNote, body: string): HTMLElement | null {
  if (note.kind === 'explain') {
    return container.querySelector<HTMLElement>(
      `[data-explain-card-slot="${escapeAttribute(note.id)}"]`,
    );
  }
  const band = container.querySelector<HTMLElement>(
    `[data-highlight-band="${escapeAttribute(note.id)}"]`,
  );
  if (band) return band;
  const blocks = Array.from(container.querySelectorAll<HTMLElement>('[data-md-block-start]'));
  const ranges = blocks.map((el) => ({
    start: Number(el.dataset.mdBlockStart),
    end: Number(el.dataset.mdBlockEnd),
  }));
  const start = resolveBlockStart(body, ranges, note.anchor);
  if (start === null) return null;
  return blocks.find((el) => Number(el.dataset.mdBlockStart) === start) ?? null;
}
