// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, fireEvent, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import WikiReadingView from '../wiki-reading-view';

const beacon = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
const notes = vi.hoisted(() => vi.fn<() => object>(()=>({cards:[]})));
vi.mock('@/hooks/use-explain-cards', () => ({ useExplainCards: notes }));
vi.mock('@/hooks/use-highlights', () => ({ usePageHighlights: () => ({ highlights: [] }) }));
const fetchSources = vi.hoisted(() => vi.fn(() => Promise.resolve(Response.json({ sources: [
  { id: '1', name: 'intro.md', format: 'text', added: '2026-12-16', text: 'First' },
  { id: '2', name: 'intro-v2.md', format: 'text', title: 'Corrections', added: '2026-12-16', text: 'Revised' },
] }))));
vi.mock('@/lib/api-fetch', () => ({ useApiFetch: () => fetchSources }));
vi.mock('@/lib/markdown-client', () => ({ renderMarkdown: () => null }));
vi.mock('../selection-ask-button', () => ({ SelectionAskButton: () => null }));
vi.mock('../explain-cards-layer', () => ({ ExplainCardsLayer: () => null }));
vi.mock('../highlights-layer', () => ({ HighlightsLayer: () => null }));
vi.mock('../page-renderer', () => ({ default: ({ actions, headerExtra }: { actions: React.ReactNode; headerExtra: React.ReactNode }) => <>{actions}{headerExtra}<p data-md-block-start="10">Block</p></> }));
vi.mock('../use-page-read-beacon', () => ({ usePageReadBeacon: beacon }));
vi.mock('../article-toc', () => ({
  ArticleToc: ({ useContainerScroll }: { useContainerScroll: boolean }) =>
    <span>目录 {useContainerScroll ? '分栏' : '主区域'}</span>,
}));
vi.mock('../reading-progress', () => ({
  ReadingProgress: ({ useContainerScroll }: { useContainerScroll: boolean }) =>
    <span>进度 {useContainerScroll ? '分栏' : '主区域'}</span>,
}));

afterEach(() => {
  cleanup();
  notes.mockReturnValue({cards:[]});
  localStorage.removeItem('wiki:split');
  vi.unstubAllGlobals();
});

it('打开来源时，目录、阅读进度和读完判定都跟随实际滚动区域，窗口跨断点后一起切换', () => {
  const media = Object.assign(new EventTarget(), { matches: true });
  vi.stubGlobal('matchMedia', () => media);
  localStorage.setItem('wiki:split', '1');
  render(<WikiReadingView
    content={'## Intro\n## Summary'} slug="a" title="A" subjectSlug="study"
    sourceCount={1} tags={[]} sources={[]} created="" updated="" titleSlugMap={{}}
    editHref="/wiki/edit/a" backlinks={[]}
  />);
  expect(screen.getByText('目录 主区域')).toBeTruthy();
  expect(screen.getByText('进度 主区域')).toBeTruthy();
  expect(beacon).toHaveBeenLastCalledWith(expect.objectContaining({ useContainerScroll: false }));
  media.matches = false;
  act(() => { media.dispatchEvent(new Event('change')); });
  expect(screen.getByText('目录 分栏')).toBeTruthy();
  expect(screen.getByText('进度 分栏')).toBeTruthy();
  expect(beacon).toHaveBeenLastCalledWith(expect.objectContaining({ useContainerScroll: true }));
});

it('手机在原文上方打开来源，切换版本后按 Esc 返回同一个阅读容器', async () => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }));
  render(<WikiReadingView
    content="Example" slug="a" title="A" subjectSlug="study"
    sourceCount={2} tags={[]} sources={[]} created="" updated="" titleSlugMap={{}}
    editHref="/wiki/edit/a" backlinks={[]}
  />);
  const button = screen.getByRole('button', { name: 'Show 2 source documents' });
  expect(button.textContent).toContain('2');
  const original = button.closest('.wiki-reading-container');
  button.focus();
  fireEvent.click(button);
  const picker = await screen.findByRole('combobox', { name: 'Switch source' });
  expect(picker.closest('[role="dialog"]')).toBeTruthy();
  expect(picker.textContent).toContain('Corrections');
  fireEvent.change(picker, { target: { value: '2' } });
  expect(screen.getByText('Revised')).toBeTruthy();
  expect(picker.closest('[role="dialog"]')?.textContent?.match(/2026-12-16/g)).toHaveLength(2); // 每个版本一次
  fireEvent.keyDown(picker, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(button);
  expect(button.closest('.wiki-reading-container')).toBe(original);
});

