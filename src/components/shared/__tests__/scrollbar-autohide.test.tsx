// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ScrollbarAutohide } from '../scrollbar-autohide';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function dragThumb() {
  const cancel = vi.fn();
  let frame: FrameRequestCallback;
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frame = fn; return 7; });
  vi.stubGlobal('cancelAnimationFrame', cancel);
  const view = render(<><ScrollbarAutohide /><div data-testid="list" /></>);
  const list = view.getByTestId('list');
  Object.defineProperties(list, { scrollHeight: { value: 900 }, clientHeight: { value: 450 } });
  vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 256, 450));
  const thumb = document.querySelector<HTMLElement>('.sb-thumb')!;
  thumb.setPointerCapture = vi.fn();
  thumb.releasePointerCapture = vi.fn();
  const move = (type: string, pointerId = 9, clientY = 60) =>
    fireEvent(thumb, Object.assign(new MouseEvent(type, { bubbles: true, clientY }), { pointerId }));
  const add = vi.spyOn(window, 'addEventListener');
  const remove = vi.spyOn(window, 'removeEventListener');
  fireEvent.scroll(list);
  fireEvent.pointerEnter(thumb);
  move('pointerdown', 9, 20);
  move('pointermove');
  expect(list.scrollTop).toBeGreaterThan(0);
  expect(thumb.dataset.drag).toBe('1');
  const expectReleased = () => {
    expect(thumb.hasAttribute('data-drag')).toBe(false);
    expect(thumb.releasePointerCapture).toHaveBeenCalledWith(9);
    const top = list.scrollTop;
    move('pointermove', 9, 150);
    expect(list.scrollTop).toBe(top);
    for (const type of ['pointermove', 'pointerup', 'pointercancel']) {
      const bound = add.mock.calls.find(([name]) => name === type);
      expect(bound).toBeDefined();
      expect(remove).toHaveBeenCalledWith(type, bound![1]);
    }
  };
  return { view, list, thumb, move, cancel, expectReleased, tick: () => frame(16) };
}

it.each(['pointercancel', 'lostpointercapture', 'blur', '切栏', '卸载'])(
  '拖动滚动条遇到 %s，释放指针、跟随帧和临时窗口监听',
  (reason) => {
    const { view, list, thumb, move, tick, cancel, expectReleased } = dragThumb();
    if (reason === 'blur') fireEvent.blur(window);
    else if (reason === '切栏') {
      list.setAttribute('inert', '');
      tick();
    } else if (reason === '卸载') view.unmount();
    else move(reason);
    expectReleased();
    if (reason !== '切栏') expect(cancel).toHaveBeenCalledWith(7);
    if (reason !== '卸载') expect(thumb.hasAttribute('data-show')).toBe(false);
  },
);

it('只跟随主动拖动滚动条的指针，其他触点不能改变位置或提前收尾', () => {
  const { list, thumb, move, expectReleased } = dragThumb();
  const top = list.scrollTop;
  move('pointerdown', 10);
  move('pointermove', 10, 140);
  move('pointerup', 10);
  move('pointercancel', 10);
  expect(list.scrollTop).toBe(top);
  expect(thumb.dataset.drag).toBe('1');
  move('pointermove', 9, 90);
  expect(list.scrollTop).toBeGreaterThan(top);
  move('pointerup');
  expectReleased();
  expect(thumb.dataset.show).toBe('1');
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
  expect(thumb.style.transform).toBe('translate3d(246px, 102px, 0)');
  if (change === '卸载') list.remove();
  if (change === '失活') list.parentElement!.setAttribute('inert', '');
  if (change === '移动') rect.mockReturnValue(new DOMRect(0, 100, 210, 450));
  frames.splice(0).forEach(fn => fn(16));
  if (change === '移动') expect(thumb.style.transform).toBe('translate3d(200px, 102px, 0)');
  else expect(thumb.hasAttribute('data-show')).toBe(false);
});

it('版本对比框打开时隐藏底层编辑滚动条，框内滚动仍能显示', () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const view = render(
    <>
      <ScrollbarAutohide />
      <textarea data-testid="editor" />
      <div data-testid="dialog">
        <pre data-testid="changes" />
      </div>
    </>,
  );
  const editor = view.getByTestId('editor'),
    changes = view.getByTestId('changes'),
    dialog = view.getByTestId('dialog');
  for (const node of [editor, changes]) {
    Object.defineProperties(node, { scrollHeight: { value: 900 }, clientHeight: { value: 390 } });
    vi.spyOn(node, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 35, 330, 390));
  }
  const thumb = document.querySelector<HTMLElement>('.sb-thumb')!;
  fireEvent.scroll(editor);
  expect(thumb.dataset.show).toBe('1');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  frames.splice(0).forEach((fn) => fn(16));
  expect(thumb.hidden).toBe(true);
  fireEvent.scroll(changes);
  expect(thumb.hidden).toBe(false);
  fireEvent.scroll(editor);
  frames.splice(0).forEach((fn) => fn(16));
  expect(thumb.hidden).toBe(false);
});

it('静止跟随帧不重新扫描模态框或写 DOM，滚动只更新位移', () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const view = render(<><ScrollbarAutohide /><div data-testid="list" /></>);
  const list = view.getByTestId('list');
  Object.defineProperties(list, { scrollHeight: { value: 900 }, clientHeight: { value: 450 } });
  vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 256, 450));
  fireEvent.scroll(list);
  const thumb = document.querySelector<HTMLElement>('.sb-thumb')!;
  const scan = vi.spyOn(document, 'querySelectorAll');
  const observer = new MutationObserver(() => {});
  observer.observe(thumb, { attributes: true });
  try {
    frames.shift()!(16);
    frames.shift()!(32);
    expect(scan).not.toHaveBeenCalled();
    expect(observer.takeRecords()).toHaveLength(0);
    list.scrollTop = 450;
    fireEvent.scroll(list);
    expect(thumb.style.transform).toBe('translate3d(246px, 325px, 0)');
    expect(thumb.style.height).toBe('223px');
    expect(observer.takeRecords().map((r) => r.attributeName)).toEqual(['style']);
  } finally {
    scan.mockRestore();
    observer.disconnect();
  }
});
