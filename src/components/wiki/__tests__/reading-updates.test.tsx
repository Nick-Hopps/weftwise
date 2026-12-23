// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import type { ReadingDetail } from '@/lib/contracts';
import WikiReadingView from '../wiki-reading-view';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
const beacon = vi.hoisted(() => vi.fn());
vi.mock('../use-page-read-beacon', () => ({ usePageReadBeacon: beacon }));
vi.mock('../highlights-layer', () => ({ HighlightsLayer: () => null }));
vi.mock('../explain-cards-layer', () => ({
  ExplainCardsLayer: ({
    onMerge,
    onRemove,
    cards,
  }: {
    onMerge: (id: string) => Promise<void>;
    onRemove: (id: string) => Promise<void>;
    cards: { id: string }[];
  }) =>
    cards?.some((card) => card.id === 'x') ? (
      <>
        <button onClick={() => void onMerge('x')}>Merge current card</button>
        <button onClick={() => void onRemove('x')}>Delete current card</button>
      </>
    ) : null,
}));
vi.mock('../page-renderer', () => ({
  default: ({ headerExtra }: { headerExtra: React.ReactNode }) => (
    <>
      {headerExtra}
      <div className="wiki-prose">Article</div>
    </>
  ),
}));

const version = 'a'.repeat(64);
const reading = { subjectId: 'one', bodyVersion: version, resume: false };
const updated: ReadingDetail = {
  bodyVersion: version,
  record: {
    slug: 'a',
    revision: 'r1',
    locationVersion: 'b'.repeat(64),
    furthest: 100,
    hasUpdate: true,
    updatedAt: '2026-12-16',
    location: { ratio: 1, headingId: null, block: null },
  },
};
const diff = '--- a/a.md\n+++ b/a.md\n@@ -1,2 +1,2 @@\n shared\n-old <b>example</b>\n+new example\n';
const request = vi.fn();
beforeEach(() => {
  refresh.mockReset();
  request.mockReset().mockImplementation(async (url: string, options: RequestInit) => {
    if (options?.method === 'POST')
      return Response.json({ ...updated, record: { ...updated.record, revision: 'r2', hasUpdate: false } });
    if (url.includes('diff=1')) return Response.json({ ...updated, diff });
    return Response.json(updated);
  });
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'ml' });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useUIStore.setState(useUIStore.getInitialState());
});

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['highlights', 'one', 'a'], { highlights: [] });
  client.setQueryData(['explain-cards', 'one', 'a'], { cards: [] });
  client.setQueryData(['mastery', 'one', 'a'], { state: 'unknown', confidence: 'low', evidenceCount: 0, lastEvidenceAt: null, dueAt: null, expiresAt: null, recent: [] });
  render(
    <QueryClientProvider client={client}>
      <main id="main-content">
        <WikiReadingView
          reading={reading}
          sourceVersion={version}
          content="some text"
          slug="a"
          title="Test"
          subjectSlug="ml"
          sourceCount={0}
          tags={[]}
          sources={[]}
          created=""
          updated=""
          titleSlugMap={{}}
          editHref="/wiki/edit/a"
          backlinks={[]}
        />
      </main>
    </QueryClientProvider>,
  );
  return client;
}

it('选区版本和阅读版本相同时，选区工具与阅读反馈不会触发重复 key 报错', async () => {
  const error = vi.spyOn(console, 'error');
  try {
    open();
    await screen.findByRole('button', { name: 'View changes' });
    expect(error).not.toHaveBeenCalled();
  } finally {
    error.mockRestore();
  }
});

