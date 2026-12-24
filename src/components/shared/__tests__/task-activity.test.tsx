// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TaskSummary, TaskOverview } from '@/lib/contracts';
import { useUIStore } from '@/stores/ui-store';
import { GlobalJobTracker, refreshTasks } from '../global-job-tracker';
import { JobsPanel } from '../jobs-panel';
import { useTrackedIngest } from '@/hooks/use-tracked-ingest';
import { dispatchJobStarted } from '@/lib/job-started-event';

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/' }));
const request = vi.fn<typeof fetch>();
let overview: TaskOverview, client: QueryClient;
const live: EventTarget[] = [];
const streams: string[] = [];
const row = (
  id: string,
  status: TaskSummary['status'] = 'pending',
  type: TaskSummary['type'] = 'ingest',
): TaskSummary => ({
  id,
  type,
  status,
  attemptCount: 1,
  createdAt: '2026-12-17',
  startedAt: null,
  completedAt: null,
  label: id + '.md',
  subjectId: 'a',
  subjectName: 'AI',
  subjectSlug: 'ml',
  requiresAuth: false,
});
function Dashboard() {
  const { jobId, queued, status, phase, events } = useTrackedIngest();
  return (
    <span data-testid="activity" data-status={status} data-phase={phase} data-events={events.length}>
      {jobId} {queued ? 'queued' : 'live'}
    </span>
  );
}
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  streams.length = 0;
  live.length = 0;
  useUIStore.setState({ ...useUIStore.getInitialState(), currentSubjectId: 'a' });
  overview = { active: [], recent: [], attention: [] };
  vi.stubGlobal(
    'EventSource',
    class extends EventTarget {
      constructor(url: string) {
        super();
        live.push(this);
        streams.push(url);
      }
      close() {}
    },
  );
  vi.stubGlobal(
    'fetch',
    request.mockReset().mockImplementation(async (path) => {
      if (String(path) === '/api/jobs?view=overview') return Response.json(overview);
      if (String(path).startsWith('/api/jobs?view=tracked'))
        return Response.json([row('fast', 'completed', 'image-insert')]);
      throw Error('unexpected ' + path);
    }),
  );
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
function mount(quiet = false) {
  return render(
    <QueryClientProvider client={client}>
      <GlobalJobTracker>
        <JobsPanel quiet={quiet} />
        <Dashboard />
      </GlobalJobTracker>
    </QueryClientProvider>,
  );
}
async function update() {
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['job-overview'] });
  });
}

