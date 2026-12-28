// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ContextPanel } from '@/components/layout/context-panel';
import { ReadingDockProvider } from '@/components/layout/reading-dock';
import { useUIStore } from '@/stores/ui-store';
import WikiReadingView from '../wiki-reading-view';

vi.mock('next/navigation', () => ({ useRouter: () => ({}), usePathname: () => '/wiki/target' }));
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('../use-page-read-beacon', () => ({ usePageReadBeacon: () => {} }));
vi.mock('../highlights-layer', () => ({ HighlightsLayer: () => null }));
vi.mock('../explain-cards-layer', () => ({ ExplainCardsLayer: () => null }));
vi.mock('../page-renderer', () => ({ default: () => null }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.removeItem('wiki:split');
  useUIStore.setState(useUIStore.getInitialState());
});

it('信息随当前页面的高亮和解释更新，不重复请求。对照入口复用正文的真实来源', async () => {
  useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'ml' });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(['subjects'], [{ id: 'one', name: 'Machine learning', slug: 'ml' }]);
  client.setQueryData(['page-detail', 'one', 'target'], {
    subjectId: 'one',
    slug: 'target',
    content: 'text',
    frontmatter: { tags: [], sources: ['lesson.md'] },
    backlinks: [],
  });
  const anchor = {
    start: 0, end: 4, markdown: 'text', prefix: '', suffix: '', quote: 'text', section: null,
  };
  const highlight = (id: string) => ({
    id, subjectId: 'one', pageSlug: 'target', color: 'yellow',
    anchor: { ...anchor, occurrence: 0 },
    createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z',
  });
  client.setQueryData(['highlights', 'one', 'target'], { highlights: [highlight('1'), highlight('2')] });
  client.setQueryData(['explain-cards', 'one', 'target'], {
    cards: [{
      id: 'c', subjectId: 'one', pageSlug: 'target', anchor, quote: 'text', section: null,
      contentMd: '解释', status: 'ready', collapsed: false,
      createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z',
    }],
  });
  const reading = { subjectId: 'one', bodyVersion: 'a'.repeat(64), resume: false };
  const request = vi.fn(async (url: string) => url.startsWith('/api/reading-progress')
    ? Response.json({bodyVersion: reading.bodyVersion, record: {furthest: 72, hasUpdate: false}})
    : Response.json({ sources: [{ id: '1', name: 'lesson.md', format: 'text', text: 'Source body' }] }),
  );
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  render(
    <QueryClientProvider client={client}>
      <ReadingDockProvider>
        <WikiReadingView
          reading={reading}
          title="Target"
          slug="target"
          subjectSlug="ml"
          content="text"
          tags={[]}
          sourceCount={1}
          sources={['lesson.md']}
          created=""
          updated=""
          titleSlugMap={{}}
          editHref="/wiki/edit/target"
          backlinks={[]}
        />
        <ContextPanel />
      </ReadingDockProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('tab', { name: 'Info' }));
  expect(screen.getByText('Highlights').nextElementSibling?.textContent).toBe('2');
  expect(screen.getByText('Deep explanations').nextElementSibling?.textContent).toBe('1');
  expect(screen.getByRole('link', { name: 'Subject history' }).getAttribute('href')).toBe('/history?s=ml');
  expect(await screen.findByText('Reading · 72%')).toBeTruthy();
  const calls = (prefix: string) => request.mock.calls.filter(([url]) => url.startsWith(prefix)).map(([url]) => url);
  expect(calls('/api/reading-progress')).toHaveLength(1);
  expect(calls('/api/mastery?')).toHaveLength(1);
  expect(calls('/api/sources?')).toEqual(['/api/sources?slug=target&subjectId=one']);
  client.setQueryData(['highlights', 'one', 'target'], { highlights: [highlight('1')] });
  await waitFor(() => expect(screen.getByText('Highlights').nextElementSibling?.textContent).toBe('1'));
  expect(calls('/api/reading-progress')).toHaveLength(1);
  expect(calls('/api/mastery?')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Compare with sources' }));
  await screen.findByRole('combobox');
  expect(calls('/api/sources?')).toEqual([
    '/api/sources?slug=target&subjectId=one',
    '/api/sources?slug=target&subjectId=one',
  ]);
  expect(request).toHaveBeenCalledWith('/api/sources?slug=target&subjectId=one', expect.anything());
});

