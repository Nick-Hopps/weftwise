// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MessageList } from '../message-list';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/lib/markdown-client', () => ({ renderMarkdown: (text: string) => text }));
const message = { role: 'user' as const, content: 'question' };

afterEach(() => {
  cleanup();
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
