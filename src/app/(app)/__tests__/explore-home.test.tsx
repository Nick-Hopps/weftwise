// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Home from '../page';

function renderHome(children: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  client.setQueryData(['subjects'], [{ id: 'id1', name: 'AI', slug: 'ml' }, { id: 'id2', name: 'Mind', slug: 'mind' }]);
  return render(<QueryClientProvider client={client}>{children}</QueryClientProvider>);
}

const pages = vi.hoisted(() => vi.fn());
const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('next/headers', () => ({ cookies: () => ({ get: () => ({ value: 'ml' }) }) }));
vi.mock('@/lib/i18n/server', async () => {
  const { createI18n } = await import('@/lib/i18n/translator');
  return { getServerI18n: () => createI18n('en') };
});
vi.mock('@/server/db/repos/subjects-repo', () => ({ getBySlug: (slug: string) => slug === 'ml'
  ? { id: 'id1', slug: 'ml', name: 'AI' }
  : slug === 'mind' ? { id: 'id2', slug: 'mind', name: 'Mind' } : null }));
vi.mock('@/server/db/repos/pages-repo', () => ({ getSubjectGraph: () => ({ pages: pages(), links: [] }) }));
vi.mock('@/server/db/client', () => ({ getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ all: () => [], get: () => ({ count: 0 }) }) }) }) }) }));
vi.mock('@/components/dashboard/due-for-review', () => ({ DueForReview: () => <div>Due</div> }));
vi.mock('@/hooks/use-job-stream', () => ({ useJobStream: () => ({ events: [] }) }));

afterEach(() => {
  cleanup();
  useUIStore.setState(useUIStore.getInitialState());
  pages.mockReset();
  push.mockReset();
});

it('已有资料时优先展示图谱、预览与更新，保留复习和采集入口', async () => {
  pages.mockReturnValue([{ subjectId: 'id1', slug: 'a', title: 'Intro', tags: [], summary: 'Intro', updatedAt: '2026-12-12' }]);
  renderHome(await Home({}));
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Knowledge map');
  expect(screen.getByRole('region', { name: 'Page preview' })).toBeTruthy();
  expect(screen.getByText('Page')).toBeTruthy();
  expect(screen.getByText('Due')).toBeTruthy();
  expect(screen.getByRole('link', { name: /^Intro/ }).getAttribute('href')).toContain('?s=ml');
  fireEvent.keyDown(window, { ctrlKey: true, key: 'i' });
  expect(push).toHaveBeenCalledWith('/ingest');
});

it('空主题可以直接搜索其他主题或添加第一份资料', async () => {
  pages.mockReturnValue([]);
  renderHome(await Home({}));
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Start your knowledge map');
  expect(screen.queryByRole('region', { name: 'Page preview' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Search across subjects' }));
  expect(useUIStore.getState().commandPaletteOpen).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'More ways to add' }));
  expect(push).toHaveBeenCalledWith('/ingest');
});

it.each([['mind', 'id2', 'mind'], ['missing', 'id1', 'ml']])('首页显式主题 %s 优先于旧 cookie，无效时回退并同步客户端', async (s, id, slug) => {
  pages.mockReturnValue([{ subjectId: id, slug: 'same', title: 'Same', tags: [], summary: '', updatedAt: '2026-12-12' }]);
  renderHome(await Home({ searchParams: Promise.resolve({ s }) }));
  expect(screen.getByRole('link', { name: /^Same/ }).getAttribute('href')).toBe('/wiki/same?s=' + slug);
  expect(useUIStore.getState().currentSubjectId).toBe(id);
});

it('带参数到达空主题时采集和搜索也使用该主题', async () => {
  pages.mockReturnValue([]);
  renderHome(await Home({ searchParams: Promise.resolve({ s: 'mind' }) }));
  expect(useUIStore.getState().currentSubjectSlug).toBe('mind');
  expect(screen.getByRole('button', { name: /Choose a file and ingest into Mind/ })).toBeTruthy();
});