it('主动打开才获取真实正文差异，按文本显示，Esc 关闭后回到入口，不自动确认', async () => {
  open();
  const button = await screen.findByRole('button', { name: 'View changes' });
  expect(request).toHaveBeenCalledTimes(1);
  button.focus();
  fireEvent.click(button);
  const dialog = await screen.findByRole('dialog', { name: 'Changes since you last read' });
  await waitFor(() => expect(dialog.textContent).toContain('old <b>example</b>'));
  expect(dialog.textContent).toContain('new example');
  expect(beacon).toHaveBeenLastCalledWith(expect.objectContaining({ covered: true }));
  expect(dialog.textContent).not.toContain('a/a.md');
  expect(dialog.querySelector('b')).toBeNull();
  expect(dialog.textContent).toContain('Removed');
  expect(dialog.textContent).toContain('Added');
  expect(request.mock.calls[1][0]).toBe('/api/reading-progress?slug=a&diff=1&subjectId=one');
  fireEvent.keyDown(window, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(document.activeElement).toBe(button);
  expect(beacon).toHaveBeenLastCalledWith(expect.objectContaining({ covered: false }));
  expect(request).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss for now' }));
  expect(screen.queryByRole('button', { name: 'View changes' })).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
});

it('按当前正文和记录版本主动确认，成功才清除，失败可重试', async () => {
  open();
  const button = await screen.findByRole('button', { name: 'Mark as seen' });
  request.mockResolvedValueOnce(new Response('', { status: 503 }));
  fireEvent.click(button);
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'View changes' })).toBeNull());
  expect(JSON.parse(request.mock.calls[2][1].body)).toEqual({
    subjectId: 'one',
    write: { action: 'acknowledge', revision: 'r1', bodyVersion: version, slug: 'a' },
  });
});

it('文档更新时不自动刷新或允许确认未加载的新版', async () => {
  request.mockResolvedValueOnce(Response.json({ ...updated, bodyVersion: 'c'.repeat(64) }));
  open();
  const reload = await screen.findByRole('button', { name: 'Load latest' });
  expect(refresh).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Mark as seen' })).toBeNull();
  fireEvent.click(reload);
  expect(refresh).toHaveBeenCalledOnce();
});

it('对比请求晚到时不把下一版正文当作当前文章给用户确认', async () => {
  open();
  const button = await screen.findByRole('button', { name: 'View changes' });
  request.mockResolvedValueOnce(Response.json({ ...updated, bodyVersion: 'c'.repeat(64), diff }));
  fireEvent.click(button);
  const dialog = await screen.findByRole('dialog');
  await waitFor(() => expect(dialog.textContent).toContain('A newer version is available'));
  expect(dialog.textContent).not.toContain('new example');
});

it('对比弹层覆盖短文章时不把查看变更的时间当作重新读完', async () => {
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  try {
    open();
    const main = screen.getByRole('main');
    Object.defineProperty(main, 'clientHeight', { value: 720 });
    await advance(500);
    fireEvent.click(screen.getByRole('button', { name: 'View changes' }));
    await advance(200);
    expect(screen.getByRole('dialog')).toBeTruthy();
    await advance(32_000);
    expect(request.mock.calls.filter(([, opts]) => opts?.method === 'POST')).toHaveLength(0);
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await advance(350);
    expect(screen.queryByRole('dialog')).toBeNull();
    await advance(31_000);
    expect(request.mock.calls.filter(([, opts]) => opts?.method === 'POST')).toHaveLength(1);
  } finally {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

it.each(['merge', 'remove'])('正文合入成功而新版卡保留时刷新正文，同卡 %s 后清除提醒', async (action) => {
  const client = open();
  const cards = [{ id: 'x', pageSlug: 'a', subjectId: 'one', status: 'ready', contentMd: '初稿' }];
  await act(async () => {
    client.setQueryData(['explain-cards', 'one', 'a'], { cards });
  });
  const button = await screen.findByText('Merge current card');
  let retained = true;
  request.mockImplementation(async (url: string) => {
    if (url.endsWith('/x/merge')) return Response.json({ merged: true, cardId: 'x', cardRetained: retained });
    if (url.includes('explain-cards')) return Response.json({ cards });
    return Response.json(updated);
  });
  fireEvent.click(button);
  expect((await screen.findByRole('alert')).textContent).toMatch(/merged.*card.*kept/i);
  expect(refresh).toHaveBeenCalledOnce();
  retained = false;
  fireEvent.click(action === 'merge' ? button : screen.getByText('Delete current card'));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(refresh).toHaveBeenCalledTimes(action === 'merge' ? 2 : 1);
  client.clear();
});
