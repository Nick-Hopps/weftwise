// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import type { TaskSummary, TaskPage } from '@/lib/contracts';
import { TaskCenter } from '../task-center';
import { taskListOutOfSync } from '@/lib/task-search';
import { GlobalJobTracker } from '@/components/shared/global-job-tracker';

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/tasks' }));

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
  await waitFor(() => expect(latest()?.url).toBe('/api/jobs/now/events?format=history'));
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

it.each(['ingest-page-changed', 'ingest-invalid-plan', 'ingest-pdf-changed', 'ingest-source-changed'])('任务中心 %s 失败须明确确认额度才从头采集', async code => {
  mount();
  await screen.findByText('Waiting for a worker.');
  click(/old.md/);
  latest().emit('job:failed', { resultJson: JSON.stringify({ error: { code, message: 'Cannot continue' } }) }, 'final');
  expect(detail().queryByText('Retry task')).toBeNull();
  if (code === 'ingest-pdf-changed') {
    expect(detail().getByText('Saved progress cannot be matched to the current PDF chunks.')).toBeTruthy();
    expect(detail().queryByText('Cannot continue')).toBeNull();
  }
  if (code === 'ingest-source-changed') {
    expect(detail().getByText('The saved source version cannot be verified against the current text.')).toBeTruthy();
    expect(detail().queryByText('Cannot continue')).toBeNull();
  }
  click('Start over');
  expect(detail().getByText(/will use model credits again/)).toBeTruthy();
  if (code === 'ingest-pdf-changed') expect(detail().getByText(/PDF chunks.*will use model credits again/)).toBeTruthy();
  if (code === 'ingest-source-changed') {
    expect(detail().getByText(/source chunks.*current text.*will use model credits again/)).toBeTruthy();
    expect(detail().getByText(/single URL.*fetched again/)).toBeTruthy();
  }
  expect(document.activeElement).toBe(button('Cancel'));
  click('Cancel');
  expect(write).not.toHaveBeenCalled();
  click('Start over');
  expect(write).not.toHaveBeenCalled();
  write.mockResolvedValueOnce(Response.json({ id: 'old' }, { status: 202 }));
  click('Start over');
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  expect(write).toHaveBeenCalledWith('/api/jobs/old/retry', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ allowRestart: true, ...(code === 'ingest-source-changed' && { acceptSourceChange: true }) }),
  }));
});

