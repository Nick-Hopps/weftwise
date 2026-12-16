// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, renderHook, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useUIStore } from '@/stores/ui-store';
import { rememberSearch } from '@/lib/reading-navigation';
import { useReadingSession } from '../use-reading-session';
import type { ReadingDetail } from '@/lib/contracts';

const version = 'a'.repeat(64);
const reading = { subjectId: 'one', bodyVersion: version, resume: true };
const initial: ReadingDetail = {
  bodyVersion: version,
  record: {
    slug: 'a',
    furthest: 74,
    revision: 'rev-1',
    locationVersion: version,
    location: { ratio: 0.4, headingId: null, block: null },
    hasUpdate: false,
    updatedAt: '2026-12-16T00:00:00Z',
  },
};
const get = vi.fn(),
  post = vi.fn();
let client: QueryClient, main: HTMLDivElement, root: HTMLDivElement;
const advance = (ms = 20) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
  history.replaceState({ existing: 'preserved' }, '', '/wiki/a?s=one&resume=1');
  useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'one' });
  get.mockReset().mockImplementation(() => Promise.resolve(Response.json(initial)));
  post
    .mockReset()
    .mockImplementation(() =>
      Promise.resolve(Response.json({ ...initial, record: { ...initial.record, revision: 'rev-2' } })),
    );
  vi.stubGlobal('fetch', (url: string, opts: RequestInit) =>
    opts?.method === 'POST' ? post(url, opts) : get(url, opts),
  );
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  document.body.innerHTML =
    '<div id="main-content"><div class="root"><div class="wiki-prose"><h2 id="chapter" data-md-block-start="0" data-md-block-end="10">Chapter</h2><p data-md-block-start="12" data-md-block-end="16">test</p></div></div></div>';
  main = document.querySelector('#main-content')!;
  root = document.querySelector('.root')!;
  for (const el of [main, root]) {
    Object.defineProperties(el, { scrollHeight: { value: 1600 }, clientHeight: { value: 600 } });
    el.scrollTo = vi.fn((v: ScrollToOptions) => {
      el.scrollTop = v.top!;
    }) as typeof el.scrollTo;
  }
  const rect = (el: Element, top: number, height: number) => {
    el.getBoundingClientRect = () =>
      ({
        top: top - main.scrollTop - root.scrollTop,
        bottom: top + height - main.scrollTop - root.scrollTop,
        height,
      }) as DOMRect;
  };
  root.getBoundingClientRect = () => ({ top: -main.scrollTop }) as DOMRect;
  rect(root.querySelector('.wiki-prose')!, 160, 1240);
  rect(root.querySelector('h2')!, 332, 40);
  rect(root.querySelector('p')!, 682, 300);
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useUIStore.setState(useUIStore.getInitialState());
  document.body.replaceChildren();
});
function open(resume = true) {
  const articleRef = { current: root };
  return renderHook(
    (inColumn = false) =>
      useReadingSession({
        articleRef,
        inColumn,
        slug: 'a',
        content: '## Chapter\n\ntest',
        reading: { ...reading, resume },
      }),
    {
      initialProps: false,
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    },
  );
}
function move(top: number, el = main) {
  act(() => {
    el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: top }));
    el.scrollTop = top;
    el.dispatchEvent(new Event('scroll'));
  });
}

it('只恢复一次，用户从头读后切到对照列继续保存，不误监听外层', async () => {
  const view = open();
  await advance(100);
  expect(get.mock.calls[0][0]).toContain('/api/reading-progress?slug=a&subjectId=one');
  expect(main.scrollTop).toBe(400);
  expect(view.result.current.resumed).toBe(true);
  act(() => view.result.current.restart());
  expect(main.scrollTop).toBe(0);
  expect(view.result.current.resumed).toBe(false);
  await advance(300);
  view.rerender(true);
  move(800, main);
  move(580, root);
  await advance(3500);
  expect(post).toHaveBeenCalledTimes(1);
  const data = JSON.parse(post.mock.calls[0][1].body);
  expect(data).toMatchObject({
    subjectId: 'one',
    write: { action: 'save', revision: 'rev-1', slug: 'a', location: { ratio: 0.58 } },
  });
  expect(data.write.peak).toBeLessThan(100);
  expect(root.scrollTop).toBe(580);
  expect(history.state.existing).toBe('preserved');
});

