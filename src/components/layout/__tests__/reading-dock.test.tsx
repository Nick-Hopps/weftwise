// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { createRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within, fireEvent } from '@testing-library/react';
import { ArticleToc } from '@/components/wiki/article-toc';
import { ReadingProgress } from '@/components/wiki/reading-progress';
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
  scroller.scrollTop = 610;
  fireEvent.scroll(scroller);
  expect(await within(screen.getByRole('complementary')).findByText('100%')).toBeTruthy();
});
