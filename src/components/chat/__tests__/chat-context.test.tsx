// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import { ChatInterface } from '../chat-interface';

const path = vi.hoisted(() => vi.fn(() => '/'));
vi.mock('next/navigation', () => ({ usePathname: path, useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  useUIStore.setState(useUIStore.getInitialState());
});

function mount(pathname: string) {
  path.mockReturnValue(pathname);
  useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'first' });
  const request = vi.fn(async (url: string) =>
    Response.json(url.startsWith('/api/pages/') ? { title: 'Record', content: 'Body text.' } : []));
  vi.stubGlobal('fetch', request);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ChatInterface variant="embedded" hideHeader />
    </QueryClientProvider>,
  );
  return { request, client };
}

it('编辑页的提问上下文沿用阅读 slug，避免查询 edit/ 下的错误页面', async () => {
  const { request } = mount('/wiki/edit/guides/attention');
  await waitFor(() => expect(request.mock.calls.map(([url]) => url)).toContain('/api/pages/guides/attention?subjectId=one'));
  expect(screen.getByRole('button', { name: 'Summarize this page' })).toBeTruthy();
});

it('探索页推荐针对主题的提问，不提示总结不存在的当前页面', () => {
  mount('/');
  expect(screen.getByRole('button', { name: 'What should I read first in this subject?' })).toBeTruthy();
  expect(screen.queryByText('Summarize this page')).toBeNull();
});

it('跨主题打开同 slug 页面后，不再引用原主题选区', async () => {
  mount('/wiki/shared');
  act(() => useUIStore.setState({
    pendingChatReference: { id: 'ref-one', section: 'First', text: 'Previous selection' },
  }));
  await screen.findByText(/Previous selection/);
  act(() => useUIStore.getState().setCurrentSubject({ id: 'two', slug: 'second' }));
  expect(screen.queryByText(/Previous selection/)).toBeNull();
});

const decision = (value: string) => 'event: reset-confirmation\ndata: ' + JSON.stringify({ decision: value }) + '\n\n';
const completed = 'event: done\ndata: {"conversationId":"previous"}\n\n';

function submit(question: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: question } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
}

async function pendingConfirmation() {
  mount('/');
  let resolve!: (response: Response) => void;
  const delayed = new Promise<Response>((accept) => { resolve = accept; });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(decision('requested')))
    .mockReturnValueOnce(delayed)
    .mockImplementation(async () => Response.json([]));
  vi.stubGlobal('fetch', fetch);
  submit('Reset my subject');
  await screen.findByRole('button', { name: 'Send' });
  submit('Confirm');
  expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toMatchObject({
    subjectId: 'one', intentContext: 'reset-confirmation',
  });
  return { fetch, resolve };
}

it('切换主题后即使旧请求忽略 abort 并送达确认，也不会重置新主题或恢复旧会话', async () => {
  const { fetch, resolve } = await pendingConfirmation();
  act(() => useUIStore.getState().setCurrentSubject({ id: 'two', slug: 'second' }));
  await act(async () => { resolve(new Response(decision('confirm') + completed)); });
  expect(fetch.mock.calls.filter(([url]) => url === '/api/reset').map(([,init]) => init?.body)).toEqual([]);
  expect(useUIStore.getState().currentConversationId).toBeNull();
  expect(fetch.mock.calls[1][1]?.signal?.aborted).toBe(true);
  expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();
});

it('确认仍在原主题且请求有效时，仅针对原主题提交一次', async () => {
  const { fetch, resolve } = await pendingConfirmation();
  await act(async () => { resolve(new Response(decision('confirm') + completed)); });
  expect(fetch.mock.calls.filter(([url]) => url === '/api/reset').map(([,init]) => JSON.parse(String(init?.body))))
    .toEqual([{ subjectId: 'one' }]);
  expect(useUIStore.getState().currentConversationId).toBe('previous');
});

