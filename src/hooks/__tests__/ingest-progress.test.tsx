// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useJobStream } from '../use-job-stream';
import { currentIngestPhase } from '@/lib/ingest-phase';

afterEach(() => { vi.unstubAllGlobals(); });

it('SSE 收到核查事件时能更新阶段', () => {
  const sources: EventTarget[] = [];
  vi.stubGlobal('EventSource', class extends EventTarget {
    constructor() { super(); sources.push(this); }
    close() {}
  });
  const { result, unmount } = renderHook(() => useJobStream('one'));
  act(() => { sources[0].dispatchEvent(new MessageEvent('ingest:verify', { data: '{"message":"reviewed"}' })); });
  expect(currentIngestPhase(result.current.events)).toBe(4);
  unmount();
});

it('同一任务重连保留游标，换任务清空上一任务的阶段、消息和游标', () => {
  const sources: EventTarget[] = [];
  const urls: string[] = [];
  vi.stubGlobal('EventSource', class extends EventTarget {
    constructor(url: string) { super(); sources.push(this); urls.push(url); }
    close() {}
  });
  const { result, rerender, unmount } = renderHook(({ id, attempt }) => useJobStream(id, attempt),
    { initialProps: { id: 'one', attempt: 0 } });
  const notice = () => new MessageEvent('ingest:planning', { data: '{"message":"one"}', lastEventId: '99' });
  act(() => { sources[0].dispatchEvent(notice()); });
  rerender({ id: 'one', attempt: 1 });
  expect(urls[1]).toContain('lastEventId=99');
  rerender({ id: 'two', attempt: 2 });
  expect(urls[2]).not.toContain('lastEventId');
  act(() => { sources[0].dispatchEvent(notice()); });
  expect(result.current.events).toEqual([]);
  expect(result.current.latestMessage).toBe('');
  unmount();
});
