// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { createRef, Profiler } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within, fireEvent, waitFor } from '@testing-library/react';
import { ArticleToc } from '@/components/wiki/article-toc';
import { readingInset } from '@/components/wiki/use-reading-resize-anchor';
import { ReadingProgress } from '@/components/wiki/reading-progress';
import { ScrollbarAutohide } from '@/components/shared/scrollbar-autohide';
import { ContextPanel } from '../context-panel';
import { ReadingDockProvider } from '../reading-dock';

vi.mock('next/navigation', () => ({ usePathname: () => '/wiki/lesson' }));
vi.mock('../context-panel-context-tab', () => ({ ContextPanelContextTab: () => null }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('右栏复用正文目录、当前章节和进度，抽屉目录点击后关闭，折叠右栏仅留紧凑入口', async () => {
  const close = vi.fn();
  const ref = createRef<HTMLDivElement>();
  const scroll = vi.fn();
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const ui = (open: boolean) => (
    <ReadingDockProvider>
      <main id="main-content">
        <div ref={ref}>
          <ReadingProgress containerRef={ref} />
          <ArticleToc
            headings={[
              { id: 'first', text: 'Opening', depth: 2 },
              { id: 'second', text: 'Detail', depth: 3 },
            ]}
            containerRef={ref}
          />
          <h2 id="first">First</h2>
          <h3 id="second">Second</h3>
        </div>
      </main>
      {open && <ContextPanel variant="sheet" onClose={close} />}
    </ReadingDockProvider>
  );
  const tree = render(ui(true));
  const aside = screen.getByRole('complementary');
  const openingLink = within(aside).getByRole('link', { name: 'Opening' });
  expect(openingLink.getAttribute('aria-current')).toBe('location');
  expect(openingLink.className).toContain('bg-accent-subtle');
  expect(openingLink.className).toContain('text-accent-strong');
  expect(openingLink.className).not.toContain('border-l-2');
  expect(openingLink.querySelector('.font-mono')?.textContent).toBe('01');
  const detailLink = within(aside).getByRole('link', { name: 'Detail' });
  expect(detailLink.getAttribute('aria-current')).toBeNull();
  expect(detailLink.className).not.toContain('bg-accent-subtle');
  const scroller = screen.getByRole('main');
  Object.defineProperties(scroller, { scrollHeight: { value: 1000 }, clientHeight: { value: 400 } });
  scroller.scrollTop = 150;
  fireEvent.scroll(scroller);
  expect(await within(aside).findByText('25%')).toBeTruthy();
  expect(scroller.querySelector('.wiki-article-toc-compact')).toBeNull();
  const spacer = scroller.querySelector<HTMLElement>('[data-toc-spacer]');
  expect(spacer).toBeTruthy();
  expect(spacer!.querySelector('a, button')).toBeNull();
  vi.spyOn(spacer!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 58, 390, 53));
  expect(readingInset(ref.current)).toBe(53);
  await vi.waitFor(() =>
    expect(within(aside).getByRole('link', { name: 'Detail' }).getAttribute('aria-current')).toBe('location'),
  );
  const activeDetail = within(aside).getByRole('link', { name: 'Detail' });
  expect(activeDetail.className).toContain('text-accent-strong');
  expect(activeDetail.className).not.toContain('bg-accent-subtle');
  expect(within(aside).getByRole('link', { name: 'Opening' }).className).not.toContain('bg-accent-subtle');
  screen.getByText('Second').scrollIntoView = scroll;
  fireEvent.click(within(aside).getByRole('link', { name: 'Detail' }));
  expect(scroll).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  tree.rerender(ui(false));
  expect(scroller.querySelector('[data-toc-spacer]')).toBeNull();
  expect(scroller.querySelector('.wiki-article-toc-compact')).toBeTruthy();
  expect(scroller.querySelector('.wiki-article-toc-rail')).toBeNull();
});

it('无章节时显示明确空态，单个章节也可跳转', () => {
  const ref = createRef<HTMLDivElement>();
  const view = (single: boolean) => (
    <ReadingDockProvider>
      <div ref={ref}>
        <ArticleToc
          containerRef={ref}
          headings={single ? [{ id: 'one', text: 'Only heading', depth: 2 }] : []}
        />
      </div>
      <ContextPanel />
    </ReadingDockProvider>
  );
  const tree = render(view(false));
  expect(screen.getByText('No section headings on this page.')).toBeTruthy();
  tree.rerender(view(true));
  expect(screen.getByRole('link', { name: 'Only heading' })).toBeTruthy();
});

it('长文滚动按需测量标题，等高正文替换后读取新节点，跳过缺失的目录项', async () => {
  const ref = createRef<HTMLDivElement>();
  const headings = Array.from({ length: 256 }, (_, i) => ({ id: 's' + i, text: 'Title ' + i, depth: 2 as const }));
  const view = (version: string) => (
    <main id="main-content">
      <div ref={ref}>
        <ArticleToc headings={headings} containerRef={ref} />
        <div key={version} className="wiki-prose">
          {headings.map(({ id }, i) => i === 127 ? null : <h2 key={id} id={id}>{id}</h2>)}
        </div>
      </div>
    </main>
  );
  const tree = render(view('first'));
  const main = screen.getByRole('main');
  Object.defineProperties(main, { scrollHeight: { value: 30000 }, clientHeight: { value: 700 } });
  let reads = 0;
  function scrollTo(index: number) {
    for (const el of main.querySelectorAll('h2')) {
      el.getBoundingClientRect = () => {
        reads++;
        return new DOMRect(0, (Number(el.id.slice(1)) - index) * 100, 100, 25);
      };
    }
    fireEvent.scroll(main);
  }
  scrollTo(127);
  expect(await screen.findByRole('button', { name: /Title 126$/ })).toBeTruthy();
  expect(reads).toBeLessThanOrEqual(9);
  tree.rerender(view('second'));
  scrollTo(200);
  expect(await screen.findByRole('button', { name: /Title 200$/ })).toBeTruthy();
  expect(reads).toBeLessThanOrEqual(18);
});

it('切换活动章节时不重新渲染其他目录项，章节编号保持连续', async () => {
  const ref = createRef<HTMLDivElement>();
  const untouched = vi.fn(() => 'Third');
  const headings = [
    { id: 'a', text: 'First', depth: 2 as const },
    { id: 'b', text: 'Second', depth: 3 as const },
    { id: 'c', get text() { return untouched(); }, depth: 2 as const },
  ];
  render(
    <ReadingDockProvider>
      <main id="main-content">
        <div ref={ref}>
          <ArticleToc headings={headings} containerRef={ref} />
          {headings.map(h => <h2 key={h.id} id={h.id}>{h.id}</h2>)}
        </div>
      </main>
      <ContextPanel />
    </ReadingDockProvider>,
  );
  const main = screen.getByRole('main');
  Object.defineProperties(main, { scrollHeight: { value: 1200 }, clientHeight: { value: 400 } });
  document.getElementById('c')!.getBoundingClientRect = () => new DOMRect(0, 300, 100, 24);
  const third = screen.getByRole('link', { name: 'Third' });
  expect(third.querySelector('.font-mono')?.textContent).toBe('02');
  untouched.mockClear();
  fireEvent.scroll(main);
  await vi.waitFor(() => expect(screen.getByRole('link', { name: 'Second' }).getAttribute('aria-current')).toBe('location'));
  expect(untouched).not.toHaveBeenCalled();
});

it('深读后展开紧凑目录时直接看到所在章节，只移动下拉列表', async () => {
  const ref = createRef<HTMLDivElement>();
  const headings = [
    { id: 'start', text: 'Start', depth: 2 as const },
    { id: 'later', text: 'Later', depth: 2 as const },
  ];
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.tagName === 'NAV') return new DOMRect(0, 100, 350, 260);
    if (this.tagName === 'A' && this.getAttribute('href') === '#later') return new DOMRect(0, 800, 350, 44);
    return new DOMRect(0, 0, 350, 44);
  });
  try {
    render(
      <main id="main-content">
        <div ref={ref}>
          <ArticleToc headings={headings} containerRef={ref} />
          {headings.map(h => <h2 key={h.id} id={h.id}>{h.id}</h2>)}
        </div>
      </main>,
    );
    const main = screen.getByRole('main');
    main.scrollTop = 800;
    fireEvent.scroll(main);
    fireEvent.click(await screen.findByRole('button', { name: /Later$/ }));
    const menu = screen.getByRole('navigation');
    expect(menu.scrollTop).toBe(484);
    expect(main.scrollTop).toBe(800);
  } finally {
    rect.mockRestore();
  }
});