it('离开主题再回来，不会让旧确认覆盖新请求的停止按钮', async () => {
  const { fetch, resolve } = await pendingConfirmation();
  act(() => useUIStore.getState().setCurrentSubject({ id: 'two', slug: 'second' }));
  act(() => useUIStore.getState().setCurrentSubject({ id: 'one', slug: 'first' }));
  fetch.mockReturnValueOnce(new Promise<Response>(() => {}));
  submit('Another question');
  await act(async () => { resolve(new Response(decision('confirm') + completed)); });
  expect(screen.getByRole('button', { name: 'Stop generating' })).toBeTruthy();
  expect(useUIStore.getState().currentConversationId).toBeNull();
  expect(fetch.mock.calls.some(([url]) => url === '/api/reset')).toBe(false);
});

it('先打开问答时，详情接口失败不能将 null 缓存成成功的阅读上下文', async () => {
  const { client, request } = mount('/');
  request.mockImplementation(async (url) => url.startsWith('/api/pages/')
    ? new Response('unavailable', { status: 503 }) : Response.json([]));
  path.mockReturnValue('/wiki/shared');
  act(() => useUIStore.getState().setCurrentSubject({ id: 'two', slug: 'second' }));
  await waitFor(() => expect(client.getQueryState(['page-detail', 'two', 'shared'])?.fetchStatus).toBe('idle'));
  expect(client.getQueryState(['page-detail', 'two', 'shared'])?.status).toBe('error');
});

it('在读取确认流期间切主题会关闭读取器，不在取消引起的流结束后提交动作', async () => {
  const { fetch, resolve } = await pendingConfirmation();
  const cancel = vi.fn();
  await act(async () => {
    resolve(new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode(decision('confirm'))); },
      cancel,
    })));
  });
  await act(async () => { useUIStore.getState().setCurrentSubject({ id: 'two', slug: 'second' }); });
  expect(cancel).toHaveBeenCalledOnce();
  expect(fetch.mock.calls.some(([url]) => url === '/api/reset')).toBe(false);
});

it('没有章节的追问使用本地化选文标签，保留完整批注可供核对', async () => {
  mount('/wiki/shared');
  act(() =>
    useUIStore
      .getState()
      .askAboutSelection({ section: null, text: 'Words from selection and the attached note' }),
  );
  const ref = await screen.findByText(/Words from selection/);
  expect(ref.textContent).toMatch(/Text selection/);
  expect(ref.title).toBe('Words from selection and the attached note');
});

const textarea = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const write = (text: string) => fireEvent.change(textarea(), { target: { value: text } });
const ask = () => useUIStore.getState();
function captureQuery() {
  const queries: Record<string, unknown>[] = [];
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/query') {
      queries.push(JSON.parse(String(init?.body)));
      return new Response(completed);
    }
    if (url.startsWith('/api/pages/')) return Response.json({ title: 'New article', content: 'More material' });
    if (url.startsWith('/api/conversations/')) return Response.json({ messages: [] });
    return Response.json([]);
  });
  vi.stubGlobal('fetch', request);
  return queries;
}

it('同主题跨文章保留选段，移除当前页后只发送已明确选择的出处，不给新文章选区权限', async () => {
  mount('/wiki/first-page');
  const requests = captureQuery();
  await screen.findByRole('button', { name: 'Remove current page' });
  act(() =>
    ask().askAboutSelection({
      section: null,
      text: 'Passage one',
      selection: { quote: 'Passage one', section: null, blockStart: 4, blockEnd: 18 },
    }),
  );
  await screen.findByText(/Passage one/);
  path.mockReturnValue('/wiki/next');
  act(() =>
    ask().askAboutSelection({
      section: null,
      text: 'Same file text',
      source: { id: 'paper', title: 'Paper.md' },
    }),
  );
  await screen.findByText(/Same file text/);
  expect(screen.getAllByRole('button', { name: 'Remove reference' })).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Remove current page' }));
  expect(screen.getByRole('button', { name: 'Attach current page' })).toBeTruthy();
  submit('Compare');
  expect(requests[0]).not.toHaveProperty('pageSlug');
  expect(requests[0]).not.toHaveProperty('selection');
  expect(requests[0].messageReferences).toEqual([
    { pageSlug: 'first-page', section: null, excerpt: 'Passage one' },
    { sourceId: 'paper', section: null, excerpt: 'Same file text' },
  ]);
  expect(requests[0].question).toContain('Paper.md');
  expect(requests[0].question).not.toContain('New article');
  await screen.findByRole('button', { name: 'Send' });
});

