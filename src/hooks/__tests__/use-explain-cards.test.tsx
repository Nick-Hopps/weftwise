// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import { useExplainCards } from '../use-explain-cards';

const selection = { quote: 'example', section: null, blockStart: 0, blockEnd: 7 };
const card = { id: 'same', subjectId: 's', pageSlug: 'page', status: 'generating', collapsed: false };
const frame = (event: string, data: object) => 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
let client: QueryClient;
const write = vi.fn();
let rows: object[];
function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useUIStore.setState({ currentSubjectId: 's', currentSubjectSlug: 'math' });
  rows = [];
  write.mockReset();
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string, init?: RequestInit) =>
      init?.method ? write(path, init) : Promise.resolve(Response.json({ cards: rows })),
    ),
  );
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function live() {
  const cancel = vi.fn();
  const body = new ReadableStream({
    start(c) {
      c.enqueue(
        new TextEncoder().encode(frame('card-created', { card }) + frame('delta', { delta: '正在解释' })),
      );
    },
    cancel,
  });
  write.mockResolvedValueOnce(new Response(body));
  return cancel;
}

it.each(['done', 'stop', 'switch', 'error'])('解释同帧增量只提交一次，%s 后无遗留帧和过期文本', async terminal => {
  let pending: FrameRequestCallback | undefined;
  const request = vi.fn((fn: FrameRequestCallback) => { pending = fn; return 8; });
  vi.stubGlobal('requestAnimationFrame', request);
  vi.stubGlobal('cancelAnimationFrame', vi.fn(() => { pending = undefined; }));
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const cancel = vi.fn();
  write.mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) { stream = controller; }, cancel })));
  const send = (event: string, value: object) => stream.enqueue(new TextEncoder().encode(frame(event, value)));
  const { result, rerender } = renderHook((slug: string) => useExplainCards(slug), { wrapper, initialProps: 'page' });
  let job!: Promise<void>;
  await act(async () => {
    job = result.current.explainSelection(selection);
    send('card-created', { card });
  });
  expect(result.current.streaming?.card.id).toBe('same');
  for (const delta of ['第一', '段', '。']) {
    await act(async () => { send('delta', { delta }); });
  }
  expect(result.current.streaming?.text).toBe('');
  expect(request).toHaveBeenCalledOnce();
  act(() => { pending?.(10); });
  expect(result.current.streaming?.text).toBe('第一段。');
  await act(async () => { send('delta', { delta: '第二段。' }); });
  expect(request).toHaveBeenCalledTimes(2);
  const late = pending;
  await act(async () => {
    if (terminal === 'done') {
      rows = [{ ...card, status: 'ready', contentMd: '服务端完整结果' }];
      send('done', { card: rows[0] });
      stream.close();
    } else if (terminal === 'error') {
      send('error', { message: 'bad stream' });
      await expect(job).rejects.toThrow('bad stream');
      return;
    } else if (terminal === 'switch') {
      rerender('another');
    } else {
      result.current.stop();
    }
    if (terminal !== 'switch') await job;
  });
  if (terminal === 'switch') await act(async () => { await job; });
  expect(pending).toBeUndefined();
  act(() => { late?.(25); });
  expect(result.current.streaming).toBeNull();
  if (terminal === 'done') {
    await waitFor(() => expect(result.current.cards[0]?.contentMd).toBe('服务端完整结果'));
  } else {
    expect(cancel).toHaveBeenCalledOnce();
  }
});

it('收到 done 即释放流并展示终稿，不等待 EOF 或底层取消完成，已排队的例图继续轮询', async () => {
  const scheduled = vi.spyOn(globalThis, 'setInterval');
  const cleared = vi.spyOn(globalThis, 'clearInterval');
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  let finishCancel!: () => void;
  const cancel = vi.fn(() => new Promise<void>(resolve => { finishCancel = resolve; }));
  const body = new ReadableStream<Uint8Array>({ start(c) { stream = c; }, cancel });
  write.mockResolvedValueOnce(new Response(body));
  const { result, unmount } = renderHook(() => useExplainCards('page'), { wrapper });
  const send = (text: string) => stream.enqueue(new TextEncoder().encode(text));
  let job!: Promise<void>;
  await act(async () => {
    job = result.current.explainSelection(selection);
    send(frame('card-created', { card }) + frame('delta', { delta: '半句' }));
  });
  await waitFor(() => expect(result.current.streaming?.text).toBe('半句'));
  rows = [{ ...card, status: 'ready', contentMd: '最终完整解释' }];
  await act(async () => { send(frame('done', { card: rows[0], imageQueued: true })); });
  expect(result.current.streaming).toBeNull();
  expect(result.current.generating).toBe(false);
  expect(result.current.stoppedId).toBeNull();
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
  await job;
  await waitFor(() => expect(result.current.cards[0]?.contentMd).toBe('最终完整解释'));
  const poll = scheduled.mock.calls.findIndex(([, ms]) => ms === 5000);
  expect(poll).toBeGreaterThanOrEqual(0);
  unmount();
  expect(cleared).toHaveBeenCalledWith(scheduled.mock.results[poll].value);
  finishCancel();
});

