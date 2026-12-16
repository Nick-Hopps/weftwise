// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import { OperationList } from '../operation-list';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
const request = vi.fn();
let client: QueryClient;
const mount = () =>
  render(
    <QueryClientProvider client={client}>
      <OperationList />
    </QueryClientProvider>,
  );
beforeEach(() => {
  useUIStore.setState({ currentSubjectId: 'topic', currentSubjectSlug: 'books' });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['subjects'], [{ id: 'topic', slug: 'books', name: 'Library' }]);
  const pages = ['alpha', 'beta'].map((slug) => ({
    subjectId: 'topic',
    slug,
    title: slug === 'alpha' ? 'Attention' : 'Memory',
    tags: ['Models'],
    summary: 'About ' + slug,
  }));
  client.setQueryData(['pages', 'topic'], pages);
  client.setQueryData(
    ['history', 'topic'],
    pages.map((page, i) => ({
      id: page.slug,
      sha: 'abcdef0' + i,
      date: '2026-11-01',
      type: 'edit',
      message: 'Edit ' + page.slug,
      affectedPages: [{ slug: page.slug, action: 'update' }],
      status: 'applied',
    })),
  );
  client.setQueryData(['reading-progress-list', 'topic'], {
    items: [
      { slug: 'alpha', furthest: 40, updatedAt: '2026-11-04', hasUpdate: false },
      { slug: 'beta', furthest: 100, updatedAt: '2026-11-03', hasUpdate: true },
      { slug: 'missing', furthest: 12, updatedAt: '2026-11-03', hasUpdate: false },
    ],
    continuing: [],
  });
  vi.stubGlobal(
    'fetch',
    request.mockReset().mockImplementation(async (url: string) => {
      if (url.startsWith('/api/pages?')) return Response.json(pages);
      if (url.startsWith('/api/history?')) return Response.json(client.getQueryData(['history', 'topic']));
      if (url.includes('/revert')) return Response.json({ ok: true });
      return Response.json({ diff: '@@ -1 +1 @@\n-Old\n+' + url.split('/')[3] });
    }),
  );
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});
it('按标题检索版本，切换目标丢弃上个版本确认态，确认前不调用回滚接口', async () => {
  mount();
  const search = screen.getByRole('searchbox');
  await screen.findByText('+alpha');
  fireEvent.click(screen.getByRole('button', { name: 'Revert' }));
  expect(screen.getByRole('button', { name: 'Confirm revert' })).toBeTruthy();
  fireEvent.change(search, { target: { value: 'Memory' } });
  await screen.findByText('+beta');
  expect(screen.queryByRole('button', { name: 'Confirm revert' })).toBeNull();
  expect(request.mock.calls.map((c) => c[0])).toEqual([
    '/api/history/alpha/diff?subjectId=topic',
    '/api/history/beta/diff?subjectId=topic',
  ]);
  fireEvent.change(search, { target: { value: 'absent' } });
  fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
  fireEvent.click(screen.getByRole('button', { name: 'Revert' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm revert' }));
  await waitFor(() => expect(request.mock.calls.filter((c) => c[1]?.method === 'POST')).toHaveLength(1));
  const [path, body] = request.mock.calls.find((c) => c[1]?.method === 'POST')!;
  expect(path).toBe('/api/history/alpha/revert');
  expect(JSON.parse(body.body)).toEqual({ subjectId: 'topic' });
});
it('差异读取失败不能当成没有变更，仅重试当前差异', async () => {
  request.mockResolvedValueOnce(Response.json({}, { status: 503 }));
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('+alpha')).toBeTruthy();
});
it('阅读记录与现有目录取交集，只给未读完的文章提供续读，按标签和标题搜索', async () => {
  mount();
  fireEvent.click(screen.getByRole('tab', { name: 'Reading history' }));
  expect(screen.queryByText('missing')).toBeNull();
  expect(screen.getByRole('link', { name: 'Continue reading' }).getAttribute('href')).toBe(
    '/wiki/alpha?s=books&resume=1',
  );
  expect(screen.getByRole('link', { name: 'Start over' }).getAttribute('href')).toBe('/wiki/alpha?s=books');
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Models' } });
  const list = screen.getByRole('list', { name: 'Reading history' });
  fireEvent.keyDown(within(list).getByRole('button', { name: /Attention/ }), { key: 'ArrowDown' });
  expect(screen.queryByRole('link', { name: 'Continue reading' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Start over' }).getAttribute('href')).toBe('/wiki/beta?s=books');
  expect(screen.getAllByText(/Updated since/).length).toBeGreaterThan(0);
});
it('窄屏不预拉取差异，打开后才能对比，Esc 退出并丢弃确认', async () => {
  vi.stubGlobal('innerWidth', 390);
  mount();
  expect(request).not.toHaveBeenCalled();
  const row = screen.getByRole('button', { name: /Edit alpha/ });
  fireEvent.click(row);
  await screen.findByText('+alpha');
  fireEvent.click(screen.getByRole('button', { name: 'Revert' }));
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(row);
  fireEvent.click(row);
  expect(screen.queryByRole('button', { name: 'Confirm revert' })).toBeNull();
});

it('同分钟改动可按短 SHA 区分，完整提交记录按需展开，默认只读内容变更', async () => {
  const message = '[subject:books] Apply changeset test-id (job: one) [cs:test]';
  const entries = client.getQueryData<Record<string, unknown>[]>(['history', 'topic'])!;
  client.setQueryData(
    ['history', 'topic'],
    entries.map((item) => ({ ...item, message })),
  );
  request.mockResolvedValueOnce(
    Response.json({
      diff: 'diff --git a/wiki/books/alpha.md b/wiki/books/alpha.md\nindex a..b\n--- a/wiki/books/alpha.md\n+++ b/wiki/books/alpha.md\n@@ -1 +1 @@\n-Draft\n+Final',
    }),
  );
  mount();
  await screen.findByText('+Final');
  const list = screen.getByRole('list');
  expect(within(list).getByText('abcdef00')).toBeTruthy();
  expect(within(list).getByText('abcdef01')).toBeTruthy();
  const details = within(screen.getByRole('region', { name: 'Operation detail' }))
    .getByText(message)
    .closest('details');
  expect(details).toBeTruthy();
  expect(details?.open).toBe(false);
  expect(screen.queryByText(/diff --git/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show full diff' }));
  expect(screen.getByText(/diff --git/)).toBeTruthy();
});

it('摘要逐文件显示中文路径，文章优先，完整模式保留 Git 原始顺序和转义', async () => {
  const path = '"b/raw/books/\\344\\271\\246 \\\"notes\\\".md"';
  const diff = [
    'diff --git a/raw/books/file ' + path,
    '--- /dev/null',
    '+++ ' + path + '\t',
    '@@ -0,0 +1 @@',
    '+New source',
    'diff --git a/wiki/books/alpha.md b/wiki/books/alpha.md',
    '--- a/wiki/books/alpha.md',
    '+++ b/wiki/books/alpha.md',
    '@@ -1,2 +1,2 @@',
    '----',
    '+---',
    ' Context',
  ];
  request.mockResolvedValueOnce(Response.json({ diff: diff.join('\n') }));
  mount();
  const block = (await screen.findByText('+New source')).closest('pre')!;
  expect(within(block).getByText('raw/books/书 "notes".md')).toBeTruthy();
  expect(block.textContent!.indexOf('wiki/books/alpha.md')).toBeLessThan(
    block.textContent!.indexOf('raw/books/'),
  );
  expect(screen.getByText('+2')).toBeTruthy();
  expect(screen.getByText('−1')).toBeTruthy();
  expect(screen.queryByText('Context')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show full diff' }));
  expect(block.textContent).toContain('+++ ' + path);
  expect(block.textContent!.indexOf('wiki/books/')).toBeGreaterThan(block.textContent!.indexOf('raw/books/'));
  expect(screen.getByText('Context')).toBeTruthy();
});

it('混合变更保留二进制提示和被删除的中文文件名，不把 /dev/null 当路径', async () => {
  request.mockResolvedValueOnce(
    Response.json({
      diff: [
        'diff --git a/v.png b/v.png',
        'Binary files a/v.png and b/v.png differ',
        'diff --git a/wiki/books/old.md b/wiki/books/old.md',
        '--- "a/wiki/books/\\344\\271\\246.md"',
        '+++ /dev/null',
        '@@ -1 +0,0 @@',
        '-Old page',
      ].join('\n'),
    }),
  );
  mount();
  await screen.findByText('-Old page');
  expect(screen.getByText('wiki/books/书.md')).toBeTruthy();
  expect(screen.getByText(/Binary files/)).toBeTruthy();
  expect(screen.queryByText(/dev\/null/)).toBeNull();
});
