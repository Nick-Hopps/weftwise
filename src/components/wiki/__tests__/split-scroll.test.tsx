// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, fireEvent, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import * as toc from '@/lib/article-toc';
import * as readingDock from '@/components/layout/reading-dock';
import { useReadingResizeAnchor } from '../use-reading-resize-anchor';
import WikiReadingView from '../wiki-reading-view';

const tracking = vi.hoisted(() => vi.fn(() => ({})));
vi.mock('@/hooks/use-reading-session', () => ({ useReadingSession: tracking }));
const beacon = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
const notes = vi.hoisted(() => vi.fn<() => object>(()=>({cards:[]})));
vi.mock('@/hooks/use-explain-cards', () => ({ useExplainCards: notes }));
vi.mock('@/hooks/use-highlights', () => ({ usePageHighlights: () => ({ highlights: [] }) }));
vi.mock('@/hooks/use-page-mastery', () => ({ usePageMastery: () => ({ previousGrades: [], invalidate: () => {} }) }));
const fetchSources = vi.hoisted(() => vi.fn(() => Promise.resolve(Response.json({ sources: [
  { id: '1', name: 'intro.md', format: 'text', added: '2026-12-16', text: 'First' },
  { id: '2', name: 'intro-v2.md', format: 'text', title: 'Corrections', added: '2026-12-16', text: 'Revised' },
] }))));
vi.mock('@/lib/api-fetch', () => ({ useApiFetch: () => fetchSources }));
vi.mock('@/lib/markdown-client', () => ({ renderMarkdown: () => null }));
vi.mock('../selection-ask-button', () => ({ SelectionAskButton: () => null }));
vi.mock('../explain-cards-layer', () => ({ ExplainCardsLayer: () => <div data-testid="card-layer" /> }));
vi.mock('../highlights-layer', () => ({ HighlightsLayer: () => null }));
vi.mock('../page-renderer', () => ({ default: ({ actions, headerExtra }: { actions: React.ReactNode; headerExtra: React.ReactNode }) => <>{actions}{headerExtra}<p data-md-block-start="1024">Block</p></> }));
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
  vi.restoreAllMocks();
  notes.mockReturnValue({cards:[]});
  localStorage.removeItem('wiki:split');
  vi.unstubAllGlobals();
});

it('空白右栏不重复入队默认值，只清理当前文章登记的来源与批注数', () => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }));
  const setOpenSource = vi.fn(), setNotesCount = vi.fn();
  vi.spyOn(readingDock, 'useReadingDock').mockReturnValue({
    slots: null, setSlots: vi.fn(),
    actionSlot: null, setActionSlot: vi.fn(),
    infoSlot: null, setInfoSlot: vi.fn(),
    notesSlot: null, setNotesSlot: vi.fn(),
    notesCount: 0, setNotesCount,
    openSource: null, setOpenSource,
  });
  const page = (slug: string, sourceCount = 0) => <WikiReadingView
    key={slug} content="Example" slug={slug} title={slug} subjectSlug="study"
    sourceCount={sourceCount} tags={[]} sources={[]} created="" updated="" titleSlugMap={{}}
    editHref={'/wiki/edit/' + slug} backlinks={[]}
  />;
  const view = render(page('a'));
  view.rerender(page('b'));
  expect(setOpenSource).not.toHaveBeenCalled();
  expect(setNotesCount).not.toHaveBeenCalled();

  const card = { status: 'ready', id: 'c', collapsed: true };
  notes.mockReturnValue({ cards: [card] });
  view.rerender(page('b', 2));
  expect(setOpenSource).toHaveBeenLastCalledWith(expect.any(Function));
  notes.mockReturnValue({ cards: [card, { ...card, id: 'd' }] });
  view.rerender(page('b', 2));
  expect(setNotesCount.mock.calls).toEqual([[1], [2]]);
  notes.mockReturnValue({ cards: [] });
  view.rerender(page('b'));
  expect(setOpenSource).toHaveBeenLastCalledWith(null);
  expect(setNotesCount.mock.calls).toEqual([[1], [2], [0]]);
  setOpenSource.mockClear();
  view.rerender(page('c'));
  view.unmount();
  expect(setOpenSource).not.toHaveBeenCalled();
  expect(setNotesCount).toHaveBeenCalledTimes(3);

  notes.mockReturnValue({ cards: [card] });
  const active = render(page('d', 1));
  active.unmount();
  expect(setOpenSource).toHaveBeenLastCalledWith(null);
  expect(setNotesCount.mock.calls.slice(3)).toEqual([[1], [0]]);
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
  expect(tracking).toHaveBeenLastCalledWith(expect.objectContaining({ inColumn: true }));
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

