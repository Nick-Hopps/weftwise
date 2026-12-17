// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useUIStore } from '@/stores/ui-store';
import { takeSearch } from '@/lib/reading-navigation';
import { CommandPalette } from '../command-palette';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
const fetchPage = vi.fn();
const hit = (slug: string) => ({
  page: { subjectId: 'id-' + slug, slug: 'shared', title: 'Attention' },
  subjectSlug: slug,
  subjectName: slug,
  appearance: { icon: 'music', color: 'rose' },
  snippet: '<mark>Attention</mark> in context',
  rank: -1,
});
const response = (...subjects: string[]) => Response.json({ results: subjects.map(hit) });

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('fetch', fetchPage.mockReset());
  push.mockReset();
  useUIStore.setState({ currentSubjectId: 'id-ml', currentSubjectSlug: 'ml', commandPaletteOpen: true });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open() {
  render(<CommandPalette />);
  const field = screen.getByRole('combobox');
  fireEvent.change(field, { target: { value: 'attention' } });
  return field;
}

describe('搜索面板', () => {
  it('全局结果可按主题区分，键盘选择带目标主题的页面', async () => {
    fetchPage.mockResolvedValue(response('ml', 'mind'));
    const field = open();
    await screen.findByText('mind');
    expect(fetchPage.mock.calls[0][0]).toContain('scope=all');
    expect(screen.getAllByRole('option')).toHaveLength(2);
    expect(
      screen.getAllByRole('option')[1].querySelector('[data-subject-icon="music"][data-subject-color="rose"]'),
    ).toBeTruthy();
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(push).toHaveBeenCalledWith('/wiki/shared?s=mind', { scroll: false });
    expect(takeSearch('id-mind', 'shared')).toEqual(['attention', 'Attention']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('范围和关闭按钮上的 Enter 只触发按钮，不打开当前候选页', async () => {
    fetchPage.mockResolvedValue(response('ml', 'mind'));
    open();
    await screen.findByText('mind');
    for (const name of ['Current subject', 'Close']) {
      const button = screen.getByRole('button', { name });
      button.focus();
      expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(true);
      expect(push).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog')).toBeTruthy();
    }
  });

  it('切范围立即清旧结果，忽略晚到的跨主题请求，即使底层没有真正 abort', async () => {
    let release!: (res: Response) => void;
    fetchPage.mockReturnValueOnce(new Promise<Response>((resolve) => { release = resolve; }))
      .mockResolvedValueOnce(response('ml'));
    const input = open();
    await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Current subject' }));
    await screen.findByText('ml');
    expect(fetchPage.mock.calls[1][0]).toContain('subjectId=id-ml');
    expect(fetchPage.mock.calls[1][0]).not.toContain('scope=all');
    await act(async () => { release(response('mind')); });
    expect(screen.queryByText('mind')).toBeNull();
    fireEvent.change(input, { target: { value: 'new' } });
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(push).not.toHaveBeenCalled();
  });

  it('请求失败可重试，Esc 关闭并恢复入口焦点', async () => {
    fetchPage.mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(response('ml'));
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();
    const input = open();
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await screen.findByText('ml');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });
});

it('同名主题内的同名页在不使用悬停提示时仍能区分', async () => {
  fetchPage.mockResolvedValue(Response.json({
    results: ['first', 'second'].map((slug) => ({ ...hit(slug), subjectName: 'Research' })),
  }));
  open();
  const options = await screen.findAllByRole('option');
  expect(options[0].textContent).toContain('first');
  expect(options[1].textContent).toContain('second');
});

it('命令面板快速关开会清空关键词、恢复全范围并聚焦输入框', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('TransitionEvent', Event);
  const input = open();
  fireEvent.click(screen.getByRole('button', { name: 'Current subject' }));
  const layer = screen.getByRole('dialog').parentElement!;
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(layer.isConnected).toBe(true);
  expect(layer.hasAttribute('inert')).toBe(true);
  act(() => useUIStore.getState().toggleCommandPalette());
  const fresh = screen.getByRole('combobox') as HTMLInputElement;
  expect(fresh.value).toBe('');
  expect(document.activeElement).toBe(fresh);
  expect(screen.getByRole('button', { name: 'All subjects' }).getAttribute('aria-pressed')).toBe('true');
});

it('面板收起时保留当前结果画面直到遮罩结束，避免瞬间高度塌陷', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('TransitionEvent', Event);
  fetchPage.mockResolvedValue(response('ml', 'mind'));
  const input = open();
  const result = await screen.findByText('mind');
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(result.isConnected).toBe(true);
  expect(result.closest('[inert]')).toBeTruthy();
});

it('从文章重开搜索默认全部主题，可显式恢复刚才选中的结果', async () => {
  fetchPage.mockResolvedValueOnce(response('ml', 'mind')).mockResolvedValueOnce(response('ml', 'mind'));
  open();
  fireEvent.click(await screen.findByText('mind'));
  act(() => useUIStore.getState().toggleCommandPalette());
  const input = screen.getByRole('combobox') as HTMLInputElement;
  expect(input.value).toBe('');
  fireEvent.click(screen.getByRole('button', { name: /attention/ }));
  expect(input.value).toBe('attention');
  await screen.findByText('mind');
  await waitFor(() => expect(screen.getByText('mind').closest('[role=option]')?.getAttribute('aria-selected')).toBe('true'));
});

it('当前阅读器已经定位时不重复导航，不触发替换表格节点的服务端刷新', async () => {
  fetchPage.mockResolvedValue(response('ml'));
  const locate = vi.fn(() => takeSearch('id-ml', 'shared'));
  window.addEventListener('weftwise:search-location', locate);
  try {
    const field = open();
    await screen.findByRole('option');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(locate).toHaveReturnedWith(['attention', 'Attention']);
    expect(push).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  } finally {
    window.removeEventListener('weftwise:search-location', locate);
  }
});

it('预览跟随键盘选择，按目标主题获取正文节选，即使之前请求不支持取消也不能显示旧结果', async () => {
  let release!: (response: Response) => void;
  const entries = ['ml', 'mind'].map((s) => ({
    ...hit(s),
    snippet: 'Intro ' + s,
    page: { ...hit(s).page, summary: 'Intro ' + s, tags: ['Concept'] },
  }));
  fetchPage
    .mockResolvedValueOnce(Response.json({ results: entries }))
    .mockImplementationOnce(
      () =>
        new Promise<Response>((r) => {
          release = r;
        }),
    )
    .mockResolvedValueOnce(
      Response.json({ subjectId: 'id-mind', slug: 'shared', heading: 'Chapter', excerpt: 'Relevant context' }),
    );
  const field = open();
  const preview = within(await screen.findByRole('region', { name: 'Search preview' }));
  expect(preview.getByText('Intro ml')).toBeTruthy();
  await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(2));
  expect(fetchPage.mock.calls[1][0]).toContain('subjectId=id-ml');
  fireEvent.keyDown(field, { key: 'ArrowDown' });
  expect(await preview.findByText('Relevant context')).toBeTruthy();
  expect(fetchPage.mock.calls[2][0]).toContain('subjectId=id-mind');
  expect(fetchPage.mock.calls[1][1].signal.aborted).toBe(true);
  await act(async () => release(Response.json({ subjectId: 'id-ml', slug: 'shared', excerpt: 'Stale body' })));
  expect(preview.queryByText('Stale body')).toBeNull();
  expect(preview.getByText('Intro mind')).toBeTruthy();
  expect(push).not.toHaveBeenCalled();
  fireEvent.click(preview.getByRole('button', { name: 'Open page' }));
  expect(push).toHaveBeenCalledWith('/wiki/shared?s=mind', { scroll: false });
});

