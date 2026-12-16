// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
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
  client.setQueryData(['highlights', 'one', 'target'], { highlights: [{ id: '1' }, { id: '2' }] });
  client.setQueryData(['explain-cards', 'one', 'target'], { cards: [{ id: 'c', status: 'ready' }] });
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
  expect(request).toHaveBeenCalledOnce();
  client.setQueryData(['highlights', 'one', 'target'], { highlights: [{ id: '1' }] });
  await waitFor(() => expect(screen.getByText('Highlights').nextElementSibling?.textContent).toBe('1'));
  fireEvent.click(screen.getByRole('button', { name: 'Compare with sources' }));
  await screen.findByRole('combobox');
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenCalledWith('/api/sources?slug=target&subjectId=one', expect.anything());
});
