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

function mount(pathname: string, content = 'Body text.') {
  path.mockReturnValue(pathname);
  useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'first' });
  const request = vi.fn(async (url: string) =>
    Response.json(url.startsWith('/api/pages/') ? { title: 'Record', content } : []),
  );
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
  await waitFor(() =>
    expect(request.mock.calls.map(([url]) => url)).toContain('/api/pages/guides/attention?subjectId=one'),
  );
  expect(screen.getByRole('button', { name: 'Summarize this page' })).toBeTruthy();
});

it('探索页推荐针对主题的提问，不提示总结不存在的当前页面', () => {
  mount('/');
  expect(screen.getByRole('button', { name: 'What should I read first in this subject?' })).toBeTruthy();
  expect(screen.queryByText('Summarize this page')).toBeNull();
});

it('轻触引用入口后焦点留在问答内，普通 Escape 只退出引用并保留草稿', async () => {
  mount('/wiki/shared', 'Motion describes how the position of a body changes with time.');
  const field = screen.getByRole('textbox') as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: 'What is motion?' } });
  const button = screen.getByRole('button', { name: 'Reference' }) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  // WebKit 轻触按钮时不会自动聚焦。模拟默认焦点落在 body 的情形。
  fireEvent.click(button);
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement === button).toBe(true);
  fireEvent.keyDown(button, { key: 'Escape', keyCode: 229 });
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(fireEvent.keyDown(button, { key: 'Escape' })).toBe(false);
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement === field).toBe(true);
  expect(field.value).toBe('What is motion?');
});

it('跨主题打开同 slug 页面后，不再引用原主题选区', async () => {
  mount('/wiki/shared');
  act(() =>
    useUIStore.setState({
      pendingChatReference: { id: 'ref-one', section: 'First', text: 'Previous selection' },
    }),
  );
  await screen.findByText(/Previous selection/);
  act(() => useUIStore.getState().setCurrentSubject({ id: 'two', slug: 'second' }));
  expect(screen.queryByText(/Previous selection/)).toBeNull();
});

const decision = (value: string) =>
  'event: reset-confirmation\ndata: ' + JSON.stringify({ decision: value }) + '\n\n';
const completed = 'event: done\ndata: {"conversationId":"previous"}\n\n';

function submit(question: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: question } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
}

it.each(['done', 'pending-action'])('首答收到 %s 绑定会话编号时保留上翻位置，真正切换会话时才重置', async (event) => {
  const { request } = mount('/');
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  request.mockImplementation(async url => {
    if (url === '/api/query') {
      return new Response(new ReadableStream({
        start(c) {
          controller = c;
          c.enqueue(encoder.encode('event: answer-delta\ndata: {"delta":"First response"}\n\n'));
        },
      }));
    }
    if (url.startsWith('/api/conversations/')) {
      return Response.json({ messages: [{ role: 'assistant', content: 'Other conversation' }] });
    }
    return Response.json(url.startsWith('/api/pending-actions?') ? { actions: [] } : []);
  });
  submit('First question');
  await screen.findByText('First response');
  const list = () => document.querySelector<HTMLElement>('[data-ask-ai-message-list]')!;
  const original = list();
  Object.defineProperties(original, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } });
  original.scrollTop = 600;
  fireEvent.scroll(original);
  original.scrollTop = 145;
  fireEvent.scroll(original);
  await act(async () => {
    if (event === 'pending-action') {
      const card = {
        actionId: 'one', conversationId: 'first', kind: 'workflow', status: 'pending',
        operation: 'workflow-reenrich-start', summary: 'Decision', warnings: [], affectedPages: [],
      };
      controller.enqueue(encoder.encode('event: pending-action\ndata: ' + JSON.stringify(card) + '\n\n'));
    } else {
      controller.enqueue(encoder.encode('event: done\ndata: {"conversationId":"first"}\n\n'));
      controller.close();
    }
  });
  expect(useUIStore.getState().currentConversationId).toBe('first');
  await act(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  expect(list() === original).toBe(true);
  expect(list().scrollTop).toBe(145);
  act(() => useUIStore.getState().setCurrentConversation('other'));
  await screen.findByText('Other conversation');
  expect(original.isConnected).toBe(false);
  expect(screen.queryByText('First response')).toBeNull();
});

