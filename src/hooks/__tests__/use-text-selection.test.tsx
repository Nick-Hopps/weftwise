// @vitest-environment jsdom
import { fireEvent, renderHook, cleanup, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { useTextSelection } from '../use-text-selection';

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  window.getSelection()?.removeAllRanges();
});

it('Shift 选择可唤起工具栏，跨上下文上限仍能复制全部正文，滚动收起', async () => {
  const article = document.createElement('article');
  document.body.append(article);
  const text = '正文'.repeat(2600);
  article.innerHTML = '<p data-md-block-start="0" data-md-block-end="5200">' + text + '</p>';
  const container = { current: article };
  const { result } = renderHook(() => useTextSelection(container));
  const range = document.createRange();
  range.selectNodeContents(article.firstChild!);
  range.getBoundingClientRect = () => new DOMRect(8, 120, 500, 250);
  range.getClientRects = () => [] as unknown as DOMRectList;
  window.getSelection()?.addRange(range);
  fireEvent.keyUp(document, { key: 'ArrowDown', shiftKey: true });
  await waitFor(() => expect(result.current?.text.length).toBe(4001));
  expect(result.current?.copyText).toBe(text);
  fireEvent.scroll(article);
  expect(result.current).toBeNull();
});