it('任务中心先收到普通失败，接口才发现断点失效时要求再次确认，不能自动追加请求', async () => {
  mount();
  await screen.findByText('Waiting for a worker.');
  click(/old.md/);
  latest().emit('job:failed', { message: 'Previous attempt failed' }, 'final');
  write.mockResolvedValueOnce(Response.json({ code: 'page-changed' }, { status: 409 }));
  click('Retry task');
  click('Confirm retry');
  expect(await screen.findByText(/The latest version is safe/)).toBeTruthy();
  expect(document.activeElement).toBe(button('Cancel'));
  expect(write).toHaveBeenCalledTimes(1);
  expect(write.mock.calls[0][1]?.body).toBeUndefined();
  click('Cancel');
  click('Start over');
  expect(write).toHaveBeenCalledTimes(1);
  write.mockResolvedValueOnce(Response.json({ id: 'old' }, { status: 202 }));
  click('Start over');
  await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
  expect(write.mock.calls[1][1]?.body).toBe(JSON.stringify({ allowRestart: true }));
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
  expect(latest().url).toBe('/api/jobs/pinned/events?format=history');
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
  const warning = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { hydrateRoot } = await import('react-dom/client');
  let root!: ReturnType<typeof hydrateRoot>;
  try {
    await act(async () => {
      root = hydrateRoot(host, wrap(client), { onRecoverableError: (error) => errors.push(error) });
    });
    await screen.findByRole('option', { name: 'Mathematics' });
    expect(errors).toEqual([]);
    expect(warning.mock.calls.flat().join(' ')).not.toMatch(/hydrated|hydration|aria-busy/i);
    expect(host.querySelector('select')).toBe(original);
  } finally {
    warning.mockRestore();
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

it.each(['replaced', 'absent'])(
  '任务登录与事件 ID 一起提交，过期后撤下旧表单，重新连接但不自动授权 %s',
  async (after) => {
    pages[0].items = [{ ...row('auth', 'failed'), requiresAuth: true }];
    mount();
    await screen.findByRole('region', { name: 'Task details' });
    latest().emit(
      'ingest:auth-required',
      {
        data: { code: 'url-auth-required', status: 401, sourceId: 'a', authOrigin: 'https://sample.invalid' },
      },
      'challenge-a',
    );
    latest().emit('job:failed', { resultJson: '{}' }, 'final');
    const old = latest();
    click('Sign in and retry');
    const input = await screen.findByPlaceholderText('session=…');
    fireEvent.change(input, { target: { value: 'test=fixture' } });
    write.mockResolvedValueOnce(Response.json({ code: 'URL_AUTH_CHANGED' }, { status: 409 }));
    click('Authenticate & retry');
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(JSON.parse(write.mock.calls[0][1]?.body as string)).toEqual({
      subjectId: 'b',
      challengeId: 'challenge-a',
      cookie: 'test=fixture',
    });
    await waitFor(() => expect(latest()).not.toBe(old));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('sign-in request');
    expect(detail().queryByText('Sign in and retry')).toBeNull();
    expect(latest().url).not.toContain('lastEventId=');
    if (after === 'absent') {
      latest().emit('job:failed', { resultJson: '{}' }, 'final');
      expect(detail().queryByText('Sign in and retry')).toBeNull();
      expect(write).toHaveBeenCalledOnce();
      return;
    }
    latest().emit('job:retrying', {});
    latest().emit(
      'ingest:auth-required',
      {
        data: { code: 'url-auth-required', status: 401, sourceId: 'a', authOrigin: 'https://new.invalid' },
      },
      'challenge-b',
    );
    latest().emit('job:failed', { resultJson: '{}' }, 'final');
    expect(screen.queryByRole('dialog')).toBeNull();
    click('Sign in and retry');
    expect((await screen.findByRole('dialog')).textContent).toContain('new.invalid');
    expect(screen.queryByDisplayValue('test=fixture')).toBeNull();
    expect(write).toHaveBeenCalledOnce();
  },
);

it.each(['center', 'overview'] as const)(
  '首次 %s 先返回，旧的排队记录也能追上顶栏且不重复刷新',
  async (first) => {
    let unblock!: () => void;
    const wait = new Promise<void>((done) => {
      unblock = done;
    });
    let reads = 0;
    const item = row('fresh', 'running', 'lint');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/subjects') return Response.json([]);
        if (url === '/api/jobs?view=overview') {
          if (first === 'center') await wait;
          return Response.json({ active: [item], recent: [], attention: [] });
        }
        if (url.startsWith('/api/jobs?view=center')) {
          const initial = ++reads === 1;
          if (first === 'overview' && initial) await wait;
          return Response.json({
            items: [initial ? row('fresh', 'pending', 'lint') : item],
            selected: null,
            next: null,
          });
        }
        throw Error('unexpected ' + url);
      }),
    );
    render(
      <QueryClientProvider client={client}>
        <GlobalJobTracker>
          <TaskCenter />
        </GlobalJobTracker>
      </QueryClientProvider>,
    );
    if (first === 'center') await screen.findByText('Waiting for a worker.');
    else await waitFor(() => expect(client.getQueryData(['job-overview'])).toBeDefined());
    expect(reads).toBe(1);
    await act(async () => unblock());
    await waitFor(() => expect(streams).toHaveLength(1));
    expect(latest().url).toContain('/api/jobs/fresh/events');
    expect(screen.queryByText('Waiting for a worker.')).toBeNull();
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['job-overview'] });
    });
    expect(reads).toBe(2);
  },
);

it.each([true, false])(
  '未在最近八项的在途记录以列表补查为准，旧摘要不会循环刷新（已终结 %s）',
  async (done) => {
    let reads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/subjects') return Response.json([]);
        if (url === '/api/jobs?view=overview') return Response.json({ active: [], recent: [], attention: [] });
        if (url.includes('view=tracked&id=old'))
          return Response.json([row('old', done ? 'completed' : 'pending')]);
        if (url.startsWith('/api/jobs?view=center')) {
          const status = ++reads > 1 && done ? 'completed' : 'pending';
          return Response.json({ items: [row('old', status)], selected: null, next: null });
        }
        throw Error('unexpected ' + url);
      }),
    );
    render(
      <QueryClientProvider client={client}>
        <GlobalJobTracker>
          <TaskCenter />
        </GlobalJobTracker>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(reads).toBe(2));
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['job-overview'] });
    });
    if (done) await waitFor(() => expect(streams).toHaveLength(1));
    else expect(await screen.findByText('Waiting for a worker.')).toBeTruthy();
    await act(async () => {
      await new Promise((done) => setTimeout(done, 10));
    });
    expect(client.getQueryState(['job-overview'])?.error).toBeNull();
    expect(reads).toBe(2);
  },
);