it('同一个数据块里 done 后面的事件不能改写已完成的解释', async () => {
  rows = [{ ...card, status: 'ready', contentMd: '最终完整解释' }];
  write.mockResolvedValueOnce(new Response(
    frame('card-created', { card }) + frame('done', { card: rows[0] }) +
    frame('error', { message: '迟到的错误' }) + frame('card-created', { card }),
  ));
  const { result } = renderHook(() => useExplainCards('page'), { wrapper });
  await act(async () => { await result.current.explainSelection(selection); });
  expect(result.current.generating).toBe(false);
  expect(result.current.streaming).toBeNull();
  await waitFor(() => expect(result.current.cards[0]?.contentMd).toBe('最终完整解释'));
});

it('本页中止取消 reader 与请求并重新取回失败卡，再次点击只发送原卡 ID', async () => {
  const cancel = live();
  const { result } = renderHook(() => useExplainCards('page'), { wrapper });
  let job!: Promise<void>;
  act(() => {
    job = result.current.explainSelection(selection);
  });
  await waitFor(() => expect(result.current.streaming?.text).toBe('正在解释'));
  expect(result.current.generating).toBe(true);
  rows = [{ ...card, status: 'failed' }];
  await act(async () => {
    result.current.stop();
    await job;
  });
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(write.mock.calls[0][1].signal.aborted).toBe(true);
  expect(result.current.streaming).toBeNull();
  await waitFor(() => expect(result.current.cards[0]?.status).toBe('failed'));
  expect(result.current.stoppedId).toBe('same');
  rows = [{ ...card, status: 'ready', contentMd: '成功' }];
  write.mockResolvedValueOnce(new Response(frame('card-created', { card }) + frame('done', { card: rows[0] })));
  await act(async () => {
    await result.current.retryCard('same');
  });
  expect(JSON.parse(write.mock.calls[1][1].body)).toEqual({
    pageSlug: 'page',
    subjectId: 's',
    retryCardId: 'same',
  });
  await waitFor(() => expect(result.current.cards[0]?.contentMd).toBe('成功'));
  expect(result.current.cards).toHaveLength(1);
  expect(result.current.stoppedId).toBeNull();
});

it('流式解释未结束不能重复发起请求，切换同名页会取消旧请求和例图轮询', async () => {
  const cancel = live();
  const { result } = renderHook(() => useExplainCards('page'), { wrapper });
  let job!: Promise<void>;
  act(() => {
    job = result.current.explainSelection(selection);
  });
  await waitFor(() => expect(result.current.streaming).toBeTruthy());
  await act(async () => {
    await result.current.explainSelection(selection);
  });
  expect(write).toHaveBeenCalledTimes(1);
  act(() => useUIStore.setState({ currentSubjectId: 'other', currentSubjectSlug: 'next' }));
  await act(async () => {
    await job;
  });
  expect(cancel).toHaveBeenCalled();
  expect(result.current.generating).toBe(false);
  expect(result.current.streaming).toBeNull();
  expect(result.current.stoppedId).toBeNull();
});

it.each([frame('error', { message: 'server rejected' }), ''])(
  '显式错误或不完整流都不能冒充成功 %s',
  async (terminal) => {
    write.mockResolvedValueOnce(
      new Response(frame('card-created', { card }) + frame('delta', { delta: 'partial' }) + terminal),
    );
    const { result } = renderHook(() => useExplainCards('page'), { wrapper });
    await act(async () => {
      await expect(result.current.explainSelection(selection)).rejects.toThrow(
        terminal ? 'server rejected' : /incomplete/i,
      );
    });
    expect(result.current.streaming).toBeNull();
    expect(result.current.generating).toBe(false);
  },
);

