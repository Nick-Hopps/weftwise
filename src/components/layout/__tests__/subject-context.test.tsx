// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import { OperationList } from '@/components/history/operation-list';
import { ContextPanel } from '../context-panel';
import { ContextPanelContextTab } from '../context-panel-context-tab';

vi.mock('next/navigation', () => ({ usePathname: () => '/wiki/target' }));
vi.mock('next/dynamic', () => ({ default: () => () => null }));
const subjects = [
  { id: 'one', name: 'Machine learning', slug: 'ml' },
  { id: 'two', name: 'Cognition', slug: 'mind' },
];
const page = {
  subjectId: 'one', slug: 'target', title: 'Target', content: '读一本书。Read one book.',
  backlinks: [
    { subjectId: 'one', slug: 'same', title: 'Attention' },
    { subjectId: 'two', slug: 'same', title: 'Attention' },
    { subjectId: 'gone', slug: 'unknown', title: 'Unresolved' },
  ],
};
let client: QueryClient;
const request = vi.fn();
beforeEach(() => {
  useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'ml' });
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(['subjects'], subjects);
  vi.stubGlobal('fetch', request.mockReset());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useUIStore.setState(useUIStore.getInitialState());
});

function context() {
  render(<QueryClientProvider client={client}><ContextPanelContextTab slug="target" /></QueryClientProvider>);
}

it('同名反向链接使用来源主题定位，未解析的来源不会误开当前主题页面', () => {
  client.setQueryData(['page-detail', 'one', 'target'], page);
  context();
  const links = screen.getAllByRole('link');
  expect(links.map((el) => el.getAttribute('href'))).toEqual(['/wiki/same?s=ml', '/wiki/same?s=mind']);
  expect(within(links[1]).getByText('Cognition')).toBeTruthy();
  expect(screen.getByText('Unresolved')).toBeTruthy();
});

it('手机通过反向链接进入其他文章时关闭浮层，另开标签页时保留', () => {
  client.setQueryData(['page-detail', 'one', 'target'], page);
  useUIStore.getState().openContextPanel();
  render(<QueryClientProvider client={client}><ContextPanel variant="sheet" /></QueryClientProvider>);
  const link = screen.getAllByRole('link')[1];
  link.addEventListener('click', (e) => e.preventDefault());
  fireEvent.click(link, { metaKey: true });
  expect(useUIStore.getState().contextPanelOpen).toBe(true);
  fireEvent.click(link);
  expect(useUIStore.getState().contextPanelOpen).toBe(false);
});

it('侧栏统计汉字和英文单词，中文按字计数', () => {
  client.setQueryData(['page-detail', 'one', 'target'], { ...page, backlinks: [] });
  context();
  expect(screen.getByText('Words').nextElementSibling?.textContent).toBe('7');
});

it('上下文请求失败时可以重试，不会一直显示加载或空反向链接', async () => {
  request.mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(Response.json(page));
  context();
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Cognition')).toBeTruthy();
});

it('历史记录显示主题名，区分加载失败和没有操作，可原地重试', async () => {
  request.mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(Response.json([]));
  render(<QueryClientProvider client={client}><OperationList /></QueryClientProvider>);
  expect(screen.getByText('Change history for Machine learning')).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('No operations yet')).toBeTruthy();
});
