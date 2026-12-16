// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import { SourcesView } from '../sources-view';
const fetchMock = vi.fn();
const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));
const items = [
  { id: 'one', filename: 'paper.md', title: 'Notes', format: 'Markdown' },
  { id: 'two', filename: 'web.html', title: 'Tutorial', format: 'Web' },
  { id: 'three', filename: 'three.txt', title: 'Todo', format: 'Text' },
];
const get = (id: string) => ({
  document: {
    id,
    name: id,
    format: id === 'one' ? 'markdown' : id === 'two' ? 'html' : 'text',
    text: 'Sample content ' + id,
    ...(id === 'two' ? { sourceUrl: 'https://example.org/' } : {}),
  },
  unreferenced: id !== 'one',
  pages: id === 'one' ? [{ slug: 'topic/intro', title: 'Terminology' }] : [],
});
let client: QueryClient;
function mount() {
  render(
    <QueryClientProvider client={client}>
      <SourcesView />
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  useUIStore.setState({ currentSubjectId: 'id', currentSubjectSlug: 'books' });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['subjects'], [{ id: 'id', name: 'Books', slug: 'books' }]);
  client.setQueryData(['sources', 'id'], items);
  fetchMock
    .mockReset()
    .mockImplementation(async (url: string) => Response.json(get(url.split('/')[3].split('?')[0])));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});
it('只请求所选来源，网页默认本地阅读，不在切换时加载站点或删除来源', async () => {
  mount();
  expect((await screen.findByRole('link', { name: 'Terminology' })).getAttribute('href')).toBe(
    '/wiki/topic/intro?s=books',
  );
  expect(screen.queryByRole('button', { name: 'Delete source' })).toBeNull();
  expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['/api/sources/one?subjectId=id']);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'tutorial' } });
  expect(await screen.findByText('Sample content two')).toBeTruthy();
  expect(document.querySelector('iframe')).toBeNull();
  expect(screen.getByRole('link', { name: 'Open source' }).getAttribute('href')).toBe('/sources/two?s=books');
  fireEvent.click(screen.getByRole('button', { name: 'Delete source' }));
  expect(screen.getByRole('button', { name: 'Confirm deletion' })).toBeTruthy();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'todo' } });
  await screen.findByText('Sample content three');
  expect(screen.queryByRole('button', { name: 'Confirm deletion' })).toBeNull();
  expect(fetchMock.mock.calls.some((c) => c[1]?.method)).toBe(false);
});
it('到达较晚的预览不替换当前选择，409 保留来源并提示刷新', async () => {
  let complete!: (r: Response) => void;
  fetchMock.mockReturnValueOnce(
    new Promise((r) => {
      complete = r;
    }),
  );
  mount();
  fireEvent.click(screen.getByRole('button', { name: /Todo/ }));
  await screen.findByText('Sample content three');
  await act(async () => complete(Response.json(get('one'))));
  expect(screen.queryByText('Sample content one')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Delete source' }));
  fetchMock.mockResolvedValueOnce(Response.json({ error: 'already-referenced' }, { status: 409 }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm deletion' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.getByRole('button', { name: /Todo/ })).toBeTruthy();
  expect(fetchMock.mock.calls.at(-1)?.[0]).toBe('/api/sources/three?subjectId=id');
  expect(fetchMock.mock.calls.at(-1)?.[1]?.method).toBe('DELETE');
});
it('手机只在打开详情后读取，活动任务仅提供查看入口', async () => {
  vi.stubGlobal('innerWidth', 390);
  mount();
  expect(fetchMock).not.toHaveBeenCalled();
  fetchMock.mockResolvedValueOnce(Response.json({ ...get('three'), activeTaskId: 'job' }));
  fireEvent.click(screen.getByRole('button', { name: /Todo/ }));
  await waitFor(() =>
    expect(screen.getByRole('link', { name: 'View import' }).getAttribute('href')).toBe(
      '/ingest?task=job&s=books',
    ),
  );
  expect(screen.queryByRole('button', { name: 'Delete source' })).toBeNull();
});