it('顶栏和首页共享一次摘要，排队不建 SSE，选中查看才进任务页，Esc 恢复焦点', async () => {
  overview.active = [row('a1')];
  overview.recent = [row('finished', 'completed')];
  mount();
  const entry = await screen.findByRole('button', { name: 'Task center' });
  await waitFor(() => expect(screen.getByTestId('activity').textContent).toContain('a1 queued'));
  expect(request).toHaveBeenCalledTimes(1);
  expect(streams).toEqual([]);
  entry.focus();
  fireEvent.click(entry);
  const pop = await screen.findByRole('dialog', { name: 'Task center' });
  const target = within(pop).getByRole('link', { name: /a1.md/ });
  expect(target.getAttribute('href')).toBe('/tasks?task=a1');
  expect(within(pop).getByRole('link', { name: 'All tasks' }).getAttribute('href')).toBe('/tasks');
  fireEvent.keyDown(target, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(within(pop).getByRole('link', { name: /finished.md/ }));
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(document.activeElement).toBe(entry);
  expect(streams).toEqual([]);
  overview.active = [row('a1', 'running')];
  await update();
  await waitFor(() => expect(streams).toEqual(['/api/jobs/a1/events']));
});

it('只提醒本次追踪到的失败，后台成功不会覆盖失败，点开可回看，取消不报错', async () => {
  overview.active = [row('new'), row('stop')];
  overview.recent = [row('historical', 'failed')];
  mount();
  await screen.findByText(/new queued/);
  expect(screen.queryByRole('alert')).toBeNull();
  overview = { active: [row('done')], recent: [row('stop', 'cancelled'), row('new', 'failed')], attention: [] };
  await update();
  expect((await screen.findByRole('alert')).textContent).toContain('new.md');
  overview = { active: [], recent: [row('done', 'completed'), row('new', 'failed')], attention: [] };
  await update();
  expect(screen.getByRole('alert').textContent).toContain('new.md');
  fireEvent.click(screen.getByRole('button', { name: 'Task center' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect((await screen.findByRole('dialog')).textContent).toContain('new.md');
});

it('专注模式不弹日常提醒，失败入口仍在。短任务即使已离开最近八条也刷新一次页面', async () => {
  overview.active = [row('fast', 'pending', 'image-insert')];
  mount(true);
  await waitFor(() => expect(client.getQueryData(['job-overview'])).toBeDefined());
  overview = { active: [], recent: [], attention: [] };
  await update();
  await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
  expect(request.mock.calls.some(([url]) => String(url).includes('view=tracked&id=fast'))).toBe(true);
  expect(streams).toEqual([]);
  expect(screen.queryByRole('status')).toBeNull();
  await update();
  expect(router.refresh).toHaveBeenCalledTimes(1);
  overview.active = [row('critical')];
  await update();
  await screen.findByText(/critical queued/);
  overview.active = [];
  overview.recent = [row('critical', 'failed')];
  await update();
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Task center' }).getAttribute('data-attention')).toBe('true'),
  );
  expect(screen.queryByRole('alert')).toBeNull();
});

it('新投递任务立即刷新，高优先级待授权记录去重，弹层最多五条，不发恢复指令', async () => {
  mount();
  await waitFor(() => expect(client.getQueryData(['job-overview'])).toBeDefined());
  const need = { ...row('auth', 'failed'), requiresAuth: true };
  overview = {
    active: [row('one')],
    recent: [need, ...Array.from({ length: 6 }, (_, i) => row('d' + i, 'completed'))],
    attention: [need],
  };
  act(() => dispatchJobStarted({ jobId: 'one', type: 'ingest', queueStatus: 'pending', label: 'one.md' }));
  await screen.findByText(/one queued/);
  fireEvent.click(screen.getByRole('button', { name: 'Task center' }));
  const pop = await screen.findByRole('dialog');
  expect(within(pop).getAllByRole('link')).toHaveLength(6);
  expect(within(pop).getAllByText('auth.md')).toHaveLength(1);
  expect(within(pop).getByText('Sign-in required')).toBeTruthy();
  expect(request.mock.calls.every(([, options]) => !options?.method || options.method === 'GET')).toBe(true);
});

it('重试中的历史失败不引发首页误报或重复轮询，最终标记才刷新摘要', async () => {
  overview.active = [row('live', 'running')];
  mount();
  await waitFor(() => expect(streams.length).toBe(1));
  const emit = (lastEventId: string) =>
    act(() => {
      live.at(-1)!.dispatchEvent(new MessageEvent('job:failed', { lastEventId, data: '{}' }));
    });
  emit('old');
  expect(screen.getByTestId('activity').dataset.status).toBe('streaming');
  expect(request).toHaveBeenCalledTimes(1);
  overview = { active: [], recent: [row('live', 'failed')], attention: [] };
  emit('final');
  await screen.findByRole('alert');
  expect(request).toHaveBeenCalledTimes(2);
});

it('排队任务开始、外部重试、外部终结只在摘要变化时刷新任务列表，取消后的旧失败提示收回', async () => {
  overview.active = [row('other', 'pending', 'lint')];
  mount();
  await waitFor(() => expect(client.getQueryData(['job-overview'])).toBeDefined());
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const refreshes = () => invalidate.mock.calls.filter(([op]) => op?.queryKey?.[0] === 'task-center').length;
  await update();
  expect(refreshes()).toBe(0);
  overview.active = [row('other', 'running', 'lint')];
  await update();
  await waitFor(() => expect(refreshes()).toBe(1));
  await update();
  expect(refreshes()).toBe(1);
  overview = { active: [], recent: [row('other', 'failed', 'lint')], attention: [] };
  await update();
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(refreshes()).toBe(2);
  overview.recent = [row('other', 'cancelled', 'lint')];
  await update();
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(refreshes()).toBe(3);
  overview.active = [row('other', 'pending', 'lint')];
  overview.recent = [];
  await update();
  await waitFor(() => expect(refreshes()).toBe(4));
});

it('超过五个任务时，点失败提示对应的顶栏入口仍能找到该失败，并保留实时摘要', async () => {
  const backlog = Array.from({ length: 6 }, (_, i) => row('later' + i, 'pending', 'lint'));
  overview.active = [row('early'), ...backlog];
  mount(true);
  await screen.findByText(/early queued/);
  overview = { active: backlog, recent: [row('early', 'failed')], attention: [] };
  await update();
  const entry = screen.getByRole('button', { name: 'Task center' });
  await waitFor(() => expect(entry.getAttribute('data-attention')).toBe('true'));
  fireEvent.click(entry);
  const pop = await screen.findByRole('dialog');
  expect(within(pop).getAllByRole('link')[0].getAttribute('href')).toBe('/tasks?task=early');
  expect(within(pop).getAllByRole('link')).toHaveLength(6);
});

it('同一次主动刷新只触发一次列表读取，变更发生在近期列表之外也刷新一次', async () => {
  overview.active = [row('cancel-me', 'pending', 'lint')];
  mount();
  await waitFor(() => expect(client.getQueryData(['job-overview'])).toBeDefined());
  const updated = vi.spyOn(client, 'invalidateQueries');
  const count = () => updated.mock.calls.filter(([op]) => op?.queryKey?.[0] === 'task-center').length;
  overview = { active: [], recent: [row('cancel-me', 'cancelled', 'lint')], attention: [] };
  await act(async () => {
    await refreshTasks(client);
  });
  await waitFor(() => expect(client.getQueryData<TaskOverview>(['job-overview'])?.active.length).toBe(0));
  await act(async () => {
    await new Promise((done) => setTimeout(done, 10));
  });
  expect(count()).toBe(1);
  await act(async () => {
    await refreshTasks(client);
  });
  expect(count()).toBe(2);
});

it('失败提示离开最近八条后被其他窗口取消，补查后收回提示且不再追踪', async () => {
  let cancelled = false;
  request.mockImplementation(async (path) => {
    if (String(path) === '/api/jobs?view=overview') return Response.json(overview);
    if (String(path) === '/api/jobs?view=tracked&id=older')
      return Response.json([row('older', cancelled ? 'cancelled' : 'failed')]);
    throw Error('unexpected ' + path);
  });
  overview.active = [row('older')];
  mount();
  await screen.findByText(/older queued/);
  overview = { active: [], recent: [], attention: [] };
  await update();
  expect((await screen.findByRole('alert')).textContent).toContain('older.md');
  await update();
  expect(screen.getByRole('alert')).toBeTruthy();
  cancelled = true;
  await update();
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  request.mockClear();
  await update();
  expect(request).toHaveBeenCalledTimes(1);
});

it('两次摘要请求之间重新启动的旧任务继续追踪，最终只反馈本轮一次', async () => {
  let status: TaskSummary['status'] = 'failed';
  request.mockImplementation(async (path) => {
    if (String(path) === '/api/jobs?view=overview') return Response.json(overview);
    if (String(path) === '/api/jobs?view=tracked&id=older')
      return Response.json([row('older', status, 'image-insert')]);
    throw Error('unexpected ' + path);
  });
  overview.active = [row('older')];
  mount();
  await screen.findByText(/older queued/);
  overview = { active: [], recent: [], attention: [] };
  await update();
  await screen.findByRole('alert');
  status = 'running';
  await update();
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  status = 'completed';
  await update();
  await waitFor(() => expect(router.refresh).toHaveBeenCalledOnce());
  await update();
  expect(router.refresh).toHaveBeenCalledOnce();
});

it('同一个任务第二次执行失败仍会提醒，旧轮次不会因再次出现而重复提醒', async () => {
  let firstSeen = false;
  overview.active = [row('again')];
  mount();
  await screen.findByText(/again queued/);
  for (const attempt of [1, 1, 2]) {
    const next = { ...row('again', 'running'), attemptCount: attempt };
    overview = { active: [next], recent: [], attention: [] };
    await update();
    await waitFor(() =>
      expect(client.getQueryData<TaskOverview>(['job-overview'])?.active[0].attemptCount).toBe(attempt),
    );
    await act(async () => {
      await new Promise((done) => setTimeout(done, 10));
    });
    overview = { active: [], recent: [{ ...next, status: 'failed' }], attention: [] };
    await update();
    await act(async () => {
      await new Promise((done) => setTimeout(done, 10));
    });
    if (attempt === 1 && firstSeen) {
      expect(screen.queryByRole('alert')).toBeNull();
      continue;
    }
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('again.md');
    fireEvent.click(within(alert).getByRole('button'));
    firstSeen = true;
  }
});

it('后台任务菜单显示真实初稿数，点进具体采集，不新建 SSE', async () => {
  overview.active = [{ ...row('studio', 'running'), ingestProgress: { written: 2, total: 4 } }];
  mount();
  await screen.findByText(/studio live/);
  fireEvent.click(screen.getByRole('button', { name: 'Task center' }));
  const pop = await screen.findByRole('dialog');
  expect(
    within(pop)
      .getByRole('link', { name: /2.*4.*drafts/i })
      .getAttribute('href'),
  ).toBe('/ingest?task=studio');
});
it('完成通知提供本标签页仍有效的首读链接，标题仍回到采集', async () => {
  const key = 'weftwise:ingest:first:a:pinned';
  sessionStorage.setItem(key, 'chosen');
  try {
    overview.active = [row('pinned')];
    mount();
    await screen.findByText(/pinned queued/);
    const original = request.getMockImplementation()!;
    request.mockImplementation(async (path, ...rest) =>
      String(path).includes('/pinned/preview?')
        ? Response.json({ status: 'completed', pages: [{ slug: 'chosen' }] })
        : original(path, ...rest),
    );
    overview = { active: [], attention: [], recent: [row('pinned', 'completed')] };
    await update();
    expect((await screen.findByRole('link', { name: 'Start reading' })).getAttribute('href')).toBe(
      '/wiki/chosen?s=ml',
    );
    expect(screen.getByRole('link', { name: /pinned.md/ }).getAttribute('href')).toBe('/ingest?task=pinned');
  } finally {
    sessionStorage.removeItem(key);
  }
});

it('重领后首页用任务轮次过滤无归属的旧小节，收到本轮信号才展示进度', async () => {
  overview.active = [{ ...row('reclaimed', 'running'), attemptCount: 2 }];
  mount();
  await waitFor(() => expect(live.length).toBe(1));
  const send = (type: string, data: Record<string, unknown>) =>
    act(() => {
      live[0].dispatchEvent(new MessageEvent(type, { lastEventId: type, data: JSON.stringify({ data }) }));
    });
  send('ingest:section', { heading: 'old' });
  expect(screen.getByTestId('activity').dataset.phase).toBe('-1');
  expect(screen.getByTestId('activity').dataset.events).toBe('0');
  send('ingest:start', { attempt: 2 });
  send('ingest:parsing', {});
  expect(screen.getByTestId('activity').dataset.phase).toBe('0');
});

it('两次轮询间完成的主题描述只刷新一次主题列表', async () => {
  client.setQueryData(['subjects'], []);
  mount();
  await waitFor(() => expect(client.getQueryData(['job-overview'])).toBeTruthy());
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  overview.recent = [row('describe', 'completed', 'subject-description')];
  await update();
  const refreshes = () => invalidate.mock.calls.filter(([options]) => options?.queryKey?.[0] === 'subjects');
  await waitFor(() => expect(refreshes()).toHaveLength(1));
  await update();
  expect(refreshes()).toHaveLength(1);
  expect(router.refresh).not.toHaveBeenCalled();
});

it('采集和轮询间的主题描述同时完成时，主题列表只刷新一次', async () => {
  overview.active = [row('collect')];
  mount();
  await screen.findByText(/collect queued/);
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  overview.active = [];
  overview.recent = [row('describe', 'completed', 'subject-description'), row('collect', 'completed')];
  await update();
  const count = (key: string) => invalidate.mock.calls.filter(([options]) => options?.queryKey?.[0] === key).length;
  await waitFor(() => expect(count('sources')).toBe(1));
  expect(count('subjects')).toBe(1);
});