it('瞬时访问只保存当前历史条目的现场，后退优先于续读；新普通链接从头进入', async () => {
  const first = open();
  await advance(80);
  move(679);
  await advance(400);
  first.unmount();
  expect(post).not.toHaveBeenCalled();
  main.scrollTop = 0;
  const second = open();
  await advance(100);
  expect(main.scrollTop).toBe(679);
  expect(second.result.current.resumed).toBe(false);
  second.unmount();
  history.replaceState({}, '', '/wiki/a?s=one');
  open(false);
  await advance(100);
  expect(main.scrollTop).toBe(0);
});

it('明确章节和搜索优先，定位不触发保存，当前页也能搜索', async () => {
  history.replaceState({}, '', '/wiki/a?s=one&resume=1#chapter');
  const view = open();
  await advance(100);
  expect(main.scrollTop).toBe(300);
  expect(view.result.current.resumed).toBe(false);
  view.unmount();
  history.replaceState({}, '', '/wiki/a?s=one');
  rememberSearch('one', 'a', 'test', '');
  open(false);
  await advance(100);
  expect(root.querySelector('p')?.hasAttribute('data-reading-match')).toBe(true);
  expect(main.scrollTop).toBeGreaterThan(380);
  act(() => rememberSearch('one', 'a', 'chapter', ''));
  await advance(100);
  expect(root.querySelector('h2')?.hasAttribute('data-reading-match')).toBe(true);
  await advance(4000);
  expect(post).not.toHaveBeenCalled();
  expect(root.querySelector('[data-reading-match]')).toBeNull();
});

it('首个请求晚到时尊重用户操作，冲突只刷新状态，不把用户拉走或偷写远端记录', async () => {
  let release!: (r: Response) => void;
  get.mockImplementationOnce(
    () =>
      new Promise((r) => {
        release = r;
      }),
  );
  const view = open();
  move(650);
  await advance(120);
  await act(async () => release(Response.json(initial)));
  post.mockResolvedValueOnce(
    Response.json(
      {
        code: 'conflict',
        current: { ...initial, record: { ...initial.record, revision: 'other', furthest: 86 } },
      },
      { status: 409 },
    ),
  );
  await advance(6000);
  expect(main.scrollTop).toBe(650);
  expect(post).toHaveBeenCalledTimes(1);
  expect(view.result.current.record?.furthest).toBe(86);
  move(429);
  await advance(800);
  expect(JSON.parse(post.mock.calls[1][1].body).write.revision).toBe('other');
});

it('正文在另一台设备更新时禁写，手动切换前保留文章位置', async () => {
  const view = open();
  await advance(100);
  get.mockResolvedValueOnce(Response.json({ ...initial, bodyVersion: 'b'.repeat(64) }));
  await act(async () => {
    await client.invalidateQueries();
  });
  await advance(50);
  expect(view.result.current.stale).toBe(true);
  expect(main.scrollTop).toBe(400);
  move(550);
  await advance(5000);
  expect(post).not.toHaveBeenCalled();
});

it('写失败可原地重试，退出时立刻发送最后一次有效位置', async () => {
  const view = open();
  await advance(200);
  post.mockResolvedValueOnce(new Response('', { status: 503 }));
  move(632);
  await advance(3800);
  expect(view.result.current.error).toBe(true);
  act(() => view.result.current.retry());
  await advance(100);
  expect(view.result.current.error).toBe(false);
  move(550);
  view.unmount();
  expect(post).toHaveBeenCalledTimes(3);
  expect(post.mock.calls[2][1].keepalive).toBe(true);
  expect(JSON.parse(post.mock.calls[2][1].body).write.location.ratio).toBe(0.55);
});

it('跨主题同步过程中不向旧主题请求', async () => {
  useUIStore.setState({ currentSubjectId: 'two' });
  open();
  await advance(100);
  expect(get).not.toHaveBeenCalled();
  act(() => useUIStore.setState({ currentSubjectId: 'one' }));
  await advance(100);
  expect(main.scrollTop).toBe(400);
});

it('搜索定位遇到路由回顶、图片加载后重排可找回命中，用户滚动后立即停止补偿', async () => {
  history.replaceState({}, '', '/wiki/a?s=one');
  let resize: (() => void) | undefined;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(run: () => void) {
        resize = run;
      }
      observe() {}
      disconnect() {
        resize = undefined;
      }
    },
  );
  rememberSearch('one', 'a', 'test', '');
  open(false);
  await advance(100);
  expect(main.scrollTop).toBe(532);
  main.scrollTop = 0;
  root.querySelector('p')!.getBoundingClientRect = () =>
    ({ top: 850 - main.scrollTop, height: 300 }) as DOMRect;
  resize?.();
  expect(main.scrollTop).toBe(700);
  move(880);
  expect(resize).toBeUndefined();
  await advance(100);
  expect(main.scrollTop).toBe(880);
});

