// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { useRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ExplainCardsLayer } from '../explain-cards-layer';
import { ExplainCardControls } from '../explain-card';
import type { ExplainCard } from '@/lib/contracts';

const card: ExplainCard = {
  id: 'note',
  subjectId: 'math',
  pageSlug: 'p',
  quote: 'x',
  section: null,
  contentMd: 'old text',
  status: 'ready',
  collapsed: false,
  createdAt: 'now',
  updatedAt: 'now',
  anchor: { start: 0, end: 1, quote: 'x', section: null, markdown: 'x', prefix: '', suffix: '' },
};
const stop = vi.fn();
const retry = vi.fn(async () => {});
const noop = async () => {};
function View({
  cards,
  streaming = null,
}: {
  cards: ExplainCard[];
  streaming?: { card: ExplainCard; text: string } | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref}>
      <p data-md-block-start="0" data-md-block-end="1">
        x
      </p>
      <ExplainCardsLayer
        cards={cards}
        containerRef={ref}
        body="x"
        streaming={streaming}
        onStop={stop}
        onRetry={retry}
        onPatch={noop}
        onRemove={noop}
      />
    </div>
  );
}
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it('新卡插入与完成不会卸载另一张卡的编辑草稿，生成中只展示一张并可停止', () => {
  const tree = render(<View cards={[card]} />);
  fireEvent.click(screen.getByTitle('Edit'));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'unfinished draft' } });
  const next: ExplainCard = { ...card, id: 'second', status: 'generating' };
  tree.rerender(<View cards={[card, next]} streaming={{ card: next, text: 'ongoing' }} />);
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('unfinished draft');
  fireEvent.click(screen.getByRole('button', { name: 'Stop generating' }));
  expect(stop).toHaveBeenCalledOnce();
  expect(document.querySelectorAll('[data-explain-card="second"]')).toHaveLength(1);
  tree.rerender(<View cards={[card, { ...next, status: 'failed' }]} />);
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('unfinished draft');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(retry).toHaveBeenCalledWith('second');
});

it('批量按钮只影响已结束的批注，失败保留操作入口', async () => {
  const collapse = vi.fn().mockRejectedValueOnce(new Error('offline'));
  const tree = render(<ExplainCardControls cards={[card]} onCollapseAll={collapse} />);
  fireEvent.click(screen.getByRole('button', { name: 'Collapse all notes' }));
  expect(collapse).toHaveBeenCalledWith(true);
  expect(await screen.findByRole('alert')).toBeTruthy();
  tree.rerender(<ExplainCardControls cards={[{ ...card, status: 'generating' }]} onCollapseAll={collapse} />);
  expect(screen.queryByRole('button', { name: 'Collapse all notes' })).toBeNull();
});

it('列表刷新移除了正在编辑的卡片，保留可复制的稿件，取消后收回', () => {
  const view = render(<View cards={[card]} />);
  fireEvent.click(screen.getByTitle('Edit'));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'manual work' } });
  view.rerender(<View cards={[]} />);
  expect(screen.getByRole('textbox').getAttribute('readonly')).not.toBeNull();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('manual work');
  expect(screen.getByRole('alert').textContent).toContain('Copy');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(document.querySelector('[data-explain-card]')).toBeNull();
});

it.each([true, false])('切换来源容器时保留正在编辑的原稿和挂载点，原卡仍在=%s', (present) => {
  function Switching({ split, cards }: { split: boolean; cards: ExplainCard[] }) {
    const ref = useRef<HTMLDivElement>(null);
    return (
      <>
        <div key={String(split)} ref={ref}>
          <p data-md-block-start="0" data-md-block-end="1">
            x
          </p>
        </div>
        <ExplainCardsLayer
          containerRef={ref}
          body="x"
          cards={cards}
          streaming={null}
          onPatch={noop}
          onRemove={noop}
          inColumn={split}
        />
      </>
    );
  }
  const original = [card];
  const view = render(<Switching split={false} cards={original} />);
  fireEvent.click(screen.getByTitle('Edit'));
  const box = screen.getByRole<HTMLTextAreaElement>('textbox');
  fireEvent.change(box, { target: { value: 'writing' } });
  const current = present ? original : [];
  view.rerender(<Switching split={false} cards={current} />);
  for (const split of [true, false]) {
    view.rerender(<Switching split={split} cards={current} />);
    expect(screen.getByRole('textbox')).toBe(box);
    expect(box.value).toBe('writing');
    expect(box.readOnly).toBe(!present);
  }
});
