// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import '@/test/local-storage-shim';
import { useUIStore } from '@/stores/ui-store';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/ingest',
}));

// 任务详情视图订阅 SSE；jsdom 没有 EventSource，这里只需要它按给定状态渲染出来
const stream = vi.hoisted(() => ({ status: 'pending' as 'pending' | 'completed' }));
vi.mock('@/hooks/use-job-stream', () => ({
  useJobStream: () => ({ events: [], status: stream.status, latestMessage: null, reset: () => undefined }),
}));

import { I18nProvider } from '@/components/i18n-provider';
import { IngestWorkbench } from '../ingest-workbench';

const SUBJECT_ID = 'subject-1';
let ingestBodies: unknown[] = [];
let briefCalls = 0;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function installFetch(): void {
  ingestBodies = [];
  briefCalls = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input);
    if (url === '/api/subjects') return json([{ id: SUBJECT_ID, slug: 'general', name: '人工智能基础' }]);
    if (url.startsWith('/api/jobs')) return json([]);
    if (url.startsWith('/api/research/brief')) {
      briefCalls += 1;
      return json({ briefs: [briefCalls === 1 ? '聚焦 tokio 与 async-std 的调度模型对比' : '第二份提示词'] });
    }
    if (url === '/api/ingest') {
      ingestBodies.push(JSON.parse(init?.body as string));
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

  it('Tab 栏含「研究主题」；切换后显示主题输入框与说明，主题为空时「开始采集」禁用', () => {
    mount();
    fireEvent.click(screen.getByRole('tab', { name: '研究主题' }));
    const input = screen.getByRole('textbox', { name: '研究主题' });
    expect(input.getAttribute('maxlength')).toBe('500');
    expect(screen.getByText(/先针对主题生成一段可编辑的提示词/)).toBeTruthy();
    expect((screen.getByRole('button', { name: /开始采集/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: 'Rust 异步运行时' } });
    expect((screen.getByRole('button', { name: /开始采集/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('点「开始采集」弹出提示词弹窗：调用 brief 接口、无「联网搜索」勾选框；确认后入队并切到任务详情', async () => {
    mount();
    fireEvent.click(screen.getByRole('tab', { name: '研究主题' }));
    fireEvent.change(screen.getByRole('textbox', { name: '研究主题' }), { target: { value: 'Rust 异步运行时' } });
    fireEvent.click(screen.getByRole('button', { name: /开始采集/ }));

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
    fireEvent.click(screen.getByRole('button', { name: /开始采集/ }));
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
    fireEvent.click(screen.getByRole('button', { name: /开始采集/ }));
    await screen.findByDisplayValue('聚焦 tokio 与 async-std 的调度模型对比');
    fireEvent.click(screen.getByRole('button', { name: '按提示词采集' }));
    await waitFor(() => expect(ingestBodies).toHaveLength(1));
    fireEvent.click(await screen.findByRole('button', { name: /继续采集/ }));
    expect(screen.getByRole('tab', { name: '文件', selected: true })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: '研究主题' }));
    expect((screen.getByRole('textbox', { name: '研究主题' }) as HTMLInputElement).value).toBe('');
  });


  it('关闭弹窗后同一主题再点「开始采集」：显示修改过的提示词，不再请求 brief', async () => {
    mount();
    fireEvent.click(screen.getByRole('tab', { name: '研究主题' }));
    fireEvent.change(screen.getByRole('textbox', { name: '研究主题' }), { target: { value: 'Rust 异步运行时' } });
    fireEvent.click(screen.getByRole('button', { name: /开始采集/ }));
    const textarea = await screen.findByRole('textbox', { name: '研究提示词' }) as HTMLTextAreaElement;
    await waitFor(() => expect(textarea.value).toContain('tokio'));
    fireEvent.change(textarea, { target: { value: '我改过的提示词' } });
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: /开始采集/ }));
    const reopened = await screen.findByRole('textbox', { name: '研究提示词' }) as HTMLTextAreaElement;
    expect(reopened.value).toBe('我改过的提示词');
    expect(briefCalls).toBe(1);
  });

  it('弹窗有「重新生成」：点击后再次请求 brief 并换成新的一份', async () => {
    mount();
    fireEvent.click(screen.getByRole('tab', { name: '研究主题' }));
    fireEvent.change(screen.getByRole('textbox', { name: '研究主题' }), { target: { value: 'Rust 异步运行时' } });
    fireEvent.click(screen.getByRole('button', { name: /开始采集/ }));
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
    fireEvent.click(screen.getByRole('button', { name: /开始采集/ }));
    await waitFor(() => expect((screen.getByRole('textbox', { name: '研究提示词' }) as HTMLTextAreaElement).value).toContain('tokio'));
    first.unmount();

    const second = mount();
    fireEvent.click(screen.getByRole('tab', { name: '研究主题' }));
    await waitFor(() => expect((screen.getByRole('textbox', { name: '研究主题' }) as HTMLInputElement).value).toBe('Rust 异步运行时'));
    fireEvent.click(screen.getByRole('button', { name: /开始采集/ }));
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
