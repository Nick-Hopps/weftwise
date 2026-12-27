// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import { PageEditor } from '../page-editor';

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
const request = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/lib/api-fetch', () => ({ useApiFetch: () => request }));
vi.mock('../md-editor', () => ({
  MdEditor: ({ value, onChange }: { value: string; onChange: (raw: string) => void }) => (
    <textarea value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));
vi.mock('../deferred-editor-preview', () => ({ DeferredEditorPreview: () => null }));

beforeEach(() => {
  useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'study' });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(['editor', 'one', 'alpha'], {
    subjectId: 'one',
    slug: 'alpha',
    title: 'Alpha',
    raw: 'Original',
    version: 'a'.repeat(64),
  });
  client.setQueryData(['pages', 'one'], []);
  request.mockImplementation(async (url, init) => {
    if (init?.method === 'PUT')
      return Response.json({
        subjectId: 'one',
        slug: 'alpha',
        title: 'Alpha',
        raw: JSON.parse(init.body).content,
        version: 'b'.repeat(64),
      });
    return Response.json(url === '/api/pages' ? [] : { title: 'Alpha', raw: 'Updated' });
  });
  render(
    <QueryClientProvider client={client}>
      <PageEditor slug="alpha" />
    </QueryClientProvider>,
  );
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.removeItem('wiki:editor-view');
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('只在内容发生变化后提示未保存，刷新和取消均保留确认', () => {
  const preventUnload = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const editor = screen.getByRole('textbox');
  expect(preventUnload()).toBe(false);
  fireEvent.change(editor, { target: { value: 'Updated' } });
  expect(screen.getByRole('status').textContent).toContain('Unsaved');
  expect(preventUnload()).toBe(true);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(confirm).toHaveBeenCalledOnce();
  expect(router.push).not.toHaveBeenCalled();
  fireEvent.change(editor, { target: { value: 'Original' } });
  expect(preventUnload()).toBe(false);
  expect(screen.queryByText('Unsaved changes')).toBeNull();
});

it.each(['ctrlKey', 'metaKey'])('编辑区 %s+S 复用保存路径，忽略输入法和空白正文', async (modifier) => {
  const editor = screen.getByRole('textbox');
  const shortcut = { key: 's', [modifier]: true };
  fireEvent.keyDown(editor, shortcut);
  fireEvent.change(editor, { target: { value: ' ' } });
  fireEvent.keyDown(editor, shortcut);
  fireEvent.change(editor, { target: { value: 'Updated' } });
  fireEvent.keyDown(editor, { ...shortcut, isComposing: true });
  fireEvent.keyDown(editor, { ...shortcut, repeat: true });
  expect(request).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(editor, shortcut)).toBe(false);
  await waitFor(() => expect(router.push).toHaveBeenCalledWith('/wiki/alpha?s=study'));
  const saves = request.mock.calls.filter(([, init]) => init?.method === 'PUT');
  expect(saves).toHaveLength(1);
  expect(JSON.parse(saves[0][1].body)).toEqual({
    content: 'Updated',
    subjectId: 'one',
    baseVersion: 'a'.repeat(64),
  });
});

it('提交期间继续输入不会被上一份保存结果带离编辑页', async () => {
  let finish!: (response: Response) => void;
  request.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finish = resolve;
    }),
  );
  const editor = screen.getByRole('textbox') as HTMLTextAreaElement;
  fireEvent.change(editor, { target: { value: 'Updated' } });
  fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
  await waitFor(() => expect(request).toHaveBeenCalled());
  fireEvent.change(editor, { target: { value: 'Updated again' } });
  await act(async () => {
    finish(
      Response.json({
        subjectId: 'one',
        slug: 'alpha',
        title: 'Alpha',
        raw: 'Updated',
        version: 'b'.repeat(64),
      }),
    );
  });
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(false),
  );
  expect(router.push).not.toHaveBeenCalled();
  expect(editor.value).toBe('Updated again');
  expect(screen.getByRole('status').textContent).toContain('Unsaved');
  fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
  await waitFor(() => expect(router.push).toHaveBeenCalledOnce());
  const saves = request.mock.calls.filter(([, init]) => init?.method === 'PUT');
  expect(JSON.parse(saves[1][1].body).baseVersion).toBe('b'.repeat(64));
  expect(saves.map(([, init]) => JSON.parse(init.body).content)).toEqual(['Updated', 'Updated again']);
});

