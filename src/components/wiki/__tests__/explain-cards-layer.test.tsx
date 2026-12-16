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