it.each(['center', 'overview'])(
  '首批 %s 先返回，任务可能刚投递或已结束，空列表不能遗漏顶栏可见记录',
  async (first) => {
    let unblock!: () => void;
    const wait = new Promise<void>((done) => {
      unblock = done;
    });
    const pending = row('posted', 'pending');
    const done = row('brief', 'completed');
    let reads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/subjects') return Response.json([]);
        if (url.endsWith('view=overview')) {
          if (first === 'center') await wait;
          return Response.json({ active: [pending], recent: [done], attention: [] });
        }
        if (url.startsWith('/api/jobs?view=center')) {
          const empty = ++reads === 1;
          if (first === 'overview' && empty) await wait;
          return Response.json({ items: empty ? [] : [pending, done], selected: null, next: null });
        }
        throw Error(url);
      }),
    );
    render(
      <QueryClientProvider client={client}>
        <GlobalJobTracker>
          <TaskCenter />
        </GlobalJobTracker>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(
        client.getQueryData(first === 'center' ? ['task-center', 'all', '', '', undefined] : ['job-overview']),
      ).toBeDefined(),
    );
    expect(reads).toBe(1);
    await act(async () => unblock());
    await screen.findByRole('button', { name: /posted.md/ });
    expect(button(/brief.md/)).toBeTruthy();
    expect(reads).toBe(2);
  },
);

it.each(['cancelled', 'completed', 'missing'] as const)(
  '补查中的旧失败变为 %s，同步刷新当前列表且不重复',
  async (next) => {
    let older: TaskSummary | undefined = row('older', 'pending');
    let reads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/subjects') return Response.json([]);
        if (url.endsWith('view=overview'))
          return Response.json({
            active: older?.status === 'pending' ? [older] : [],
            recent: [],
            attention: [],
          });
        if (url.includes('view=tracked&id=older')) return Response.json(older ? [older] : []);
        if (url.startsWith('/api/jobs?view=center')) {
          reads++;
          return Response.json({ items: older ? [older] : [], selected: null, next: null });
        }
        throw Error(url);
      }),
    );
    const update = async () => {
      await act(async () => {
        await client.invalidateQueries({ queryKey: ['job-overview'] });
      });
    };
    render(
      <QueryClientProvider client={client}>
        <GlobalJobTracker>
          <TaskCenter />
        </GlobalJobTracker>
      </QueryClientProvider>,
    );
    await screen.findByText('Waiting for a worker.');
    await waitFor(() => expect(client.getQueryData(['job-overview'])).toBeDefined());
    older = row('older', 'failed');
    await update();
    await waitFor(() => expect(detail().getByText('Failed')).toBeTruthy());
    expect(reads).toBe(2);
    older = next === 'missing' ? undefined : row('older', next);
    await update();
    await waitFor(() => expect(reads).toBe(3));
    await waitFor(() => expect(screen.queryByText('Retry task')).toBeNull());
    if (next === 'missing') expect(screen.queryByRole('button', { name: /older.md/ })).toBeNull();
    else expect(detail().getByText(next === 'completed' ? 'Completed' : 'Cancelled')).toBeTruthy();
    await update();
    expect(reads).toBe(3);
  },
);

it('摘要校准尊重筛选、提交时间、同毫秒编号和指定的更早任务', () => {
  const status = 'active' as const;
  const filter = { subject: 'b', status, q: '健康检查' };
  const boundary = row('b', 'pending', 'lint');
  const earlier = row('a', 'pending', 'lint');
  const newer = row('c', 'pending', 'lint');
  const latest = [
    boundary,
    earlier,
    row('d', 'pending', 'ingest'),
    row('e', 'completed', 'lint'),
    { ...newer, subjectId: 'other' },
    { ...row('f', 'running', 'lint'), createdAt: '2026-01-01' },
  ];
  expect(taskListOutOfSync([boundary], latest, filter, boundary)).toBe(false);
  expect(taskListOutOfSync([boundary], [...latest, newer], filter, boundary)).toBe(true);
  expect(taskListOutOfSync([boundary], latest, { ...filter, pin: 'a' }, boundary)).toBe(true);
  expect(taskListOutOfSync([boundary], latest, filter)).toBe(true);
});