it('当前页可重新附加，取消的引用不进请求，选区只在原文生效', async () => {
  mount('/wiki/first-page');
  const requests = captureQuery();
  const selection = { quote: 'A full block', section: 'Heading', blockStart: 5, blockEnd: 20 };
  act(() => ask().askAboutSelection({ section: 'Heading', text: selection.quote, selection }));
  act(() =>
    ask().askAboutSelection({ section: null, text: 'Remove me', source: { id: 'paper', title: 'Doc' } }),
  );
  const refs = await screen.findAllByRole('button', { name: 'Remove reference' });
  fireEvent.click(refs[1]);
  fireEvent.click(screen.getByRole('button', { name: 'Remove current page' }));
  fireEvent.click(screen.getByRole('button', { name: 'Attach current page' }));
  submit('Why');
  expect(requests[0]).toMatchObject({ pageSlug: 'first-page', selection });
  expect(JSON.stringify(requests[0])).not.toContain('Remove me');
  await screen.findByRole('button', { name: 'Send' });
});

it('搜索问题只追加一次，切主题与重新挂载后恢复本主题草稿和引用，不提前提问', async () => {
  mount('/wiki/shared');
  const requests = captureQuery();
  write('Draft');
  act(() => ask().askAboutSearch('Search question'));
  expect(textarea().value).toBe('Draft\nSearch question');
  expect(ask().pendingChatQuestion).toBeNull();
  act(() => ask().askAboutSelection({ section: 'Chapter', text: 'Local excerpt' }));
  act(() => ask().setCurrentSubject({ id: 'two', slug: 'second' }));
  expect(textarea().value).toBe('');
  expect(screen.queryByText(/Local excerpt/)).toBeNull();
  write('Other');
  act(() => ask().setCurrentSubject({ id: 'one', slug: 'first' }));
  expect(textarea().value).toBe('Draft\nSearch question');
  expect(screen.getByText(/Local excerpt/)).toBeTruthy();
  expect(requests).toHaveLength(0);
  cleanup();
  mount('/wiki/new-page');
  expect(textarea().value).toBe('Draft\nSearch question');
  expect(screen.getByText(/Local excerpt/)).toBeTruthy();
});

it('输入下一问时首轮流结束，草稿随新会话号迁移，切换会话不串草稿', async () => {
  mount('/');
  let finish!: (r: Response) => void;
  const response = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url === '/api/query'
        ? response
        : Response.json(url.startsWith('/api/conversations/') ? { messages: [] } : []),
    ),
  );
  submit('Begin');
  write('Question two');
  await act(async () => finish(new Response(completed)));
  expect(ask().currentConversationId).toBe('previous');
  expect(textarea().value).toBe('Question two');
  act(() => ask().setCurrentConversation('another'));
  expect(textarea().value).toBe('');
  write('Something else');
  act(() => ask().setCurrentConversation('previous'));
  expect(textarea().value).toBe('Question two');
});

