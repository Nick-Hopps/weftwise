// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, it, expect, vi } from 'vitest';
import type { JobStreamEvent } from '@/lib/contracts';
import { useIngestPreview } from '../use-ingest-preview';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(events: JobStreamEvent[]) {
  const client = new QueryClient();
  return renderHook((items: JobStreamEvent[]) => useIngestPreview('job', 'sid', 'streaming', items, false, 0), {
    initialProps: events,
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}
const event = (id: string, type: string) => ({ id, type, data: {} });
const snapshot = (body: string) => Response.json({ status: 'running', pages: [], body });
it('首个预览请求尚未完成时，新保存的小节不会被旧请求吞掉', async () => {
  let finish!: (value: Response) => void;
  const fetch = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    )
    .mockImplementation(async () => snapshot('new'));
  vi.stubGlobal('fetch', fetch);
  const initial = [event('1', 'ingest:planned')];
  const { result, rerender } = setup(initial);
  rerender([...initial, event('2', 'ingest:section')]);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 240));
    finish(snapshot('old'));
  });
  await waitFor(() => expect(result.current.preview?.body).toBe('new'));
});
it('重新抓取 URL 清空旧稿，摘要阶段不沿用上次规划和来源状态', async () => {
  const initial = [event('1', 'ingest:planned')];
  const fetch = vi
    .fn()
    .mockImplementationOnce(async () => snapshot('previous'))
    .mockImplementation(() => new Promise(() => {}));
  vi.stubGlobal('fetch', fetch);
  const { result, rerender } = setup(initial);
  await waitFor(() => expect(result.current.preview?.body).toBe('previous'));
  rerender([
    ...initial,
    event('2', 'job:retrying'),
    event('3', 'ingest:start'),
    event('4', 'ingest:url-refreshed'),
    event('5', 'ingest:chunking'),
  ]);
  expect(result.current.preview).toBeUndefined();
  await waitFor(() => expect(fetch.mock.calls.at(-1)?.[0]).toContain('sources=1'));
});

it('成稿切换选篇只保留原来的推荐目录，不把第一篇正文交给第二篇', async () => {
  const client = new QueryClient();
  const first = {
    pages: [{ slug: 'b' }, { slug: 'a' }],
    selected: 'b',
    headings: ['first'],
    body: 'private1',
    status: 'completed',
    sources: [{ name: 'private' }],
  };
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockImplementationOnce(async () => Response.json(first))
      .mockImplementation(() => new Promise(() => {})),
  );
  const { result } = renderHook(() => useIngestPreview('job', 'sid', 'completed', [], false, 0), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await waitFor(() => expect(result.current.preview?.body).toBe('private1'));
  act(() => result.current.onSelect('a'));
  expect(result.current.preview).toMatchObject({
    pages: first.pages,
    body: '',
    selected: null,
    sources: [],
    headings: [],
  });
});