it('切换对照后等待批注重新挂载，补偿原段落被批注推下的高度，滚轮接手后不再拉回', async () => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  const callbacks: (() => void)[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(fn: () => void) {
        callbacks.push(fn);
      }
      observe() {}
      disconnect() {}
    },
  );
  const view = render(
    <main id="main-content" style={{ overflowY: 'auto' }}>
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
      />
    </main>,
  );
  const main = view.container.querySelector('main')!;
  main.scrollTop = 900;
  const old = screen.getByText('Block');
  // 已滑到长文末段，换列不应从第一段逐一测量。
  const earlier = document.createDocumentFragment();
  for (let i = 0; i < 1024; i++) {
    const p = document.createElement('p');
    p.dataset.mdBlockStart = String(i);
    earlier.append(p);
  }
  old.before(earlier);
  let earlierReads = 0;
  let cardHeight = 0;
  const original = HTMLElement.prototype.scrollTo;
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this === old) return new DOMRect(0, 12, 600, 150);
    if (this.dataset.mdBlockStart && this.dataset.mdBlockStart !== '1024') {
      earlierReads++;
      return new DOMRect(0, (Number(this.dataset.mdBlockStart) - 1024) * 20, 600, 20);
    }
    const column = this.closest('.wiki-reading-container');
    if (this.dataset.mdBlockStart)
      return new DOMRect(0, 1012 + cardHeight - (column?.scrollTop ?? 0), 650, 150);
    return new DOMRect(0, 0, 660, 830);
  });
  const style = window.getComputedStyle;
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => {
    if (el.classList.contains('wiki-reading-container')) return { overflowY: 'auto' } as CSSStyleDeclaration;
    return style(el);
  });
  HTMLElement.prototype.scrollTo = function (this: HTMLElement, o: ScrollToOptions) {
    this.scrollTop = o.top!;
  } as typeof original;
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 source documents' }));
    await screen.findByRole('combobox');
    const block = screen.getByText('Block');
    const column = block.closest('.wiki-reading-container')!;
    expect(column.scrollTop).toBe(1000);
    expect(earlierReads).toBeLessThanOrEqual(11);
    cardHeight = 227;
    callbacks.forEach((fn) => fn());
    expect(block.getBoundingClientRect().top).toBe(12);
    fireEvent.wheel(column);
    column.scrollTop = 1600;
    fireEvent.scroll(column);
    cardHeight = 282;
    callbacks.forEach((fn) => fn());
    expect(column.scrollTop).toBe(1600);
  } finally {
    rect.mockRestore();
    vi.restoreAllMocks();
    HTMLElement.prototype.scrollTo = original;
  }
});