async function pendingConfirmation() {
  const { client } = mount('/');
  let resolve!: (response: Response) => void;
  const delayed = new Promise<Response>((accept) => {
    resolve = accept;
  });
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(decision('requested')))
    .mockReturnValueOnce(delayed)
    .mockImplementation(async () => Response.json([]));
  vi.stubGlobal('fetch', fetch);
  submit('Reset my subject');
  await screen.findByRole('button', { name: 'Send' });
  submit('Confirm');
  expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toMatchObject({
    subjectId: 'one',
    intentContext: 'reset-confirmation',
  });
  return { fetch, resolve, client };
}

it('切换主题后即使旧请求忽略 abort 并送达确认，也不会重置新主题或恢复旧会话', async () => {
  const { fetch, resolve } = await pendingConfirmation();
  act(() => useUIStore.getState().setCurrentSubject({ id: 'two', slug: 'second' }));
  await act(async () => {
    resolve(new Response(decision('confirm') + completed));
  });
  expect(fetch.mock.calls.filter(([url]) => url === '/api/reset').map(([, init]) => init?.body)).toEqual([]);
  expect(useUIStore.getState().currentConversationId).toBeNull();
  expect(fetch.mock.calls[1][1]?.signal?.aborted).toBe(true);
  expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();
});

it('确认仍在原主题时仅提交一次，重置成功后刷新主题列表', async () => {
  const { fetch, resolve, client } = await pendingConfirmation();
  client.setQueryData(['subjects'], [{ id: 'one', description: '旧简介' }]);
  await act(async () => {
    resolve(new Response(decision('confirm') + completed));
  });
  expect(
    fetch.mock.calls.filter(([url]) => url === '/api/reset').map(([, init]) => JSON.parse(String(init?.body))),
  ).toEqual([{ subjectId: 'one' }]);
  expect(client.getQueryState(['subjects'])?.isInvalidated).toBe(true);
  expect(useUIStore.getState().currentConversationId).toBe('previous');
});

it('离开主题再回来，不会让旧确认覆盖新请求的停止按钮', async () => {
  const { fetch, resolve } = await pendingConfirmation();
  act(() => useUIStore.getState().setCurrentSubject({ id: 'two', slug: 'second' }));
  act(() => useUIStore.getState().setCurrentSubject({ id: 'one', slug: 'first' }));
  fetch.mockReturnValueOnce(new Promise<Response>(() => {}));
  submit('Another question');
  await act(async () => {
    resolve(new Response(decision('confirm') + completed));
  });
  expect(screen.getByRole('button', { name: 'Stop generating' })).toBeTruthy();
  expect(useUIStore.getState().currentConversationId).toBeNull();
  expect(fetch.mock.calls.some(([url]) => url === '/api/reset')).toBe(false);
});

it('先打开问答时，详情接口失败不能将 null 缓存成成功的阅读上下文', async () => {
  const { client, request } = mount('/');
  request.mockImplementation(async (url) =>
    url.startsWith('/api/pages/') ? new Response('unavailable', { status: 503 }) : Response.json([]),
  );
  path.mockReturnValue('/wiki/shared');
  act(() => useUIStore.getState().setCurrentSubject({ id: 'two', slug: 'second' }));
  await waitFor(() => expect(client.getQueryState(['page-detail', 'two', 'shared'])?.fetchStatus).toBe('idle'));
  expect(client.getQueryState(['page-detail', 'two', 'shared'])?.status).toBe('error');
});

it('在读取确认流期间切主题会关闭读取器，不在取消引起的流结束后提交动作', async () => {
  const { fetch, resolve } = await pendingConfirmation();
  const cancel = vi.fn();
  await act(async () => {
    resolve(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(decision('confirm')));
          },
          cancel,
        }),
      ),
    );
  });
  await act(async () => {
    useUIStore.getState().setCurrentSubject({ id: 'two', slug: 'second' });
  });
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

