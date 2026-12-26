// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import type { JobStreamEvent } from '@/lib/contracts';
import { JobDetailDialog } from '../job-detail-dialog';

afterEach(() => cleanup());

function mount(events: JobStreamEvent[]) {
  const client = new QueryClient();
  const tree = (items: JobStreamEvent[]) => (
    <QueryClientProvider client={client}>
      <JobDetailDialog jobId="test" open events={items} label="Test" status="streaming" onClose={() => {}} />
    </QueryClientProvider>
  );
  const view = render(tree(events));
  return (next: JobStreamEvent[]) => view.rerender(tree(next));
}

const line = (message: string) => ({ type: 'agent:step', data: { message } });

it('追加历史只格式化新记录，保留旧错误和重试，跳过合成终态', () => {
  const message = vi.fn(() => 'Earlier error');
  const earlier = { type: 'job:failed', data: { get message() { return message(); } } };
  const update = mount([earlier]);
  expect(screen.getByText('Earlier error')).toBeTruthy();
  message.mockClear();
  update([earlier, { type: 'job:retrying', data: { message: 'Retry' } }, line('Latest'),
    { type: 'job:completed', data: {}, id: 'final' }]);
  expect(message).not.toHaveBeenCalled();
  expect(screen.getByText('Earlier error')).toBeTruthy();
  expect(screen.getByText('Retry')).toBeTruthy();
  expect(screen.getByText('Latest')).toBeTruthy();
  expect(screen.getByText('Log · 3')).toBeTruthy();
  update([line('Replacement')]);
  expect(screen.queryByText('Earlier error')).toBeNull();
  expect(screen.getByText('Replacement')).toBeTruthy();
});

function scrollingLog() {
  let events = [line('First')];
  const update = mount(events);
  const list = screen.getByText('First').parentElement!.parentElement!;
  let height = 800;
  let viewport = 200;
  let top = 0;
  Object.defineProperties(list, {
    scrollHeight: { get: () => height },
    clientHeight: { get: () => viewport },
    scrollTop: { get: () => top, set: (value: number) => { top = Math.min(height - viewport, value); } },
  });
  const resize = (size: number) => {
    viewport = size;
    top = Math.min(top, height - viewport);
  };
  const append = () => {
    height += 30;
    events = [...events, line(String(height))];
    update(events);
  };
  append();
  expect(top).toBe(630);
  return { list, append, resize };
}

it('暂停后手动回到原底部，在 scroll 通知前追加仍继续跟随', () => {
  const { list, append } = scrollingLog();
  list.scrollTop = 500;
  fireEvent.scroll(list);
  list.scrollTop = 630;
  append();
  expect(list.scrollTop).toBe(660);
  fireEvent.scroll(list);
  append();
  expect(list.scrollTop).toBe(690);
});

it('暂停期间仍更新底部，回到更早的旧底部不恢复跟随', () => {
  const { list, append } = scrollingLog();
  list.scrollTop = 500;
  fireEvent.scroll(list);
  append();
  append();
  list.scrollTop = 630;
  append();
  expect(list.scrollTop).toBe(630);
  list.scrollTop = 720;
  append();
  expect(list.scrollTop).toBe(750);
});

it.each([300, 100])('日志视口从 200 调至 %i 后同帧追加，浏览器限制滚动位置不算手动上翻', size => {
  const { list, append, resize } = scrollingLog();
  resize(size);
  expect(list.scrollTop).toBe(Math.min(630, 830 - size));
  append();
  expect(list.scrollTop).toBe(860 - size);
  fireEvent.scroll(list);
  append();
  expect(list.scrollTop).toBe(890 - size);
});

it('视口变高后继续上翻达到阈值，保持手动位置', () => {
  const { list, append, resize } = scrollingLog();
  resize(300);
  list.scrollTop = 506;
  append();
  expect(list.scrollTop).toBe(506);
});

it('同帧新日志不能覆盖向上翻阅，主动回到底部后继续跟随', () => {
  const { list, append } = scrollingLog();
  list.scrollTop = 50;
  // 浏览器会在下一帧派发 scroll，SSE 在此之前已提交新记录。
  append();
  expect(list.scrollTop).toBe(50);
  fireEvent.scroll(list);
  append();
  expect(list.scrollTop).toBe(50);
  list.scrollTop = list.scrollHeight;
  fireEvent.scroll(list);
  append();
  expect(list.scrollTop).toBe(list.scrollHeight - list.clientHeight);
});

it.each([[600, 600], [606, 606], [607, 660]])(
  '分两次从 630 上翻至 %i，第二次 scroll 前追加时以原底部为准，位置为 %i',
  (top, expected) => {
    const { list, append } = scrollingLog();
    list.scrollTop = 615;
    fireEvent.scroll(list);
    list.scrollTop = top;
    append();
    expect(list.scrollTop).toBe(expected);
    fireEvent.scroll(list);
    append();
    expect(list.scrollTop).toBe(expected === top ? top : 690);
    list.scrollTop = list.scrollHeight;
    fireEvent.scroll(list);
    append();
    expect(list.scrollTop).toBe(720);
  },
);
