// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { buildReadingNotes, findNoteTarget, type ReadingNote } from '@/lib/reading-notes';
import type { ExplainCard, PageHighlight } from '@/lib/contracts';

const baseAnchor = {
  prefix: '',
  suffix: '',
  section: null,
};

function highlight(id: string, start: number, quote = id): PageHighlight {
  return {
    id,
    subjectId: 's',
    pageSlug: 'p',
    color: 'yellow',
    anchor: { ...baseAnchor, start, end: start + quote.length, markdown: quote, quote, occurrence: 0 },
    createdAt: '',
    updatedAt: '',
  };
}

function card(id: string, start: number, over: Partial<ExplainCard> = {}): ExplainCard {
  return {
    id,
    subjectId: 's',
    pageSlug: 'p',
    anchor: { ...baseAnchor, start, end: start + 4, markdown: '块' + start, quote: '块' + start },
    quote: '引文' + id,
    section: '章节',
    contentMd: '',
    status: 'ready',
    collapsed: false,
    createdAt: '',
    updatedAt: '',
    ...over,
  };
}

describe('buildReadingNotes', () => {
  it('按 anchor.start 升序合并高亮与解释卡，同位置高亮在前', () => {
    const notes = buildReadingNotes(
      [highlight('h2', 20), highlight('h1', 5)],
      [card('c1', 10), card('c2', 5)],
      new Set(),
    );
    expect(notes.anchored.map((n) => n.id)).toEqual(['h1', 'c2', 'c1', 'h2']);
    expect(notes.unanchored).toEqual([]);
  });

  it('锚点失配的解释卡归入未定位分组并保留引文与状态', () => {
    const notes = buildReadingNotes(
      [highlight('h1', 1)],
      [card('c1', 10, { collapsed: true, status: 'failed' }), card('c2', 20)],
      new Set(['c1']),
    );
    expect(notes.anchored.map((n) => n.id)).toEqual(['h1', 'c2']);
    expect(notes.unanchored).toHaveLength(1);
    expect(notes.unanchored[0]).toMatchObject({
      kind: 'explain',
      id: 'c1',
      quote: '引文c1',
      section: '章节',
      status: 'failed',
      collapsed: true,
    });
  });

  it('高亮项保留色点、引文与章节', () => {
    const notes = buildReadingNotes([highlight('h1', 1, '原文')], [], new Set());
    expect(notes.anchored[0]).toMatchObject({
      kind: 'highlight',
      id: 'h1',
      quote: '原文',
      color: 'yellow',
      section: null,
    });
  });
});

describe('findNoteTarget', () => {
  it('高亮优先取首条色带，缺失时退回对应正文块', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p data-md-block-start="0" data-md-block-end="3">第一段</p><p data-md-block-start="5" data-md-block-end="8">第二段</p>';
    const band = document.createElement('div');
    band.setAttribute('data-highlight-band', 'h1');
    root.appendChild(band);

    const withBand = buildReadingNotes([highlight('h1', 5, '第二段')], [], new Set()).anchored[0];
    expect(findNoteTarget(root, withBand, '第一段\n\n第二段')).toBe(band);

    const withBlock = buildReadingNotes([highlight('h2', 5, '第二段')], [], new Set()).anchored[0];
    expect(findNoteTarget(root, withBlock, '第一段\n\n第二段')).toBe(root.querySelector('[data-md-block-start="5"]'));
  });

  it('解释卡按稳定挂载点查找，找不到返回 null', () => {
    const root = document.createElement('div');
    const slot = document.createElement('div');
    slot.setAttribute('data-explain-card-slot', 'c1');
    root.appendChild(slot);
    const notes = buildReadingNotes([], [card('c1', 2), card('c2', 4)], new Set()).anchored;
    expect(findNoteTarget(root, notes[0], '')).toBe(slot);
    expect(findNoteTarget(root, notes[1], '')).toBeNull();
  });

  it('正文块重新定位时使用 resolveBlockStart 的回退', () => {
    const root = document.createElement('div');
    const body = '开头段落\n\n失配前文 唯一段落 失配后文';
    root.innerHTML = `<p data-md-block-start="0" data-md-block-end="4">开头段落</p><p data-md-block-start="6" data-md-block-end="${body.length}">失配前文 唯一段落 失配后文</p>`;
    const stale = highlight('h1', 1, '唯一段落');
    const note: ReadingNote = buildReadingNotes([stale], [], new Set()).anchored[0];
    expect(findNoteTarget(root, note, body)).toBe(root.querySelector('[data-md-block-start="6"]'));
  });
});
