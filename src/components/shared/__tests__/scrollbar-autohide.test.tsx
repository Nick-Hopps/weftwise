// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ScrollbarAutohide } from '../scrollbar-autohide';
import { SCROLLBAR_DRAG } from '@/lib/scroll-anchor';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function dragThumb() {
  let frame: FrameRequestCallback | undefined;
  const cancel = vi.fn(() => { frame = undefined; });
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frame = fn; return 7; });
  vi.stubGlobal('cancelAnimationFrame', cancel);
  const view = render(<><ScrollbarAutohide /><div data-testid="list" /></>);
  const list = view.getByTestId('list');
  Object.defineProperties(list, {
    scrollHeight: { value: 900, configurable: true }, clientHeight: { value: 450 },
  });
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
  const tick = () => {
    const pending = frame;
    frame = undefined;
    pending?.(16);
  };
  return { view, list, thumb, move, cancel, expectReleased, tick };
}

it('松手后静止悬停不再逐帧测量，尺寸变化按需更新，离开后仍会自动隐藏', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let resize!: () => void;
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(fn: () => void) { resize = fn; }
    observe() {}
    disconnect = disconnect;
  });
  const { list, thumb, move, tick } = dragThumb();
  move('pointerup');
  vi.advanceTimersByTime(800);
  const rect = vi.mocked(list.getBoundingClientRect);
  rect.mockClear();
  for (let i = 0; i < 100; i++) tick();
  expect(rect).not.toHaveBeenCalled();
  expect(thumb.dataset.show).toBe('1');
  rect.mockReturnValue(new DOMRect(0, 100, 420, 450));
  resize();
  resize();
  tick();
  expect(thumb.style.transform).toContain('410px');
  tick();
  expect(rect).toHaveBeenCalledOnce();
  fireEvent.pointerLeave(thumb);
  vi.advanceTimersByTime(800);
  expect(thumb.hasAttribute('data-show')).toBe(false);
  expect(disconnect).toHaveBeenCalled();
});

it.each(['文字换行', '图片加载', '图片失败', '展开原生详情'])('悬停时仅内容增高，%s 触发一次测量', async cause => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { list, thumb, move, tick, view } = dragThumb();
  const text = document.createTextNode('半句');
  const media = document.createElement('img');
  const details = document.createElement('details');
  list.append(text, media, details);
  const outside = document.createElement('div');
  const other = document.createTextNode('其他内容');
  outside.append(other);
  view.container.append(outside);
  move('pointerup');
  vi.advanceTimersByTime(800);
  await Promise.resolve();
  tick();
  expect(thumb.style.height).toBe('223px');
  const rect = vi.mocked(list.getBoundingClientRect);
  rect.mockClear();
  other.data += '更新';
  fireEvent.load(outside);
  await Promise.resolve();
  tick();
  expect(rect).not.toHaveBeenCalled();

  Object.defineProperty(list, 'scrollHeight', { value: 1800 });
  if (cause === '文字换行') text.data += '续写';
  else if (cause === '图片加载') fireEvent.load(media);
  else if (cause === '展开原生详情') details.open = true;
  else fireEvent.error(media);
  await Promise.resolve();
  tick();
  expect(thumb.style.height).toBe('111.5px');
  tick();
  expect(rect).toHaveBeenCalledOnce();
  fireEvent.blur(window);
  text.data = '已关闭';
  fireEvent.load(media);
  await Promise.resolve();
  tick();
  expect(rect).toHaveBeenCalledOnce();
});

it.each(['loadingdone', 'loadingerror'])('字体 %s 导致换行时按帧更新，静止悬停结束后解除监听', type => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fonts = new EventTarget();
  const add = vi.spyOn(fonts, 'addEventListener');
  const remove = vi.spyOn(fonts, 'removeEventListener');
  const original = Object.getOwnPropertyDescriptor(document, 'fonts');
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  try {
    const { list, thumb, move, tick } = dragThumb();
    move('pointerup');
    expect(add).not.toHaveBeenCalled();
    vi.advanceTimersByTime(800);
    const rect = vi.mocked(list.getBoundingClientRect);
    rect.mockClear();
    Object.defineProperty(list, 'scrollHeight', { value: 1800 });
    fonts.dispatchEvent(new Event(type));
    fonts.dispatchEvent(new Event(type));
    tick();
    expect(thumb.style.height).toBe('111.5px');
    tick();
    expect(rect).toHaveBeenCalledOnce();
    const listener = add.mock.calls.find(([name]) => name === type);
    expect(listener).toBeDefined();
    remove.mockClear();
    fireEvent.pointerLeave(thumb);
    expect(remove).toHaveBeenCalledWith(type, listener![1]);
  } finally {
    if (original) Object.defineProperty(document, 'fonts', original);
    else Reflect.deleteProperty(document, 'fonts');
  }
});

