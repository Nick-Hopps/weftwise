// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import '@/test/local-storage-shim';
import { useUIStore } from '@/stores/ui-store';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => '/ingest',
}));

// 任务详情视图订阅 SSE；jsdom 没有 EventSource，这里只需要它按给定状态渲染出来
const stream = vi.hoisted(() => ({
  reset: vi.fn(),
  subscribed: vi.fn(),
  events: [] as { id?: string; type: string; data: Record<string, unknown> }[],
  status: 'pending' as 'pending' | 'completed' | 'failed',
}));

vi.mock('@/hooks/use-job-stream', async () => {
  const { useEffect } = await import('react');
  return {
    useJobStream(id: string, key: number) {
      useEffect(() => { stream.subscribed(id); }, [id, key]);
      return { events: stream.events, status: stream.status, latestMessage: null, reset: stream.reset };
    },
  };
});

import { setPendingIngestFile } from '@/lib/pending-ingest-file';
import { I18nProvider } from '@/components/i18n-provider';
import { GlobalJobTracker } from '@/components/shared/global-job-tracker';
import { IngestWorkbench } from '../ingest-workbench';

const SUBJECT_ID = 'subject-1';
let ingestBodies: unknown[] = [];
let briefCalls = 0;
let restoredJobs: {
  id: string;
  subjectId: string;
  status: string;
  paramsJson: string;
  createdAt: string;
  cancelled?: boolean;
}[] = [];
let completed = false;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function installFetch(): void {
  restoredJobs = [];
  completed = false;
  ingestBodies = [];
  briefCalls = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String(input);
      if (url === '/api/subjects')
        return json([
          { id: SUBJECT_ID, slug: 'general', name: '人工智能基础' },
          { id: 'b', slug: 'books', name: '读书会' },
        ]);
      if (url.startsWith('/api/ingest?subjectId='))
        return json(
          restoredJobs.map((job) => ({
            ...job,
            sourceName: JSON.parse(job.paramsJson).filename,
            queueStatus: job.status,
          })),
        );
      if (url.startsWith('/api/jobs?status=pending')) return json(restoredJobs);
      if (url.startsWith('/api/jobs/'))
        return json({
          id: 'old',
          type: 'ingest',
          subjectId: 'b',
          status: 'completed',
          paramsJson: '{"filename":"old.md"}',
          resultJson: JSON.stringify({ pagesCreated: ['index', 'log', 'notes'], pagesUpdated: ['log'] }),
        });
      if (url.startsWith('/api/jobs')) return json([]);
      if (url.startsWith('/api/pages?subjectId=b'))
        return json([{ slug: 'notes', title: '读书笔记', tags: [] }]);
      if (url.startsWith('/api/research/brief')) {
        briefCalls += 1;
        return json({ briefs: [briefCalls === 1 ? '聚焦 tokio 与 async-std 的调度模型对比' : '第二份提示词'] });
      }
      if (url === '/api/ingest') {
        ingestBodies.push(
          init?.body instanceof FormData
            ? Object.fromEntries(init.body.entries())
            : JSON.parse(init?.body as string),
        );
        if (completed) return json({ jobId: 'old', reused: 'completed', status: 'completed' });
        if (ingestBodies[0] && Object.hasOwn(ingestBodies[0] as object, 'force'))
          return json({ jobId: 'same', reused: 'active', status: 'running' }, 202);
        return json({ jobId: 'job-prompt-1', sourceId: 'src-1' }, 202);
      }
      throw new Error(`unexpected fetch: ${url}`);
    }),
  );
}

