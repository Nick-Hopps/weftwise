// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import type { TaskSummary, TaskPage } from '@/lib/contracts';
import { TaskCenter } from '../task-center';

const streams: Source[] = [];
class Source extends EventTarget {
  close = vi.fn();
  onerror?: () => void;
  constructor(readonly url: string) {
    super();
    streams.push(this);
  }
  emit(type: string, data: Record<string, unknown>, lastEventId = 'evt') {
    act(() => {
      this.dispatchEvent(new MessageEvent(type, { lastEventId, data: JSON.stringify(data) }));
    });
  }
}
function row(id: string, status: TaskSummary['status'], type: TaskSummary['type'] = 'ingest'): TaskSummary {
  return {
    id,
    type,
    status,
    label: id + '.md',
    subjectId: 'b',
    subjectSlug: 'math',
    subjectName: 'Mathematics',
    startedAt: null,
    createdAt: '2026-12-17T01:32:10.000Z',
    completedAt: null,
    attemptCount: 1,
    requiresAuth: false,
  };
}
let client: QueryClient;
let pages: TaskPage[];
const calls: string[] = [];
const write = vi.fn<typeof fetch>();
const latest = () => streams.at(-1)!;
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const detail = () => within(screen.getByRole('region', { name: 'Task details' }));
const click = (name: string | RegExp) => fireEvent.click(button(name));
const mount = (target?: string) =>
  render(
    <QueryClientProvider client={client}>
      <TaskCenter target={target} />
    </QueryClientProvider>,
  );
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  streams.length = 0;
  calls.length = 0;
  write.mockReset();
  useUIStore.setState({ ...useUIStore.getInitialState(), currentSubjectId: 'a', currentSubjectSlug: 'art' });
  vi.stubGlobal('innerWidth', 1280);
  vi.stubGlobal('EventSource', Source);
  pages = [
    {
      items: [
        row('waiting', 'pending'),
        row('now', 'running'),
        row('old', 'failed'),
        row('done', 'completed'),
        row('stop', 'cancelled'),
      ],
      selected: null,
      next: null,
    },
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      calls.push(path);
      if (init?.method === 'POST') return write(path, init);
      if (path === '/api/subjects') return Response.json([{ id: 'b', slug: 'math', name: 'Mathematics' }]);
      if (path.startsWith('/api/jobs?view=center')) {
        const params = new URL(path, 'http://local').searchParams;
        return Response.json(pages[params.has('before') ? 1 : 0]);
      }
      if (path === '/api/pages?subjectId=b')
        return Response.json([
          { slug: 'real', title: 'Surviving page', tags: [] },
          { slug: 'index', title: 'Index page', tags: ['meta'] },
        ]);
      if (path === '/api/jobs/old')
        return Response.json({ resultJson: JSON.stringify({ error: { message: 'Lost response' } }) });
      throw Error('unexpected ' + path);
    }),
  );
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('排队不建流，选择和查看日志只建一路，重试前的失败不是本次终态，最后结果只链接目标主题存量正文', async () => {
  mount();
  await screen.findByText('Waiting for a worker.');
  expect(streams).toHaveLength(0);
  expect(calls.find((p) => p.startsWith('/api/jobs?'))).not.toContain('subjectId');
  fireEvent.keyDown(button(/waiting.md/), { key: 'ArrowDown' });
  await waitFor(() => expect(latest()?.url).toBe('/api/jobs/now/events'));
  latest().emit('job:failed', { message: 'Stale failure' });
  expect(detail().queryByText('Retry task')).toBeNull();
  expect(detail().queryByText(/interrupted/)).toBeNull();
  latest().emit('job:retrying', { message: 'Starting another attempt' });
  latest().emit('ingest:planning', { message: 'Matching articles' });
  expect(detail().getByText('Matching articles')).toBeTruthy();
  expect(detail().queryByText('Stale failure')).toBeNull();
  click('View log');
  expect(within(await screen.findByRole('dialog')).getByText('Stale failure')).toBeTruthy();
  expect(streams).toHaveLength(1);
  fireEvent.keyDown(window, { key: 'Escape' });
  pages[0].items[1] = row('now', 'completed');
  latest().emit(
    'job:completed',
    { resultJson: JSON.stringify({ pagesCreated: ['real', 'deleted', 'index'], pagesUpdated: ['real'] }) },
    'final',
  );
  const link = await screen.findByRole('link', { name: 'Surviving page' });
  expect(link.getAttribute('href')).toBe('/wiki/real?s=math');
  expect(screen.queryByText('Index page')).toBeNull();
  expect(streams).toHaveLength(1);
  expect(latest().close).toHaveBeenCalled();
  expect(calls.filter((p) => p.startsWith('/api/jobs?view=center'))).toHaveLength(2);
  expect(write).not.toHaveBeenCalled();
  expect(useUIStore.getState().currentSubjectId).toBe('a');
});

