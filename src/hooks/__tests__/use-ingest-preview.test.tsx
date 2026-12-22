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

function setup(events: JobStreamEvent[], status: 'streaming' | 'completed' = 'streaming') {
  const client = new QueryClient();
  return renderHook(
    ({ items, phase }: { items: JobStreamEvent[]; phase: 'streaming' | 'completed' }) =>
      useIngestPreview('job', 'sid', phase, items, false, 0),
    {
      initialProps: { items: events, phase: status },
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    },
  );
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
  rerender({ items: [...initial, event('2', 'ingest:section')], phase: 'streaming' });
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
  rerender({
    items: [
      ...initial,
      event('2', 'job:retrying'),
      event('3', 'ingest:start'),
      event('4', 'ingest:url-refreshed'),
      event('5', 'ingest:chunking'),
    ],
    phase: 'streaming',
  });
  expect(result.current.preview).toBeUndefined();
  await waitFor(() => expect(fetch.mock.calls.at(-1)?.[0]).toContain('sources=1'));
});

it('切换选篇保留目标标题和目录，清空旧篇内容并暴露分篇加载态', async () => {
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
    selected: 'a',
    sources: [],
    headings: [],
    images: [],
    links: [],
  });
  expect(result.current.loadingPage).toBe(true);
  expect(result.current.loadingCompleted).toBe(false);
});

it('切换到目录中不存在的篇目时保持空选中，不虚构标题', async () => {
  const client = new QueryClient();
  const first = {
    pages: [{ slug: 'b' }],
    selected: 'b',
    headings: ['first'],
    body: 'private1',
    images: ['/api/assets/ml/a.webp'],
    links: [{ slug: 'x', title: 'X', subjectSlug: 'ml' }],
    status: 'running',
    sources: [{ name: 'private' }],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementationOnce(async () => Response.json(first)).mockImplementation(() => new Promise(() => {})),
  );
  const { result } = renderHook(() => useIngestPreview('job', 'sid', 'streaming', [], false, 0), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await waitFor(() => expect(result.current.preview?.body).toBe('private1'));
  act(() => result.current.onSelect('gone'));
  expect(result.current.preview).toMatchObject({
    pages: first.pages,
    body: '',
    selected: null,
    sources: [],
    headings: [],
    images: [],
    links: [],
  });
  expect(result.current.loadingPage).toBe(false);
});

it('转完成态时保留外壳与目标篇目，清空旧稿并暴露完成态加载标志', async () => {
  const client = new QueryClient();
  const running = {
    pages: [
      { slug: 'b', title: 'B', summary: '', update: false, stage: 'draft', saved: 1, total: 1 },
      { slug: 'a', title: 'A', summary: '', update: false, stage: 'draft', saved: 1, total: 1 },
    ],
    selected: 'b',
    attempt: 1,
    headings: ['Draft'],
    images: ['/api/assets/ml/draft.webp'],
    body: 'old draft',
    status: 'running',
    sources: [{ name: 'old', text: 'old source', matched: true }],
    links: [{ slug: 'x', title: 'X', subjectSlug: 'ml' }],
  };
  const completed = {
    ...running,
    status: 'completed',
    body: '## Final\npublished',
    headings: ['Final'],
    images: [],
    sources: [],
    links: [],
    pages: running.pages.map((p) => ({ ...p, stage: 'published' })),
  };
  let finish!: (value: Response) => void;
  const fetch = vi
    .fn()
    .mockImplementationOnce(async () => Response.json(running))
    .mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
  vi.stubGlobal('fetch', fetch);
  const { result, rerender } = setup([], 'streaming');
  await waitFor(() => expect(result.current.preview?.body).toBe('old draft'));
  rerender({ items: [], phase: 'completed' });
  expect(result.current.preview).toMatchObject({
    pages: running.pages,
    selected: 'b',
    body: '',
    headings: [],
    images: [],
    sources: [],
    links: [],
  });
  expect(result.current.loadingCompleted).toBe(true);
  expect(result.current.loadingPage).toBe(false);
  expect(result.current.previewError).toBe(false);
  finish(Response.json(completed));
  await waitFor(() => expect(result.current.preview?.body).toBe('## Final\npublished'));
  expect(result.current.preview?.status).toBe('completed');
  expect(result.current.loadingCompleted).toBe(false);
});

it('完成态预览真正失败后不再保留加载占位', async () => {
  const client = new QueryClient();
  const running = {
    pages: [{ slug: 'b', title: 'B', summary: '', update: false, stage: 'draft', saved: 1, total: 1 }],
    selected: 'b',
    attempt: 1,
    headings: [],
    images: [],
    body: 'old draft',
    status: 'running',
    sources: [],
    links: [],
  };
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockImplementationOnce(async () => Response.json(running))
      .mockImplementationOnce(async () => new Response(null, { status: 503 })),
  );
  const { result, rerender } = setup([], 'streaming');
  await waitFor(() => expect(result.current.preview?.body).toBe('old draft'));
  rerender({ items: [], phase: 'completed' });
  await waitFor(() => expect(result.current.previewError).toBe(true));
  expect(result.current.preview).toBeUndefined();
  expect(result.current.loadingCompleted).toBe(false);
});

it('重连代次变化后完成态不复用旧连接的外壳', async () => {
  const client = new QueryClient();
  const running = {
    pages: [{ slug: 'b', title: 'B', summary: '', update: false, stage: 'draft', saved: 1, total: 1 }],
    selected: 'b',
    attempt: 1,
    headings: [],
    images: [],
    body: 'old draft',
    status: 'running',
    sources: [],
    links: [],
  };
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockImplementationOnce(async () => Response.json(running))
      .mockImplementation(() => new Promise(() => {})),
  );
  const initialProps: { phase: 'streaming' | 'completed'; reconnect: number } = { phase: 'streaming', reconnect: 0 };
  const { result, rerender } = renderHook(
    ({ phase, reconnect }: { phase: 'streaming' | 'completed'; reconnect: number }) =>
      useIngestPreview('job', 'sid', phase, [], false, reconnect),
    {
      initialProps,
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    },
  );
  await waitFor(() => expect(result.current.preview?.body).toBe('old draft'));
  rerender({ phase: 'completed', reconnect: 1 });
  expect(result.current.preview).toBeUndefined();
  expect(result.current.loadingCompleted).toBe(false);
});