it('详情回放新类型并按轮次展示，研究取文按真实状态统计，历史断点使用批内最后的事件', async () => {
  pages[0].items = [row('import', 'completed', 'research-import')];
  mount();
  await screen.findByRole('region', { name: 'Task details' });
  const events = [
    { id: '1', type: 'research-import:candidate-failed', data: { message: 'Previous attempt' } },
    { id: '2', type: 'job:retrying', data: { message: 'Retrying' } },
    { id: '3', type: 'research-import:fetching', data: { message: 'Reading candidate' } },
    { id: '4', type: 'custom:future', data: { message: 'Future step', data: { skillId: 42 } } },
  ];
  latest().emit('job:history', { events }, '4');
  expect(detail().getByText('Reading candidate')).toBeTruthy();
  expect(detail().getByText('Future step')).toBeTruthy();
  expect(detail().queryByText('Previous attempt')).toBeNull();
  const deliveries = ['fetched', 'failed', 'auth-required', 'failed', 'skipped'].map((status) => ({
    status,
    candidateId: 'private-id',
  }));
  latest().emit('job:completed', { resultJson: JSON.stringify({ deliveries }) }, 'final');
  expect(detail().getByText(/Import records · 5/)).toBeTruthy();
  for (const label of ['fetched · 1', 'failed · 2', 'login required · 1', 'skipped · 1'])
    expect(detail().getByText(label)).toBeTruthy();
  expect(detail().queryByText(/private-id/)).toBeNull();
  click('View log');
  const modal = within(await screen.findByRole('dialog'));
  expect(modal.getByText('Previous attempt')).toBeTruthy();
  expect(modal.getByText('Log · 4')).toBeTruthy();
  expect(streams).toHaveLength(1);
});

it('研究取文的未知或损坏记录不能报成成功或隐藏', async () => {
  pages[0].items = [row('import', 'completed', 'research-import')];
  mount();
  await screen.findByRole('region', { name: 'Task details' });
  latest().emit(
    'job:completed',
    { resultJson: JSON.stringify({ deliveries: [{ status: 'completed' }, { status: 'new-unknown' }, null] }) },
    'final',
  );
  expect(detail().getByText('completed · 1')).toBeTruthy();
  expect(detail().getByText('Unknown · 2')).toBeTruthy();
});

it('仅列表捕捉到的短暂重试在摘要两次都看不到时仍跟到终态，随后停止按 ID 查询', async () => {
  let status: TaskSummary['status'] = 'pending';
  let reads = 0;
  let tracked = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/subjects') return Response.json([]);
      if (url.endsWith('view=overview')) return Response.json({ active: [], recent: [], attention: [] });
      if (url.includes('view=tracked&id=older')) {
        tracked++;
        return Response.json([row('older', status)]);
      }
      if (url.startsWith('/api/jobs?view=center')) {
        reads++;
        return Response.json({ items: [row('older', status)], selected: null, next: null });
      }
      throw Error(url);
    }),
  );
  render(
    <QueryClientProvider client={client}>
      <GlobalJobTracker>
        <TaskCenter />
      </GlobalJobTracker>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(reads).toBe(2));
  expect(screen.getByText('Waiting for a worker.')).toBeTruthy();
  expect(streams).toHaveLength(0);
  status = 'completed';
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['job-overview'] });
  });
  await waitFor(() => expect(detail().getByText('Completed')).toBeTruthy());
  expect(streams).toHaveLength(1);
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['job-overview'] });
  });
  expect(tracked).toBe(1);
  expect(reads).toBe(3);
});