it('只给失败的采集提供重试，确认前无写入，409 可恢复，不把取消显示为失败', async () => {
  pages[0].items.push(row('other', 'failed', 'fix'));
  mount();
  await screen.findByText('Waiting for a worker.');
  click(/old.md/);
  latest().emit(
    'job:failed',
    { resultJson: JSON.stringify({ error: { message: 'Lost response', stack: 'not a summary' } }) },
    'final',
  );
  expect(detail().getByText('Lost response')).toBeTruthy();
  expect(screen.queryByText('not a summary')).toBeNull();
  click('Retry task');
  expect(write).not.toHaveBeenCalled();
  write.mockResolvedValueOnce(Response.json({ error: 'Just finished' }, { status: 409 }));
  click('Confirm retry');
  expect((await screen.findByRole('alert')).textContent).toContain('Just finished');
  expect(write).toHaveBeenCalledWith('/api/jobs/old/retry', expect.objectContaining({ method: 'POST' }));
  click(/other.md/);
  expect(screen.queryByText('Just finished')).toBeNull();
  expect(detail().queryByText('Retry task')).toBeNull();
  expect(detail().getByRole('link', { name: 'Health' }).getAttribute('href')).toBe('/health?s=math');
  click(/stop.md/);
  expect(detail().getByText('Cancelled')).toBeTruthy();
  expect(detail().queryByText('Retry task')).toBeNull();
  expect(detail().queryByText('Cancel task')).toBeNull();
  click('View log');
  expect((await screen.findByRole('dialog')).textContent).toContain('Cancelled');
  expect(write).toHaveBeenCalledTimes(1);
});

it('取消两次确认，Esc 撤销确认，成功后重新获取，切换时停止旧流', async () => {
  mount();
  await screen.findByText('Waiting for a worker.');
  click(/now.md/);
  const source = latest();
  click('Cancel task');
  fireEvent.keyDown(button('Confirm cancellation'), { key: 'Escape' });
  expect(screen.queryByText('Confirm cancellation')).toBeNull();
  expect(write).not.toHaveBeenCalled();
  click('Cancel task');
  write.mockImplementationOnce(async () => {
    pages[0].items[1] = row('now', 'cancelled');
    return Response.json({});
  });
  click('Confirm cancellation');
  await waitFor(() => expect(detail().getByText('Cancelled')).toBeTruthy());
  expect(write).toHaveBeenCalledWith('/api/jobs/now/cancel', expect.objectContaining({ method: 'POST' }));
  click(/waiting.md/);
  expect(source.close).toHaveBeenCalled();
});

it('需登录只使用这次持久化挑战，打开和关闭均不提交', async () => {
  pages[0].items = [{ ...row('auth', 'failed'), requiresAuth: true }];
  mount();
  await screen.findByRole('region', { name: 'Task details' });
  expect(detail().queryByText('Retry task')).toBeNull();
  latest().emit('ingest:auth-required', {
    data: { code: 'url-auth-required', status: 401, sourceId: 'a', authOrigin: 'https://sample.invalid' },
  });
  latest().emit('job:retrying', {});
  expect(detail().queryByText('Sign in and retry')).toBeNull();
  latest().emit(
    'ingest:auth-required',
    { data: { code: 'url-auth-required', status: 403, sourceId: 'b', authOrigin: 'https://example.org' } },
    'new',
  );
  latest().emit(
    'job:failed',
    { resultJson: JSON.stringify({ error: { code: 'url-auth-required' } }) },
    'final',
  );
  click('Sign in and retry');
  const dialog = await screen.findByRole('dialog');
  expect(dialog.textContent).toContain('example.org');
  expect(dialog.textContent).not.toContain('sample.invalid');
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(write).not.toHaveBeenCalled();
});

