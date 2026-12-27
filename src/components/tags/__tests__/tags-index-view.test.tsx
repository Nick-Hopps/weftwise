// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import { onRouterTransitionStart } from '@/instrumentation-client';
import { refreshWorkspace } from '@/lib/workspace-navigation';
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
  vi.useRealTimers();
  client.clear();
  vi.restoreAllMocks();
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});
it('标签显示真实关联文章，过滤和详情链接保留工作区与排序，预览不发治理请求', () => {
  vi.useFakeTimers();
  open();
  const details = within(screen.getByRole('region', { name: 'Tag details' }));
  expect(details.getByRole('link', { name: /First page/ }).getAttribute('href')).toBe('/wiki/one?s=books');
  expect(details.getByRole('link', { name: 'Open tag' }).getAttribute('href')).toBe('/tags/alpha?s=books');
  fireEvent.keyDown(screen.getByRole('button', { name: /^alpha/ }), { key: 'ArrowDown' });
  expect(screen.getByRole('button', { name: 'Manage beta' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: /First page/ })).toBeNull();
  expect(screen.queryByRole('link', { name: /Index/ })).toBeNull();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Excerpt' } });
  expect(screen.getByRole('button', { name: 'Manage alpha' })).toBeTruthy();
  act(() => vi.advanceTimersByTime(400));
  expect(location.pathname + location.search).toBe('/tags?s=books&sort=name&q=Excerpt');
  expect(replace).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Manage alpha' })).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
});

it('持续限制历史写入时保留可用的筛选和排序，避免让路由再次触发同一错误', () => {
  vi.useFakeTimers();
  open();
  const write = vi.spyOn(history, 'replaceState').mockImplementation(() => {
    throw new DOMException('Too frequent', 'SecurityError');
  });
  const field = screen.getByRole('searchbox');
  field.focus();
  fireEvent.change(field, { target: { value: 'Excerpt' } });
  act(() => vi.advanceTimersByTime(5000));
  expect(document.activeElement).toBe(field);
  expect(screen.queryByRole('button', { name: /^beta/ })).toBeNull();
  expect(write).toHaveBeenCalledTimes(2);
  expect(replace).not.toHaveBeenCalled();
  write.mockRestore();
  fireEvent.change(screen.getByRole('combobox', { name: 'Sort tags' }), { target: { value: 'recent' } });
  expect(new URLSearchParams(location.search).get('q')).toBe('Excerpt');
  expect(new URLSearchParams(location.search).get('sort')).toBe('recent');
  expect(new URLSearchParams(location.search).get('s')).toBe('books');
  expect(request).not.toHaveBeenCalled();
});

it('输入框失焦时带上末次搜索，短暂限流后自动恢复且不增加历史条目', () => {
  vi.useFakeTimers();
  open();
  const length = history.length;
  const write = vi.spyOn(history, 'replaceState').mockImplementationOnce(() => {
    throw new DOMException('Too frequent', 'SecurityError');
  });
  const field = screen.getByRole('searchbox');
  field.focus();
  fireEvent.change(field, { target: { value: 'Excerpt' } });
  fireEvent.blur(field);
  expect(write).toHaveBeenCalledOnce();
  expect(replace).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(1200));
  expect(write).toHaveBeenCalledTimes(2);
  expect(location.pathname + location.search).toBe('/tags?s=books&sort=name&q=Excerpt');
  expect(history.length).toBe(length);
});

it('快速输入就地筛选，合并写入地址并保留当前历史状态', () => {
  vi.useFakeTimers();
  const state = { tree: 'current' };
  history.replaceState(state, '', '/tags?s=books&extra=1#top');
  const write = vi.spyOn(history, 'replaceState');
  const { result } = renderHook(useTagSearchParams);
  for (let i = 1; i <= 170; i++) {
    act(() => result.current.updateSearchParams({ q: '运动' + i }));
    act(() => vi.advanceTimersByTime(12));
  }
  expect(result.current.query).toBe('运动170');
  expect(write).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(400));
  expect(write).toHaveBeenCalledOnce();
  expect(history.state).toEqual(state);
  expect(location.hash).toBe('#top');
  expect(new URLSearchParams(location.search).get('extra')).toBe('1');
  expect(new URLSearchParams(location.search).get('q')).toBe('运动170');
});