it('手机只编辑源码时不读取整份目录，首次预览才查询并保留草稿', async () => {
  cleanup();
  vi.stubGlobal('innerWidth', 390);
  try {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    client.setQueryData(['editor', 'one', 'alpha'], {
      subjectId: 'one', slug: 'alpha', title: 'Alpha', raw: 'Original', version: 'a'.repeat(64),
    });
    request.mockClear();
    render(<QueryClientProvider client={client}><PageEditor slug="alpha" /></QueryClientProvider>);
    const area = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(area, { target: { value: 'Updated' } });
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: 'Preview' }));
    await waitFor(() => expect(client.getQueryData(['pages', 'one'])).toEqual([]));
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0]).toBe('/api/pages');
    fireEvent.click(screen.getByRole('tab', { name: 'Edit' }));
    expect(screen.getByRole('textbox')).toBe(area);
    expect(area.value).toBe('Updated');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('桌面分屏可切源码与预览，工具栏插入知识链接、公式并立即暂存，返回阅读不会清空草稿', async () => {
  const area = screen.getByRole('textbox') as HTMLTextAreaElement;
  expect(screen.getByRole('tab', { name: 'Split' }).getAttribute('aria-selected')).toBe('true');
  fireEvent.click(screen.getByRole('tab', { name: 'Preview' }));
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Edit' }));
  expect(screen.getByRole('textbox')).toBe(area);
  area.setSelectionRange(0, 8);
  fireEvent.click(screen.getByRole('button', { name: 'Wiki link' }));
  expect(area.value).toBe('[[Original]]');
  area.setSelectionRange(2, 10);
  fireEvent.click(screen.getByRole('button', { name: 'Inline formula' }));
  expect(area.value).toBe('[[$Original$]]');
  fireEvent.click(screen.getByRole('button', { name: 'Back to reading' }));
  expect(router.push).toHaveBeenCalledWith('/wiki/alpha?s=study');
  const { getDraft } = await import('../editor-state');
  expect(getDraft('one', 'alpha')?.text).toBe('[[$Original$]]');
});