it('入场动画缩放中的紧凑目录按布局高度滚动，深处的当前行在动画结束后仍完整可见', async () => {
  const ref = createRef<HTMLDivElement>();
  const headings = ['Start', 'Later'].map(id => ({ id, text: id, depth: 2 as const }));
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.tagName === 'NAV') return new DOMRect(0, 100, 350, 420 * 0.985);
    if (this.tagName === 'A') return new DOMRect(0, 100 + 5508 * 0.985, 350, 44 * 0.985);
    return new DOMRect(0, 0, 350, 44);
  });
  const layout = [
    vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (this: HTMLElement) {
      return this.closest('nav');
    }),
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockReturnValue(5508),
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(44),
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(420),
  ];
  try {
    render(
      <main id="main-content">
        <div ref={ref}>
          <ArticleToc headings={headings} containerRef={ref} />
          {headings.map(h => <h2 key={h.id} id={h.id}>{h.id}</h2>)}
        </div>
      </main>,
    );
    const main = screen.getByRole('main');
    main.scrollTop = 86000;
    fireEvent.scroll(main);
    fireEvent.click(await screen.findByRole('button', { name: /Later$/ }));
    expect(screen.getByRole('navigation').scrollTop).toBe(5508 + 44 - 420);
    expect(main.scrollTop).toBe(86000);
  } finally {
    rect.mockRestore();
    layout.forEach(spy => spy.mockRestore());
  }
});

