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