it('每次筛选只写一次历史，成功后在实际刷新前同步路由，失败不触发二次写入', () => {
  vi.useFakeTimers();
  history.replaceState({ tree: 'tags' }, '', '/tags?s=books&sort=name');
  const urls: string[] = [];
  const refresh = vi.fn(() => urls.at(-1));
  const readRoute = () => urls.push(location.pathname + location.search);
  window.addEventListener('popstate', readRoute);
  try {
    const { result } = renderHook(useTagSearchParams);
    const write = vi.spyOn(history, 'replaceState').mockImplementationOnce(() => {
      throw new DOMException('Too frequent', 'SecurityError');
    });
    act(() => result.current.updateSearchParams({ q: 'Notes' }));
    act(() => vi.advanceTimersByTime(400));
    expect(urls).toEqual([]);
    expect(write).toHaveBeenCalledOnce();
    act(() => refreshWorkspace({ refresh }));
    expect(refresh).toHaveReturnedWith(undefined);
    act(() => vi.advanceTimersByTime(1000));
    expect(urls).toEqual([]);
    expect(write).toHaveBeenCalledTimes(2);
    act(() => refreshWorkspace({ refresh }));
    expect(urls).toEqual(['/tags?s=books&sort=name&q=Notes']);
    expect(refresh).toHaveLastReturnedWith(urls[0]);
    act(() => result.current.updateSearchParams({ sort: 'recent' }));
    expect(urls).toHaveLength(1);
    act(() => refreshWorkspace({ refresh }));
    expect(urls.at(-1)).toBe('/tags?s=books&q=Notes&sort=recent');
    expect(refresh).toHaveLastReturnedWith(urls[1]);
    expect(result.current.query).toBe('Notes');
    expect(history.state).toEqual({ tree: 'tags' });
  } finally {
    window.removeEventListener('popstate', readRoute);
  }
});

it.each([false, true])('从空搜索刷新后才输入，旧响应不能清掉刚写入的词或后续草稿（继续输入 %s）', (typing) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  history.replaceState({ tree: 'initial' }, '', '/tags?s=books&extra=kept#top');
  const start = location.href;
  const { result, rerender } = renderHook(useTagSearchParams);
  act(() => refreshWorkspace({ refresh: vi.fn() }));
  act(() => result.current.updateSearchParams({ q: 'first' }));
  act(() => vi.advanceTimersByTime(400));
  expect(location.search).toContain('q=first');
  if (typing) act(() => result.current.updateSearchParams({ q: 'newer' }));
  // App Router 提交刷新结果时把地址写回请求发起时的值。
  history.replaceState({ tree: 'updated' }, '', start);
  const write = vi.spyOn(history, 'replaceState');
  rerender();
  act(() => vi.advanceTimersByTime(1500));
  const q = typing ? 'newer' : 'first';
  expect(location.search).toBe('?s=books&extra=kept&q=' + q);
  expect(location.hash).toBe('#top');
  expect(history.state).toEqual({ tree: 'updated' });
  expect(result.current.query).toBe(q);
  expect(write).toHaveBeenCalledOnce();
  act(() => result.current.updateSearchParams({ sort: 'name' }));
  expect(location.search).toBe('?s=books&extra=kept&q=' + q + '&sort=name');
  act(() => refreshWorkspace({ refresh: vi.fn() }));
  const back = location.href;
  act(() => result.current.updateSearchParams({ sort: 'recent' }));
  history.replaceState({}, '', back);
  fireEvent.popState(window);
  rerender();
  act(() => vi.advanceTimersByTime(1500));
  expect(location.href).toBe(back);
  expect(result.current.searchParams.get('sort')).toBe('name');
});

