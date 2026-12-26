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

it('同帧新日志不能覆盖向上翻阅，主动回到底部后继续跟随', () => {
  let events = [line('First')];
  const update = mount(events);
  const list = screen.getByText('First').parentElement!.parentElement!;
  let height = 800;
  let top = 0;
  Object.defineProperties(list, {
    scrollHeight: { get: () => height },
    clientHeight: { value: 200 },
    scrollTop: { get: () => top, set: (value: number) => { top = Math.min(height - 200, value); } },
  });
  const append = () => {
    height += 30;
    events = [...events, line(String(height))];
    update(events);
  };
  append();
  expect(top).toBe(630);
  list.scrollTop = 50;
  // 浏览器会在下一帧派发 scroll，SSE 在此之前已提交新记录。
  append();
  expect(top).toBe(50);
  fireEvent.scroll(list);
  append();
  expect(top).toBe(50);
  list.scrollTop = height;
  fireEvent.scroll(list);
  append();
  expect(top).toBe(height - 200);
});
