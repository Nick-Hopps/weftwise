// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@/components/i18n-provider';
import type { ReadingList } from '@/lib/contracts';
import { useUIStore } from '@/stores/ui-store';
import { RecentPages } from '../recent-pages';

vi.mock('next/navigation', () => ({ useRouter: () => ({}), usePathname: () => '/' }));

const initial: ReadingList = {
  items: [
    { slug: 'done', furthest: 100, updatedAt: '2026-12-21', hasUpdate: true },
    { slug: 'half', furthest: 64, updatedAt: '2026-12-20', hasUpdate: false },
  ],
  continuing: [],
};
const pages = [
  { slug: 'done', title: 'Done page', summary: 's', tags: ['linear'], updatedAt: '2026-12-21T00:00:00.000Z' },
  { slug: 'half', title: 'Half page', summary: 's', tags: ['linear'], updatedAt: '2026-12-20T00:00:00.000Z' },
  { slug: 'fresh', title: 'Fresh page', summary: 's', tags: [], updatedAt: '2026-12-19T00:00:00.000Z' },
];

beforeEach(() => {
  useUIStore.setState({
    ...useUIStore.getInitialState(),
    currentSubjectId: 's1',
    currentSubjectSlug: 'ml',
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/reading-progress')) return Response.json(initial);
      throw Error('unexpected ' + url);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('RecentPages', () => {
  it('按 slug 映射阅读进度环与更新徽标，链接保持从头打开语义', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <I18nProvider initialLocale="en">
          <RecentPages pages={pages} subjectId="s1" subjectSlug="ml" initial={initial} />
        </I18nProvider>
      </QueryClientProvider>,
    );
    const section = screen.getByRole('region', { name: 'Recently updated' });
    expect(within(section).getByRole('link', { name: 'All history' }).getAttribute('href')).toBe('/history?s=ml');
    const done = within(section).getByRole('link', { name: /Done page/ });
    expect(done.getAttribute('href')).toBe('/wiki/done?s=ml');
    expect(done.querySelector('.lucide-check')).toBeTruthy();
    expect(within(done).getByText('Updated')).toBeTruthy();
    const half = within(section).getByRole('link', { name: /Half page/ });
    expect(half.getAttribute('href')).toBe('/wiki/half?s=ml');
    expect(half.querySelector('[stroke-dasharray="64 100"]')).toBeTruthy();
    const fresh = within(section).getByRole('link', { name: /Fresh page/ });
    expect(fresh.getAttribute('href')).toBe('/wiki/fresh?s=ml');
    expect(fresh.querySelector('.lucide-file-text')).toBeTruthy();
  });
});