it('输入法确认时不跳页，修饰键打开独立新标签且不将查询词写入地址', async () => {
  const fresh = vi.spyOn(window, 'open').mockReturnValue(null);
  try {
    fetchPage.mockResolvedValue(response('ml', 'mind'));
    const field = open();
    await screen.findByText('mind');
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
    expect(push).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
    expect(fresh).toHaveBeenCalledWith(
      expect.stringMatching(/^\/wiki\/shared\?s=mind/),
      '_blank',
      'noopener,noreferrer',
    );
    expect(String(fresh.mock.calls[0][0])).not.toContain('attention');
    expect(push).not.toHaveBeenCalled();
  } finally {
    fresh.mockRestore();
  }
});

it('空查询显示最近阅读，点击未完成页面续读，点击已读页面从头打开', async () => {
  fetchPage.mockImplementation(async () =>
    Response.json({
      results: [
        { ...hit('ml'), furthest: 63 },
        { ...hit('mind'), furthest: 100 },
      ],
    }),
  );
  render(<CommandPalette />);
  await screen.findByRole('heading', { name: 'Recently read' });
  const opts = await screen.findAllByRole('option');
  expect(fetchPage.mock.calls[0][0]).toContain('recent=1');
  fireEvent.click(opts[0]);
  expect(push).toHaveBeenCalledWith('/wiki/shared?s=ml&resume=1');
  act(() => useUIStore.getState().toggleCommandPalette());
  fireEvent.click((await screen.findAllByRole('option'))[1]);
  expect(push).toHaveBeenLastCalledWith('/wiki/shared?s=mind');
});

