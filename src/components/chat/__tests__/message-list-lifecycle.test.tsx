// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SCROLLBAR_DRAG } from '@/lib/scroll-anchor';
import { ScrollbarAutohide } from '@/components/shared/scrollbar-autohide';
import { MessageList, type ChatMessage } from '../message-list';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/lib/markdown-client', () => ({ renderMarkdown: (text: string) => text }));
const message = { role: 'user' as const, content: 'question' };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('从空态开始观察首条消息，后续消息复用观察器，清空和卸载时释放', () => {
  const observe = vi.fn();
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe = observe; disconnect = disconnect; });
  const view = render(<MessageList messages={[]} />);
  expect(observe).not.toHaveBeenCalled();
  view.rerender(<MessageList messages={[message]} />);
  expect(observe).toHaveBeenCalledWith(view.container.querySelector('[data-ask-ai-message-list]'));
  view.rerender(<MessageList messages={[message, message]} />);
  expect(observe).toHaveBeenCalledOnce();
  view.rerender(<MessageList messages={[]} />);
  expect(disconnect).toHaveBeenCalledOnce();
  view.rerender(<MessageList messages={[message]} />);
  expect(observe).toHaveBeenCalledTimes(2);
  view.unmount();
  expect(disconnect).toHaveBeenCalledTimes(2);
});

it('没有尺寸观察器时也会在列表被清空和卸载时移除两种位置监听', () => {
  vi.stubGlobal('ResizeObserver', undefined);
  const view = render(<MessageList messages={[message]} />);
  const list = () => view.container.querySelector<HTMLElement>('[data-ask-ai-message-list]')!;
  const first = vi.spyOn(list(), 'removeEventListener');
  view.rerender(<MessageList messages={[]} />);
  view.rerender(<MessageList messages={[message]} />);
  const second = vi.spyOn(list(), 'removeEventListener');
  view.unmount();
  for (const removed of [first, second]) {
    const drag = removed.mock.calls.find(([name]) => name === SCROLLBAR_DRAG);
    expect(drag).toBeDefined();
    expect(removed).toHaveBeenCalledWith('scroll', drag![1]);
  }
});

it('排队的跟随帧不能打断刚开始的向上翻阅，发送新消息后恢复跟随', () => {
  let frame!: FrameRequestCallback;
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frame = fn; return 1; });
  const view = render(<MessageList messages={[message]} />);
  const list = view.container.querySelector<HTMLElement>('[data-ask-ai-message-list]')!;
  Object.defineProperty(list, 'scrollHeight', { value: 650 });
  list.scrollTop = 120;
  fireEvent.wheel(list, { deltaY: -80 });
  frame(16);
  expect(list.scrollTop).toBe(120);
  view.rerender(<MessageList messages={[message, message]} />);
  frame(32);
  expect(list.scrollTop).toBe(650);
});

function streamingList(extraRowHeight = 0) {
  let id = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++id, fn); return id; });
  vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key));
  const step = () => {
    for (const [key, fn] of [...frames]) {
      frames.delete(key);
      fn(16);
    }
  };
  let resize!: () => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(fn: () => void) { resize = fn; }
    observe() {}
    disconnect() {}
  });
  const answer = (content: string) => ({ role: 'assistant' as const, content });
  const show = (messages: ChatMessage[]) =>
    <><ScrollbarAutohide /><MessageList messages={messages} isStreaming /></>;
  const view = render(show([message, answer('One')]));
  const current = () => view.container.querySelector<HTMLElement>('[data-ask-ai-message-list]')!;
  const list = current();
  let top = 0;
  let height = 900;
  let viewport = 300;
  const contentHeight = () => height + Math.max(0, list.childElementCount - 2) * extraRowHeight;
  Object.defineProperties(list, {
    clientHeight: { get: () => viewport },
    scrollHeight: { get: contentHeight },
    scrollTop: {
      get: () => top,
      set: (value: number) => { top = Math.min(contentHeight() - viewport, Math.max(0, value)); },
    },
  });
  vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 300));
  step();
  expect(list.scrollTop).toBe(600);
  fireEvent.scroll(list);
  return {
    list, step, current, answer, resize: () => resize(),
    reflow: (size: number, client: number) => {
      height = size;
      viewport = client;
      list.scrollTop = top;
    },
    update: (size: number, messages: ChatMessage[] = [message, answer('One two')]) => {
      height = size;
      list.scrollTop = top; // 内容变短时浏览器会收紧滚动上限。
      view.rerender(show(messages));
    },
  };
}

it.each(['跟随帧', '尺寸观察器'])('共享滑块上拖后，早于 scroll 的%s也要保留位置，回到底部后继续跟随', (method) => {
  const { list, update, step, resize } = streamingList();
  update(950);
  const thumb = document.querySelector<HTMLElement>('.sb-thumb')!;
  const pointer = (type: string, clientY: number) =>
    fireEvent(thumb, Object.assign(new MouseEvent(type, { bubbles: true, clientY }), { pointerId: 9 }));
  pointer('pointerdown', 252);
  pointer('pointermove', 145);
  const dragged = list.scrollTop;
  expect(dragged).toBeGreaterThan(0);
  expect(dragged).toBeLessThan(600);
  if (method === '跟随帧') step();
  else resize();
  expect(list.scrollTop).toBe(dragged);
  pointer('pointerup', 145);
  fireEvent.scroll(list);
  update(1050);
  step();
  resize();
  expect(list.scrollTop).toBe(dragged);
  list.scrollTop = 750;
  fireEvent.scroll(list);
  update(1100);
  step();
  expect(list.scrollTop).toBe(800);
});

