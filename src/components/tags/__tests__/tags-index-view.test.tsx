// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import { TagsIndexView } from '../tags-index-view';
const replace = vi.fn();
const request = vi.fn();
vi.mock('next/navigation', () => ({
  usePathname: () => '/tags',
  useRouter: () => ({ replace }),
  useSearchParams: () => new URLSearchParams('s=books&sort=name'),
}));
let client: QueryClient;
function open() {
  render(
    <QueryClientProvider client={client}>
      <TagsIndexView />
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  useUIStore.setState({ currentSubjectId: 'id', currentSubjectSlug: 'books' });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['subjects'], [{ id: 'id', name: 'Books', slug: 'books' }]);
  client.setQueryData(
    ['pages', 'id'],
    [
      { slug: 'one', title: 'First page', tags: ['alpha'], summary: 'Excerpt', updatedAt: '2026-12-10' },
      { slug: 'two', title: 'Second page', tags: ['alpha', 'beta'], summary: 'Notes', updatedAt: '2026-12-10' },
      { slug: 'index', title: 'Index', tags: ['beta', 'meta'], updatedAt: '2026-12-10' },
    ],
  );
  client.setQueryData(['tag-actions', 'id'], []);
  vi.stubGlobal('fetch', request.mockReset());
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});
it('标签显示真实关联文章，过滤和详情链接保留工作区与排序，预览不发治理请求', () => {
  open();
  const details = within(screen.getByRole('region', { name: 'Tag details' }));
  expect(details.getByRole('link', { name: /First page/ }).getAttribute('href')).toBe('/wiki/one?s=books');
  expect(details.getByRole('link', { name: 'Open tag' }).getAttribute('href')).toBe('/tags/alpha?s=books');
  fireEvent.keyDown(screen.getByRole('button', { name: /^alpha/ }), { key: 'ArrowDown' });
  expect(screen.getByRole('button', { name: 'Manage beta' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: /First page/ })).toBeNull();
  expect(screen.queryByRole('link', { name: /Index/ })).toBeNull();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Excerpt' } });
  expect(replace).toHaveBeenCalledWith('/tags?s=books&sort=name&q=Excerpt', { scroll: false });
  expect(screen.getByRole('button', { name: 'Manage alpha' })).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
});
it('窄屏下标签治理单独确认，关闭治理回到详情，再关闭回到原行', () => {
  vi.stubGlobal('innerWidth', 390);
  open();
  expect(screen.queryByRole('link', { name: 'Open tag' })).toBeNull();
  const trigger = screen.getByRole('button', { name: /beta/ });
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('button', { name: 'Manage beta' }));
  expect(screen.getByRole('dialog', { name: 'Manage tag' })).toBeTruthy();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.getByRole('dialog', { name: 'Tag details' })).toBeTruthy();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(document.activeElement).toBe(trigger);
  expect(request).not.toHaveBeenCalled();
});