it('预览遇到错误保留已有摘要和打开入口，点击重试可恢复，恶意标记按文本显示', async () => {
  const entry = { ...hit('ml'), page: { ...hit('ml').page, summary: 'A <b>safe</b> summary' }, snippet: '' };
  fetchPage
    .mockResolvedValueOnce(Response.json({ results: [entry] }))
    .mockResolvedValueOnce(new Response('', { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({ subjectId: 'id-ml', slug: 'shared', excerpt: 'Changed <script>run</script>' }),
    );
  open();
  const section = await screen.findByRole('region', { name: 'Search preview' });
  const preview = within(section);
  fireEvent.click(await preview.findByRole('button', { name: 'Retry' }));
  expect(preview.getByText('A <b>safe</b> summary')).toBeTruthy();
  expect(await preview.findByText(/Changed/)).toBeTruthy();
  expect(section.querySelector('script,b')).toBeNull();
});

it('无结果时可以把查找词带给问 AI，只填入草稿，不替人发送', async () => {
  fetchPage.mockResolvedValue(Response.json({ results: [] }));
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Ask AI about this' }));
  expect(useUIStore.getState()).toMatchObject({
    askAiOpen: true,
    commandPaletteOpen: false,
    pendingChatQuestion: { subjectId: 'id-ml', text: 'attention' },
  });
  expect(fetchPage).toHaveBeenCalledTimes(1);
});

it('同一主题同名文章在键盘列表和预览中标明路径，跨主题仅同名仍用各自主题名', async () => {
  const base = hit('ml');
  fetchPage.mockResolvedValue(
    Response.json({
      results: [
        { ...base, page: { ...base.page, slug: 'draft/intro' } },
        { ...base, page: { ...base.page, slug: 'latest/intro' } },
        hit('mind'),
      ],
    }),
  );
  const field = open();
  const rows = await screen.findAllByRole('option');
  expect(rows[0].textContent).toContain('draft/intro');
  expect(rows[1].textContent).toContain('latest/intro');
  expect(rows[2].textContent).not.toContain('shared');
  fireEvent.keyDown(field, { key: 'ArrowDown' });
  await waitFor(() => expect(screen.getByRole('heading', { level: 2 }).textContent).toContain('latest/intro'));
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(push).toHaveBeenCalledWith('/wiki/latest/intro?s=ml', { scroll: false });
});
