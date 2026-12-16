// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ScrollbarAutohide } from '../scrollbar-autohide';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each(['卸载', '失活', '移动'])('侧栏%s后，滚动条不悬停在正文上方', (change) => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const { getByTestId } = render(<><ScrollbarAutohide /><aside><div data-testid="list" /></aside></>);
  const list = getByTestId('list');
  Object.defineProperties(list, { scrollHeight: { value: 900 }, clientHeight: { value: 450 } });
  const rect = vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 256, 450));
  fireEvent.scroll(list);
  const thumb = document.querySelector<HTMLElement>('.sb-thumb')!;
  expect(thumb.dataset.show).toBe('1');
  expect(thumb.style.left).toBe('246px');
  if (change === '卸载') list.remove();
  if (change === '失活') list.parentElement!.setAttribute('inert', '');
  if (change === '移动') rect.mockReturnValue(new DOMRect(0, 100, 210, 450));
  frames.splice(0).forEach(fn => fn(16));
  if (change === '移动') expect(thumb.style.left).toBe('200px');
  else expect(thumb.hasAttribute('data-show')).toBe(false);
});