it('信息页点击真实来源直接打开对照并选中该文档', async () => {
  useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'ml' });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(['subjects'], [{ id: 'one', name: 'Machine learning', slug: 'ml' }]);
  client.setQueryData(['page-detail', 'one', 'target'], {
    subjectId: 'one',
    slug: 'target',
    content: 'text',
    frontmatter: { tags: [], sources: ['lesson.md', 'other.md'] },
    backlinks: [],
  });
  client.setQueryData(['mastery', 'one', 'target'], {
    state: 'unknown',
    confidence: 'none',
    evidenceCount: 0,
    lastEvidenceAt: null,
    dueAt: null,
    expiresAt: null,
    recent: [],
  });
  const request = vi.fn(async (url: string) => {
    if (url.startsWith('/api/reading-progress')) {
      return Response.json({ bodyVersion: 'a'.repeat(64), record: null });
    }
    if (url.startsWith('/api/sources?')) {
      return Response.json({
        sources: [
          { id: 'src-lesson', name: 'lesson.md', format: 'text', added: '2026-12-01', text: 'Lesson body' },
          { id: 'src-other', name: 'other.md', format: 'text', added: '2026-12-02', text: 'Other body' },
        ],
      });
    }
    return Response.json({ highlights: [], cards: [] });
  });
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  render(
    <QueryClientProvider client={client}>
      <ReadingDockProvider>
        <WikiReadingView
          reading={{ subjectId: 'one', bodyVersion: 'a'.repeat(64), resume: false }}
          title="Target"
          slug="target"
          subjectSlug="ml"
          content="text"
          tags={[]}
          sourceCount={2}
          sources={['lesson.md', 'other.md']}
          created=""
          updated=""
          titleSlugMap={{}}
          editHref="/wiki/edit/target"
          backlinks={[]}
        />
        <ContextPanel />
      </ReadingDockProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('tab', { name: 'Info' }));
  const rows = await screen.findAllByRole('button', { name: /\.md/ });
  expect(rows).toHaveLength(2);
  fireEvent.click(rows[1]);
  const select = (await screen.findByRole('combobox', { name: 'Switch source' })) as HTMLSelectElement;
  expect(select.value).toBe('src-other');
});

it('阅读主题恢复前不取错来源，切换主题立即中断旧请求，重试只请求当前文章', async () => {
  localStorage.setItem('wiki:split', '1');
  useUIStore.setState({ currentSubjectId: 'two', currentSubjectSlug: 'art' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  let first: AbortSignal | undefined;
  let resolveOld!: (response: Response) => void;
  const request = vi.fn((url: string, init: RequestInit) => {
    if (!url.startsWith('/api/sources?')) return Promise.resolve(Response.json({ highlights: [], cards: [] }));
    if (url.endsWith('subjectId=one')) {
      first = init.signal!;
      return new Promise<Response>((resolve) => {
        resolveOld = resolve;
      });
    }
    return Promise.resolve(
      Response.json({ sources: [{ id: 'other', name: 'two', format: 'text', text: 'Fresh' }] }),
    );
  });
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  const ui = (id: string, subjectSlug: string) => (
    <QueryClientProvider client={client}>
      <WikiReadingView
        reading={{ subjectId: id, bodyVersion: 'v', resume: false }}
        title="Target"
        slug="target"
        subjectSlug={subjectSlug}
        content="text"
        tags={[]}
        sourceCount={1}
        sources={['lesson.md']}
        created=""
        updated=""
        titleSlugMap={{}}
        editHref="/wiki/edit/target"
        backlinks={[]}
      />
    </QueryClientProvider>
  );
  const view = render(ui('one', 'ml'));
  const calls = () => request.mock.calls.filter(([url]) => url.startsWith('/api/sources?')).map(([url]) => url);
  expect(calls()).toEqual([]);
  act(() => useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'ml' }));
  await waitFor(() => expect(first?.aborted).toBe(false));
  act(() => useUIStore.setState({ currentSubjectId: 'two', currentSubjectSlug: 'art' }));
  view.rerender(ui('two', 'art'));
  expect(first?.aborted).toBe(true);
  expect(await screen.findByText('Fresh')).toBeTruthy();
  await act(async () =>
    resolveOld(Response.json({ sources: [{ id: 'old', name: 'one', format: 'text', text: 'Old' }] })),
  );
  expect(screen.queryByText('Old')).toBeNull();
  expect(calls()).toEqual(['/api/sources?slug=target&subjectId=one', '/api/sources?slug=target&subjectId=two']);
});

