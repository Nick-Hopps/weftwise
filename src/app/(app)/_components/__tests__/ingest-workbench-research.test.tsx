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
const stream = vi.hoisted(() => ({ status: 'pending' as 'pending' | 'completed' }));
vi.mock('@/hooks/use-job-stream', () => ({
  useJobStream: () => ({ events: [], status: stream.status, latestMessage: null, reset: () => undefined }),
}));

import { setPendingIngestFile } from '@/lib/pending-ingest-file';
import { I18nProvider } from '@/components/i18n-provider';
import { IngestWorkbench } from '../ingest-workbench';

const SUBJECT_ID = 'subject-1';
let ingestBodies: unknown[] = [];
let briefCalls = 0;
let restoredJobs: unknown[] = [];
let completed = false;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function installFetch(): void {
  restoredJobs = [];
  completed = false;
  ingestBodies = [];
  briefCalls = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input);
    if (url === '/api/subjects') return json([{ id: SUBJECT_ID, slug: 'general', name: '人工智能基础' }, { id: 'b', slug: 'books', name: '读书会' }]);
    if (url.startsWith('/api/jobs?status=pending')) return json(restoredJobs);
    if (url.startsWith('/api/jobs/')) return json({ id: 'old', type: 'ingest', subjectId: 'b', status: 'completed', paramsJson: '{"filename":"old.md"}', resultJson: JSON.stringify({ pagesCreated: ['index', 'log', 'notes'], pagesUpdated: ['log'] }) });
    if (url.startsWith('/api/jobs')) return json([]);
    if (url.startsWith('/api/pages?subjectId=b')) return json([{ slug: 'notes', title: '读书笔记', tags: [] }]);
    if (url.startsWith('/api/research/brief')) {
      briefCalls += 1;
      return json({ briefs: [briefCalls === 1 ? '聚焦 tokio 与 async-std 的调度模型对比' : '第二份提示词'] });
    }
    if (url === '/api/ingest') {
      ingestBodies.push(init?.body instanceof FormData ? Object.fromEntries(init.body.entries()) : JSON.parse(init?.body as string));
      if (completed) return json({ jobId: 'old', reused: 'completed', status: 'completed' });
      if (ingestBodies[0] && Object.hasOwn(ingestBodies[0] as object, 'force')) return json({ jobId: 'same', reused: 'active', status: 'running' }, 202);
      return json({ jobId: 'job-prompt-1', sourceId: 'src-1' }, 202);
    }
    throw new Error(`unexpected fetch: ${url}`);
  }));
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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
    installFetch();
    useUIStore.getState().setCurrentSubject({ id: SUBJECT_ID, slug: 'general' });
    window.sessionStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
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

  it('归档目标显示和顶栏一致的主题名称', async () => {
    mount();
    expect(await screen.findByText('人工智能基础')).toBeTruthy();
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
    expect(screen.getByRole('tab', { name: /b.md/, selected: true })).toBeTruthy();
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
    fireEvent.change(textarea, { target: { value: '改过的简报' } });
    fireEvent.click(screen.getByRole('button', { name: '按提示词采集' }));

    await waitFor(() => expect(ingestBodies).toHaveLength(1));
    expect(ingestBodies[0]).toEqual({ subjectId: SUBJECT_ID, prompt: '改过的简报', topic: 'Rust 异步运行时' });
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

  it('入队后点「继续采集」：回到「文件」Tab，主题已清空', async () => {
    stream.status = 'completed';
    mount();
    fireEvent.click(screen.getByRole('tab', { name: '研究主题' }));
    fireEvent.change(screen.getByRole('textbox', { name: '研究主题' }), { target: { value: 'Rust 异步运行时' } });
    fireEvent.click(screen.getByRole('button', { name: /生成研究提纲/ }));
    await screen.findByDisplayValue('聚焦 tokio 与 async-std 的调度模型对比');
    fireEvent.click(screen.getByRole('button', { name: '按提示词采集' }));
    await waitFor(() => expect(ingestBodies).toHaveLength(1));
    fireEvent.click(await screen.findByRole('button', { name: /继续采集/ }));
    expect(screen.getByRole('tab', { name: '文件', selected: true })).toBeTruthy();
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
});
