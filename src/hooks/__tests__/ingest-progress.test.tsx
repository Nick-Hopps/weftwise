// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useJobStream } from '../use-job-stream';
import { currentIngestPhase } from '@/lib/ingest-phase';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function observeConnections() {
  const sources: Source[] = [];
  class Source extends EventTarget {
    onerror: (() => void) | null = null;
    onmessage: ((e: MessageEvent) => void) | null = null;
    close = vi.fn();
    constructor(readonly url: string) {
      super();
      const target: EventTarget = this;
      vi.spyOn(target, 'addEventListener');
      vi.spyOn(target, 'removeEventListener');
      sources.push(this);
    }
    expectReleased() {
      const registered = vi.mocked(this.addEventListener).mock.calls;
      expect(registered.length).toBeGreaterThan(0);
      expect(vi.mocked(this.removeEventListener).mock.calls).toEqual(registered);
      expect(this.onmessage).toBeNull();
      expect(this.onerror).toBeNull();
      expect(this.close).toHaveBeenCalledOnce();
    }
  }
  vi.stubGlobal('EventSource', Source);
  return sources;
}

it('只在合成终态关闭并解绑任务流，晚到错误不把完成标记为断线', () => {
  const sources = observeConnections();
  const { result, unmount } = renderHook(() => useJobStream('a', 0, 'full'));
  const source = sources[0];
  const late = source.onerror!;
  act(() => source.dispatchEvent(new MessageEvent('job:failed', { lastEventId: 'prior', data: '{}' })));
  expect(source.close).not.toHaveBeenCalled();
  act(() => source.dispatchEvent(new MessageEvent('job:completed', { lastEventId: 'final', data: '{}' })));
  act(late);
  expect(result.current.disconnected).toBe(false);
  expect(result.current.status).toBe('completed');
  source.expectReleased();
  unmount();
  source.expectReleased();
});

it('重连后旧连接不能追加消息或关闭新连接，切换和卸载都释放当前订阅', () => {
  vi.useFakeTimers();
  const sources = observeConnections();
  const { result, rerender, unmount } = renderHook((id) => useJobStream(id), { initialProps: 'a' });
  const old = sources[0];
  const staleError = old.onerror!;
  const staleMessage = old.onmessage!;
  act(() => {
    staleMessage(new MessageEvent('message', { lastEventId: 'live', data: '{"message":"live"}' }));
    staleError();
    vi.advanceTimersByTime(2001);
  });
  expect(sources[1].url).toContain('lastEventId=live');
  act(() => {
    staleMessage(new MessageEvent('message', { lastEventId: 'stale', data: '{"message":"stale"}' }));
    staleError();
    vi.advanceTimersByTime(2001);
  });
  expect(result.current.latestMessage).toBe('live');
  expect(sources).toHaveLength(2);
  expect(sources[1].close).not.toHaveBeenCalled();
  old.expectReleased();
  rerender('b');
  sources[1].expectReleased();
  unmount();
  sources[2].expectReleased();
});

it('SSE 收到核查事件时能更新阶段', () => {
  const sources: EventTarget[] = [];
  vi.stubGlobal(
    'EventSource',
    class extends EventTarget {
      constructor() {
        super();
        sources.push(this);
      }
      close() {}
    },
  );
  const { result, unmount } = renderHook(() => useJobStream('one'));
  act(() => {
    sources[0].dispatchEvent(new MessageEvent('ingest:verify', { data: '{"message":"reviewed"}' }));
  });
  expect(currentIngestPhase(result.current.events)).toBe(4);
  unmount();
});

it('同一任务重连保留游标，换任务清空上一任务的阶段、消息和游标', () => {
  const sources: EventTarget[] = [];
  const urls: string[] = [];
  vi.stubGlobal(
    'EventSource',
    class extends EventTarget {
      constructor(url: string) {
        super();
        sources.push(this);
        urls.push(url);
      }
      close() {}
    },
  );
  const { result, rerender, unmount } = renderHook(({ id, attempt }) => useJobStream(id, attempt), {
    initialProps: { id: 'one', attempt: 0 },
  });
  const notice = () => new MessageEvent('ingest:planning', { data: '{"message":"one"}', lastEventId: '99' });
  act(() => {
    sources[0].dispatchEvent(notice());
  });
  rerender({ id: 'one', attempt: 1 });
  expect(urls[1]).toContain('lastEventId=99');
  rerender({ id: 'two', attempt: 2 });
  expect(urls[2]).not.toContain('lastEventId');
  act(() => {
    sources[0].dispatchEvent(notice());
  });
  expect(result.current.events).toEqual([]);
  expect(result.current.latestMessage).toBe('');
  unmount();
});