it.each([0, 53])('从对读返回后恢复正文块，扣除原列的 %i px 吸顶目录', async (height) => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  const view = render(<main id="main-content" style={{ overflowY: 'auto' }}><WikiReadingView
    content="Example" slug="a" title="A" subjectSlug="study"
    sourceCount={2} tags={[]} sources={[]} created="" updated="" titleSlugMap={{}}
    editHref="/wiki/edit/a" backlinks={[]}
  /></main>);
  const main = view.container.querySelector('main')!;
  main.scrollTo = vi.fn();
  fireEvent.click(screen.getByRole('button', { name: 'Show 2 source documents' }));
  await screen.findByRole('combobox');
  const column = screen.getByText('Block').closest('.wiki-reading-container') as HTMLElement;
  column.style.overflowY = 'auto';
  column.scrollTop = 1300;
  const toc = document.createElement('div');
  toc.className = 'wiki-article-toc-compact';
  column.prepend(toc);
  const mock = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this === toc) return new DOMRect(0, 0, 100, height);
    const y = this.dataset.mdBlockStart ? (column.isConnected ? -20 : 880) : 0;
    return new DOMRect(0, y, 100, 160);
  });
  try {
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(main.scrollTo).toHaveBeenCalledWith({ top: 900 + height, behavior: 'instant' });
  } finally { mock.mockRestore(); }
});

it('桌面对照向外壳声明临时占用空间，退出时释放', async () => {
  const { ReaderLayoutContext } = await import('@/components/layout/workspace-layout');
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  const report = vi.fn();
  render(<ReaderLayoutContext.Provider value={report}>
    <WikiReadingView content="Example" slug="a" title="A" subjectSlug="study"
      sourceCount={2} tags={[]} sources={[]} created="" updated="" titleSlugMap={{}}
      editHref="/wiki/edit/a" backlinks={[]} />
  </ReaderLayoutContext.Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Show 2 source documents' }));
  await screen.findByRole('combobox');
  expect(report).toHaveBeenLastCalledWith({ slug: 'a', subjectSlug: 'study', comparing: true });
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(report).toHaveBeenLastCalledWith({ slug: 'a', subjectSlug: 'study', comparing: false });
});

it('侧栏改变阅读列宽度或目录收起时，原文可见位置保持在目录下方', () => {
  const listeners: (() => void)[] = [];
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  vi.stubGlobal('ResizeObserver', class {
    constructor(fn: () => void) { listeners.push(fn); }
    observe() {}
    disconnect() {}
  });
  const view = render(<main id="main-content" style={{ overflowY: 'auto' }}>
    <WikiReadingView content="Example" slug="a" title="A" subjectSlug="study"
      sourceCount={0} tags={[]} sources={[]} created="" updated="" titleSlugMap={{}}
      editHref="/wiki/edit/a" backlinks={[]} />
  </main>);
  const main = view.container.querySelector('main')!;
  main.scrollTo = vi.fn();
  const root = screen.getByText('Block').closest('.wiki-reading-container')!;
  const block = screen.getByText('Block');
  const toc = document.createElement('div');
  toc.className = 'wiki-article-toc-compact';
  root.prepend(toc);
  let width = 800, y = 44, offset = 52;
  vi.spyOn(root, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, width, 1800));
  vi.spyOn(block, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, y, 620, 100));
  vi.spyOn(toc, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, width, offset));
  main.scrollTop = 660;
  listeners.forEach(fn => fn());
  fireEvent.scroll(main);
  width = 1440;
  y = -106;
  offset = 0;
  listeners.forEach(fn => fn());
  expect(main.scrollTo).toHaveBeenCalledWith({ top: 562, behavior: 'instant' });
});

it('后台隐藏的对话不影响 Esc 退出对读，前台浮层仍优先', async () => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  render(<>
    <div data-testid="panel"><section role="dialog" /></div>
    <WikiReadingView content="Example" slug="a" title="A" subjectSlug="study"
      sourceCount={2} tags={[]} sources={[]} created="" updated="" titleSlugMap={{}}
      editHref="/wiki/edit/a" backlinks={[]} />
  </>);
  fireEvent.click(screen.getByRole('button', { name: 'Show 2 source documents' }));
  await screen.findByRole('combobox');
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.getByText('目录 分栏')).toBeTruthy();
  screen.getByTestId('panel').hidden = true;
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.getByText('目录 主区域')).toBeTruthy();
});

it('对照前后都能批量操作深入解释，等待首帧时也能立即停止', async () => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  const collapseAll = vi.fn(async () => {}),
    stop = vi.fn();
  notes.mockReturnValue({
    cards: [{ status: 'ready', id: 'c', collapsed: false }],
    generating: true,
    streaming: null,
    stop,
    collapseAll,
  });
  render(
    <WikiReadingView
      content="Example"
      slug="a"
      title="A"
      subjectSlug="study"
      sourceCount={2}
      tags={[]}
      sources={[]}
      created=""
      updated=""
      titleSlugMap={{}}
      editHref="/wiki/edit/a"
      backlinks={[]}
    />,
  );
  expect(notes).toHaveBeenCalledWith('a', 'study');
  fireEvent.click(screen.getByRole('button', { name: 'Stop generating' }));
  expect(stop).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: 'Collapse all notes' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Show 2 source documents' }));
  await screen.findByRole('combobox');
  fireEvent.click(screen.getByRole('button', { name: 'Collapse all notes' }));
  expect(collapseAll).toHaveBeenCalledWith(true);
});