it('本地筛选后点侧栏原链接，路由参数未变也恢复默认值，再后退恢复筛选', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  history.replaceState({}, '', '/tags');
  // Next 在本地改地址期间仍提供初始参数，重新进入 /tags 后也相同。
  readParams.mockImplementation(() => new URLSearchParams());
  try {
    const { result, rerender } = renderHook(useTagSearchParams);
    act(() => result.current.updateSearchParams({ sort: 'name', q: 'alpha' }));
    const filtered = location.href;
    act(() => onRouterTransitionStart('/tags', 'push'));
    rerender();
    expect(result.current.query).toBe('alpha');
    history.replaceState({}, '', '/tags');
    rerender();
    expect(result.current.query).toBe('');
    expect(result.current.searchParams.toString()).toBe('');
    act(() => result.current.updateSearchParams({ sort: 'recent' }));
    expect(location.search).toBe('?sort=recent');
    history.replaceState({}, '', filtered);
    fireEvent.popState(window);
    expect(result.current.query).toBe('alpha');
    expect(result.current.searchParams.get('sort')).toBe('name');
  } finally {
    readParams.mockImplementation(() => new URLSearchParams(location.search));
  }
});

it('连续停顿略长于输入延迟时，为路由同步留出历史写入次数，合并最后的筛选条件', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const write = vi.spyOn(history, 'replaceState');
  const { result } = renderHook(useTagSearchParams);
  for (let i = 1; i <= 64; i++) {
    act(() => result.current.updateSearchParams({ q: '运动' + i }));
    expect(result.current.query).toBe('运动' + i);
    act(() => vi.advanceTimersByTime(400));
  }
  act(() => result.current.updateSearchParams({ sort: 'recent' }));
  expect(result.current.searchParams.get('sort')).toBe('recent');
  act(() => vi.advanceTimersByTime(1000));
  expect(write.mock.calls.length).toBeLessThanOrEqual(35);
  expect(decodeURIComponent(location.search)).toBe('?s=books&q=运动64&sort=recent');
});

it.each(['push', 'replace'] as const)('等待 %s 导航期间，即使地址还没有变化，也不会补写旧筛选或抢回路由', (type) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const { result } = renderHook(useTagSearchParams);
  const write = vi.spyOn(history, 'replaceState');
  const restore = vi.fn();
  window.addEventListener('popstate', restore);
  try {
    for (let i = 1; i <= 5; i++) {
      act(() => result.current.updateSearchParams({ with: 'Tag' + i }));
    }
    expect(write).toHaveBeenCalledTimes(4);
    const prior = location.href;
    act(() => onRouterTransitionStart('/wiki/slow', type));
    act(() => vi.advanceTimersByTime(1500));
    act(() => refreshWorkspace({ refresh: vi.fn() }));
    expect(location.href).toBe(prior);
    expect(write).toHaveBeenCalledTimes(4);
    expect(restore).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener('popstate', restore);
  }
});

it('后退、跨页和卸载时取消迟到的搜索地址写入', () => {
  vi.useFakeTimers();
  const { result, unmount } = renderHook(useTagSearchParams);
  act(() => result.current.updateSearchParams({ q: 'draft' }));
  history.replaceState(null, '', '/tags?s=books&q=back');
  fireEvent.popState(window);
  act(() => vi.advanceTimersByTime(500));
  expect(location.search).toBe('?s=books&q=back');
  expect(result.current.query).toBe('back');
  act(() => result.current.updateSearchParams({ q: 'new' }));
  history.replaceState(null, '', '/wiki/two?s=books');
  act(() => vi.advanceTimersByTime(500));
  expect(location.pathname + location.search).toBe('/wiki/two?s=books');
  history.replaceState(null, '', '/tags?s=books');
  act(() => result.current.updateSearchParams({ q: 'old' }));
  unmount();
  act(() => vi.advanceTimersByTime(500));
  expect(location.search).toBe('?s=books');
});

it('连续筛选只替换本条地址，保留未知参数、组合条件和同主题原生链接', () => {
  vi.useFakeTimers();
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
  expect(matches.queryByRole('link', { name: 'First page' })).toBeNull();
  act(() => vi.advanceTimersByTime(400));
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
  act(() => vi.advanceTimersByTime(400));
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