it('悬停时祖先仅平移而尺寸不变，样式变化和过渡结束均能更新位置', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { list, thumb, move, tick } = dragThumb();
  move('pointerup');
  vi.advanceTimersByTime(800);
  await Promise.resolve();
  tick();
  const rect = vi.mocked(list.getBoundingClientRect);
  rect.mockClear();
  rect.mockReturnValue(new DOMRect(20, 100, 256, 450));
  list.parentElement!.style.transform = 'translateX(50px)';
  await Promise.resolve();
  tick();
  expect(thumb.style.transform).toContain('266px');
  rect.mockReturnValue(new DOMRect(50, 100, 256, 450));
  fireEvent.transitionEnd(list.parentElement!);
  tick();
  expect(thumb.style.transform).toContain('296px');
  tick();
  expect(rect).toHaveBeenCalledTimes(2);
});

it('静止悬停期间容器隐藏会撤下滑块，卸载后不再重新调度', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { list, thumb, move, tick, view } = dragThumb();
  move('pointerup');
  vi.advanceTimersByTime(800);
  list.setAttribute('hidden', '');
  await Promise.resolve();
  tick();
  expect(thumb.hidden).toBe(true);
  expect(thumb.hasAttribute('data-show')).toBe(false);
  view.unmount();
  const rect = vi.mocked(list.getBoundingClientRect);
  rect.mockClear();
  fireEvent.resize(window);
  tick();
  expect(rect).not.toHaveBeenCalled();
});

it.each(['inert', 'hidden', 'aria-hidden', '卸载', '模态框'])(
  '拖动时发生 %s 后同帧移动，不再通知阅读意图或写入旧容器',
  reason => {
    const { list, thumb, move, expectReleased, view } = dragThumb();
    const intent = vi.fn();
    list.addEventListener(SCROLLBAR_DRAG, intent);
    const top = list.scrollTop;
    if (reason === '卸载') view.rerender(<><ScrollbarAutohide /></>);
    else if (reason === '模态框') {
      const modal = document.createElement('div');
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      view.container.appendChild(modal);
    } else list.parentElement!.setAttribute(reason, 'true');
    move('pointermove', 9, 120);
    expect(intent).not.toHaveBeenCalled();
    expect(list.scrollTop).toBe(top);
    expect(thumb.hidden).toBe(true);
    expectReleased();
  },
);

it.each(['pointercancel', 'lostpointercapture', 'blur'])(
  '%s 后迟到的拖动通知不能重新显示滑块或启动跟随，下一次手动滚动仍生效',
  reason => {
    const { list, thumb, move, tick } = dragThumb();
    if (reason === 'blur') fireEvent.blur(window);
    else move(reason);
    const rect = vi.mocked(list.getBoundingClientRect);
    rect.mockClear();
    fireEvent.scroll(list);
    for (let i = 0; i < 10; i++) tick();
    expect(rect).not.toHaveBeenCalled();
    expect(thumb.hasAttribute('data-show')).toBe(false);
    list.scrollTop += 20;
    fireEvent.scroll(list);
    expect(thumb.dataset.show).toBe('1');
  },
);

it('取消后其他容器和同容器不同位置的首次滚动都能接管滑块', () => {
  const { list, thumb, move, view } = dragThumb();
  move('pointercancel');
  const other = document.createElement('div');
  Object.defineProperties(other, { scrollHeight: { value: 900 }, clientHeight: { value: 450 } });
  vi.spyOn(other, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 200, 450));
  view.container.appendChild(other);
  other.scrollTop = list.scrollTop;
  fireEvent.scroll(other);
  expect(thumb.style.transform).toContain('190px');
  list.scrollTop++;
  fireEvent.scroll(list);
  expect(thumb.style.transform).toContain('246px');
});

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