it.each(['Approve', 'Reject', 'switch'])(
  '首轮会话获得编号期间的 %s 回执必须归属正确，后续操作仍可用',
  async (decision) => {
    mount('/');
    const card = (id: string) => ({
      actionId: id,
      conversationId: 'first',
      kind: 'workflow',
      status: 'pending',
      operation: 'workflow-reenrich-start',
      summary: 'Decision ' + id,
      warnings: [],
      affectedPages: [{ slug: id, action: 'update' }],
    });
    const started = vi.fn();
    const encoder = new TextEncoder();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let finish!: (response: Response) => void;
    const req = vi.fn(async (url: string) => {
      if (url === '/api/query')
        return new Response(
          new ReadableStream({
            start(c) {
              controller = c;
              for (const id of ['one', 'two'])
                c.enqueue(encoder.encode('event: pending-action\ndata: ' + JSON.stringify(card(id)) + '\n\n'));
            },
          }),
        );
      if (/actions\/one\//.test(url))
        return new Promise<Response>((r) => {
          finish = r;
        });
      if (/actions\/two\//.test(url)) return Response.json({ action: { ...card('two'), status: 'rejected' } });
      if (url.startsWith('/api/conversations/')) return Response.json({ messages: [] });
      if (url.includes('/api/pending-actions?')) return Response.json({ actions: [] });
      return Response.json([]);
    });
    vi.stubGlobal('fetch', req);
    window.addEventListener('wiki:job-started', started);
    try {
      submit('Prepare updates');
      await screen.findByText('Decision one');
      fireEvent.click(screen.getAllByRole('button', { name: decision === 'Reject' ? 'Reject' : 'Approve' })[0]);
      expect(ask().currentConversationId).toBe('first');
      await act(async () => {
        controller.enqueue(encoder.encode('event: done\ndata: {"conversationId":"first"}\n\n'));
        controller.close();
      });
      expect(ask().currentConversationId).toBe('first');
      if (decision === 'switch') act(() => ask().setCurrentConversation('other'));
      await act(async () =>
        finish(
          Response.json({
            action: {
              ...card('one'),
              ...(decision === 'Reject' ? { status: 'rejected' } : { status: 'applied', jobId: 'task' }),
            },
          }),
        ),
      );
      expect(screen.queryByText('Decision one')).toBeNull();
      expect(started).toHaveBeenCalledTimes(decision === 'Approve' ? 1 : 0);
      if (decision === 'switch') {
        expect(screen.queryByText('Decision two')).toBeNull();
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
        await waitFor(() => expect(screen.queryByText('Decision two')).toBeNull());
        expect(req.mock.calls.filter(([url]) => url.endsWith('/two/reject'))).toHaveLength(1);
      }
    } finally {
      window.removeEventListener('wiki:job-started', started);
    }
  },
);

it('不同位置的相同选文都能引用，重复选择回到第一段时用最近一次的块位置', async () => {
  mount('/wiki/first-page');
  const requests = captureQuery();
  const pick = (start: number) =>
    act(() =>
      ask().askAboutSelection({
        text: 'Same',
        section: null,
        selection: { quote: 'Same', section: null, blockStart: start, blockEnd: start + 4 },
      }),
    );
  pick(0);
  pick(6);
  expect(screen.getAllByRole('button', { name: 'Remove reference' })).toHaveLength(2);
  pick(0);
  submit('Add an illustration');
  expect(requests[0].selection).toMatchObject({ blockStart: 0, blockEnd: 4 });
  expect(requests[0].messageReferences).toHaveLength(2);
  await screen.findByRole('button', { name: 'Send' });
});

it.each([true, false])('恢复选文草稿保留摘录，只有带原文版本的坐标可送出 versioned=%s', async (versioned) => {
  mount('/wiki/first-page');
  const selection = {
    quote: 'Same',
    section: null,
    blockStart: 6,
    blockEnd: 10,
    ...(versioned ? { sourceVersion: 'a'.repeat(64) } : {}),
  };
  act(() => ask().askAboutSelection({ text: 'Same', section: null, selection }));
  write('Add an illustration');
  cleanup();
  mount('/wiki/first-page');
  const requests = captureQuery();
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(requests[0].messageReferences).toEqual([{ pageSlug: 'first-page', section: null, excerpt: 'Same' }]);
  expect(requests[0].selection).toEqual(versioned ? selection : undefined);
  await screen.findByRole('button', { name: 'Send' });
});

it('过期选文保留文字和输入，下一次仅按引文提问，等待用户重新选段才能操作正文', async () => {
  mount('/wiki/first-page');
  const requests: Record<string, unknown>[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== '/api/query') return Response.json([]);
      requests.push(JSON.parse(String(init?.body)));
      if (requests.length === 1) return Response.json({ code: 'SELECTION_CHANGED' }, { status: 409 });
      return new Response(completed);
    }),
  );
  act(() =>
    ask().askAboutSelection({
      text: 'Same',
      section: null,
      selection: { quote: 'Same', section: null, blockStart: 6, blockEnd: 10, sourceVersion: 'a'.repeat(64) },
    }),
  );
  submit('Add an illustration');
  await screen.findByText(/select the passage again/i);
  expect(textarea().value).toBe('Add an illustration');
  expect(requests).toHaveLength(1);
  submit('Explain only');
  expect(requests[1]).not.toHaveProperty('selection');
  expect(requests[1].messageReferences).toHaveLength(1);
  await screen.findByRole('button', { name: 'Send' });
});

