// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReadingDockProvider } from '@/components/layout/reading-dock';
import { useUIStore } from '@/stores/ui-store';
import WikiReadingView from '../wiki-reading-view';

vi.mock('next/navigation', () => ({ useRouter: () => ({}), usePathname: () => '/wiki/target' }));
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('../use-page-read-beacon', () => ({ usePageReadBeacon: () => {} }));
vi.mock('../highlights-layer', () => ({ HighlightsLayer: () => null }));
vi.mock('../explain-cards-layer', () => ({ ExplainCardsLayer: () => null }));
import { renderMarkdown } from '@/lib/markdown-client';
import { usePageMastery } from '@/hooks/use-page-mastery';

vi.mock('@/lib/markdown-client', async (original) => {
  const mod = await original<typeof import('@/lib/markdown-client')>();
  return { ...mod, renderMarkdown: vi.fn(mod.renderMarkdown) };
});
vi.mock('../mermaid-diagram', () => ({ default: () => <div data-diagram /> }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.removeItem('wiki:split');
  useUIStore.setState(useUIStore.getInitialState());
});

it('按需拉取单页掌握度并以共享缓存键回显历史自评，保存后失效掌握度与复习缓存', async () => {
  useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'ml' });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(['subjects'], [{ id: 'one', name: 'Machine learning', slug: 'ml' }]);
  client.setQueryData(['mastery-due', 'one'], { entries: [], total: 0, limit: 20 });
  const reading = { subjectId: 'one', bodyVersion: 'a'.repeat(64), resume: false };
  const request = vi.fn(async (url: string) => {
    if (url.startsWith('/api/mastery?')) {
      return Response.json({
        mastery: {
          state: 'exposed', confidence: 'low', evidenceCount: 2, lastEvidenceAt: '2026-12-21T10:00:00.000Z',
          dueAt: null, expiresAt: null,
          recent: [
            { kind: 'quiz-correct', polarity: 'positive', strength: 'strong', anchor: document.querySelector('[data-quiz-id]')!.getAttribute('data-quiz-id'), createdAt: '2026-12-21T10:00:00.000Z' },
            { kind: 'page-read', polarity: 'positive', strength: 'weak', anchor: null, createdAt: '2026-12-20T10:00:00.000Z' },
          ],
        },
      });
    }
    if (url.startsWith('/api/reading-progress')) {
      return Response.json({ bodyVersion: reading.bodyVersion, record: { furthest: 10, hasUpdate: false } });
    }
    return Response.json({ highlights: [], cards: [] });
  });
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  const storageRead = vi.spyOn(localStorage, 'getItem');
  vi.mocked(renderMarkdown).mockClear();
  render(
    <QueryClientProvider client={client}>
      <ReadingDockProvider>
        <WikiReadingView
          reading={reading}
          title="Target"
          slug="target"
          subjectSlug="ml"
          content={'```mermaid\ngraph TD\n```\n\n> [!quiz] Q'}
          tags={[]}
          sourceCount={0}
          sources={[]}
          created=""
          updated=""
          titleSlugMap={{}}
          editHref="/wiki/edit/target"
          backlinks={[]}
        />
      </ReadingDockProvider>
    </QueryClientProvider>,
  );
  const diagram = document.querySelector('[data-diagram]');
  expect(storageRead).not.toHaveBeenCalledWith('wiki:split');
  expect(diagram).toBeTruthy();
  await waitFor(() => expect(document.querySelector('[data-quiz-history]')?.getAttribute('data-quiz-history')).toBe('correct'));
  expect(renderMarkdown).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[data-diagram]')).toBe(diagram);
  const masteryCalls = request.mock.calls.filter(([url]) => url.startsWith('/api/mastery?'));
  expect(masteryCalls).toEqual([['/api/mastery?slug=target&subjectId=one', expect.anything()]]);
  expect(client.getQueryCache().find({ queryKey: ['mastery', 'one', 'target'] })).toBeTruthy();

  // 路由尚未替换时 store 可能先行切换。禁用的查询仍可命中另一主题的缓存。
  client.setQueryData(['mastery', 'two', 'target'], {
    recent: [{ kind: 'quiz-wrong', anchor: document.querySelector('[data-quiz-id]')!.getAttribute('data-quiz-id'),
      createdAt: '2026-12-22T10:00:00.000Z' }],
  });
  act(() => useUIStore.setState({ currentSubjectId: 'two', currentSubjectSlug: 'books' }));
  expect(document.querySelector('[data-quiz-history="wrong"]')).toBeNull();
  act(() => useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'ml' }));
  expect(renderMarkdown).toHaveBeenCalledTimes(1);

  const invalidate = vi.spyOn(client, 'invalidateQueries');
  fireEvent.click(document.querySelector('[data-quiz-grade="correct"]')!);
  await waitFor(() => expect(invalidate).toHaveBeenCalled());
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['mastery', 'one', 'target'] });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['mastery-due', 'one'] });
});

it('正文刷新保留同一位置的图表节点', () => {
  const md = '```mermaid\ngraph TD\n```';
  const view = render(renderMarkdown(md));
  const diagram = view.container.querySelector('[data-diagram]');
  expect(diagram).toBeTruthy();
  view.rerender(renderMarkdown(md + '\n\n新段'));
  expect(view.container.querySelector('[data-diagram]')).toBe(diagram);
});

it('非测验记录到达后复用空历史引用', async () => {
  const client = new QueryClient();
  vi.stubGlobal('fetch', async () => Response.json({ mastery: { recent: [{ kind: 'page-read' }] } }));
  const { result } = renderHook(() => usePageMastery('one', 'target', true), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  const initial = result.current.previousGrades;
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.previousGrades).toBe(initial);
});

it('首次加载失败后切换主题，重试请求与缓存仍绑定原阅读主题', async () => {
  useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'ml' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: 1, retryDelay: 0 } } });
  const key = ['mastery', 'one', 'target'];
  let fail!: (value: Response) => void;
  const first = new Promise<Response>((resolve) => { fail = resolve; });
  const request = vi.fn(async (url: string) => Response.json({
    mastery: { recent: [], from: new URL(url, location.origin).searchParams.get('subjectId') },
  })).mockReturnValueOnce(first);
  vi.stubGlobal('fetch', request);
  const { result } = renderHook(() => {
    const current = useUIStore((s) => s.currentSubjectId);
    return usePageMastery('one', 'target', current === 'one');
  }, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  expect(request).toHaveBeenCalledOnce();
  act(() => useUIStore.setState({ currentSubjectId: 'two', currentSubjectSlug: 'books' }));
  fail(new Response('', { status: 503 }));
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(request.mock.calls.map(([url]) => url)).toEqual(Array(2).fill('/api/mastery?slug=target&subjectId=one'));
  expect(client.getQueryData(key)).toMatchObject({ from: 'one' });
});