it('深链可打开超过首页的任务，窄屏自动打开单个详情，关后无后台流，翻页去重', async () => {
  vi.stubGlobal('innerWidth', 390);
  const pinned = row('pinned', 'running');
  pages[0].selected = pinned;
  pages[0].next = 'stop';
  pages.push({ selected: null, next: null, items: [pinned, row('late', 'completed')] });
  mount('pinned');
  const drawer = await screen.findByRole('dialog', { name: 'Task details' });
  expect(within(drawer).getByText('pinned.md')).toBeTruthy();
  expect(latest().url).toBe('/api/jobs/pinned/events');
  expect(calls.some((p) => p.includes('selected=pinned'))).toBe(true);
  fireEvent.keyDown(window, { key: 'Escape' });
  await waitFor(() => expect(latest().close).toHaveBeenCalled());
  expect(document.activeElement).toBe(button(/pinned.md/));
  click('Load more tasks');
  await screen.findByRole('button', { name: /late.md/ });
  expect(calls.some((p) => p.includes('before=stop'))).toBe(true);
  expect(screen.getAllByRole('button', { name: /pinned.md/ })).toHaveLength(1);
  expect(streams).toHaveLength(1);
});

it('失效的定位不悄悄打开别的任务，筛选按 ID，关键字转义且不改主题', async () => {
  mount('missing');
  await screen.findByText('This task is no longer available.');
  expect(streams).toHaveLength(0);
  expect(screen.queryByRole('region', { name: 'Task details' })).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Failed' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Filter by subject' }), { target: { value: 'b' } });
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'book #1' } });
  await waitFor(() =>
    expect(
      calls.some((path) => {
        const p = new URL(path, 'http://local').searchParams;
        return (
          p.get('status') === 'failed' &&
          p.get('subjectId') === 'b' &&
          p.get('q') === 'book #1' &&
          !p.has('selected')
        );
      }),
    ).toBe(true),
  );
  expect(useUIStore.getState().currentSubjectId).toBe('a');
  expect(write).not.toHaveBeenCalled();
});

it('连接用尽只提示断线，保留任务状态与断点，人工重新连接', async () => {
  mount();
  await screen.findByText('Waiting for a worker.');
  click(/now.md/);
  vi.useFakeTimers();
  latest().emit('ingest:parsing', { message: 'Reading file' }, 'first');
  for (let i = 0; i < 6; i++)
    act(() => {
      latest().onerror?.();
      vi.advanceTimersByTime(2001);
    });
  expect(detail().getByText(/live connection was interrupted/)).toBeTruthy();
  expect(detail().queryByText('Retry task')).toBeNull();
  const previous = latest();
  click('Reconnect');
  expect(latest()).not.toBe(previous);
  expect(latest().url).toContain('lastEventId=first');
  expect(detail().queryByText(/live connection was interrupted/)).toBeNull();
});

it('任务完成不代表所有问题均已解决，体检、修复、研究展示真实统计且不返回敏感详情', async () => {
  pages[0].items = [
    row('fix1', 'completed', 'fix'),
    row('lint1', 'completed', 'lint'),
    row('research1', 'completed', 'research'),
  ];
  mount();
  await screen.findByRole('region', { name: 'Task details' });
  latest().emit(
    'job:completed',
    {
      resultJson: JSON.stringify({ writes: 10, perFindingOutcomes: { a: 'fixed', b: 'failed', c: 'skipped' } }),
    },
    'final',
  );
  expect(detail().getByText(/1 fixed · 1 failed · 1 skipped/)).toBeTruthy();
  click(/lint1.md/);
  latest().emit(
    'job:completed',
    { resultJson: JSON.stringify({ findings: [{ description: 'Private details' }] }) },
    'final',
  );
  expect(detail().getByText(/Issues found · 1/)).toBeTruthy();
  expect(detail().queryByText('Private details')).toBeNull();
  click(/research1.md/);
  latest().emit('job:completed', { resultJson: JSON.stringify({ candidates: [{}, {}] }) }, 'final');
  expect(detail().getByText(/Candidate sources · 2/)).toBeTruthy();
  expect(write).not.toHaveBeenCalled();
});

it('任务结果损坏时不假报没有关联页面或执行成功的数量，允许重新读取日志', async () => {
  pages[0].items = [row('broken', 'completed')];
  mount();
  await screen.findByRole('region', { name: 'Task details' });
  latest().emit('job:completed', { resultJson: '{' }, 'final');
  expect(await screen.findByText('Could not load the result.')).toBeTruthy();
  expect(detail().queryByText('No linked articles remain.')).toBeNull();
  expect(detail().queryByText('No activity has been recorded yet.')).toBeNull();
  expect(detail().getByText('View log')).toBeTruthy();
});