it.each([false, true])('跨断点重挂载按最后滚动块恢复，刷新正文不继承旧偏移（同帧变宽度 %s）', (resize) => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  let width = 780;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const ref = { current: null as HTMLDivElement | null };
  const transfer = { current: null };
  const scroll = vi.fn();
  function Columns({ column, content }: { column: boolean; content: string }) {
    const bindRoot = useReadingResizeAnchor(ref, column, content, transfer);
    return (
      <main id="main-content">
        <div
          key={String(column)}
          ref={(el) => {
            bindRoot(el);
            if (el) el.scrollTo = scroll;
          }}
        >
          <p data-md-block-start="200">Article block</p>
        </div>
      </main>
    );
  }
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    // 浏览器中已脱离文档的旧列没有布局，不能靠卸载后的测量恢复位置。
    if (!this.isConnected) return new DOMRect();
    if (!this.dataset.mdBlockStart) return new DOMRect(0, 0, width, 700);
    const offset = this.parentElement?.scrollTop || this.closest('main')?.scrollTop || 0;
    return new DOMRect(0, 640 - offset, 600, 120);
  });
  try {
    const view = render(<Columns column={true} content="body" />);
    const main = screen.getByRole('main');
    main.scrollTo = scroll;
    if (resize) {
      ref.current!.scrollTop = 400;
      fireEvent.scroll(ref.current!);
      frames.shift()!(16);
    }
    ref.current!.scrollTop = 655;
    fireEvent.scroll(ref.current!);
    if (resize) width = 720;
    view.rerender(<Columns column={false} content="body" />);
    expect(scroll).toHaveBeenCalledWith({ top: 655, behavior: 'instant' });
    expect(scroll).toHaveBeenCalledOnce();
    scroll.mockClear();
    fireEvent.wheel(main);
    main.scrollTop = 530;
    fireEvent.scroll(main);
    main.scrollTop = 0;
    view.rerender(<Columns column={true} content="another" />);
    expect(scroll).not.toHaveBeenCalled();
  } finally {
    rect.mockRestore();
  }
});

it('放大原文后 Esc 逐层退出，先恢复双栏然后恢复阅读', async () => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  render(
    <WikiReadingView
      content="Article"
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
  fireEvent.click(screen.getByRole('button', { name: 'Show 2 source documents' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Expand source' }));
  expect(screen.queryByRole('separator')).toBeNull();
  expect(screen.getByRole('button', { name: 'Restore comparison' })).toBeTruthy();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.getByRole('separator', { name: 'Resize source pane' })).toBeTruthy();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('combobox')).toBeNull();
});

it('只有桌面原文放大和手机来源抽屉遮住正文时暂停阅读及读完证据', async () => {
  const media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('matchMedia', () => media);
  render(<WikiReadingView
    content="Example" slug="a" title="A" subjectSlug="study"
    sourceCount={2} tags={[]} sources={[]} created="" updated="" titleSlugMap={{}}
    editHref="/wiki/edit/a" backlinks={[]}
  />);
  const check = (covered: boolean) => {
    expect(tracking).toHaveBeenLastCalledWith(expect.objectContaining({ covered }));
    expect(beacon).toHaveBeenLastCalledWith(expect.objectContaining({ covered }));
  };
  fireEvent.click(screen.getByRole('button', { name: 'Show 2 source documents' }));
  const expand = await screen.findByRole('button', { name: 'Expand source' });
  check(false);
  fireEvent.click(expand);
  check(true);
  fireEvent.keyDown(window, { key: 'Escape' });
  check(false);
  media.matches = true;
  act(() => media.dispatchEvent(new Event('change')));
  check(true);
  fireEvent.keyDown(window, { key: 'Escape' });
  check(false);
});

it('对照开关不替换当前页面的解释卡编辑实例', async () => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  render(<WikiReadingView
    content="Example" slug="a" title="A" subjectSlug="study"
    sourceCount={2} tags={[]} sources={[]} created="" updated="" titleSlugMap={{}}
    editHref="/wiki/edit/a" backlinks={[]}
  />);
  const draft = screen.getByTestId('card-layer');
  fireEvent.click(screen.getByRole('button', { name: 'Show 2 source documents' }));
  await screen.findByRole('combobox');
  expect(screen.getByTestId('card-layer')).toBe(draft);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.getByTestId('card-layer')).toBe(draft);
});