it('主题尚未同步时不读取同名文章，批量折叠只发一次带主题的 PATCH', async () => {
  const { result, rerender } = renderHook((subject: string) => useExplainCards('page', subject), {
    wrapper,
    initialProps: 'other',
  });
  expect(fetch).not.toHaveBeenCalled();
  rerender('math');
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  write.mockResolvedValueOnce(Response.json({ ok: true }));
  await act(async () => {
    await result.current.collapseAll(true);
  });
  expect(write).toHaveBeenCalledOnce();
  expect(write.mock.calls[0][1].method).toBe('PATCH');
  expect(JSON.parse(write.mock.calls[0][1].body)).toEqual({
    subjectId: 's',
    pageSlug: 'page',
    collapsed: true,
  });
});

it('重试点击到第一帧之间不闪现失败状态，等待期间可以取消', async () => {
  rows = [{ ...card, status: 'failed' }];
  const { result } = renderHook(() => useExplainCards('page'), { wrapper });
  await waitFor(() => expect(result.current.cards).toHaveLength(1));
  write.mockImplementationOnce(
    (_path, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      }),
  );
  let job!: Promise<void>;
  act(() => {
    job = result.current.retryCard('same');
  });
  expect(result.current.streaming?.card.id).toBe('same');
  expect(result.current.streaming?.card.status).toBe('generating');
  await act(async () => {
    result.current.stop();
    await job;
  });
  expect(result.current.stoppedId).toBe('same');
  expect(result.current.generating).toBe(false);
});

it('编辑冲突刷新卡片状态并向保留的编辑框提示冲突', async () => {
  rows = [{ ...card, status: 'failed', contentMd: '' }];
  const { result } = renderHook(() => useExplainCards('page'), { wrapper });
  await waitFor(() => expect(result.current.cards[0]?.status).toBe('failed'));
  rows = [{ ...card, status: 'ready', contentMd: 'generated' }];
  write.mockResolvedValueOnce(Response.json({ code: 'CARD_CHANGED' }, { status: 409 }));
  await act(async () => {
    await expect(result.current.patchCard(card.id, { contentMd: 'manual' })).rejects.toThrow(/changed/i);
  });
  await waitFor(() => expect(result.current.cards[0]?.contentMd).toBe('generated'));
});

it('并入传入读到的版本，提交后有更新的卡片时仍刷新页面并通知调用方', async () => {
  rows = [{ ...card, status: 'ready', contentMd: '初稿' }];
  const { result } = renderHook(() => useExplainCards('page'), { wrapper });
  await waitFor(() => expect(result.current.cards).toHaveLength(1));
  write.mockImplementationOnce(async () => {
    rows = [{ ...card, status: 'ready', contentMd: '新稿' }];
    return Response.json({ merged: true, cardId: 'same', cardRetained: true });
  });
  await act(async () => {
    expect(await result.current.mergeCard('same')).toBe(true);
  });
  expect(JSON.parse(write.mock.calls[0][1].body)).toEqual({
    subjectId: 's',
    base: { pageSlug: 'page', contentMd: '初稿' },
  });
  await waitFor(() => expect(result.current.cards[0]?.contentMd).toBe('新稿'));
  expect(write).toHaveBeenCalledOnce();
});

it('旧卡的确认收到冲突时重新获取内容，不会背着用户再次并入', async () => {
  rows = [{ ...card, status: 'ready', contentMd: '确认时内容' }];
  const { result } = renderHook(() => useExplainCards('page'), { wrapper });
  await waitFor(() => expect(result.current.cards).toHaveLength(1));
  rows = [{ ...card, status: 'ready', contentMd: '另一窗口保存' }];
  write.mockResolvedValueOnce(Response.json({ code: 'CARD_CHANGED' }, { status: 409 }));
  await act(async () => {
    await expect(result.current.mergeCard('same')).rejects.toThrow(/review the latest/i);
  });
  await waitFor(() => expect(result.current.cards[0]?.contentMd).toBe('另一窗口保存'));
  expect(write).toHaveBeenCalledOnce();
});
