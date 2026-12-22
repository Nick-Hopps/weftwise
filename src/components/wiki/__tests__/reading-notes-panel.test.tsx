// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ContextPanel } from '@/components/layout/context-panel';
import { ReadingDockProvider } from '@/components/layout/reading-dock';
import { useUIStore } from '@/stores/ui-store';
import WikiReadingView from '../wiki-reading-view';
import type { ExplainCard, PageHighlight } from '@/lib/contracts';

vi.mock('next/navigation', () => ({ useRouter: () => ({}), usePathname: () => '/wiki/target' }));
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('../use-page-read-beacon', () => ({ usePageReadBeacon: () => {} }));
vi.mock('../highlights-layer', () => ({ HighlightsLayer: () => null }));
vi.mock('../explain-cards-layer', () => ({ ExplainCardsLayer: () => null }));
vi.mock('../page-renderer', () => ({
  default: ({ headerExtra }: { headerExtra?: React.ReactNode }) => (
    <div data-testid="page-renderer">{headerExtra}</div>
  ),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useUIStore.setState(useUIStore.getInitialState());
});

const COVERED = '正文第一段，用于批注定位。';
const highlight: PageHighlight = {
  id: 'hl-1',
  subjectId: 'one',
  pageSlug: 'target',
  color: 'yellow',
  anchor: {
    start: 0,
    end: COVERED.length,
    markdown: COVERED,
    prefix: '',
    suffix: '',
    quote: '第一段',
    section: '第一节',
    occurrence: 0,
  },
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-20T00:00:00.000Z',
};

function card(over: Partial<ExplainCard> & { id: string }): ExplainCard {
  return {
    subjectId: 'one',
    pageSlug: 'target',
    anchor: {
      start: 0,
      end: COVERED.length,
      markdown: COVERED,
      prefix: '',
      suffix: '',
      quote: '第一段',
      section: '第一节',
    },
    quote: '第一段',
    section: '第一节',
    contentMd: '解释',
    status: 'ready',
    collapsed: false,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...over,
  };
}

function mount({
  cards,
  highlights = [highlight],
  withDock = true,
}: {
  cards: ExplainCard[];
  highlights?: PageHighlight[];
  withDock?: boolean;
}) {
  useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'ml' });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(['subjects'], [{ id: 'one', name: 'Machine learning', slug: 'ml' }]);
  client.setQueryData(['page-detail', 'one', 'target'], {
    subjectId: 'one',
    slug: 'target',
    content: COVERED,
    frontmatter: { tags: [], sources: ['lesson.md'] },
    backlinks: [],
  });
  client.setQueryData(['highlights', 'one', 'target'], { highlights });
  client.setQueryData(['explain-cards', 'one', 'target'], { cards });
  const request = vi.fn(async (url: string) =>
    url.startsWith('/api/reading-progress')
      ? Response.json({ bodyVersion: 'a'.repeat(64), record: null })
      : Response.json({ mastery: { state: 'unknown', confidence: 'none', evidenceCount: 0, recent: [] } }),
  );
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  const view = (
    <QueryClientProvider client={client}>
      {withDock ? (
        <ReadingDockProvider>
          <WikiReadingView
            reading={{ subjectId: 'one', bodyVersion: 'a'.repeat(64), resume: false }}
            title="Target"
            slug="target"
            subjectSlug="ml"
            content={COVERED}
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
      ) : (
        <WikiReadingView
          reading={{ subjectId: 'one', bodyVersion: 'a'.repeat(64), resume: false }}
          title="Target"
          slug="target"
          subjectSlug="ml"
          content={COVERED}
          tags={[]}
          sourceCount={1}
          sources={['lesson.md']}
          created=""
          updated=""
          titleSlugMap={{}}
          editHref="/wiki/edit/target"
          backlinks={[]}
        />
      )}
    </QueryClientProvider>
  );
  return { ...render(view), request };
}

it('右栏按 目录/批注/关联/信息 排列，批注页签显示计数并复用现有高亮与解释缓存', () => {
  const { request } = mount({
    cards: [card({ id: 'c-1', collapsed: true }), card({ id: 'c-2', status: 'failed' })],
  });
  const tabs = screen.getAllByRole('tab');
  expect(tabs.map((tab) => tab.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
    'Outline',
    'Notes 3',
    'Related',
    'Info',
  ]);
  fireEvent.click(screen.getByRole('tab', { name: /Notes/ }));
  const panel = screen.getByRole('tabpanel');
  expect(within(panel).getByText('Collapsed')).toBeTruthy();
  expect(within(panel).getByText('Generation failed')).toBeTruthy();
  expect(within(panel).getAllByText('第一段', { selector: 'span' })).toHaveLength(3);
  expect(within(panel).getByRole('button', { name: 'Collapse all notes' })).toBeTruthy();
  const urls = request.mock.calls.map(([url]) => url as string);
  expect(urls.some((url) => url.startsWith('/api/highlights'))).toBe(false);
  expect(urls.some((url) => url.startsWith('/api/explain-cards'))).toBe(false);
});

it('停靠右栏时仅当本页有至少两张展开态解释卡才在纸面保留批量控制', () => {
  const one = mount({
    cards: [card({ id: 'c-1' }), card({ id: 'c-2', collapsed: true })],
  });
  expect(within(screen.getByTestId('page-renderer')).queryByRole('button', { name: 'Collapse all notes' })).toBeNull();
  one.unmount();
  cleanup();
  mount({
    cards: [card({ id: 'c-1' }), card({ id: 'c-2' })],
  });
  expect(
    within(screen.getByTestId('page-renderer')).getByRole('button', { name: 'Collapse all notes' }),
  ).toBeTruthy();
});

it('无停靠助手语境时纸面始终保留内联控制', () => {
  mount({ cards: [card({ id: 'c-1' })], withDock: false });
  expect(
    within(screen.getByTestId('page-renderer')).getByRole('button', { name: 'Collapse all notes' }),
  ).toBeTruthy();
});