it('滚动锚点一帧只量一次，卸载取消未执行帧', () => {
  const frames: FrameRequestCallback[] = [];
  const cancel = vi.fn();
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn));
  vi.stubGlobal('cancelAnimationFrame', cancel);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const root = { current: null as HTMLDivElement | null };
  function Reader() {
    const bindRoot = useReadingResizeAnchor(root, true, 'text', { current: null });
    return <div ref={bindRoot}><p data-md-block-start="0">text</p></div>;
  }
  const view = render(<Reader />);
  const rect = vi.spyOn(root.current!, 'getBoundingClientRect');
  fireEvent.scroll(root.current!);
  fireEvent.scroll(root.current!);
  expect(rect).not.toHaveBeenCalled();
  expect(frames).toHaveLength(1);
  frames[0](16);
  expect(rect).toHaveBeenCalledOnce();
  fireEvent.scroll(root.current!);
  view.unmount();
  expect(cancel).toHaveBeenCalledWith(2);
});

it('收到服务端目录（含空数组）跳过二次解析，缺省按正文变化回退', () => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  const parse = vi.spyOn(toc, 'extractArticleToc');
  const props = {
    slug: 'a', title: 'A', subjectSlug: 'study', sourceCount: 0, tags: [], sources: [],
    created: '', updated: '', titleSlugMap: {}, editHref: '/wiki/edit/a', backlinks: [],
  };
  try {
    const view = render(<WikiReadingView {...props} content="text" headings={[]} />);
    expect(parse).not.toHaveBeenCalled();
    view.rerender(<WikiReadingView {...props} content="text" />);
    view.rerender(<WikiReadingView {...props} content="text" />);
    expect(parse).toHaveBeenCalledOnce();
    view.rerender(<WikiReadingView {...props} content="## New" />);
    expect(parse).toHaveBeenCalledTimes(2);
    expect(parse).toHaveBeenLastCalledWith('## New', undefined);

    const content = '## 见 [[cold-start]]';
    const slugTitles = { 'cold-start': '冷启动' };
    view.rerender(<WikiReadingView {...props} content={content} slugTitles={slugTitles} />);
    expect(parse).toHaveBeenLastCalledWith(content, slugTitles);
    const original = parse.mock.results.at(-1)!.value;
    expect(original[0].text).toBe('见 冷启动');
    view.rerender(<WikiReadingView {...props} content={content} slugTitles={slugTitles} />);
    expect(parse).toHaveBeenCalledTimes(3);

    const renamed = { 'cold-start': '启动条件' };
    view.rerender(<WikiReadingView {...props} content={content} slugTitles={renamed} />);
    expect(parse).toHaveBeenCalledTimes(4);
    expect(parse).toHaveBeenLastCalledWith(content, renamed);
    expect(parse).toHaveLastReturnedWith([{ ...original[0], text: '见 启动条件' }]);
  } finally {
    parse.mockRestore();
  }
});

it.each(['rAF', 'ResizeObserver'])('原列滚动与改宽同帧时优先最新位置，%s 先执行', (first) => {
  let runFrame!: FrameRequestCallback;
  let resize!: () => void;
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { runFrame = fn; return 1; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('ResizeObserver', class {
    constructor(fn: () => void) { resize = fn; }
    observe() {}
    disconnect() {}
  });
  const ref = { current: null as HTMLDivElement | null };
  function Column() {
    const bind = useReadingResizeAnchor(ref, true, 'text', { current: null });
    return <div ref={bind}><p data-md-block-start="10">text</p></div>;
  }
  render(<Column />);
  const column = ref.current!;
  let width = 780, blockTop = 640;
  vi.spyOn(column, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, width, 700));
  vi.spyOn(column.firstElementChild!, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, blockTop - column.scrollTop, 600, 120),
  );
  column.scrollTo = vi.fn((options: ScrollToOptions) => {
    column.scrollTop = options.top!;
  }) as typeof column.scrollTo;
  column.scrollTop = 400;
  fireEvent.scroll(column);
  runFrame(16);
  column.scrollTop = 655;
  fireEvent.scroll(column);
  width = 720;
  if (first === 'ResizeObserver') resize();
  else runFrame(32);
  expect(column.scrollTo).not.toHaveBeenCalled();
  expect(column.scrollTop).toBe(655);
  // 后续只有宽度变化时，仍以新位置为基准补偿重排。
  width = 700;
  blockTop += 30;
  resize();
  expect(column.scrollTo).toHaveBeenCalledWith({ top: 685, behavior: 'instant' });
});
