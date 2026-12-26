// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import { TagsIndexView } from '../tags-index-view';
import { TagPagesView } from '../tag-pages-view';
import { useTagSearchParams } from '../use-tag-search-params';
const replace = vi.fn();
const push = vi.fn();
const readParams = vi.hoisted(() => vi.fn(() => new URLSearchParams(location.search)));
const request = vi.fn();
vi.mock('next/navigation', () => ({
  usePathname: () => location.pathname,
  useRouter: () => ({ replace, push }),
  useSearchParams: readParams,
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
  replace.mockClear();
  push.mockClear();
  history.replaceState(null, '', '/tags?s=books&sort=name');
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
  vi.restoreAllMocks();
  history.replaceState(null, '', '/');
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
  expect(location.pathname + location.search).toBe('/tags?s=books&sort=name&q=Excerpt');
  expect(replace).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Manage alpha' })).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
});

it('浏览器限制历史写入时仍以原有站内路由同步筛选，保留排序和位置', () => {
  open();
  vi.spyOn(history, 'replaceState').mockImplementationOnce(() => { throw new DOMException('Too frequent', 'SecurityError'); });
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Excerpt' } });
  expect(replace).toHaveBeenCalledWith('/tags?s=books&sort=name&q=Excerpt', { scroll: false });
});

it('连续筛选只替换本条地址，保留未知参数、组合条件和同主题原生链接', () => {
  history.replaceState(null, '', '/tags/alpha?s=books&sort=title&with=beta&mode=or&extra=1');
  const length = history.length;
  const days = vi.spyOn(Intl, 'DateTimeFormat');
  render(<QueryClientProvider client={client}><TagPagesView tag="alpha" /></QueryClientProvider>);
  const matches = within(screen.getByRole('region', { name: 'Matching pages' }));
  expect(matches.getAllByRole('link')).toHaveLength(2);
  expect(days).toHaveBeenCalledTimes(1);
  const search = screen.getByRole('textbox', { name: 'Search matching pages' });
  fireEvent.change(search, { target: { value: 'N' } });
  fireEvent.change(search, { target: { value: 'Notes' } });
  expect(location.pathname + location.search).toBe('/tags/alpha?s=books&sort=title&with=beta&mode=or&extra=1&q=Notes');
  expect(history.length).toBe(length);
  expect(replace).not.toHaveBeenCalled();
  expect(matches.queryByRole('link', { name: 'First page' })).toBeNull();
  const link = matches.getByRole('link', { name: 'Second page' });
  expect(link.getAttribute('href')).toBe('/wiki/two?s=books');
  const native = vi.fn((event: Event) => {
    expect(event.defaultPrevented).toBe(false);
    event.preventDefault();
  });
  window.addEventListener('click', native, { once: true });
  fireEvent.click(link, { metaKey: true });
  expect(native).toHaveBeenCalledOnce();
  expect(push).not.toHaveBeenCalled();
  fireEvent.click(link);
  expect(push).toHaveBeenCalledWith('/wiki/two?s=books');
  fireEvent.change(search, { target: { value: '' } });
  expect(matches.getAllByRole('link')).toHaveLength(2);
  expect(days).toHaveBeenCalledTimes(1);
  expect(location.search).toBe('?s=books&sort=title&with=beta&mode=or&extra=1');
  expect(request).not.toHaveBeenCalled();
});

it('上一轮搜索参数迟到时不吞字，浏览器回退时仍能还原条件', () => {
  const { result, rerender } = renderHook(useTagSearchParams);
  act(() => {
    result.current.updateSearchParams({ q: '运动' });
    result.current.updateSearchParams({ q: '运动学' });
    result.current.updateSearchParams({ with: ['alpha', 'beta'] });
  });
  expect(new URLSearchParams(location.search).getAll('with')).toEqual(['alpha', 'beta']);
  expect(new URLSearchParams(location.search).get('q')).toBe('运动学');
  readParams.mockReturnValueOnce(new URLSearchParams('s=books&q=运动'));
  rerender();
  expect(result.current.query).toBe('运动学');
  rerender();
  history.replaceState(null, '', '/tags?s=books&q=位置');
  rerender();
  expect(result.current.query).toBe('位置');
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