it('同页带章节时，重新搜索也能切到新的命中段', async () => {
  history.replaceState({}, '', '/wiki/a?s=one#chapter');
  open(false);
  await advance(100);
  act(() => rememberSearch('one', 'a', 'test', ''));
  await advance(50);
  expect(main.scrollTop).toBe(532);
});

it('从续读页再次搜索并返回，历史保存命中现场，定位不写服务端阅读记录', async () => {
  const first = open();
  await advance(100);
  expect(main.scrollTop).toBe(400);
  act(() => rememberSearch('one', 'a', 'test', ''));
  await advance(100);
  expect(main.scrollTop).toBe(532);
  expect(first.result.current.resumed).toBe(false);
  expect(history.state.weftwiseReading.location.ratio).toBe(0.532);
  first.unmount();
  main.scrollTop = 0;
  open();
  await advance(3000);
  expect(main.scrollTop).toBe(532);
  expect(post).not.toHaveBeenCalled();
});

it('当前页保存后只更新本主题轻量摘要，不把段落位置复制到侧栏或让整份清单失效', async () => {
  const list = ['reading-progress-list', 'one'];
  const other = ['reading-progress-list', 'two'];
  const data = {
    items: [{ slug: 'b', furthest: 23, updatedAt: '2026-12-15', hasUpdate: false }],
    continuing: [],
  };
  client.setQueryData(list, data);
  client.setQueryData(other, data);
  open();
  await advance(250);
  move(450);
  await advance(3800);
  const snapshot = client.getQueryData<{ items: unknown[]; continuing: unknown[] }>(list)!;
  expect(snapshot.items[0]).toEqual({
    slug: 'a',
    furthest: 74,
    updatedAt: initial.record!.updatedAt,
    hasUpdate: false,
  });
  expect(snapshot.continuing).toEqual(snapshot.items);
  expect(client.getQueryState(list)?.isInvalidated).toBe(false);
  expect(client.getQueryData(other)).toEqual(data);
});

it('静止时只重测正文高度，不每秒扫描整篇的段落和标题', async () => {
  open();
  await advance(200);
  const scan = vi.spyOn(root, 'querySelectorAll');
  await advance(20_000);
  expect(scan).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

it('浏览器切到后台不累计时间，不写短访，恢复前台后延续同一次有效停留', async () => {
  let hidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  open();
  await advance(300);
  move(460);
  await advance(600);
  hidden = true;
  act(() => document.dispatchEvent(new Event('visibilitychange')));
  await advance(45_000);
  expect(post).not.toHaveBeenCalled();
  hidden = false;
  act(() => document.dispatchEvent(new Event('visibilitychange')));
  await advance(2600);
  expect(post).toHaveBeenCalledTimes(1);
  const ms = JSON.parse(post.mock.calls[0][1].body).write.visibleMs;
  expect(ms).toBeGreaterThanOrEqual(2500);
  expect(ms).toBeLessThan(3600);
});

it('同页搜索后用历史后退立即清除原标记，不在旧段落保留命中样式', async () => {
  open();
  await advance(100);
  act(() => rememberSearch('one', 'a', 'test', ''));
  expect(root.querySelector('[data-reading-match]')).toBeTruthy();
  act(() => window.dispatchEvent(new PopStateEvent('popstate')));
  expect(root.querySelector('[data-reading-match]')).toBeNull();
});

it('从编辑器返回时恢复一次阅读现场，不能写入长期进度或干扰下一次正常打开', async () => {
  const { carryReadingPosition } = await import('@/components/wiki/editor-state');
  history.replaceState({}, '', '/wiki/a?s=one');
  carryReadingPosition('reader', 'one', 'a', { ratio: 0.65, headingId: null, block: null });
  const view = open(false);
  await advance();
  expect(main.scrollTop).toBe(650);
  expect(post).not.toHaveBeenCalled();
  view.unmount();
  history.replaceState({}, '', '/wiki/a?s=one');
  open(false);
  await advance();
  expect(main.scrollTop).toBe(0);
});