it('选中的登录挑战被替换时关闭原对话框，新的来源需要再次主动选择', async () => {
  const { TaskActions } = await import('../task-actions');
  const task = { ...row('url', 'failed'), requiresAuth: true };
  const form = (id: string) => (
    <QueryClientProvider client={client}>
      <TaskActions
        task={task}
        challenge={{ challengeId: id, sourceId: id, status: 401, authOrigin: 'https://' + id + '.invalid' }}
      />
    </QueryClientProvider>
  );
  const view = render(form('one'));
  click('Sign in and retry');
  expect((await screen.findByRole('dialog')).textContent).toContain('one.invalid');
  view.rerender(form('two'));
  expect(screen.queryByRole('dialog')).toBeNull();
  click('Sign in and retry');
  expect((await screen.findByRole('dialog')).textContent).toContain('two.invalid');
  expect(write).not.toHaveBeenCalled();
});

it('顶栏先拿到主题目录时，任务页水合仍复用服务端节点，随后补全筛选项', async () => {
  const { renderToString } = await import('react-dom/server');
  const server = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  const wrap = (c: QueryClient) => (
    <QueryClientProvider client={c}>
      <TaskCenter />
    </QueryClientProvider>
  );
  const host = document.createElement('div');
  document.body.append(host);
  host.innerHTML = renderToString(wrap(server));
  const original = host.querySelector('select')!;
  expect(original.options.length).toBe(1);
  client.setQueryData(['subjects'], [{ id: 'b', slug: 'math', name: 'Mathematics' }]);
  const errors: unknown[] = [];
  const { hydrateRoot } = await import('react-dom/client');
  let root!: ReturnType<typeof hydrateRoot>;
  try {
    await act(async () => {
      root = hydrateRoot(host, wrap(client), { onRecoverableError: (error) => errors.push(error) });
    });
    await screen.findByRole('option', { name: 'Mathematics' });
    expect(errors).toEqual([]);
    expect(host.querySelector('select')).toBe(original);
  } finally {
    act(() => root.unmount());
    host.remove();
    server.clear();
  }
});

it('同一主题、同名任务也能在列表按提交时间区分，完整时间和任务编号可核对', async () => {
  pages[0].items = [
    { ...row('report-latest', 'pending', 'lint'), label: null, createdAt: '2026-12-15T01:02:00Z' },
    { ...row('report-earlier', 'completed', 'lint'), label: null, createdAt: '2026-12-15T00:01:00Z' },
  ];
  mount();
  const list = await screen.findByRole('list', { name: 'All tasks' });
  const timestamps = [...list.querySelectorAll('time')];
  expect(timestamps.map((el) => el.dateTime)).toEqual(pages[0].items.map((t) => t.createdAt));
  expect(timestamps[0].textContent).not.toBe(timestamps[1].textContent);
  expect(timestamps[0].title).toContain('report-latest');
  expect(timestamps[1].title).toContain('report-earlier');
});

it('任务登录与事件 ID 一起提交，过期后撤下旧表单，重新连接但不自动授权', async () => {
  pages[0].items = [{ ...row('auth', 'failed'), requiresAuth: true }];
  mount();
  await screen.findByRole('region', { name: 'Task details' });
  latest().emit('ingest:auth-required', {
    data: { code: 'url-auth-required', status: 401, sourceId: 'a', authOrigin: 'https://sample.invalid' },
  }, 'challenge-a');
  latest().emit('job:failed', { resultJson: '{}' }, 'final');
  const old = latest();
  click('Sign in and retry');
  const input = await screen.findByPlaceholderText('session=…');
  fireEvent.change(input, { target: { value: 'test=fixture' } });
  write.mockResolvedValueOnce(Response.json({ code: 'URL_AUTH_CHANGED' }, { status: 409 }));
  click('Authenticate & retry');
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  expect(JSON.parse(write.mock.calls[0][1]?.body as string)).toEqual({
    subjectId: 'b', challengeId: 'challenge-a', cookie: 'test=fixture',
  });
  await waitFor(() => expect(latest()).not.toBe(old));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain('sign-in request');
  latest().emit('job:retrying', {});
  latest().emit('ingest:auth-required', {
    data: { code: 'url-auth-required', status: 401, sourceId: 'a', authOrigin: 'https://new.invalid' },
  }, 'challenge-b');
  latest().emit('job:failed', { resultJson: '{}' }, 'final');
  expect(screen.queryByRole('dialog')).toBeNull();
  click('Sign in and retry');
  expect((await screen.findByRole('dialog')).textContent).toContain('new.invalid');
  expect(screen.queryByDisplayValue('test=fixture')).toBeNull();
  expect(write).toHaveBeenCalledOnce();
});