it('服务端冲突弹出对比，Esc 不丢草稿，合并选择仅回到编辑，二次点击才写最新基准', async () => {
  const area = screen.getByRole('textbox') as HTMLTextAreaElement;
  fireEvent.change(area, { target: { value: 'My revision' } });
  const newest = {
    subjectId: 'one',
    slug: 'alpha',
    title: 'Alpha',
    raw: 'Original\nMore context',
    version: 'c'.repeat(64),
  };
  request.mockResolvedValueOnce(
    Response.json({ code: 'PAGE_VERSION_CONFLICT', latest: newest }, { status: 409 }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  const dialog = await screen.findByRole('dialog');
  expect(dialog.textContent).toContain('More context');
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(area.value).toBe('My revision');
  expect(router.push).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Compare versions' }));
  fireEvent.click(screen.getByRole('button', { name: 'Merge and review' }));
  expect(area.value).toBe('My revision\nMore context');
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(router.push).toHaveBeenCalledOnce());
  expect(JSON.parse(request.mock.calls[1][1].body)).toMatchObject({
    baseVersion: newest.version,
    content: area.value,
  });
});

it('恢复已有草稿时等待远端版本参与初始化，发现改动直接给出差异', async () => {
  const { storeDraft } = await import('../editor-state');
  cleanup();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const base = { subjectId: 'one', slug: 'alpha', title: 'Alpha', raw: 'Title\nOne', version: 'a'.repeat(64) };
  storeDraft({ base, text: 'My continuing draft', cursor: 3, ratio: 0 });
  client.setQueryData(['pages', 'one'], []);
  request.mockResolvedValueOnce(
    Response.json({ ...base, version: 'c'.repeat(64), raw: 'Title\nChanged elsewhere' }),
  );
  render(
    <QueryClientProvider client={client}>
      <PageEditor slug="alpha" />
    </QueryClientProvider>,
  );
  const dialog = await screen.findByRole('dialog');
  expect(dialog.textContent).toContain('Changed elsewhere');
  expect(dialog.textContent).toContain('My continuing draft');
  expect(screen.getByRole('button', { name: 'Review my draft against latest' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Merge and review' })).toBeNull();
});

it('键盘暂时盖住分屏预览时滚动源码，预览重新出现后按实际可滚高度同步且仍可反向滚动', () => {
  const resize = new Map<Element, () => void>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly notify: () => void) {}
    observe(el: Element) { resize.set(el, this.notify); }
    disconnect() {
      for (const [el, notify] of resize) if (notify === this.notify) resize.delete(el);
    }
  });
  try {
    fireEvent.click(screen.getByRole('tab', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Split' }));
    const area = screen.getByRole('textbox');
    const pane = screen.getByRole('region', { name: 'Preview' });
    let hidden = false;
    Object.defineProperties(area, { scrollHeight: { value: 1500 }, clientHeight: { get: () => hidden ? 300 : 500 } });
    Object.defineProperties(pane, { scrollHeight: { get: () => hidden ? 0 : 2500 }, clientHeight: { get: () => hidden ? 0 : 500 } });
    const layout = () => { for (const notify of new Set(resize.values())) notify(); };
    fireEvent.wheel(area);
    area.scrollTop = 200;
    fireEvent.scroll(area);
    expect(pane.scrollTop).toBe(400);
    hidden = true;
    layout();
    area.scrollTop = 630;
    fireEvent.scroll(area);
    hidden = false;
    layout();
    expect(area.scrollTop).toBe(630);
    expect(pane.scrollTop).toBe(1260);
    pane.scrollTop = 700;
    fireEvent.scroll(pane);
    expect(area.scrollTop).toBe(350);
    fireEvent.click(screen.getByRole('tab', { name: 'Edit' }));
    expect(resize.has(pane)).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('分屏预览由排版触发的滚动不能替代从阅读页带来的锚点', async () => {
  const { carryReadingPosition, takeReadingPosition } = await import('../editor-state');
  cleanup();
  const position = {
    ratio: 0.5,
    headingId: 'section',
    block: { start: 10, offset: 0.2, signature: 'a'.repeat(8) },
  };
  carryReadingPosition('editor', 'one', 'alpha', position);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(['editor', 'one', 'alpha'], {
    subjectId: 'one',
    slug: 'alpha',
    title: 'Alpha',
    raw: 'Text',
    version: 'a'.repeat(64),
  });
  client.setQueryData(['pages', 'one'], []);
  render(
    <QueryClientProvider client={client}>
      <PageEditor slug="alpha" />
    </QueryClientProvider>,
  );
  const pane = screen.getByRole('region', { name: 'Preview' });
  Object.defineProperties(pane, { scrollHeight: { value: 1500 }, clientHeight: { value: 500 } });
  pane.scrollTop = 558;
  fireEvent.scroll(pane);
  fireEvent.click(screen.getByRole('button', { name: 'Back to reading' }));
  expect(takeReadingPosition('reader', 'one', 'alpha')).toEqual(position);
});

it('保存请求尚未返回时撤销到旧原文，返回后仍是一份针对新基准的草稿', async () => {
  const { getDraft } = await import('../editor-state');
  let finish!: (r: Response) => void;
  request.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finish = resolve;
    }),
  );
  const editor = screen.getByRole('textbox') as HTMLTextAreaElement;
  fireEvent.change(editor, { target: { value: 'Sent' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(request).toHaveBeenCalledOnce());
  fireEvent.change(editor, { target: { value: 'Original' } });
  await act(async () =>
    finish(
      Response.json({ subjectId: 'one', slug: 'alpha', title: 'Alpha', raw: 'Sent', version: 'b'.repeat(64) }),
    ),
  );
  await waitFor(() =>
    expect(getDraft('one', 'alpha')).toMatchObject({
      text: 'Original',
      base: { raw: 'Sent', version: 'b'.repeat(64) },
    }),
  );
  expect(editor.value).toBe('Original');
  expect(router.push).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(false),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(router.push).toHaveBeenCalledOnce());
  const writes = request.mock.calls.filter(([, init]) => init?.method === 'PUT');
  expect(writes).toHaveLength(2);
  expect(JSON.parse(writes[1][1].body)).toMatchObject({ content: 'Original', baseVersion: 'b'.repeat(64) });
});

it('编辑期间追踪最新选区和滚动，刷新恢复到最后阅读位置', async () => {
  const { getDraft } = await import('../editor-state');
  const area = screen.getByRole('textbox') as HTMLTextAreaElement;
  fireEvent.change(area, { target: { value: 'Draft with several lines' } });
  Object.defineProperties(area, { scrollHeight: { value: 1500 }, clientHeight: { value: 500 } });
  fireEvent.wheel(area);
  area.scrollTop = 450;
  area.focus();
  area.setSelectionRange(8, 8);
  fireEvent.scroll(area);
  fireEvent.select(area);
  fireEvent.click(screen.getByRole('button', { name: 'Back to reading' }));
  expect(getDraft('one', 'alpha')).toMatchObject({ text: 'Draft with several lines', cursor: 8, ratio: 0.45 });
});

it('目标主题已移除时显示可恢复提示，不进入同名文章或写接口', async () => {
  cleanup();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['subjects'], [{ id: 'one', slug: 'study', name: 'Study' }]);
  render(
    <QueryClientProvider client={client}>
      <PageEditor slug="alpha" expectedSubject="other" />
    </QueryClientProvider>,
  );
  expect((await screen.findByRole('alert')).textContent).toContain('Subject unavailable');
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(request.mock.calls.some(([url]) => String(url).startsWith('/api/pages'))).toBe(false);
});

it('两处独立修改之间的公共内容不高亮，对比只缩略未改动区域，全文可读', async () => {
  const area = screen.getByRole('textbox');
  const common = Array.from({ length: 25 }, (_, i) => 'Shared ' + i).join('\n');
  fireEvent.change(area, { target: { value: 'Draft\n' + common + '\nLast' } });
  const latest = {
    subjectId: 'one',
    slug: 'alpha',
    title: 'Alpha',
    raw: 'Previous\n' + common + '\nChange',
    version: 'c'.repeat(64),
  };
  request.mockResolvedValueOnce(Response.json({ latest }, { status: 409 }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  const dialog = await screen.findByRole('dialog');
  expect(dialog.textContent).toContain('Draft');
  expect(dialog.textContent).toContain('Change');
  expect(screen.queryByText('Shared 12', { exact: true })).toBeNull();
  expect(dialog.textContent).toContain('21 unchanged lines');
  expect([...dialog.querySelectorAll('mark')].some((mark) => mark.textContent?.includes('Shared'))).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Show full text' }));
  expect(dialog.textContent).toContain('Shared 12');
});

it('保存入口标注平台快捷键，同时按下 Meta 和 Ctrl 或弹层盖住编辑器时不保存', () => {
  const editor = screen.getByRole('textbox');
  fireEvent.change(editor, { target: { value: 'New text' } });
  expect(screen.getByRole('button', { name: 'Save' }).getAttribute('aria-keyshortcuts')).toMatch(
    /^(Control|Meta)\+S$/,
  );
  fireEvent.keyDown(editor, { key: 's', ctrlKey: true, metaKey: true });
  const other = document.createElement('div');
  other.setAttribute('role', 'dialog');
  document.body.appendChild(other);
  try {
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    expect(request.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  } finally {
    other.remove();
  }
});

it('轮询跟随移动时保留旧稿，两个地址的草稿可分别打开，比对后只更新提交对应的草稿', async () => {
  cleanup();
  const { storeDraft, getDraft } = await import('../editor-state');
  const before = { subjectId: 'one', slug: 'alpha', title: 'Alpha', raw: 'Original', version: 'a'.repeat(64) };
  const after = {
    ...before,
    slug: 'beta',
    previousSlugs: ['alpha'],
    title: 'Beta',
    raw: 'Edited on another device',
    version: 'b'.repeat(64),
  };
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(['pages', 'one'], []);
  client.setQueryData(['editor', 'one', 'alpha'], before);
  client.setQueryData(['editor', 'one', 'beta'], after);
  function open(slug: string) {
    return render(
      <QueryClientProvider client={client}>
        <PageEditor slug={slug} />
      </QueryClientProvider>,
    );
  }
  const original = open('alpha');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'My original draft' } });
  storeDraft({ base: after, text: 'Other draft', cursor: 0, ratio: 0 });
  act(() => {
    client.setQueryData(['editor', 'one', 'alpha'], after);
  });
  expect(await screen.findByDisplayValue('My original draft')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('beta');
  expect(screen.getByRole('button', { name: 'Compare versions' })).toBeTruthy();
  expect(request.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  original.unmount();
  const newer = open('beta');
  expect(screen.getByDisplayValue('Other draft')).toBeTruthy();
  expect(screen.getByRole('link', { name: /alpha/ }).getAttribute('href')).toBe('/wiki/edit/alpha?s=study');
  newer.unmount();
  open('alpha');
  expect(screen.getByDisplayValue('My original draft')).toBeTruthy();
  const dialog = await screen.findByRole('dialog');
  expect(dialog.textContent).toContain('Edited on another device');
  fireEvent.click(screen.getByRole('button', { name: 'Review my draft against latest' }));
  expect(getDraft('one', 'beta')?.text).toBe('Other draft');
  expect(getDraft('one', 'alpha')?.base.version).toBe(after.version);
  request.mockResolvedValueOnce(Response.json({ ...after, raw: 'My original draft', version: 'c'.repeat(64) }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(router.push).toHaveBeenCalledWith('/wiki/beta?s=study'));
  const saves = request.mock.calls.filter(([, init]) => init?.method === 'PUT');
  expect(saves).toHaveLength(1);
  expect(saves[0][0]).toBe('/api/pages/beta');
  expect(JSON.parse(saves[0][1].body).baseVersion).toBe(after.version);
  expect(getDraft('one', 'alpha')).toBeNull();
  expect(getDraft('one', 'beta')?.text).toBe('Other draft');
});

it.each(['\n', '\r\n'])('阅读块原文偏移转到 textarea 时正确处理换行 %j', async (eol) => {
  cleanup();
  const { carryReadingPosition } = await import('../editor-state');
  const head = ['---', 'title: A', '---', ''].join(eol);
  const body = ('lead' + eol + eol).repeat(36) + 'TARGET' + eol;
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(['pages', 'one'], []);
  client.setQueryData(['editor', 'one', 'alpha'], {
    subjectId: 'one',
    slug: 'alpha',
    title: 'A',
    raw: head + body,
    version: 'a'.repeat(64),
  });
  carryReadingPosition('editor', 'one', 'alpha', {
    ratio: 0.7,
    headingId: null,
    block: { start: body.indexOf('TARGET'), offset: 0, signature: 'a'.repeat(8) },
  });
  render(
    <QueryClientProvider client={client}>
      <PageEditor slug="alpha" />
    </QueryClientProvider>,
  );
  const textarea = screen.getByRole<HTMLTextAreaElement>('textbox');
  expect(textarea.selectionStart).toBe(textarea.value.indexOf('TARGET'));
});

it('分屏悬停链接的只读提示不阻断源码保存快捷键', async () => {
  const editor = screen.getByRole('textbox');
  fireEvent.change(editor, { target: { value: 'Updated' } });
  const tooltip = document.createElement('span');
  tooltip.dataset.motion = 'popover';
  tooltip.setAttribute('role', 'tooltip');
  document.body.appendChild(tooltip);
  try {
    expect(fireEvent.keyDown(editor, { key: 's', ctrlKey: true })).toBe(false);
    await waitFor(() => expect(router.push).toHaveBeenCalledOnce());
    expect(request.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
  } finally {
    tooltip.remove();
  }
});