it.each([{ manual: [] as string[] }, { manual: ['附录说明'] }])('信息栏可直接打开索引来源，查看前不读正文，识别研究简报 %j', async ({ manual }) => {
  useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'ml' });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(['subjects'], [{ id: 'one', name: 'Machine learning', slug: 'ml' }]);
  const data = {
    subjectId: 'one', slug: 'target', title: 'Target', backlinks: [],
    frontmatter: { tags: [], sources: manual },
    sourceInfo: [
      { id: 'p', name: 'prompt.md', title: 'Research goals', kind: 'prompt' },
      { id: 's', name: 'report.md', title: 'Evidence', kind: 'snapshot', urlLabel: 'https://example.org/main' },
      ...manual.map(name => ({ kind: 'manual', name })),
    ],
  };
  const request = vi.fn(async (url: string) => {
    if (url.startsWith('/api/pages/')) return Response.json(data);
    if (url.startsWith('/api/sources?')) return Response.json({ sources: [
      { id: 'p', name: 'prompt.md', format: 'text', added: '2026-12-01', text: 'Prompt body' },
      { id: 's', name: 'report.md', format: 'text', added: '2026-12-02', text: 'Evidence body' },
    ] });
    if (url.startsWith('/api/reading-progress')) return Response.json({ bodyVersion: 'a'.repeat(64), record: null });
    return Response.json({ highlights: [], cards: [] });
  });
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  render(
    <QueryClientProvider client={client}>
      <ReadingDockProvider>
        <WikiReadingView
          reading={{ subjectId: 'one', bodyVersion: 'a'.repeat(64), resume: false }}
          title="Target" slug="target" subjectSlug="ml" content="text" tags={[]} sourceCount={2}
          sources={manual} created="" updated="" titleSlugMap={{}} editHref="/wiki/edit/target" backlinks={[]}
        />
        <ContextPanel />
      </ReadingDockProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('tab', { name: 'Info' }));
  const action = await screen.findByRole('button', { name: /Evidence/ });
  expect(screen.getByText('https://example.org/main')).toBeTruthy();
  expect(screen.getByText(/Research brief/)).toBeTruthy();
  expect(screen.getByText('Research goals')).toBeTruthy();
  expect(screen.queryByText('No sources listed.')).toBeNull();
  if (manual.length) expect(screen.getByText(manual[0])).toBeTruthy();
  const previews = () => request.mock.calls.filter(([url]) => url.startsWith('/api/sources?'));
  expect(previews()).toHaveLength(0);
  fireEvent.click(action);
  const select = (await screen.findByRole('combobox', { name: 'Switch source' })) as HTMLSelectElement;
  expect(select.value).toBe('s');
  expect(previews()).toHaveLength(1);
});

it('旧详情缓存中网络路径脱敏，其他主题路径与本地标题同名时仍为手写出处', async () => {
  useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'ml' });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(['subjects'], [{ id: 'one', name: 'Machine learning', slug: 'ml' }]);
  const clipped = '中'.repeat(278) + ' https://alice:private';
  const sources = ['raw/other/a.pdf', '//bob:private@example.org/a?token=secret', 'raw/ml/local.pdf', clipped];
  client.setQueryData(['page-detail', 'one', 'target'], {
    subjectId: 'one', slug: 'target', content: 'text', frontmatter: { tags: [], sources }, backlinks: [],
  });
  client.setQueryData(['page-sources', 'one', 'target'], [
    { id: 'src', name: 'local.pdf', title: sources[0], format: 'pdf' },
  ]);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ state: 'unknown', recent: [] })));
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  render(
    <QueryClientProvider client={client}>
      <ReadingDockProvider>
        <WikiReadingView
          reading={{ subjectId: 'one', bodyVersion: 'a'.repeat(64), resume: false }}
          title="Target" slug="target" subjectSlug="ml" content="text" tags={[]} sourceCount={1}
          sources={sources} created="" updated="" titleSlugMap={{}} editHref="/wiki/edit/target" backlinks={[]}
        />
        <ContextPanel />
      </ReadingDockProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('tab', { name: 'Info' }));
  expect(await screen.findByRole('button', { name: /local\.pdf/ })).toBeTruthy();
  expect(screen.getByText(sources[0]).closest('button')).toBeNull();
  expect(screen.getByText('//example.org/a…')).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/bob:|token|private|secret/);
  expect(screen.getByText('中'.repeat(278) + ' …')).toBeTruthy();
});