it.each(['stop', 'error'])('首轮审批后 %s 仍沿用首个会话，服务端另起会话时不能沿用旧卡', async (reason) => {
  mount('/');
  const questions: Record<string, unknown>[] = [];
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const card = {
    actionId: 'one',
    conversationId: 'first',
    kind: 'workflow',
    status: 'pending',
    operation: 'workflow-reenrich-start',
    summary: 'First conversation only',
    warnings: [],
    affectedPages: [],
  };
  const req = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/query') {
      questions.push(JSON.parse(String(init?.body)));
      if (questions.length > 1) return new Response('event: done\ndata: {"conversationId":"next"}\n\n');
      return new Response(
        new ReadableStream({
          start(c) {
            controller = c;
            c.enqueue(encoder.encode('event: pending-action\ndata: ' + JSON.stringify(card) + '\n\n'));
          },
        }),
      );
    }
    return Response.json([]);
  });
  vi.stubGlobal('fetch', req);
  submit('Begin');
  await screen.findByText('First conversation only');
  if (reason === 'stop') fireEvent.click(screen.getByRole('button', { name: 'Stop generating' }));
  else
    await act(async () => {
      controller.enqueue(encoder.encode('event: error\ndata: {"error":"stream ended"}\n\n'));
      controller.close();
    });
  await screen.findByRole('button', { name: 'Send' });
  submit('Continue');
  await waitFor(() => expect(ask().currentConversationId).toBe('next'));
  expect(questions[1].conversationId).toBe('first');
  expect(screen.queryByText('First conversation only')).toBeNull();
  expect(req.mock.calls.filter(([url]) => url.includes('actions/one'))).toHaveLength(0);
});

