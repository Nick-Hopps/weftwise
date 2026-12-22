// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PageNotesList } from '@/components/wiki/page-notes-list';
import { NOTE_FLASH_CLASS } from '@/lib/reading-notes';
import type { ExplainCard, PageHighlight } from '@/lib/contracts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const anchorBase = { prefix: '', suffix: '', section: null };

const highlight = (id: string, start: number, quote: string, color: PageHighlight['color'] = 'blue'): PageHighlight => ({
  id,
  subjectId: 's',
  pageSlug: 'p',
  color,
  anchor: { ...anchorBase, start, end: start + quote.length, markdown: quote, quote, section: '第一节', occurrence: 0 },
  createdAt: '',
  updatedAt: '',
});

const card = (id: string, start: number, over: Partial<ExplainCard> = {}): ExplainCard => ({
  id,
  subjectId: 's',
  pageSlug: 'p',
  anchor: { ...anchorBase, start, end: start + 2, markdown: '块' + start, quote: '块' + start },
  quote: '解释引文 ' + id,
  section: '第二节',
  contentMd: '',
  status: 'ready',
  collapsed: false,
  createdAt: '',
  updatedAt: '',
  ...over,
});

function setup(over: { highlights?: PageHighlight[]; cards?: ExplainCard[]; detached?: string[]; reduced?: boolean } = {}) {
  const container = document.createElement('div');
  container.innerHTML =
    '<p data-md-block-start="0" data-md-block-end="2">正文</p>' +
    '<div data-highlight-band="h1"></div><div data-highlight-band="h2"></div>' +
    '<div data-explain-card-slot="c1"></div><div data-explain-card-slot="c2"></div>';
  const band = container.querySelector('[data-highlight-band="h1"]') as HTMLElement;
  const block = container.querySelector('[data-md-block-start="0"]') as HTMLElement;
  const slot = container.querySelector('[data-explain-card-slot="c1"]') as HTMLElement;
  const scrolls: Array<{ el: Element; arg: unknown }> = [];
  for (const el of [band, block, slot]) {
    (el as HTMLElement & { scrollIntoView: (arg?: unknown) => void }).scrollIntoView = (arg?: unknown) =>
      scrolls.push({ el, arg });
  }
  document.body.appendChild(container);
  vi.stubGlobal('matchMedia', () => ({ matches: over.reduced ?? false }));
  const onCollapseAll = vi.fn(async () => {});
  const onExpandCard = vi.fn(async () => {});
  const onNavigate = vi.fn();
  const ref = { current: container } as React.RefObject<HTMLDivElement>;
  const ui = (
    <PageNotesList
      highlights={over.highlights ?? [highlight('h1', 10, '重要高亮'), highlight('h2', 20, '后面的高亮')]}
      cards={over.cards ?? [card('c1', 15)]}
      detachedIds={new Set(over.detached ?? [])}
      body="正文"
      containerRef={ref}
      onCollapseAll={onCollapseAll}
      onExpandCard={onExpandCard}
      onNavigate={onNavigate}
    />
  );
  return { container, band, block, slot, scrolls, onCollapseAll, onExpandCard, onNavigate, ref, ui };
}

describe('PageNotesList', () => {
  it('按正文位置排序展示高亮与解释卡，并提供全部展开/收起控制', async () => {
    const { ui, onCollapseAll } = setup();
    const tree = render(ui);
    const buttons = screen.getAllByRole('button').filter((b) => b.hasAttribute('data-note-item'));
    expect(buttons.map((b) => b.textContent)).toEqual([
      expect.stringContaining('重要高亮'),
      expect.stringContaining('解释引文 c1'),
      expect.stringContaining('后面的高亮'),
    ]);
    expect(screen.getAllByText('第一节')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all notes' }));
    await waitFor(() => expect(onCollapseAll).toHaveBeenCalledWith(true));
    expect((screen.getByRole('button', { name: 'Expand all notes' }) as HTMLButtonElement).disabled).toBe(true);
    tree.unmount();
  });

  it('全部卡片已收起时可点全部展开', async () => {
    const { ui, onCollapseAll } = setup({ highlights: [], cards: [card('c1', 15, { collapsed: true })] });
    render(ui);
    expect((screen.getByRole('button', { name: 'Collapse all notes' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Expand all notes' }));
    await waitFor(() => expect(onCollapseAll).toHaveBeenCalledWith(false));
  });

  it('只有生成中的卡片时不显示批量控制', () => {
    const { ui } = setup({
      highlights: [],
      cards: [card('c1', 15, { status: 'generating' })],
    });
    render(ui);
    expect(screen.queryByRole('button', { name: 'Collapse all notes' })).toBeNull();
    expect(screen.getByText('Generating…')).toBeTruthy();
  });

  it('失败与收起的解释卡展示对应状态文案', () => {
    const { ui } = setup({
      highlights: [],
      cards: [card('c1', 15, { status: 'failed', collapsed: true })],
    });
    render(ui);
    expect(screen.getByText(/Generation failed/)).toBeTruthy();
    expect(screen.getByText(/Collapsed/)).toBeTruthy();
  });

  it('未锚定解释卡归入底部「未定位批注」分组', () => {
    const { ui } = setup({ detached: ['c1'] });
    render(ui);
    const group = screen.getByRole('region', { name: 'Detached notes' });
    expect(within(group).getByText(/解释引文 c1/)).toBeTruthy();
    expect(screen.queryByText('本页还没有高亮或解释批注。')).toBeNull();
  });

  it('点击高亮项先关闭抽屉，再滚动到色带中部并施加一次性高亮类', async () => {
    const { ui, band, scrolls, onNavigate } = setup();
    render(ui);
    fireEvent.click(screen.getByRole('button', { name: /重要高亮/ }));
    await waitFor(() => expect(scrolls).toHaveLength(1));
    expect(onNavigate).toHaveBeenCalledOnce();
    expect(scrolls[0].el).toBe(band);
    expect(scrolls[0].arg).toEqual({ block: 'center', behavior: 'smooth' });
    expect(band.classList.contains(NOTE_FLASH_CLASS)).toBe(true);
  });

  it('高亮色带缺失时退回正文块；减少动效时使用 auto', async () => {
    const { ui, block, scrolls } = setup({
      highlights: [highlight('h3', 0, '正文')],
      cards: [],
      reduced: true,
    });
    render(ui);
    fireEvent.click(screen.getByRole('button', { name: /正文/ }));
    await waitFor(() => expect(scrolls).toHaveLength(1));
    expect(scrolls[0].el).toBe(block);
    expect(scrolls[0].arg).toEqual({ block: 'center', behavior: 'auto' });
  });

  it('点击折叠的解释卡先展开再定位到卡槽', async () => {
    const { ui, slot, scrolls, onExpandCard, onNavigate } = setup({
      highlights: [],
      cards: [card('c1', 15, { collapsed: true })],
    });
    render(ui);
    fireEvent.click(screen.getByRole('button', { name: /解释引文 c1/ }));
    await waitFor(() => expect(scrolls).toHaveLength(1));
    expect(onNavigate).toHaveBeenCalledOnce();
    expect(onExpandCard).toHaveBeenCalledWith('c1');
    expect(scrolls[0].el).toBe(slot);
  });
});
