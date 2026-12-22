// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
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
vi.mock('../page-renderer', () => ({
  default: ({ interactive }: {
    interactive?: { previousGrades?: Array<{ kind: string; anchor: string | null }>; onRecorded?: () => void };
  }) => (
    <div>
      <span data-grades={interactive?.previousGrades?.map((g) => `${g.kind}:${g.anchor}`).join(',') ?? ''} />
      <button type="button" onClick={() => interactive?.onRecorded?.()}>record</button>
    </div>
  ),
}));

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
            { kind: 'quiz-correct', polarity: 'positive', strength: 'strong', anchor: 'abcd1234', createdAt: '2026-12-21T10:00:00.000Z' },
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
  await waitFor(() =>
    expect(document.querySelector('[data-grades]')?.getAttribute('data-grades')).toBe('quiz-correct:abcd1234'),
  );
  const masteryCalls = request.mock.calls.filter(([url]) => url.startsWith('/api/mastery?'));
  expect(masteryCalls).toEqual([['/api/mastery?slug=target&subjectId=one', expect.anything()]]);
  expect(client.getQueryCache().find({ queryKey: ['mastery', 'one', 'target'] })).toBeTruthy();

  const invalidate = vi.spyOn(client, 'invalidateQueries');
  fireEvent.click(document.querySelector('button')!);
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['mastery', 'one', 'target'] });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['mastery-due', 'one'] });
});