function mount(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="zh-CN">
        <IngestWorkbench />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe('采集页', () => {
  beforeEach(() => {
    history.replaceState(null, "", "/ingest");
    stream.status = 'pending';
    stream.events = [];
    installFetch();
    useUIStore.getState().setCurrentSubject({ id: SUBJECT_ID, slug: 'general' });
    window.sessionStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('原文对照请求返回后仍停留在原文标签，来源按归档目标获取', async () => {
    restoredJobs = [
      {
        id: 'studio',
        subjectId: SUBJECT_ID,
        paramsJson: JSON.stringify({ filename: 's.md' }),
        status: 'running',
        createdAt: '2026-12-18',
      },
    ];
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((url, init) => {
      if (String(url).includes('/studio/preview?')) {
        const params = new URL(String(url), 'http://localhost').searchParams;
        return Promise.resolve(
          json({
            status: 'running',
            attempt: 1,
            selected: 'a',
            pages: [
              { slug: 'a', title: 'Title', summary: 'Intro', update: false, stage: 'draft', saved: 0, total: 0 },
            ],
            body: '已保存的初稿',
            headings: [],
            images: [],
            links: [],
            sources:
              params.get('sources') === '1' && params.get('subjectId') === SUBJECT_ID
                ? [{ name: 'demo', matched: true, text: '原文已经返回' }]
                : [],
          }),
        );
      }
      return original(url, init);
    });
    stream.events = [{ type: 'ingest:planned', data: { data: { total: 1 } } }];
    mount();
    fireEvent.click(await screen.findByText('s.md'));
    await screen.findByText('已保存的初稿');
    fireEvent.click(screen.getAllByRole('button', { name: '原文对照' })[0]);
    expect(await screen.findByText('原文已经返回')).toBeTruthy();
  });

  it('自动入口能纠正链接为纯文本，刷新保留选择和归档主题，确认前不发送', async () => {
    const view = mount();
    const field = screen.getByRole('textbox', { name: '添加资料' });
    const url = 'https://example.org/one';
    fireEvent.change(field, { target: { value: url } });
    expect(screen.getByText('自动识别 · 网页链接')).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: '输入类型' }), { target: { value: 'text' } });
    await screen.findByText('读书会');
    fireEvent.change(screen.getByRole('combobox', { name: '归档到' }), { target: { value: 'b' } });
    expect(ingestBodies).toEqual([]);
    view.unmount();
    mount();
    await screen.findByDisplayValue('读书会');
    expect(screen.getByDisplayValue(url)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '开始采集' }));
    await screen.findByRole('button', { name: /继续添加/ });
    expect(ingestBodies).toEqual([{ text: url, subjectId: 'b', filename: expect.stringMatching(/\.txt$/) }]);
    expect(screen.getByText('读书会')).toBeTruthy();
  });

  it('自动识别网址按行去重提交，部分失败只保留失败行，手动网址不接受混合文本', async () => {
    mount();
    const field = screen.getByRole('textbox', { name: '添加资料' });
    const urls = ['https://a.test', 'https://b.test'];
    fireEvent.change(field, { target: { value: 'https://example.com 说明' } });
    fireEvent.change(screen.getByRole('combobox', { name: '输入类型' }), { target: { value: 'url' } });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '开始采集' }).disabled).toBe(true);
    fireEvent.change(screen.getByRole('combobox', { name: '输入类型' }), { target: { value: 'auto' } });
    fireEvent.change(field, { target: { value: [...urls, urls[0]].join('\n') } });
    vi.mocked(fetch).mockResolvedValueOnce(
      json({
        results: [
          { url: urls[0], jobId: 'a' },
          { url: urls[1], error: 'Failed' },
        ],
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: '开始采集' }));
    fireEvent.click(await screen.findByRole('button', { name: /继续添加/ }));
    expect(screen.getByDisplayValue(urls[1])).toBeTruthy();
    const call = vi.mocked(fetch).mock.calls.find(([url]) => url === '/api/ingest')!;
    expect(JSON.parse(call[1]!.body as string)).toEqual({ subjectId: SUBJECT_ID, urls });
  });

  it('粘贴或拖放文件不会吃掉文字，手动切回自动识别后可以直接按 Markdown 提交', async () => {
    mount();
    const field = screen.getByRole('textbox', { name: '添加资料' });
    fireEvent.change(field, { target: { value: '# 原稿' } });
    fireEvent.paste(field, { clipboardData: { files: [new File(['x'], 'one.md')] } });
    expect(screen.getByRole('button', { name: '移除 one.md' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: '自动' }));
    fireEvent.drop(screen.getByDisplayValue('# 原稿'), {
      dataTransfer: { files: [new File(['2'], 'two.pdf')] },
    });
    expect(screen.getByRole('button', { name: '移除 two.pdf' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: '自动' }));
    expect(screen.getByDisplayValue('# 原稿')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '开始采集' }));
    await screen.findByRole('button', { name: /继续添加/ });
    expect(ingestBodies).toEqual([
      { subjectId: SUBJECT_ID, text: '# 原稿', filename: expect.stringMatching(/\.md$/) },
    ]);
  });

  it('最近采集跟随目标，旧请求晚到不混入其它主题，失败可重试', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let finish!: (r: Response) => void;
    let attempts = 0;
    vi.mocked(fetch).mockImplementation((url, init) => {
      if (String(url) === '/api/ingest?subjectId=' + SUBJECT_ID)
        return new Promise((r) => {
          finish = r;
        });
      if (String(url) === '/api/ingest?subjectId=b')
        return Promise.resolve(
          ++attempts === 1
            ? json({}, 500)
            : json([
                {
                  subjectId: 'b',
                  id: 'old',
                  sourceName: '完成的资料',
                  queueStatus: 'completed',
                  createdAt: '2026-12-16',
                },
              ]),
        );
      return original(url, init);
    });
    mount();
    await screen.findByText('读书会');
    fireEvent.change(screen.getByRole('combobox', { name: '归档到' }), { target: { value: 'b' } });
    fireEvent.click(await screen.findByRole('button', { name: '重试' }));
    await screen.findByText('完成的资料');
    await act(async () =>
      finish(
        json([
          {
            id: 'old-a',
            sourceName: '旧资料',
            subjectId: SUBJECT_ID,
            queueStatus: 'running',
            createdAt: '2026-12-16',
          },
        ]),
      ),
    );
    expect(screen.queryByText('旧资料')).toBeNull();
    expect(screen.getByText('完成的资料')).toBeTruthy();
    expect(ingestBodies).toEqual([]);
  });

  it('任务地址不可用会明确报错，重试不会重新提交输入', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let reads = 0;
    vi.mocked(fetch).mockImplementation((url, init) =>
      String(url) === '/api/jobs/old' && reads++ === 0 ? Promise.resolve(json({}, 404)) : original(url, init),
    );
    history.replaceState(null, '', '/ingest?task=old');
    mount();
    expect(await screen.findByText('无法打开此采集任务。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('heading', { name: /old.md/ })).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(ingestBodies.length).toBe(0);
  });
  it('停止请求失败保留任务和详情，允许再次停止', async () => {
    restoredJobs = [
      {
        id: 'a',
        subjectId: SUBJECT_ID,
        paramsJson: '{"filename":"a.md"}',
        status: 'pending',
        createdAt: '2026-12-16',
      },
    ];
    mount();
    fireEvent.click(await screen.findByText('a.md'));
    vi.mocked(fetch).mockResolvedValueOnce(json({}, 503));
    fireEvent.click(screen.getByRole('button', { name: '停止' }));
    expect(await screen.findByText('无法取消任务，请重试。')).toBeTruthy();
    expect(screen.getByRole('button', { name: '停止' })).toBeTruthy();
    expect(location.search).toContain('task=a');
  });
  it('另一个窗口取消后标签和详情同步，不误报失败', async () => {
    stream.status = 'failed';
    stream.events = [{ type: 'job:cancelled', data: {} }];
    restoredJobs = [
      {
        id: 'a',
        subjectId: SUBJECT_ID,
        paramsJson: '{"filename":"a.md"}',
        status: 'running',
        createdAt: '2026-12-16',
      },
    ];
    mount();
    fireEvent.click(await screen.findByText('a.md'));
    expect(await screen.findByText('已取消')).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByText('失败')).toBeNull();
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull();
  });

  it.each([
    [{ cancelled: true, error: { message: '已过期' } }, '已取消', false],
    [{ error: { message: '未读到资料内容', stack: '调试堆栈' } }, '未读到资料内容', true],
    [{}, '采集失败', true],
  ] as const)('只有 final 时从任务结果恢复摘要，排除上次失败与堆栈 %s', async (result, summary, canRetry) => {
    stream.status = 'failed';
    stream.events = [
      { type: 'job:failed', data: { message: '已过期' } },
      { type: 'job:retrying', data: {} },
      { type: 'job:failed', data: { resultJson: JSON.stringify(result) } },
    ];
    restoredJobs = [
      {
        id: 'a',
        subjectId: SUBJECT_ID,
        paramsJson: '{"filename":"a.md"}',
        status: 'running',
        createdAt: '2026-12-16',
      },
    ];
    mount();
    fireEvent.click(await screen.findByText('a.md'));
    expect(screen.getAllByText(summary).length).toBeGreaterThan(0);
    expect(screen.queryByText(/调试堆栈|已过期/)).toBeNull();
    expect(!!screen.queryByRole('button', { name: '重试' })).toBe(canRetry);
  });

  it.each([
    ['url', '重新抓取并重试'],
    ['raw', '继续 · 1/2 个页面'],
    ['multi', '继续 · 1/2 个页面'],
    ['prompt', '继续 · 1/2 个页面'],
    [undefined, '重试'],
  ] as const)('失败后按来源 %s 判断下次能否续跑，保留的草稿不代表能继续', async (sourceKind, label) => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const checkpointProgress = { plan: true, chunkSummaries: 3, writerPages: 1, totalPages: 2 };
    vi.mocked(fetch).mockImplementation((url, init) => {
      if (String(url) === '/api/ingest?subjectId=' + SUBJECT_ID) return Promise.resolve(json([{
        subjectId: SUBJECT_ID, id: 'retry', sourceName: '样本', queueStatus: 'failed', createdAt: '2026-12-16',
        checkpointProgress,
      }]));
      if (String(url) === '/api/jobs/retry') return Promise.resolve(json({ checkpointProgress }));
      return original(url, init);
    });
    stream.status = 'failed';
    stream.events = [
      { type: 'ingest:start', data: { data: { sourceKind } } },
      { type: 'job:failed', data: { message: '抓取超时' } },
    ];
    mount();
    fireEvent.click(await screen.findByText('样本'));
    expect(screen.getByRole('button', { name: label })).toBeTruthy();
  });

  it.each([
    { data: { code: 'ingest-page-changed' } },
    { resultJson: JSON.stringify({ error: { code: 'ingest-page-changed', message: '正文冲突' } }) },
  ])('冲突失败时提示费用，点击从头采集前不发重试请求 %s', async data => {
    stream.status = 'failed';
    stream.events = [{ type: 'job:failed', data }];
    restoredJobs = [{
      id: 'a', subjectId: SUBJECT_ID, paramsJson: '{"filename":"a.md"}', status: 'failed', createdAt: '2026-12-16',
    }];
    const original = vi.mocked(fetch).getMockImplementation()!;
    const restarts: boolean[] = [];
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url) !== '/api/jobs/a/retry') return original(url, init);
      restarts.push(JSON.parse(String(init?.body)).allowRestart);
      return json({ id: 'a' }, 202);
    });
    mount();
    fireEvent.click(await screen.findByText('a.md'));
    await screen.findByText(/页面已更新.*重新消耗模型额度/);
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull();
    expect(restarts).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: '从头采集' }));
    expect(restarts).toEqual([true]);
  });

  it('Worker 复核 PDF 分块不符时，说明重跑原因和额度，等待用户确认', async () => {
    stream.status = 'failed';
    stream.events = [{ type: 'job:failed', data: { data: { code: 'ingest-pdf-changed' } } }];
    restoredJobs = [{
      id: 'a', subjectId: SUBJECT_ID, paramsJson: '{"filename":"a.pdf"}', status: 'failed', createdAt: '2026-12-16',
    }];
    mount();
    fireEvent.click(await screen.findByText('a.pdf'));
    await screen.findByText(/PDF 分块.*重新消耗模型额度/);
    expect(screen.getByRole('button', { name: '从头采集' })).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url) === '/api/jobs/a/retry')).toBe(false);
  });

  it.each([
    [{ code: 'restart-required' }, /没有可复用的进度.*重新消耗模型额度/],
    [{ code: 'restart-required', reason: 'pdf-changed' }, /PDF 分块.*重新消耗模型额度/],
    [{ code: 'restart-required', reason: 'source-changed' }, /资料分块.*重新消耗模型额度/],
  ] as const)('旧任务普通重试被拒绝时，先展示原因和额度提示，显式选择从头采集后重发 %j', async (result, warning) => {
    stream.status = 'failed';
    stream.events = [{ type: 'job:failed', data: { message: '计划不可用' } }];
    restoredJobs = [{
      id: 'a', subjectId: SUBJECT_ID, paramsJson: '{"filename":"a.md"}', status: 'failed', createdAt: '2026-12-16',
    }];
    const original = vi.mocked(fetch).getMockImplementation()!;
    const bodies: unknown[] = [];
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url) !== '/api/jobs/a/retry') return original(url, init);
      bodies.push(init?.body);
      return init?.body ? json({ id: 'a' }, 202) : json(result, 409);
    });
    mount();
    fireEvent.click(await screen.findByText('a.md'));
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await screen.findByText(warning);
    expect(bodies).toEqual([undefined]);
    fireEvent.click(screen.getByRole('button', { name: '从头采集' }));
    const changed = 'reason' in result && result.reason === 'source-changed';
    expect(bodies).toEqual([undefined, JSON.stringify({ allowRestart: true, ...(changed && { acceptSourceChange: true }) })]);
  });

  it('用户取消的任务显示已取消，详情不再提供重试', async () => {
    stream.status = 'failed';
    restoredJobs = [
      {
        id: 'a',
        subjectId: SUBJECT_ID,
        paramsJson: '{"filename":"a.md"}',
        status: 'failed',
        cancelled: true,
        createdAt: '2026-12-16',
      },
    ];
    mount();
    fireEvent.click(await screen.findByText('已取消'));
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull();
    expect(screen.getAllByText('已取消').length).toBeGreaterThan(0);
    expect(screen.queryByText('失败')).toBeNull();
  });

  async function openCancelled() {
    stream.status = 'failed';
    stream.events = [{ type: 'job:cancelled', data: {} }];
    restoredJobs = [{
      id: 'a', subjectId: SUBJECT_ID, paramsJson: '{"filename":"a.md"}',
      status: 'failed', cancelled: true, createdAt: '2026-12-16',
    }];
    mount();
    fireEvent.click(await screen.findByText('a.md'));
    return screen.findByRole('button', { name: '继续' });
  }

  it('停止后留在当前任务，可以直接继续或彻底删除', async () => {
    restoredJobs = [{
      id: 'a', subjectId: SUBJECT_ID, paramsJson: '{"filename":"a.md"}',
      status: 'pending', createdAt: '2026-12-16',
    }];
    mount();
    fireEvent.click(await screen.findByText('a.md'));
    fireEvent.click(screen.getByRole('button', { name: '停止' }));
    expect(await screen.findByRole('button', { name: '继续' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '彻底删除' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '关闭' })).toBeTruthy();
    expect(location.search).toContain('task=a');
  });

  it('有断点时复用原任务，重连进度且不重新上传', async () => {
    const button = await openCancelled();
    stream.reset.mockClear();
    vi.mocked(fetch).mockImplementationOnce(async () => {
      stream.events = [{ type: 'job:retrying', data: { manual: true } }];
      stream.status = 'pending';
      return json({ jobId: 'a' }, 202);
    });
    fireEvent.click(button);
    await screen.findByRole('button', { name: '停止' });
    expect(fetch).toHaveBeenCalledWith('/api/jobs/a/resume', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ subjectId: SUBJECT_ID, allowRestart: false }),
    }));
    expect(screen.queryByRole('button', { name: '彻底删除' })).toBeNull();
    expect(stream.reset).toHaveBeenCalled();
    expect(ingestBodies).toEqual([]);
    expect(location.search).toContain('task=a');
  });

  it.each([
    [{ error: 'restart-required' }, /没有可复用的进度/],
    [{ error: 'restart-required', reason: 'pdf-changed' }, /PDF 分块/],
    [{ error: 'restart-required', reason: 'source-changed' }, /资料分块.*重新消耗模型额度/],
    [{ error: 'page-changed' }, /页面已更新/],
  ] as const)('%j 时提示消耗，取消确认不会授权从头采集', async (result, reason) => {
    const button = await openCancelled();
    const original = vi.mocked(fetch).getMockImplementation()!;
    const restarts: boolean[] = [];
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url) !== '/api/jobs/a/resume') return original(url, init);
      const { allowRestart } = JSON.parse(String(init?.body));
      restarts.push(allowRestart);
      return allowRestart ? json({ jobId: 'a' }, 202) : json(result, 409);
    });
    fireEvent.click(button);
    expect((await screen.findByText(reason)).textContent).toMatch(/重新消耗模型额度/);
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(restarts).toEqual([false]);
    fireEvent.click(screen.getByRole('button', { name: '继续' }));
    fireEvent.click(await screen.findByRole('button', { name: '从头采集' }));
    expect(restarts).toEqual([false, false, true]);
  });

  it('继续确认期间研究正文变化，必须提示将改用当前版本并再次确认', async () => {
    const button = await openCancelled();
    const original = vi.mocked(fetch).getMockImplementation()!;
    const bodies: unknown[] = [];
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url) !== '/api/jobs/a/resume') return original(url, init);
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      if (!body.allowRestart) return json({ error: 'restart-required' }, 409);
      if (!body.acceptSourceChange) return json({ error: 'restart-required', reason: 'source-changed' }, 409);
      return json({ jobId: 'a' }, 202);
    });
    fireEvent.click(button);
    await screen.findByText(/没有可复用的进度/);
    fireEvent.click(screen.getByRole('button', { name: '从头采集' }));
    await screen.findByText(/资料分块.*单个网址.*重新获取.*研究.*当前保存的正文/);
    expect(bodies).toEqual([{ subjectId: SUBJECT_ID, allowRestart: false }, { subjectId: SUBJECT_ID, allowRestart: true }]);
    fireEvent.click(screen.getByRole('button', { name: '从头采集' }));
    expect(bodies[2]).toEqual({ subjectId: SUBJECT_ID, allowRestart: true, acceptSourceChange: true });
  });

  it('彻底删除要确认，失败可重试，成功才移除详情与最近记录', async () => {
    await openCancelled();
    const original = vi.mocked(fetch).getMockImplementation()!;
    let deletes = 0;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (init?.method !== 'DELETE') return original(url, init);
      expect(url).toBe('/api/jobs/a?subjectId=' + SUBJECT_ID);
      if (++deletes === 1) return json({}, 500);
      restoredJobs = [];
      return json({ deleted: true });
    });
    fireEvent.click(screen.getByRole('button', { name: '彻底删除' }));
    expect(screen.getByText(/原文件.*无法撤销/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(deletes).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: '彻底删除' }));
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await screen.findByText('删除失败，请重试。');
    expect(location.search).toContain('task=a');
    fireEvent.click(screen.getByRole('button', { name: '彻底删除' }));
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(location.search).toBe(''));
    expect(screen.queryByText('a.md')).toBeNull();
    expect(deletes).toBe(2);
  });

  it('命名文本显式重新采集传递 force，已有在途任务给出提示', async () => {
    mount();
    fireEvent.click(screen.getByRole('tab', { name: '文本' }));
    fireEvent.change(screen.getByLabelText('粘贴内容的文件名'), { target: { value: 'guide.md' } });
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '原文' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /重新采集/ }));
    fireEvent.click(screen.getByRole('button', { name: '开始采集' }));
    expect(await screen.findByText(/已在处理中/)).toBeTruthy();
    expect(ingestBodies[0]).toMatchObject({ force: true, filename: 'guide.md' });
  });

  it('切换入口后不把文本的强制重采选择带到文件批次', () => {
    const view = mount();
    fireEvent.click(screen.getByRole('tab', { name: '文本' }));
    fireEvent.change(screen.getByLabelText('粘贴内容的文件名'), { target: { value: 'guide.md' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /重新采集/ }));
    fireEvent.click(screen.getByRole('tab', { name: '文件' }));
    fireEvent.change(view.container.querySelector('input[type=file]')!, {
      target: { files: [new File(['a'], 'a.md')] },
    });
    expect((screen.getByRole('checkbox', { name: /重新采集/ }) as HTMLInputElement).checked).toBe(false);
  });

  it('鼠标选择文本仍能直接输入，方向键切换则把焦点留给标签栏', () => {
    mount();
    const tab = screen.getByRole('tab', { name: '文本' });
    fireEvent.click(tab, { detail: 1 });
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '正文' }));
    tab.focus();
    fireEvent.keyDown(tab, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'URL' }));
  });

  it('键盘切换采集方式只替换内容区，返回不丢文本草稿，输入时不重播', () => {
    mount();
    const tab = screen.getByRole('tab', { name: '文本' });
    fireEvent.click(tab);
    const first = screen.getByRole('tabpanel');
    fireEvent.change(screen.getByRole('textbox', { name: '正文' }), { target: { value: '正在整理的片段' } });
    expect(screen.getByRole('tabpanel')).toBe(first);
    fireEvent.keyDown(tab, { key: 'ArrowRight' });
    const second = screen.getByRole('tabpanel');
    expect(second).not.toBe(first);
    expect(document.activeElement?.getAttribute('aria-controls')).toBe(second.id);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(tab);
    expect(screen.getByDisplayValue('正在整理的片段')).toBeTruthy();
    expect(ingestBodies).toEqual([]);
  });

  it('同批后台采集复用全局摘要与补查，保留当前 SSE 和已结束任务的状态', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    restoredJobs = ids.map(id => ({
      id, subjectId: SUBJECT_ID, paramsJson: JSON.stringify({ filename: id + '.md' }),
      status: id === 'e' ? 'completed' : 'pending', createdAt: '2026-12-17',
    }));
    const summary = (id: string, status: string) => ({ id, status, type: 'ingest', subjectId: SUBJECT_ID, attemptCount: 1 });
    let updated = false;
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((url, init) => {
      if (String(url).startsWith('/api/jobs?view=overview')) return Promise.resolve(json(updated
        ? { active: [summary('b', 'running'), summary('e', 'pending')], recent: [summary('a', 'failed'), summary('c', 'completed')], attention: [] }
        : { active: ids.map(id => summary(id, 'pending')), recent: [], attention: [] }));
      if (String(url).startsWith('/api/jobs?view=tracked')) return Promise.resolve(json([summary('d', 'cancelled')]));
      return original(url, init);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    stream.subscribed.mockClear();
    render(
      <QueryClientProvider client={client}>
        <I18nProvider initialLocale="zh-CN"><GlobalJobTracker><IngestWorkbench /></GlobalJobTracker></I18nProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByText('a.md'));
    await screen.findByRole('tab', { name: /b.md.*排队/ });
    updated = true;
    await act(async () => { await client.invalidateQueries({ queryKey: ['job-overview'] }); });
    expect(await screen.findByRole('tab', { name: /b.md.*运行中/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /a.md.*排队/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /c.md.*已完成/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /d.md.*已取消/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /e.md.*已完成/ })).toBeTruthy();
    expect(stream.subscribed.mock.calls).toEqual([['a']]);
  });

  it('全批复用时，后台任务在慢文件回执前完成也能对齐已消费的摘要和补查', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const original = vi.mocked(fetch).getMockImplementation()!;
    let release!: () => void;
    const slow = new Promise<void>(resolve => { release = resolve; });
    const row = (id: string) => ({ id, type: 'ingest', status: 'completed', subjectId: SUBJECT_ID, attemptCount: 1 });
    let done = false;
    let uploads = 0;
    let recovered = 0;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url) === '/api/ingest') {
        const file = (init?.body as FormData).get('file') as File;
        uploads++;
        if (file.name === 'a.md') await slow;
        return json({ jobId: file.name[0], reused: 'active', status: 'running' }, 202);
      }
      if (String(url).startsWith('/api/jobs?view=overview')) {
        return json({ active: [], recent: done ? [row('b')] : [], attention: [] });
      }
      if (String(url).startsWith('/api/jobs?view=tracked')) {
        const extra = new URL(String(url), location.href).searchParams.getAll('id').filter(id => id === 'c');
        recovered += extra.length;
        return json(extra.map(row));
      }
      return original(url, init);
    });
    stream.subscribed.mockClear();
    const { container } = render(
      <QueryClientProvider client={client}>
        <I18nProvider initialLocale="zh-CN"><GlobalJobTracker><IngestWorkbench /></GlobalJobTracker></I18nProvider>
      </QueryClientProvider>,
    );
    await screen.findByText('读书会');
    const files = ['a.md', 'b.md', 'c.md'].map(name => new File([name], name));
    fireEvent.change(container.querySelector('input[type=file]')!, { target: { files } });
    fireEvent.click(screen.getByRole('button', { name: '开始采集' }));
    await waitFor(() => expect(uploads).toBe(3));
    done = true;
    const poll = () => act(async () => { await client.invalidateQueries({ queryKey: ['job-overview'] }); });
    await poll();
    await poll();
    await act(async () => { release(); });
    await screen.findByRole('tab', { name: /a.md/ });
    await poll();
    await poll();
    // b 的摘要可能先渲染。等本轮补查也反映到标签上，期间无需再查一次。
    const replies = recovered;
    expect(replies).toBeGreaterThan(0);
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /b.md.*已完成/ })).toBeTruthy();
      expect(screen.getByRole('tab', { name: /c.md.*已完成/ })).toBeTruthy();
    });
    expect(recovered).toBe(replies);
    expect(stream.subscribed.mock.calls).toEqual([['a']]);
    expect(uploads).toBe(3);
  });

  it('归档目标显示和顶栏一致的主题名称', async () => {
    mount();
    expect(await screen.findByText('人工智能基础')).toBeTruthy();
  });

  it('同名且大小时间相同的文件按字节判重，追加选择不覆盖未完成的比较', async () => {
    const { container } = mount();
    const input = container.querySelector<HTMLInputElement>('input[type=file]')!;
    const sample = (text: string) => new File([text], '测量.txt', { lastModified: 88 });
    fireEvent.change(input, { target: { files: [sample('11'), sample('12'), sample('12')] } });
    fireEvent.drop(container.querySelector('.ingest-composer')!, { dataTransfer: { files: [sample('13')] } });
    await waitFor(() => expect(screen.getAllByRole('button', { name: '移除 测量.txt' })).toHaveLength(3));
    expect((screen.getByRole('button', { name: /开始采集/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('本地文件可逐个移出，仅切换方式不清空选择，移除最后一个后禁止提交', () => {
    const { container } = mount();
    const input = container.querySelector<HTMLInputElement>('input[type=file]')!;
    const files = [new File(['one'], 'one.md'), new File(['two'], 'two.txt')];
    fireEvent.change(input, { target: { files } });
    fireEvent.click(screen.getByRole('button', { name: '移除 one.md' }));
    expect(screen.queryByRole('button', { name: '移除 one.md' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: '文本' }));
    expect(screen.getByRole('textbox', { name: '正文' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: '文件' }));
    fireEvent.click(screen.getByRole('button', { name: '移除 two.txt' }));
    expect((screen.getByRole('button', { name: /开始采集/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(ingestBodies).toEqual([]);
  });

  it('离开后按工作主题找回草稿和目标，只提交给本次选择的主题', async () => {
    let view = mount();
    fireEvent.click(screen.getByRole('tab', { name: 'URL' }));
    fireEvent.change(screen.getByLabelText(/要采集的 URL/), { target: { value: 'https://example.com/abc' } });
    fireEvent.click(screen.getByRole('tab', { name: '文本' }));
    fireEvent.change(screen.getByLabelText('粘贴内容的文件名'), { target: { value: 'draft.md' } });
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '私有草稿' } });
    await screen.findByText('读书会');
    fireEvent.change(screen.getByRole('combobox', { name: '归档到' }), { target: { value: 'b' } });
    view.unmount();
    useUIStore.getState().setCurrentSubject({ id: 'b', slug: 'books' });
    view = mount();
    fireEvent.click(screen.getByRole('tab', { name: '文本' }));
    expect(screen.queryByDisplayValue('私有草稿')).toBeNull();
    view.unmount();
    useUIStore.getState().setCurrentSubject({ id: SUBJECT_ID, slug: 'general' });
    mount();
    await screen.findByText('读书会');
    expect(screen.getByDisplayValue('读书会')).toBeTruthy();
    expect(screen.getByDisplayValue('私有草稿')).toBeTruthy();
    expect(screen.getByDisplayValue('draft.md')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '开始采集' }));
    await screen.findByRole('button', { name: /继续添加/ });
    expect(ingestBodies[0]).toMatchObject({ subjectId: 'b', text: '私有草稿' });
    expect(useUIStore.getState().currentSubjectId).toBe(SUBJECT_ID);
    fireEvent.click(screen.getByRole('button', { name: /继续添加/ }));
    expect(screen.getByDisplayValue('人工智能基础')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'URL' }));
    expect(screen.getByDisplayValue('https://example.com/abc')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: '文本' }));
    expect(screen.queryByDisplayValue('私有草稿')).toBeNull();
  });

  it('恢复排队任务时仍能直接新建，查看任务再返回保留输入', async () => {
    restoredJobs = [{ id: 'a', subjectId: SUBJECT_ID, paramsJson: '{"filename":"a.md"}', status: 'pending', createdAt: '2026-12-16' }];
    mount();
    await screen.findByText('a.md');
    fireEvent.click(screen.getByRole('tab', { name: '文本' }));
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '第二篇' } });
    fireEvent.click(screen.getByText('a.md'));
    expect(screen.getAllByText(/排队中/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /继续添加/ }));
    expect(screen.getByDisplayValue('第二篇')).toBeTruthy();
  });

  it.each([202, 409])('在 A 中打开 B 的最近采集，认证绑定 B 和当前失败事件，工作区保持 A · %i', async (status) => {
    stream.reset.mockClear();
    const original = vi.mocked(fetch).getMockImplementation()!;
    const submissions: unknown[] = [];
    vi.mocked(fetch).mockImplementation((url, init) => {
      if (String(url) === '/api/ingest?subjectId=b') return Promise.resolve(json([{
        subjectId: 'b', id: 'need-auth', sourceName: 'B 的网页', queueStatus: 'failed', createdAt: '2026-12-16',
      }]));
      if (String(url) === '/api/jobs/need-auth/url-auth') {
        submissions.push(JSON.parse(init?.body as string));
        if (status === 409) return Promise.resolve(json({ code: 'URL_AUTH_CHANGED' }, 409));
        return Promise.resolve(json({ jobId: 'need-auth', status: 'pending' }, 202));
      }
      return original(url, init);
    });
    stream.status = 'failed';
    stream.events = [
      { type: 'ingest:start', data: { data: { sourceKind: 'url' } } },
      { type: 'ingest:auth-required', id: 'event-b', data: { data: {
        code: 'url-auth-required', status: 401, sourceId: 'src-b', authOrigin: 'https://example.invalid',
      } } },
      { type: 'job:failed', id: 'final', data: {} },
    ];
    mount();
    await screen.findByText('读书会');
    fireEvent.change(screen.getByRole('combobox', { name: '归档到' }), { target: { value: 'b' } });
    fireEvent.click(await screen.findByText('B 的网页'));
    fireEvent.click(await screen.findByRole('button', { name: '登录' }));
    fireEvent.change(await screen.findByPlaceholderText('session=…'), { target: { value: 'test=fixture' } });
    fireEvent.click(screen.getByRole('button', { name: '认证并重试' }));
    await waitFor(() => expect(submissions).toHaveLength(1));
    expect(submissions).toEqual([{ subjectId: 'b', challengeId: 'event-b', cookie: 'test=fixture' }]);
    if (status === 409) {
      await waitFor(() => expect(stream.reset).toHaveBeenCalledOnce());
      expect(screen.queryByDisplayValue('test=fixture')).toBeNull();
    } else expect(stream.reset).not.toHaveBeenCalled();
    expect(useUIStore.getState().currentSubjectId).toBe(SUBJECT_ID);
  });

  it('跨主题的旧结果使用文章标题和归档主题，过滤索引日志并区分复用', async () => {
    stream.status = 'completed';
    completed = true;
    mount();
    await screen.findByText('读书会');
    fireEvent.change(screen.getByRole('combobox', { name: '归档到' }), { target: { value: 'b' } });
    fireEvent.click(screen.getByRole('tab', { name: '文本' }));
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '旧版' } });
    fireEvent.click(screen.getByRole('button', { name: '开始采集' }));
    const result = await screen.findByRole('link', { name: '读书笔记' });
    expect(result.getAttribute('href')).toBe('/wiki/notes?s=books');
    expect(screen.queryByText(/已提交|^index$|^log$/)).toBeNull();
    expect(screen.getByText(/已收录/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /继续采集|继续添加/ })).toHaveLength(1);
  });

  it('提交时离开页面，成功回执不能修改新页面且要清理对应的旧草稿', async () => {
    const view = mount();
    await screen.findByText('读书会');
    fireEvent.click(screen.getByRole('tab', { name: '文本' }));
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '已入队' } });
    let finish!: (r: Response) => void;
    vi.mocked(fetch).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: '开始采集' }));
    view.unmount();
    history.replaceState(null, '', '/subjects');
    await act(async () => { finish(json({ jobId: 'slow' })); });
    expect(location.pathname + location.search).toBe('/subjects');
    mount();
    expect(screen.queryByDisplayValue('已入队')).toBeNull();
  });

  it.each(['继续', '彻底删除'])('%s A 尚未返回时切到 B，回执只更新 A 的状态与缓存', async action => {
    restoredJobs = [
      { id: 'a', subjectId: SUBJECT_ID, paramsJson: '{"filename":"a.md"}', status: 'failed', cancelled: true, createdAt: '2026-12-16' },
      { id: 'b', subjectId: SUBJECT_ID, paramsJson: '{"filename":"b.md"}', status: 'pending', createdAt: '2026-12-17' },
    ];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mount(client);
    fireEvent.click(await screen.findByText('a.md'));
    const deleting = action === '彻底删除';
    let finish!: (res: Response) => void;
    vi.mocked(fetch).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    fireEvent.click(await screen.findByRole('button', { name: action }));
    if (deleting) fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    fireEvent.click(screen.getByRole('tab', { name: /b.md/ }));
    await act(async () => { finish(deleting ? json({ deleted: true }) : json({ jobId: 'a' }, 202)); });
    expect(screen.getByRole('heading', { name: /b.md/ })).toBeTruthy();
    expect(location.search).toContain('task=b');
    const recent = client.getQueryData<{ id: string; cancelled?: boolean; queueStatus: string }[]>(['ingest-recent', SUBJECT_ID])!;
    expect(recent.find(row => row.id === 'b')?.queueStatus).toBe('pending');
    if (deleting) {
      expect(recent.find(row => row.id === 'a')).toBeUndefined();
      expect(screen.queryByRole('tab', { name: /a.md/ })).toBeNull();
    } else {
      expect(recent.find(row => row.id === 'a')).toMatchObject({ cancelled: false, queueStatus: 'pending' });
      expect(screen.getByRole('tab', { name: /a.md/ }).textContent).toContain('排队');
    }
  });

  it('继续请求返回前切到 B 又切回 A，新打开的 A 重新订阅进度', async () => {
    restoredJobs = [
      { id: 'a', subjectId: SUBJECT_ID, paramsJson: '{"filename":"a.md"}', status: 'failed', cancelled: true, createdAt: '2026-12-16' },
      { id: 'b', subjectId: SUBJECT_ID, paramsJson: '{"filename":"b.md"}', status: 'pending', createdAt: '2026-12-17' },
    ];
    mount();
    fireEvent.click(await screen.findByText('a.md'));
    let finish!: (res: Response) => void;
    vi.mocked(fetch).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    fireEvent.click(await screen.findByRole('button', { name: '继续' }));
    fireEvent.click(screen.getByRole('tab', { name: /b.md/ }));
    stream.events = [{ type: 'job:cancelled', data: {} }];
    stream.status = 'failed';
    fireEvent.click(screen.getByRole('tab', { name: /a.md/ }));
    await screen.findByRole('button', { name: '继续' });
    stream.subscribed.mockClear();
    await act(async () => { finish(json({ jobId: 'a' }, 202)); });
    expect(stream.subscribed).toHaveBeenCalledWith('a');
    expect(location.search).toContain('task=a');
  });

  it('停止 A 时已添加 B，A 的迟到回执不移除 B 或切走', async () => {
    restoredJobs = [{ id: 'a', subjectId: SUBJECT_ID, paramsJson: '{"filename":"a.md"}', status: 'pending', createdAt: '2026-12-16' }];
    mount();
    fireEvent.click(await screen.findByText('a.md'));
    let finish!: (res: Response) => void;
    vi.mocked(fetch).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: '停止' }));
    fireEvent.click(screen.getByRole('button', { name: /继续添加/ }));
    fireEvent.click(screen.getByRole('tab', { name: '文本' }));
    fireEvent.change(screen.getByLabelText('粘贴内容的文件名'), { target: { value: 'b.md' } });
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: 'B' } });
    fireEvent.click(screen.getByRole('button', { name: '开始采集' }));
    await screen.findByRole('tab', { name: /b.md/ });
    await act(async () => { finish(json({ ok: true })); });
    expect(screen.getByRole('heading', { name: /b.md/ })).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(location.search).toContain('task=job-prompt-1');
  });

  it('复用旧结果时刷新原地址保留本次回执', async () => {
    completed = true;
    stream.status = 'completed';
    const view = mount();
    await screen.findByText('读书会');
    fireEvent.change(screen.getByRole('combobox', { name: '归档到' }), { target: { value: 'b' } });
    fireEvent.click(screen.getByRole('tab', { name: '文本' }));
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '旧版' } });
    fireEvent.click(screen.getByRole('button', { name: '开始采集' }));
    await screen.findByRole('link', { name: '读书笔记' });
    view.unmount();
    mount();
    await screen.findByRole('link', { name: '读书笔记' });
    expect(screen.getByText(/上次结果 · 1/)).toBeTruthy();
  });

  it('预览失败降级时依照页面目录顺序推荐', async () => {
    history.replaceState(null, '', '/ingest?task=old');
    stream.status = 'completed';
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((url, init) => {
      if (String(url).includes('/preview?')) return Promise.resolve(json({}, 503));
      if (String(url) === '/api/jobs/old')
        return Promise.resolve(
          json({
            id: 'old',
            type: 'ingest',
            subjectId: 'b',
            status: 'completed',
            paramsJson: '{}',
            resultJson: JSON.stringify({ pagesCreated: ['a', 'b'] }),
          }),
        );
      if (String(url).startsWith('/api/pages?subjectId=b'))
        return Promise.resolve(
          json([
            { slug: 'b', title: 'B', tags: [] },
            { slug: 'a', title: 'A', tags: [] },
          ]),
        );
      return original(url, init);
    });
    mount();
    expect((await screen.findByRole('link', { name: '开始阅读' })).getAttribute('href')).toBe('/wiki/b?s=books');
  });
  it('文章目录读取失败可单独重试，不重新采集', async () => {
    history.replaceState(null, '', '/ingest?task=old');
    stream.status = 'completed';
    const original = vi.mocked(fetch).getMockImplementation()!;
    let fail = true;
    vi.mocked(fetch).mockImplementation((url, init) => {
      if (String(url).startsWith('/api/pages') && fail) { fail = false; return Promise.resolve(json({}, 503)); }
      return original(url, init);
    });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /重新读取结果/ }));
    await screen.findByRole('link', { name: '读书笔记' });
    expect(ingestBodies).toHaveLength(0);
  });

  it('快捷上传失败保留独立草稿的输入方式与归档主题', async () => {
    const view = mount();
    await screen.findByText('读书会');
    fireEvent.click(screen.getByRole('tab', { name: '文本' }));
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '留待提交' } });
    fireEvent.change(screen.getByRole('combobox', { name: '归档到' }), { target: { value: 'b' } });
    view.unmount();
    setPendingIngestFile(new File(['test'], 'quick.txt'));
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((url, init) => String(url) === '/api/ingest'
      ? Promise.resolve(json({ error: '上传失败' }, 500)) : original(url, init));
    mount();
    await screen.findByText('上传失败');
    expect(screen.getByDisplayValue('留待提交')).toBeTruthy();
    expect(screen.getByDisplayValue('读书会')).toBeTruthy();
  });

  it('本地文件只投递给所选主题，刷新不会再次上传或自动勾选重采', async () => {
    const view = mount();
    await screen.findByText('读书会');
    fireEvent.change(screen.getByRole('combobox', { name: '归档到' }), { target: { value: 'b' } });
    const file = new File(['redacted'], 'one.md');
    fireEvent.change(view.container.querySelector('input[type=file]')!, { target: { files: [file] } });
    fireEvent.click(screen.getByRole('checkbox'));
    view.unmount();
    const restored = mount();
    await screen.findByText('读书会');
    expect(screen.getByText(/重新选择上次/)).toBeTruthy();
    expect(ingestBodies).toHaveLength(0);
    fireEvent.change(restored.container.querySelector('input[type=file]')!, { target: { files: [file] } });
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '开始采集' }));
    await screen.findByRole('button', { name: /继续添加/ });
    expect(ingestBodies[0]).toMatchObject({ subjectId: 'b', file });
  });

  it('批量网址部分入队，返回后只保留失败项和当时的归档目标', async () => {
    mount();
    await screen.findByText('读书会');
    fireEvent.change(screen.getByRole('combobox', { name: '归档到' }), { target: { value: 'b' } });
    fireEvent.click(screen.getByRole('tab', { name: 'URL' }));
    const urls = ['https://example.org/one', 'https://example.org/two'];
    fireEvent.change(screen.getByLabelText(/要采集的 URL/), { target: { value: urls.join('\n') } });
    vi.mocked(fetch).mockResolvedValueOnce(json({ results: [
      { url: urls[0], jobId: 'first' }, { url: urls[1], error: 'Failed' },
    ] }));
    fireEvent.click(screen.getByRole('button', { name: '开始采集' }));
    await screen.findByRole('button', { name: /继续添加/ });
    const request = vi.mocked(fetch).mock.calls.find(([url]) => url === '/api/ingest');
    expect(JSON.parse(request![1]!.body as string)).toMatchObject({ subjectId: 'b', urls });
    fireEvent.click(screen.getByRole('button', { name: /继续添加/ }));
    expect(screen.getByDisplayValue('读书会')).toBeTruthy();
    expect(screen.getByDisplayValue(urls[1])).toBeTruthy();
  });

  it('研究提纲和最终提交使用同一归档主题', async () => {
    mount();
    await screen.findByText('读书会');
    fireEvent.change(screen.getByRole('combobox', { name: '归档到' }), { target: { value: 'b' } });
    fireEvent.click(screen.getByRole('tab', { name: '研究主题' }));
    fireEvent.change(screen.getByRole('textbox', { name: '研究主题' }), { target: { value: '时间' } });
    fireEvent.click(screen.getByRole('button', { name: '生成研究提纲' }));
    await screen.findByDisplayValue('聚焦 tokio 与 async-std 的调度模型对比');
    const call = vi.mocked(fetch).mock.calls.find(([url]) => String(url).includes('/research/brief'));
    expect(JSON.parse(call![1]!.body as string)).toMatchObject({ subjectId: 'b' });
    fireEvent.click(screen.getByRole('button', { name: '按提示词采集' }));
    await waitFor(() => expect(ingestBodies[0]).toMatchObject({ subjectId: 'b' }));
  });

  it('Tab 栏含「研究主题」；切换后显示主题输入框与说明，主题为空时「生成研究提纲」禁用', () => {
    mount();
    fireEvent.click(screen.getByRole('tab', { name: '研究主题' }));
    const input = screen.getByRole('textbox', { name: '研究主题' });
    expect(input.getAttribute('maxlength')).toBe('500');
    expect(screen.getByText(/先针对主题生成一段可编辑的提示词/)).toBeTruthy();
    expect((screen.getByRole('button', { name: /生成研究提纲/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: 'Rust 异步运行时' } });
    expect((screen.getByRole('button', { name: /生成研究提纲/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('点「生成研究提纲」弹出提示词弹窗：调用 brief 接口、无「联网搜索」勾选框；确认后入队并切到任务详情', async () => {
    mount();
    fireEvent.click(screen.getByRole('tab', { name: '研究主题' }));
    fireEvent.change(screen.getByRole('textbox', { name: '研究主题' }), { target: { value: 'Rust 异步运行时' } });
    fireEvent.click(screen.getByRole('button', { name: /生成研究提纲/ }));

    const dialog = await screen.findByRole('dialog');
    expect(briefCalls).toBe(1);
    expect(dialog.querySelector('input[type="checkbox"]')).toBeNull();
    expect(ingestBodies).toHaveLength(0);

    const textarea = await screen.findByDisplayValue('聚焦 tokio 与 async-std 的调度模型对比');
    const edited = '    改过的简报\n    例子 3½\n';
    fireEvent.change(textarea, { target: { value: edited } });
    fireEvent.click(screen.getByRole('button', { name: '按提示词采集' }));

    await waitFor(() => expect(ingestBodies).toHaveLength(1));
    expect(ingestBodies[0]).toEqual({ subjectId: SUBJECT_ID, prompt: edited, topic: 'Rust 异步运行时' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // 任务详情视图（切换条 + 详情头）：任务名即主题
    expect((await screen.findAllByText('Rust 异步运行时')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('tab', { name: '研究主题' })).toBeNull();
  });

  it('关闭弹窗回到表单，主题保留可再次提交', async () => {
    mount();
    fireEvent.click(screen.getByRole('tab', { name: '研究主题' }));
    fireEvent.change(screen.getByRole('textbox', { name: '研究主题' }), { target: { value: 'Rust 异步运行时' } });
    fireEvent.click(screen.getByRole('button', { name: /生成研究提纲/ }));
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((screen.getByRole('textbox', { name: '研究主题' }) as HTMLInputElement).value).toBe('Rust 异步运行时');
    expect(ingestBodies).toHaveLength(0);
  });
  it('主题框回车即提交；IME 组词中的回车（isComposing 或 Safari 的 keyCode 229）不提交', async () => {
    mount();
    fireEvent.click(screen.getByRole('tab', { name: '研究主题' }));
    const input = screen.getByRole('textbox', { name: '研究主题' });
    fireEvent.change(input, { target: { value: 'Rust 异步运行时' } });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(briefCalls).toBe(0);
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByRole('dialog');
    expect(briefCalls).toBe(1);
  });

  it('空白主题回车：显示「请输入研究主题」告警，不弹窗', () => {
    mount();
    fireEvent.click(screen.getByRole('tab', { name: '研究主题' }));
    const input = screen.getByRole('textbox', { name: '研究主题' });
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toContain('请输入研究主题');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(briefCalls).toBe(0);
  });

  it('入队后点「继续添加」：回到「自动」Tab，主题已清空', async () => {
    stream.status = 'completed';
    mount();
    fireEvent.click(screen.getByRole('tab', { name: '研究主题' }));
    fireEvent.change(screen.getByRole('textbox', { name: '研究主题' }), { target: { value: 'Rust 异步运行时' } });
    fireEvent.click(screen.getByRole('button', { name: /生成研究提纲/ }));
    await screen.findByDisplayValue('聚焦 tokio 与 async-std 的调度模型对比');
    fireEvent.click(screen.getByRole('button', { name: '按提示词采集' }));
    await waitFor(() => expect(ingestBodies).toHaveLength(1));
    fireEvent.click(await screen.findByRole('button', { name: /继续采集/ }));
    expect(screen.getByRole('tab', { name: '自动', selected: true })).toBeTruthy();
    expect((screen.getByRole('textbox', { name: '添加资料' }) as HTMLTextAreaElement).value).toBe('');
    fireEvent.click(screen.getByRole('tab', { name: '研究主题' }));
    expect((screen.getByRole('textbox', { name: '研究主题' }) as HTMLInputElement).value).toBe('');
  });

  it('关闭弹窗后同一主题再点「生成研究提纲」：显示修改过的提示词，不再请求 brief', async () => {
    mount();
    fireEvent.click(screen.getByRole('tab', { name: '研究主题' }));
    fireEvent.change(screen.getByRole('textbox', { name: '研究主题' }), { target: { value: 'Rust 异步运行时' } });
    fireEvent.click(screen.getByRole('button', { name: /生成研究提纲/ }));
    const textarea = await screen.findByRole('textbox', { name: '研究提示词' }) as HTMLTextAreaElement;
    await waitFor(() => expect(textarea.value).toContain('tokio'));
    fireEvent.change(textarea, { target: { value: '我改过的提示词' } });
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: /生成研究提纲/ }));
    const reopened = await screen.findByRole('textbox', { name: '研究提示词' }) as HTMLTextAreaElement;
    expect(reopened.value).toBe('我改过的提示词');
    expect(briefCalls).toBe(1);
  });

  it('弹窗有「重新生成」：点击后再次请求 brief 并换成新的一份', async () => {
    mount();
    fireEvent.click(screen.getByRole('tab', { name: '研究主题' }));
    fireEvent.change(screen.getByRole('textbox', { name: '研究主题' }), { target: { value: 'Rust 异步运行时' } });
    fireEvent.click(screen.getByRole('button', { name: /生成研究提纲/ }));
    const textarea = await screen.findByRole('textbox', { name: '研究提示词' }) as HTMLTextAreaElement;
    await waitFor(() => expect(textarea.value).toContain('tokio'));
    fireEvent.change(textarea, { target: { value: '我改过的提示词' } });
    fireEvent.click(screen.getByRole('button', { name: '重新生成' }));
    await waitFor(() => expect(textarea.value).toBe('第二份提示词'));
    expect(briefCalls).toBe(2);
  });

  it('重新挂载（切页 / 刷新）后主题输入框填回最近未提交的主题；确认采集后不再填回', async () => {
    const first = mount();
    fireEvent.click(screen.getByRole('tab', { name: '研究主题' }));
    fireEvent.change(screen.getByRole('textbox', { name: '研究主题' }), { target: { value: 'Rust 异步运行时' } });
    fireEvent.click(screen.getByRole('button', { name: /生成研究提纲/ }));
    await waitFor(() => expect((screen.getByRole('textbox', { name: '研究提示词' }) as HTMLTextAreaElement).value).toContain('tokio'));
    first.unmount();

    const second = mount();
    fireEvent.click(screen.getByRole('tab', { name: '研究主题' }));
    await waitFor(() => expect((screen.getByRole('textbox', { name: '研究主题' }) as HTMLInputElement).value).toBe('Rust 异步运行时'));
    fireEvent.click(screen.getByRole('button', { name: /生成研究提纲/ }));
    await screen.findByRole('dialog');
    expect(briefCalls).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: '按提示词采集' }));
    await waitFor(() => expect(ingestBodies).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    second.unmount();

    mount();
    fireEvent.click(screen.getByRole('tab', { name: '研究主题' }));
    expect((screen.getByRole('textbox', { name: '研究主题' }) as HTMLInputElement).value).toBe('');
  });

  it('分批选入文件追加去重并保留先选顺序，「清空已选」一次重置', async () => {
    const view = mount();
    const input = view.container.querySelector('input[type="file"]') as HTMLInputElement;
    const a = new File(['a'], 'a.md', { lastModified: 1 });
    const b = new File(['bb'], 'b.md', { lastModified: 2 });
    fireEvent.change(input, { target: { files: [a] } });
    fireEvent.change(input, {
      target: { files: [b, new File(['a'], 'a.md', { lastModified: 1 }), a] },
    });
    await screen.findByText('已选择 2 个文件');
    const titles = Array.from(view.container.querySelectorAll('ul li span[title]')).map((el) =>
      el.getAttribute('title'),
    );
    expect(titles).toEqual(['a.md', 'b.md']);
    expect(screen.getByRole('button', { name: '移除 a.md' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '移除 b.md' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '清空已选' }));
    expect(screen.queryByRole('button', { name: '移除 a.md' })).toBeNull();
    expect(screen.queryByRole('button', { name: '移除 b.md' })).toBeNull();
    expect(screen.queryByRole('button', { name: '清空已选' })).toBeNull();
  });

  it('拖放及粘贴文件同样追加去重并切到文件模式', () => {
    const view = mount();
    const field = screen.getByRole('textbox', { name: '添加资料' });
    const a = new File(['a'], 'a.md', { lastModified: 1 });
    fireEvent.paste(field, { clipboardData: { files: [a] } });
    expect(screen.getByRole('tab', { name: '文件' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.drop(view.container.querySelector('.ingest-composer')!, {
      dataTransfer: { files: [new File(['b'], 'b.md', { lastModified: 2 }), a] },
    });
    expect(screen.getByText('已选择 2 个文件')).toBeTruthy();
    const titles = Array.from(view.container.querySelectorAll('ul li span[title]')).map((el) =>
      el.getAttribute('title'),
    );
    expect(titles).toEqual(['a.md', 'b.md']);
  });

  it('文件与文本提交成功后回到自动入口并清空输入', async () => {
    const first = mount();
    const input = first.container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['a'], 'a.md', { lastModified: 1 })] } });
    fireEvent.click(screen.getByRole('button', { name: '开始采集' }));
    fireEvent.click(await screen.findByRole('button', { name: /继续添加/ }));
    expect(screen.getByRole('tab', { name: '自动' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('textbox', { name: '添加资料' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '移除 a.md' })).toBeNull();
    first.unmount();

    const second = mount();
    fireEvent.click(screen.getByRole('tab', { name: '文本' }));
    fireEvent.change(screen.getByRole('textbox', { name: '正文' }), { target: { value: '一段正文' } });
    fireEvent.click(screen.getByRole('button', { name: '开始采集' }));
    fireEvent.click(await screen.findByRole('button', { name: /继续添加/ }));
    expect(screen.getByRole('tab', { name: '自动' }).getAttribute('aria-selected')).toBe('true');
    expect((screen.getByRole('textbox', { name: '添加资料' }) as HTMLTextAreaElement).value).toBe('');
    second.unmount();
  });

  it('批量上传独立推进，乱序返回仍打开选中的第一项，共用任务只记录一次', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let release!: () => void;
    const slow = new Promise<void>(resolve => { release = resolve; });
    const started: string[] = [];
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url) !== '/api/ingest') return original(url, init);
      const form = init?.body as FormData;
      const file = form.get('file') as File;
      ingestBodies.push(Object.fromEntries(form.entries()));
      started.push(file.name);
      if (file.name === 'one.md') await slow;
      if (file.name === 'two.md') return json({ jobId: 'second', reused: 'active', status: 'running' });
      return json({ jobId: file.name === 'one.md' ? 'first' : 'second' }, 202);
    });
    const view = mount();
    await screen.findByText('读书会');
    fireEvent.change(screen.getByRole('combobox', { name: '归档到' }), { target: { value: 'b' } });
    const files = ['one.md', 'two.md', 'three.md'].map(name => new File([name], name));
    fireEvent.change(view.container.querySelector('input[type=file]')!, { target: { files } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '开始采集' }));
    expect.soft(started).toEqual(files.map(file => file.name));
    await act(async () => { release(); });
    await screen.findByRole('button', { name: /继续添加/ });
    expect(new URLSearchParams(window.location.search).get('task')).toBe('first');
    expect(ingestBodies).toEqual(files.map(file => ({ file, subjectId: 'b', force: 'true' })));
    expect(sessionStorage.getItem('ingest:reused:second')).toBeNull();
  });

  it('批量文件部分失败时保留文件模式与失败明细', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    let uploads = 0;
    vi.mocked(fetch).mockImplementation((url, init) => {
      if (String(url) === '/api/ingest') {
        uploads += 1;
        if (uploads === 1) return Promise.resolve(json({ jobId: 'job-ok', sourceId: 's-1' }, 202));
        return Promise.resolve(json({ error: '格式损坏' }, 415));
      }
      return original(url, init);
    });
    const view = mount();
    const input = view.container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        files: [
          new File(['ok'], 'ok.md', { lastModified: 1 }),
          new File(['bad'], 'bad.md', { lastModified: 2 }),
        ],
      },
    });
    fireEvent.click(screen.getByRole('button', { name: '开始采集' }));
    expect((await screen.findByRole('alert')).textContent).toContain('格式损坏');
    fireEvent.click(screen.getByRole('button', { name: /继续添加/ }));
    expect(screen.getByRole('tab', { name: '文件' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('button', { name: '移除 bad.md' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '移除 ok.md' })).toBeNull();
  });
});