it('选中任务保留 1200 条之前的日志，重连延续真实事件 ID，切走后丢弃旧连接的批次', () => {
  const urls: string[] = [];
  const sources: EventTarget[] = [];
  vi.stubGlobal(
    'EventSource',
    class extends EventTarget {
      constructor(url: string) {
        super();
        urls.push(url);
        sources.push(this);
      }
      close() {}
    },
  );
  const { result, rerender, unmount } = renderHook(({ id, attempt }) => useJobStream(id, attempt, 'full'), {
    initialProps: { id: 'a', attempt: 0 },
  });
  const batch = (n: number) => {
    const events = Array.from({ length: 100 }, (_, i) => ({
      id: 'e' + (n * 100 + i),
      type: 'ingest:section',
      data: { message: 'Page ' + i },
    }));
    return new MessageEvent('job:history', {
      lastEventId: events.at(-1)!.id,
      data: JSON.stringify({ events }),
    });
  };
  act(() => {
    for (let i = 0; i < 13; i++) sources[0].dispatchEvent(batch(i));
  });
  expect(result.current.events).toHaveLength(1300);
  expect(result.current.events[0].id).toBe('e0');
  expect(currentIngestPhase(result.current.events)).toBe(2);
  expect(urls[0]).toContain('format=history');
  rerender({ id: 'a', attempt: 1 });
  expect(urls[1]).toContain('lastEventId=e1299');
  act(() => {
    sources[1].dispatchEvent(new MessageEvent('job:completed', { lastEventId: 'final', data: '{}' }));
  });
  expect(result.current.events).toHaveLength(1301);
  rerender({ id: 'b', attempt: 1 });
  act(() => {
    sources[1].dispatchEvent(batch(13));
  });
  expect(result.current.events).toEqual([]);
  expect(urls[2]).not.toContain('lastEventId');
  unmount();
});

it('旧版逐条传输也能显示取文事件，详情保留第一条错误，普通进度条保持有界', () => {
  const streams: EventTarget[] = [];
  vi.stubGlobal(
    'EventSource',
    class extends EventTarget {
      constructor() {
        super();
        streams.push(this);
      }
      close() {}
    },
  );
  const full = renderHook(() => useJobStream('one', 0, 'full'));
  const recent = renderHook(() => useJobStream('two'));
  act(() => {
    for (const source of streams) {
      source.dispatchEvent(
        new MessageEvent('job:failed', { lastEventId: 'old-error', data: '{"message":"First"}' }),
      );
      for (let i = 0; i < 1210; i++)
        source.dispatchEvent(new MessageEvent('agent:step', { lastEventId: 'step-' + i, data: '{}' }));
      source.dispatchEvent(
        new MessageEvent('research-import:fetching', {
          lastEventId: 'fetched',
          data: '{"message":"Reading…"}',
        }),
      );
    }
  });
  expect(full.result.current.events[0].id).toBe('old-error');
  expect(full.result.current.events.at(-1)?.id).toBe('fetched');
  expect(recent.result.current.events).toHaveLength(1200);
  full.unmount();
  recent.unmount();
});

it('长任务的有界事件尾部保留本轮增强声明，不跨重试继承', () => {
  const sources: EventTarget[] = [];
  vi.stubGlobal(
    'EventSource',
    class extends EventTarget {
      constructor() {
        super();
        sources.push(this);
      }
      close() {}
    },
  );
  const { result, unmount } = renderHook(() => useJobStream('long'));
  const [stream] = sources;
  act(() => {
    stream.dispatchEvent(
      new MessageEvent('ingest:planning', { data: '{"data":{"augment":false}}', lastEventId: 'p' }),
    );
    for (let i = 0; i < 1220; i++)
      stream.dispatchEvent(new MessageEvent('agent:step', { data: '{}', lastEventId: String(i) }));
  });
  expect(result.current.events.length).toBeLessThanOrEqual(1200);
  expect(result.current.events.some((e) => e.type === 'ingest:planning')).toBe(true);
  act(() => stream.dispatchEvent(new MessageEvent('job:retrying', { data: '{}', lastEventId: 'again' })));
  expect(result.current.events[0]?.type).not.toBe('ingest:planning');
  unmount();
});