it.each([true, false])('共享滑块下拖到实际底部为 %s，通知前追加也按拖动时的位置判断跟随', reached => {
  const { list, update, step } = streamingList();
  const thumb = document.querySelector<HTMLElement>('.sb-thumb')!;
  const drag = (from: number, to: number) => {
    for (const type of ['pointerdown', 'pointermove', 'pointerup']) {
      const clientY = type === 'pointerdown' ? from : to;
      fireEvent(thumb, Object.assign(new MouseEvent(type, { bubbles: true, clientY }), { pointerId: 9 }));
    }
  };
  drag(252, 145);
  fireEvent.scroll(list);
  const paused = list.scrollTop;
  update(950);
  step();
  expect(list.scrollTop).toBe(paused);
  drag(145, reached ? 290 : 250);
  const destination = list.scrollTop;
  expect(destination).toBeGreaterThan(paused);
  if (reached) expect(destination).toBe(650);
  else expect(destination).toBeLessThan(649);
  // 实际拖动已经结束，浏览器在列表增长之后才派发 scroll。
  update(1000);
  fireEvent.scroll(list);
  step();
  expect(list.scrollTop).toBe(reached ? 700 : destination);
  update(1100);
  step();
  expect(list.scrollTop).toBe(reached ? 800 : destination);
});

it.each(['上翻后追加', '贴底后追加'])('按住滑块不松手，%s并继续下拖仍能到达新底部', scenario => {
  const { list, update, step } = streamingList();
  const thumb = document.querySelector<HTMLElement>('.sb-thumb')!;
  const pointer = (type: string, clientY: number) =>
    fireEvent(thumb, Object.assign(new MouseEvent(type, { bubbles: true, clientY }), { pointerId: 9 }));
  pointer('pointerdown', 249);
  pointer('pointermove', 150);
  const paused = list.scrollTop;
  expect(paused).toBeLessThan(600);
  const atBottom = scenario === '贴底后追加';
  if (atBottom) {
    pointer('pointermove', 249);
    expect(list.scrollTop).toBe(600);
  }
  update(atBottom ? 950 : 1200);
  step();
  expect(list.scrollTop).toBe(atBottom ? 650 : paused);
  const end = atBottom ? 250 : 299;
  pointer('pointermove', end);
  pointer('pointerup', end);
  expect(list.scrollTop).toBe(atBottom ? 650 : 900);
  fireEvent.scroll(list);
  update(1250);
  step();
  expect(list.scrollTop).toBe(950);
});

it('按住滑块时上限先收紧，通知前再向上拖 1 px 仍保留手动位置', () => {
  const { list, reflow, update, step } = streamingList();
  const thumb = document.querySelector<HTMLElement>('.sb-thumb')!;
  const pointer = (type: string, clientY: number) =>
    fireEvent(thumb, Object.assign(new MouseEvent(type, { bubbles: true, clientY }), { pointerId: 9 }));
  pointer('pointerdown', 229);
  reflow(821, 300);
  expect(list.scrollTop).toBe(521);
  pointer('pointermove', 222);
  pointer('pointerup', 222);
  expect(list.scrollTop).toBe(520);
  fireEvent.scroll(list);
  update(921);
  step();
  expect(list.scrollTop).toBe(520);
});

it('滑块同步通知与原生滚动连续到达，上翻 1 px 仍保持暂停', () => {
  const { list, update, step } = streamingList();
  list.scrollTop = 599;
  fireEvent(list, new Event(SCROLLBAR_DRAG));
  fireEvent.scroll(list);
  update(1000);
  step();
  expect(list.scrollTop).toBe(599);
  list.scrollTop = 700;
  fireEvent.scroll(list);
  update(1050);
  step();
  expect(list.scrollTop).toBe(750);
});

it.each([[800, 300], [900, 400]])('内容高 %i、视口高 %i，收紧后先追加再收到滚动通知仍跟随', (height, viewport) => {
  // 旧消息先重排。新增的 50 px 只在 React 插入一行之后生效。
  const { list, update, answer, reflow, step, resize } = streamingList(50);
  reflow(height, viewport);
  expect(list.scrollTop).toBe(500);
  const messages = [message, answer('One'), answer('Two')];
  update(height, messages);
  expect(list.scrollHeight - list.clientHeight).toBe(550);
  fireEvent.scroll(list);
  resize();
  step();
  expect(list.scrollTop).toBe(550);
  update(height + 100, [...messages]);
  step();
  expect(list.scrollTop).toBe(650);
});

it('列表收紧后主动上翻，通知前追加也保留手动位置', () => {
  const { list, update, answer, reflow, step, resize } = streamingList(50);
  reflow(800, 300);
  list.scrollTop = 460;
  update(800, [message, answer('One'), answer('Two')]);
  resize();
  step();
  expect(list.scrollTop).toBe(460);
});

it('消息变短自动收紧到底部时不误判为上翻，再次增长仍跟随', () => {
  const { list, update, step } = streamingList();
  update(700);
  expect(list.scrollTop).toBe(400);
  fireEvent.scroll(list);
  step();
  update(850);
  step();
  expect(list.scrollTop).toBe(550);
});

it('来不及派发 scroll 就追加新问题仍跟随，清空后不沿用旧列表的暂停状态', () => {
  const { list, current, answer, update, step } = streamingList();
  list.scrollTop = 160;
  update(950, [message, answer('One'), message]);
  step();
  expect(list.scrollTop).toBe(650);
  list.scrollTop = 200;
  fireEvent.scroll(list);
  update(950, []);
  update(1000, [answer('Restored')]);
  step();
  expect(current().scrollTop).toBe(700);
});