it('切换已有会话时旧请求即刻取消，迟到 done 不会把用户带回旧会话', async () => {
  mount('/');
  let finish!: (r: Response) => void;
  const delayed = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  let signal: AbortSignal | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/query') {
        signal = init?.signal ?? undefined;
        return delayed;
      }
      return Response.json(url.startsWith('/api/conversations/') ? { messages: [] } : []);
    }),
  );
  submit('Started');
  act(() => ask().setCurrentConversation('next'));
  await act(async () => finish(new Response(completed)));
  expect(signal?.aborted).toBe(true);
  expect(ask().currentConversationId).toBe('next');
  expect(screen.queryByText('Started')).toBeNull();
});

it('A 已载入，切到 B 后未等返回又切回 A 时仍恢复消息，晚到审批不混入 A', async () => {
  mount('/');
  let finish!: (r: Response) => void;
  const delayed = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const request = vi.fn(async (url: string) => {
    if (url.startsWith('/api/conversations/A'))
      return Response.json({ messages: [{ role: 'user', content: 'Welcome back' }] });
    if (url.startsWith('/api/conversations/B')) return delayed;
    if (url.includes('conversationId=B'))
      return Response.json({
        actions: [
          { actionId: 'x', summary: 'Another decision', status: 'pending', warnings: [], affectedPages: [] },
        ],
      });
    return Response.json({ actions: [] });
  });
  vi.stubGlobal('fetch', request);
  act(() => ask().setCurrentConversation('A'));
  expect(await screen.findByText('Welcome back')).toBeTruthy();
  act(() => ask().setCurrentConversation('B'));
  expect(screen.queryByText('Welcome back')).toBeNull();
  act(() => ask().setCurrentConversation('A'));
  await act(async () => finish(Response.json({ messages: [{ role: 'user', content: 'B only' }] })));
  expect(screen.queryByText('B only')).toBeNull();
  expect(screen.queryByText('Another decision')).toBeNull();
  expect(await screen.findByText('Welcome back')).toBeTruthy();
});

it('恢复期间允许先写草稿，按 Enter 不会让历史响应覆盖新消息；读取失败可原位重试', async () => {
  mount('/');
  let finish!: (r: Response) => void;
  const delayed = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  let first = true;
  const request = vi.fn(async (url: string) => {
    if (url.startsWith('/api/conversations/A')) {
      if (first) {
        first = false;
        return delayed;
      }
      return Response.json({ messages: [{ role: 'user', content: 'Ready now' }] });
    }
    return Response.json({ actions: [] });
  });
  vi.stubGlobal('fetch', request);
  act(() => ask().setCurrentConversation('A'));
  write('Keep my question');
  fireEvent.keyDown(textarea(), { key: 'Enter' });
  expect(request.mock.calls.some(([url]) => url === '/api/query')).toBe(false);
  await act(async () => finish(new Response(null, { status: 503 })));
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  await screen.findByText('Ready now');
  expect(textarea().value).toBe('Keep my question');
  expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false);
});

it('引用的来源已删除而请求被拒绝时，保留原问题和可移除的引用，方便修正重发', async () => {
  mount('/');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json(
        { error: 'Referenced source is unavailable', code: 'REFERENCE_UNAVAILABLE' },
        { status: 400 },
      ),
    ),
  );
  act(() =>
    ask().askAboutSelection({ text: 'Stale quote', section: null, source: { id: 'removed', title: 'File' } }),
  );
  submit('Please help');
  await screen.findByRole('button', { name: 'Send' });
  expect(textarea().value).toBe('Please help');
  expect(screen.getByRole('button', { name: 'Remove reference' })).toBeTruthy();
});

it('其它 400 不误报来源已删除，也保留未成功提交的文字', async () => {
  mount('/');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ error: 'Invalid request body' }, { status: 400 })),
  );
  act(() =>
    ask().askAboutSelection({ text: 'Current quote', section: null, source: { id: 'live', title: 'File' } }),
  );
  submit('Test question');
  await screen.findByRole('button', { name: 'Send' });
  expect(screen.queryByText(/reference.+unavailable/i)).toBeNull();
  expect(textarea().value).toBe('Test question');
});