it('目录跟随只调整右栏刚好超出上下边缘的距离，正文不动', async () => {
  const ref = createRef<HTMLDivElement>();
  const headings = ['Top', 'Middle', 'Last'].map(id => ({ id, text: id, depth: 2 as const }));
  render(
    <ReadingDockProvider>
      <ScrollbarAutohide />
      <main id="main-content">
        <div ref={ref}>
          <ArticleToc headings={headings} containerRef={ref} />
          {headings.map(h => <h2 key={h.id} id={h.id}>{h.id}</h2>)}
        </div>
      </main>
      <ContextPanel />
    </ReadingDockProvider>,
  );
  const main = screen.getByRole('main');
  const panel = screen.getByRole('tabpanel');
  Object.defineProperties(main, { scrollHeight: { value: 1600 }, clientHeight: { value: 400 } });
  Object.defineProperties(panel, { scrollHeight: { value: 600 }, clientHeight: { value: 200 } });
  main.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400);
  panel.getBoundingClientRect = () => new DOMRect(600, 100, 150, 200);
  const thumb = document.querySelector<HTMLElement>('.sb-thumb')!;
  const links = screen.getAllByRole('link');
  const reveal = vi.fn();
  headings.forEach(({ id }, i) => {
    document.getElementById(id)!.getBoundingClientRect = () => new DOMRect(0, 400 * i - main.scrollTop, 100, 24);
    links[i].getBoundingClientRect = () => new DOMRect(0, 100 + i * 100 - panel.scrollTop, 100, 30);
    links[i].scrollIntoView = reveal;
  });
  for (const i of [2, 1, 0]) {
    main.scrollTop = 400 * i;
    fireEvent.scroll(main);
    await vi.waitFor(() => expect(links[i].getAttribute('aria-current')).toBe('location'));
    expect(panel.scrollTop).toBe(i === 0 ? 0 : 30);
    expect(main.scrollTop).toBe(400 * i);
    if (i !== 1) fireEvent.scroll(panel);
    expect(thumb.style.transform).toMatch(/^translate3d\(590px,/);
  }
  panel.scrollTop += 5;
  fireEvent.scroll(panel);
  expect(thumb.style.transform).toMatch(/^translate3d\(740px,/);
  expect(reveal).not.toHaveBeenCalled();
});

it('首次入场结束重新量取滚动范围，短文无需人为滚动即可显示整页', async () => {
  const ref = createRef<HTMLDivElement>();
  const tree = render(
    <ReadingDockProvider>
      <main id="main-content">
        <div ref={ref}>
          <ReadingProgress containerRef={ref} />
        </div>
      </main>
      <ContextPanel />
    </ReadingDockProvider>,
  );
  const main = tree.getByRole('main');
  let height = 806;
  Object.defineProperties(main, { clientHeight: { value: 800 }, scrollHeight: { get: () => height } });
  fireEvent.scroll(main);
  await new Promise((r) => setTimeout(r, 40));
  expect(screen.getByText('0%')).toBeTruthy();
  height = 800;
  fireEvent.animationEnd(ref.current!, { animationName: 'page-enter' });
  expect(await screen.findByText('100%')).toBeTruthy();
});

it('抽屉点击章节时一次到位，不让退出后的紧凑目录位置补偿打断跳转', () => {
  const ref = createRef<HTMLDivElement>();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  const scroll = vi.fn(),
    close = vi.fn();
  render(
    <ReadingDockProvider>
      <main id="main-content">
        <div ref={ref}>
          <ArticleToc
            headings={[
              { id: 'move', text: 'Move', depth: 2 },
              { id: 'end', text: 'End', depth: 2 },
            ]}
            containerRef={ref}
          />
          <h2 id="move">Jump</h2>
        </div>
      </main>
      <ContextPanel variant="sheet" onClose={close} />
    </ReadingDockProvider>,
  );
  screen.getByText('Jump').scrollIntoView = scroll;
  const link = screen.getByRole('link', { name: 'Move' });
  link.addEventListener('click', (e) => e.preventDefault());
  fireEvent.click(link, { metaKey: true });
  expect(close).not.toHaveBeenCalled();
  expect(scroll).not.toHaveBeenCalled();
  fireEvent.click(link);
  expect(scroll).toHaveBeenCalledWith({ behavior: 'instant', block: 'start' });
  expect(close).toHaveBeenCalledOnce();
});

it('退出抽屉后重新出现的紧凑目录占用 53px，活动章节按可读区域判断', async () => {
  const ref = createRef<HTMLDivElement>();
  const tree = render(
    <main id="main-content">
      <div ref={ref}>
        <ArticleToc
          headings={[
            { id: 'intro', text: 'Intro', depth: 2 },
            { id: 'key', text: 'Current section', depth: 2 },
          ]}
          containerRef={ref}
        />
        <h2 id="intro">First block</h2>
        <h2 id="key">Target</h2>
      </div>
    </main>,
  );
  const main = tree.getByRole('main');
  const toc = tree.container.querySelector<HTMLElement>('.wiki-article-toc-compact')!;
  Object.defineProperties(main, { clientHeight: { value: 710 }, scrollHeight: { value: 3000 } });
  vi.spyOn(main, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 58, 770, 710));
  vi.spyOn(toc, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 58, 770, 53));
  vi.spyOn(tree.getByText('First block'), 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, -300, 730, 30),
  );
  vi.spyOn(tree.getByText('Target'), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 191, 730, 30));
  fireEvent.scroll(main);
  expect(await tree.findByRole('button', { name: /Current section/ })).toBeTruthy();
});