it.each(['question', 'selection', 'both', 'new-version'])(
  '409 到达前已有新草稿 %s，原问题和摘录必须成对独立恢复',
  async (mode) => {
    mount('/wiki/first-page');
    let resolve!: (response: Response) => void;
    const response = new Promise<Response>((done) => {
      resolve = done;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => (url === '/api/query' ? response : Response.json([]))),
    );
    const pick = (text: string) =>
      act(() =>
        ask().askAboutSelection({
          text,
          section: null,
          selection: {
            quote: text,
            section: null,
            blockStart: 0,
            blockEnd: 4,
            sourceVersion: (text === 'BBBB' && mode === 'new-version' ? 'c' : 'b').repeat(64),
          },
        }),
      );
    pick('AAAA');
    submit('Question A');
    if (mode !== 'selection') write('Question B');
    if (mode !== 'question') pick('BBBB');
    await act(async () => resolve(Response.json({ code: 'SELECTION_CHANGED' }, { status: 409 })));
    await screen.findByRole('button', { name: 'Send' });
    const next = () => {
      expect(textarea().value).toBe(mode === 'selection' ? '' : 'Question B');
      expect(screen.queryAllByRole('button', { name: 'Remove reference' })).toHaveLength(
        mode === 'question' ? 0 : 1,
      );
      if (mode !== 'question')
        expect(screen.getByRole('button', { name: 'Remove reference' }).parentElement!.textContent).toContain(
          'BBBB',
        );
    };
    next();
    cleanup();
    mount('/wiki/first-page');
    next();
    fireEvent.click(screen.getByRole('button', { name: 'Switch drafts' }));
    expect(textarea().value).toBe('Question A');
    expect(screen.getByRole('button', { name: 'Remove reference' }).parentElement!.textContent).toContain(
      'AAAA',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Switch drafts' }));
    next();
    const sent = captureQuery();
    submit('Question B');
    expect(sent[0].selection).toEqual(
      mode === 'new-version'
        ? expect.objectContaining({ quote: 'BBBB', sourceVersion: 'c'.repeat(64) })
        : undefined,
    );
    await screen.findByRole('button', { name: 'Send' });
  },
);

it('引用达到上限后明确提示，新选择未加入时不能把旧坐标当成本次的配图目标', async () => {
  const refs = Array.from({ length: 40 }, (_, i) => ({
    id: String(i),
    page: { slug: 'first-page', title: 'Test' },
    text: 'Excerpt ' + i,
    section: null,
    selection: { quote: 'prior', section: null, blockStart: 0, blockEnd: 4, sourceVersion: 'a'.repeat(64) },
  }));
  sessionStorage.setItem(
    'weftwise:ask:' + JSON.stringify(['one', null]),
    JSON.stringify({ refs, input: '', includePage: true }),
  );
  mount('/wiki/first-page');
  const requests = captureQuery();
  const composer = screen.getByRole('button', { name: 'Send' }).closest('.chat-composer')!;
  expect(composer.hasAttribute('data-has-extras')).toBe(false);
  act(() =>
    ask().askAboutSelection({
      text: 'Latest',
      section: null,
      selection: {
        quote: 'Latest',
        section: null,
        blockStart: 10,
        blockEnd: 16,
        sourceVersion: 'a'.repeat(64),
      },
    }),
  );
  expect(screen.getByRole('alert').textContent).toContain('40');
  expect(composer.hasAttribute('data-has-extras')).toBe(true);
  expect(screen.getAllByRole('button', { name: 'Remove reference' })).toHaveLength(40);
  submit('Explain');
  expect(requests[0]).not.toHaveProperty('selection');
  await screen.findByRole('button', { name: 'Send' });
  expect(composer.hasAttribute('data-has-extras')).toBe(false);
});

it('发送后只切换当前页开关，失败时仍可来回切换两份草稿', async () => {
  mount('/wiki/first-page');
  let resolve!: (response: Response) => void;
  const response = new Promise<Response>((done) => {
    resolve = done;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => (url === '/api/query' ? response : Response.json([]))),
  );
  await screen.findByRole('button', { name: 'Remove current page' });
  submit('My original question');
  fireEvent.click(screen.getByRole('button', { name: 'Remove current page' }));
  await act(async () => resolve(Response.json({ error: 'Unavailable' }, { status: 503 })));
  await screen.findByRole('button', { name: 'Send' });
  expect(screen.getByRole('button', { name: 'Attach current page' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Switch drafts' }));
  expect(textarea().value).toBe('My original question');
  expect(screen.getByRole('button', { name: 'Remove current page' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Switch drafts' }));
  expect(textarea().value).toBe('');
  expect(screen.getByRole('button', { name: 'Attach current page' })).toBeTruthy();
});
