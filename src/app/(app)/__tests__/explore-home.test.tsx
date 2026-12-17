// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Home from '../page';

function renderHome(children: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  client.setQueryData(['subjects'], [{ id: 'id1', name: 'AI', slug: 'ml' }, { id: 'id2', name: 'Mind', slug: 'mind' }]);
  return render(<QueryClientProvider client={client}>{children}</QueryClientProvider>);
}

const readings = vi.hoisted(() => vi.fn<(id: string) => object[]>(() => []));
vi.mock('@/server/db/repos/reading-progress-repo', () => ({ listProgress: readings }));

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
  readings.mockReset().mockReturnValue([]);
  push.mockReset();
});

it('已有资料时优先展示图谱、预览与更新，保留复习和采集入口', async () => {
  pages.mockReturnValue([{ subjectId: 'id1', slug: 'a', title: 'Intro', tags: [], summary: 'Intro', updatedAt: '2026-12-12' }]);
  renderHome(await Home({}));
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('AI');
  expect(screen.getByRole('heading', { name:'Explore the knowledge network' })).toBeTruthy();
  expect(screen.queryByRole('region',{name:'Continue reading'})).toBeNull();
  expect(screen.getByRole('link',{name:'All history'}).getAttribute('href')).toBe('/history?s=ml');
  expect(screen.getByRole('region', { name: 'Page preview' })).toBeTruthy();
  expect(screen.getByText('Page')).toBeTruthy();
  expect(screen.getByText('Due')).toBeTruthy();
  expect(screen.getByRole('link', { name: /^Intro/ }).getAttribute('href')).toContain('?s=ml');
  fireEvent.click(screen.getByRole('button', { name: 'Add materials' }));
  expect(push).toHaveBeenCalledWith('/ingest');
  expect(screen.getByRole('button', { name: /Choose a file and ingest into AI/ })).toBeTruthy();
  push.mockClear();
  // 全局采集键由 Shell 统一触发，单独的首页不能再重复导航。
  fireEvent.keyDown(window, { ctrlKey: true, key: 'i' });
  expect(push).not.toHaveBeenCalled();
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

it('使用显式主题清单渲染最近三篇有效未完成文章，阅读记录也能打开已读文章', async () => {
  const ids = ['a', 'b', 'c', 'd', 'done', 'new'];
  pages.mockReturnValue(
    ids.map((slug, i) => ({
      subjectId: 'id2',
      slug,
      title: 'Article ' + slug,
      tags: ['Ideas'],
      summary: 'Body ' + slug,
      updatedAt: '2026-12-0' + (i + 1),
    })),
  );
  readings.mockReturnValue(
    ['missing', 'done', 'b', 'd', 'a', 'c'].map((slug, i) => ({
      slug,
      furthest: slug === 'done' ? 100 : 20 + i,
      hasUpdate: slug === 'done',
      updatedAt: '2026-12-0' + (7 - i),
    })),
  );
  renderHome(await Home({ searchParams: Promise.resolve({ s: 'mind' }) }));
  expect(readings).toHaveBeenCalledWith('id2');
  const area = within(screen.getByRole('region', { name: 'Continue reading' }));
  expect(area.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(
    ['b', 'd', 'a'].map((s) => '/wiki/' + s + '?s=mind&resume=1'),
  );
  expect(area.getByText('22%')).toBeTruthy();
  expect(area.queryByText('Article done')).toBeNull();
  const latest = within(screen.getByRole('region', { name: 'Recently updated' }));
  expect(
    latest
      .getAllByRole('link')
      .filter((el) => el.getAttribute('href')?.startsWith('/wiki'))
      .map((a) => a.getAttribute('href')),
  ).toEqual(['new', 'done', 'd', 'c'].map((slug) => '/wiki/' + slug + '?s=mind'));
  const trigger = area.getByRole('button', { name: 'Reading history' });
  trigger.focus();
  fireEvent.click(trigger);
  const history = within(await screen.findByRole('dialog', { name: 'Reading history' }));
  expect(history.getAllByRole('link')).toHaveLength(5);
  expect(history.getByRole('link', { name: /Article done/ }).getAttribute('href')).toBe('/wiki/done?s=mind');
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it('全部读完时不留空卡片区，仍能查看阅读记录，空主题不查询记录', async () => {
  pages.mockReturnValue([
    { subjectId: 'id1', slug: 'a', title: 'A', tags: [], summary: '', updatedAt: '2026-12-10' },
  ]);
  readings.mockReturnValue([{ slug: 'a', furthest: 100, updatedAt: '2026-12-12', hasUpdate: false }]);
  renderHome(await Home({}));
  expect(screen.queryByRole('region', { name: 'Continue reading' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Reading history' })).toBeTruthy();
  cleanup();
  readings.mockClear();
  pages.mockReturnValue([]);
  renderHome(await Home({}));
  expect(readings).not.toHaveBeenCalled();
});