it('旧失败的补查在任务页第一批读取期间变为取消，迟到的失败响应不能把旧入口放回去', async () => {
  let pending = true;
  let cancelled = false;
  let reads = 0;
  let unblock!: () => void;
  const wait = new Promise<void>((done) => {
    unblock = done;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/subjects') return Response.json([]);
      if (url.endsWith('view=overview'))
        return Response.json({ active: pending ? [row('older', 'pending')] : [], recent: [], attention: [] });
      if (url.includes('view=tracked&id=older'))
        return Response.json([row('older', cancelled ? 'cancelled' : 'failed')]);
      if (url.startsWith('/api/jobs?view=center')) {
        const status = cancelled ? 'cancelled' : 'failed';
        if (++reads === 1) await wait;
        return Response.json({ items: [row('older', status)], selected: null, next: null });
      }
      throw Error(url);
    }),
  );
  const update = async () => {
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['job-overview'] });
    });
  };
  const page = (show: boolean) => (
    <QueryClientProvider client={client}>
      <GlobalJobTracker>{show && <TaskCenter />}</GlobalJobTracker>
    </QueryClientProvider>
  );
  const view = render(page(false));
  await waitFor(() => expect(client.getQueryData(['job-overview'])).toBeDefined());
  pending = false;
  await update();
  await waitFor(() =>
    expect(client.getQueryData<{ recovered: TaskSummary[] }>(['job-overview'])?.recovered[0]?.status).toBe(
      'failed',
    ),
  );
  await act(async () => {
    await new Promise((done) => setTimeout(done, 10));
  });
  view.rerender(page(true));
  await waitFor(() => expect(reads).toBe(1));
  cancelled = true;
  await update();
  await waitFor(() =>
    expect(client.getQueryData<{ recovered: TaskSummary[] }>(['job-overview'])?.recovered[0]?.status).toBe(
      'cancelled',
    ),
  );
  await act(async () => {
    await new Promise((done) => setTimeout(done, 10));
    unblock();
  });
  await waitFor(() => expect(detail().getByText('Cancelled')).toBeTruthy());
  expect(screen.queryByText('Retry task')).toBeNull();
  expect(reads).toBe(2);
});

it.each([
  ['failed', false],
  ['completed', false],
  ['failed', true],
  ['completed', true],
] as const)('纠正列表时请求较慢，不能再次提醒同一个 %s 或重启读取，交错返回 %s', async (outcome, overlap) => {
  let onSecond!: () => void, onTracked!: () => void;
  const second = new Promise<void>((resolve) => {
    onSecond = resolve;
  });
  const tracked = new Promise<void>((resolve) => {
    onTracked = resolve;
  });
  let checking = false;
  const { useTaskActivity } = await import('@/components/shared/global-job-tracker');
  const entry = row('illustration', 'pending', 'image-insert');
  let unblock!: () => void;
  const wait = new Promise<void>((done) => {
    unblock = done;
  });
  let reads = 0;
  router.refresh.mockClear();
  function Notice() {
    const { notice, dismiss } = useTaskActivity();
    return notice ? <button onClick={dismiss}>dismiss {notice.status}</button> : null;
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/subjects') return Response.json([]);
      if (url.endsWith('view=overview')) return Response.json({ active: [], recent: [], attention: [] });
      if (url.includes('view=tracked&id=illustration')) {
        checking = true;
        if (overlap) await tracked;
        return Response.json([{ ...entry, status: outcome }]);
      }
      if (url.startsWith('/api/jobs?view=center')) {
        const late = ++reads >= 3;
        if (overlap && reads === 2) await second;
        if (late) await wait;
        return Response.json({
          items: [late ? { ...entry, status: outcome } : entry],
          selected: null,
          next: null,
        });
      }
      throw Error(url);
    }),
  );
  const update = async () => {
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['job-overview'] });
      await new Promise((done) => setTimeout(done, 10));
    });
  };
  render(
    <QueryClientProvider client={client}>
      <GlobalJobTracker>
        <TaskCenter />
        <Notice />
      </GlobalJobTracker>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(reads).toBe(2));
  if (overlap) {
    const request = client.invalidateQueries({ queryKey: ['job-overview'] });
    await waitFor(() => expect(checking).toBe(true));
    await act(async () => onSecond());
    await waitFor(() => expect(client.isFetching({ queryKey: ['task-center'] })).toBe(0));
    await act(async () => {
      onTracked();
      await request;
    });
  } else await update();
  fireEvent.click(await screen.findByText('dismiss ' + outcome));
  expect(reads).toBe(3);
  try {
    await update();
    await update();
    expect(screen.queryByText('dismiss ' + outcome)).toBeNull();
    expect(router.refresh).toHaveBeenCalledTimes(outcome === 'completed' ? 1 : 0);
    expect(reads).toBe(3);
  } finally {
    await act(async () => unblock());
  }
  await waitFor(() => expect(screen.queryByText('Waiting for a worker.')).toBeNull());
});
