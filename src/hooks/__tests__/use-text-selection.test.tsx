// @vitest-environment jsdom
import { act, fireEvent, renderHook, cleanup, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useTextSelection } from '../use-text-selection';

afterEach(() => {
  vi.restoreAllMocks();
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

async function finishSelection(article: HTMLElement) {
  await act(async () => {
    fireEvent.pointerUp(article);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

it('跨段选区穿过临时题时不生成正文引用，保留原生选择和其他跨段操作', async () => {
  const article = document.createElement('article');
  document.body.append(article);
  article.innerHTML = [
    '<p data-md-block-start="0" data-md-block-end="2">首段</p>',
    '<p data-md-block-start="4" data-md-block-end="6">上段</p>',
    '<div data-md-block-start="8" data-md-block-end="16" data-md-transient>临时题</div>',
    '<p data-md-block-start="18" data-md-block-end="20">下段</p>',
  ].join('');
  const [first, before, quiz, after] = article.children;
  const container = { current: article };
  const { result } = renderHook(() => useTextSelection(container));
  const selection = window.getSelection()!;
  const select = async (start: Element, end: Element) => {
    const range = document.createRange();
    range.setStart(start.firstChild!, 0);
    range.setEnd(end.firstChild!, end.textContent!.length);
    range.getBoundingClientRect = () => new DOMRect(8, 120, 500, 250);
    range.getClientRects = () => [] as unknown as DOMRectList;
    selection.removeAllRanges();
    selection.addRange(range);
    await finishSelection(article);
  };

  await select(first, before);
  expect(result.current).toMatchObject({ text: '首段上段', blockStart: 0, blockEnd: 6 });
  await select(before, after);
  expect(selection.toString()).toBe('上段临时题下段');
  expect(result.current).toBeNull();

  quiz.removeAttribute('data-md-transient');
  quiz.textContent = '原题';
  await select(before, after);
  expect(result.current).toMatchObject({ text: '上段原题下段', blockStart: 4, blockEnd: 20 });
});

it('不把非连续选中的临时题和正文一起引用到第一段的锚点', async () => {
  const article = document.createElement('article');
  document.body.append(article);
  article.innerHTML = '<p data-md-block-start="0" data-md-block-end="2">正文</p>'
    + '<div data-md-block-start="4" data-md-block-end="12" data-md-transient>临时题</div>';
  const container = { current: article };
  const { result } = renderHook(() => useTextSelection(container));
  const selection = window.getSelection()!;
  const first = document.createRange();
  first.selectNodeContents(article.firstChild!);
  first.getBoundingClientRect = () => new DOMRect(8, 120, 500, 250);
  first.getClientRects = () => [] as unknown as DOMRectList;
  selection.addRange(first);
  await finishSelection(article);
  expect(result.current?.text).toBe('正文');

  // jsdom 仅支持一个 Range，模拟第二段选中临时题后的浏览器结果。
  vi.spyOn(selection, 'rangeCount', 'get').mockReturnValue(2);
  vi.spyOn(selection, 'toString').mockReturnValue('正文临时题');
  const clear = vi.spyOn(selection, 'removeAllRanges');
  await finishSelection(article);
  expect(result.current).toBeNull();
  expect(clear).not.toHaveBeenCalled();
});

it('高亮保留看见的标题和稳定位置，复制与提问仍得到可读文字', async () => {
  const article = document.createElement('article');
  document.body.append(article);
  article.innerHTML = '<p data-md-block-start="0" data-md-block-end="30">见<span data-wiki-literal="test-model">模型名称</span>。</p>';
  const { result } = renderHook(() => useTextSelection({ current: article }));
  const range = document.createRange();
  const label = article.querySelector('span')!.firstChild!;
  range.setStart(label, 2);
  range.setEnd(label, 4);
  range.getBoundingClientRect = () => new DOMRect(8, 120, 500, 250);
  range.getClientRects = () => [] as unknown as DOMRectList;
  window.getSelection()?.addRange(range);
  await finishSelection(article);
  await waitFor(() => expect(result.current).toMatchObject({
    text: '名称', rangeText: '名称', copyText: '名称', linkPoint: { offset: 1, inset: 2, last: { offset: 1, inset: 3 } },
  }));
});