it('滚动线采用和侧栏最远进度相同的正文范围，文末推荐不拉长阅读距离', async () => {
  const ref = createRef<HTMLDivElement>();
  render(
    <ReadingDockProvider>
      <main id="main-content"><div ref={ref}>
        <ReadingProgress containerRef={ref} />
        <div className="wiki-prose" />
        <footer />
      </div></main>
      <ContextPanel />
    </ReadingDockProvider>,
  );
  const scroller = screen.getByRole('main');
  Object.defineProperties(scroller, { scrollHeight: { value: 1600 }, clientHeight: { value: 400 } });
  scroller.querySelector('.wiki-prose')!.getBoundingClientRect = () =>
    ({ bottom: 1000 - scroller.scrollTop }) as DOMRect;
  scroller.scrollTop = 300;
  fireEvent.scroll(scroller);
  expect(await within(screen.getByRole('complementary')).findByText('50%')).toBeTruthy();
  const top = scroller.querySelector<HTMLElement>('[data-reading-progress] > div > div')!;
  const panel = screen.getByRole('progressbar');
  expect(top.style.transform).toBe('scaleX(0.5)');
  expect(panel.firstElementChild).toHaveProperty('style.transform', 'scaleX(0.5)');
  expect(top.style.width).toBe('');
  expect(panel.getAttribute('aria-valuenow')).toBe('50');
  scroller.scrollTop = 610;
  fireEvent.scroll(scroller);
  expect(await within(screen.getByRole('complementary')).findByText('100%')).toBeTruthy();
  expect(top.style.transform).toBe('scaleX(1)');
});

it('只有顶部进度线时滚动无需提交 React 更新，打开目录时进度仍与正文一致', async () => {
  const ref = createRef<HTMLDivElement>();
  const commit = vi.fn();
  const ui = (open: boolean) => (
    <ReadingDockProvider>
      <main id="main-content">
        <div ref={ref}>
          <Profiler id="progress" onRender={commit}>
            <ReadingProgress containerRef={ref} />
          </Profiler>
        </div>
      </main>
      {open && <ContextPanel variant="sheet" onClose={() => {}} />}
    </ReadingDockProvider>
  );
  const tree = render(ui(false));
  const main = tree.getByRole('main');
  Object.defineProperties(main, { scrollHeight: { value: 1400 }, clientHeight: { value: 400 } });
  const line = main.querySelector<HTMLElement>('[data-reading-progress] > div > div')!;
  commit.mockClear();
  for (const offset of [250, 700, 0, 750]) {
    main.scrollTop = offset;
    fireEvent.scroll(main);
    await waitFor(() => expect(line.style.transform).toBe('scaleX(' + offset / 1000 + ')'));
  }
  expect(commit).not.toHaveBeenCalled();
  tree.rerender(ui(true));
  expect(await tree.findByText('75%')).toBeTruthy();
  expect(tree.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('75');
  expect(line.style.transform).toBe('scaleX(0.75)');
});
