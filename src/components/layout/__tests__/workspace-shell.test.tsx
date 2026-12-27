// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useUIStore } from '@/stores/ui-store';
import { Shell } from '../shell';
import { useContext, useLayoutEffect } from 'react';
import { ReaderLayoutContext } from '../workspace-layout';
import { wikiSlugFromPath } from '@/lib/route-params';
import { shortcut } from '@/lib/workspace-shortcuts';

const pathname = vi.hoisted(() => vi.fn(() => '/'));
const router = vi.hoisted(() => vi.fn(() => ({})));
vi.mock('next/navigation', () => ({ usePathname: pathname, useRouter: router }));
vi.mock('../ask-ai-floating-panel', () => ({ AskAiFloatingPanel: () => null }));
vi.mock('../subject-switcher', () => ({ SubjectSwitcher: () => <button>Switch subject</button> }));
vi.mock('../context-panel-context-tab', () => ({ ContextPanelContextTab: ({ slug }: {slug:string}) => <div>Related to {slug}</div> }));

beforeEach(() => {
  useUIStore.setState({ ...useUIStore.getInitialState(), currentSubjectId: 'one' });
  vi.stubGlobal('innerWidth', 1440);
  pathname.mockReturnValue('/');
  router.mockReturnValue({});
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function TestArticle({ subjectSlug }: { subjectSlug: string }) {
  const report = useContext(ReaderLayoutContext);
  const slug = wikiSlugFromPath(pathname());
  useLayoutEffect(() => {
    if (!slug || pathname().startsWith('/wiki/edit/')) return;
    report({ slug, subjectSlug, comparing: false });
    return () => report(null);
  }, [report, slug, subjectSlug]);
  return <>Article</>;
}

function setup(subjectSlug = useUIStore.getState().currentSubjectSlug) {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, staleTime: Infinity } } });
  client.setQueryData(['pages', 'one'], [{ slug: '概念', path: 'wiki/general/概念.md', title: 'Concept', tags: ['A B'] },
    { slug: 'index', title: 'Index', path: 'wiki/general/index.md', tags: ['meta'] }]);
  client.setQueryData(['reading-progress-list', 'one'], { items: [], continuing: [] });
  client.setQueryData(['sources', 'one'], [{id: 'doc', title: 'Paper', filename: 'a.pdf'}]);
  client.setQueryData(['lint-latest', 'one'], { bySeverity: { critical: 3 } });
  render(<QueryClientProvider client={client}><Shell><TestArticle subjectSlug={subjectSlug} /></Shell></QueryClientProvider>);
  return client;
}

it('探索和主题管理直接可达，桌面折叠不改变移动抽屉或已调宽度', () => {
  setup();
  expect(screen.getByRole('link', { name: 'Explore' }).getAttribute('aria-current')).toBe('page');
  expect(document.getElementById('desktop-navigation')?.contains(screen.getByText('Switch subject'))).toBe(true);
  fireEvent.keyDown(screen.getByRole('separator', { name: 'Resize sidebar' }), { key: 'ArrowRight' });
  expect(useUIStore.getState().sidebarWidth).toBe(272);
  fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
  expect(screen.queryByRole('separator', { name: 'Resize sidebar' })).toBeNull();
  expect(useUIStore.getState().sidebarOpen).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
  expect(screen.getByRole('separator', { name: 'Resize sidebar' }).getAttribute('aria-valuenow')).toBe('272');
});

it('侧栏同时说明搜索的是页面和默认范围，点击打开搜索', () => {
  setup();
  const search = screen.getByRole('button', { name: 'Open search (Ctrl+K)' });
  expect(document.getElementById('desktop-navigation')?.contains(search)).toBe(true);
  expect(within(search).getByText('Search pages…')).toBeTruthy();
  expect(within(search).getByText('All subjects')).toBeTruthy();
  fireEvent.click(search);
  expect(useUIStore.getState().commandPaletteOpen).toBe(true);
});

it('侧栏底部桌面图标统一使用向上 .tip 气泡，移除原生 title 并保留无障碍属性', () => {
  setup();
  const nav = document.getElementById('desktop-navigation')!;
  const apple = /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
  const health = within(nav).getByRole('link', { name: 'Health' });
  expect(health.getAttribute('title')).toBeNull();
  expect(health.getAttribute('data-tip')).toBe('Health');
  expect(health.classList.contains('tip')).toBe(true);
  expect(health.classList.contains('tip-tl')).toBe(true);
  expect(health.getAttribute('aria-label')).toBe('Health');
  const history = within(nav).getByRole('link', { name: 'History' });
  expect(history.getAttribute('title')).toBeNull();
  expect(history.getAttribute('data-tip')).toBe('History');
  expect(history.classList.contains('tip-tl')).toBe(true);
  const shortcuts = within(nav).getByRole('button', { name: 'Keyboard shortcuts' });
  expect(shortcuts.getAttribute('title')).toBeNull();
  expect(shortcuts.getAttribute('data-tip')).toBe('Keyboard shortcuts · ' + shortcut('shortcuts', apple).display);
  expect(shortcuts.classList.contains('tip')).toBe(true);
  expect(shortcuts.classList.contains('tip-tr')).toBe(true);
  expect(shortcuts.getAttribute('aria-keyshortcuts')).toBe(shortcut('shortcuts', apple).aria);
  const settings = within(nav).getByRole('button', { name: 'Open settings' });
  expect(settings.getAttribute('title')).toBeNull();
  expect(settings.getAttribute('data-tip')).toBe('Settings · ' + shortcut('settings', apple).display);
  expect(settings.classList.contains('tip')).toBe(true);
  expect(settings.classList.contains('tip-tr')).toBe(true);
  expect(settings.getAttribute('aria-keyshortcuts')).toBe(shortcut('settings', apple).aria);
});

it('侧栏顶部气泡变体覆盖 hover 位移，避免被侧栏边缘裁切', () => {
  const css = readFileSync('src/app/globals.css', 'utf8');
  expect(css).toContain('.tip.tip-tl::after');
  expect(css).toContain('.tip.tip-tr::after');
  expect(css).toMatch(/\.tip\.tip-tl:hover::after[\s\S]*?transform: none/);
  expect(css).toMatch(/\.tip\.tip-tr:hover::after[\s\S]*?transform: none/);
});

it('手机首页与阅读不为隐藏面包屑请求全量目录，打开导航才取当前主题', async () => {
  vi.stubGlobal('innerWidth', 390);
  const fetch = vi.fn(async (url: string) => Response.json(
    url.startsWith('/api/pages?') ? [{ slug: 'sample', title: 'Sample', tags: [] }] : [],
  ));
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['sources', 'one'], []);
  client.setQueryData(['reading-progress-list', 'one'], { items: [], continuing: [] });
  client.setQueryData(['lint-latest', 'one'], { bySeverity: { critical: 0 } });
  const tree = () => <QueryClientProvider client={client}><Shell>Body</Shell></QueryClientProvider>;
  const view = render(tree());
  const requests = () => fetch.mock.calls.map(([url]) => url).filter(url => url.startsWith('/api/pages?'));
  expect(requests()).toEqual([]);
  pathname.mockReturnValue('/wiki/sample');
  view.rerender(tree());
  expect(requests()).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  const link = await screen.findByRole('link', { name: 'Sample' });
  expect(requests()).toEqual(['/api/pages?subjectId=one']);
  expect(link.getAttribute('aria-current')).toBe('page');
  expect(link.getAttribute('href')).toBe('/wiki/sample?s=general&resume=1');
  fireEvent.keyDown(link, { key: 'Escape' });
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  expect(requests()).toHaveLength(1);
});

it('只有手机阅读页启用正文中的公式字体，切换文章后按需请求', () => {
  const load = vi.fn().mockResolvedValue([]);
  const original = Object.getOwnPropertyDescriptor(document, 'fonts');
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load } });
  try {
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
    const tree = (formula: boolean, relation = false) => (
      <QueryClientProvider client={client}>
        <Shell>
          <span className="katex"><span className="mrel">=</span></span>
          <article className="wiki-article">
            {formula && <span className="katex">
              <span className="mathnormal">v</span>
              {relation && <span className="mrel">=</span>}
            </span>}
          </article>
        </Shell>
      </QueryClientProvider>
    );
    pathname.mockReturnValue('/wiki/desktop');
    const view = render(tree(true, true));
    vi.stubGlobal('innerWidth', 390);
    pathname.mockReturnValue('/wiki/edit/mobile');
    view.rerender(tree(true, true));
    pathname.mockReturnValue('/wiki/plain');
    view.rerender(tree(false));
    expect(load).not.toHaveBeenCalled();
    pathname.mockReturnValue('/wiki/variable');
    view.rerender(tree(true));
    expect(load.mock.calls).toEqual([['italic 16px KaTeX_Math']]);
    load.mockClear().mockRejectedValue(new Error('offline'));
    pathname.mockReturnValue('/wiki/equation');
    view.rerender(tree(true, true));
    view.rerender(tree(true, true));
    expect(load).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenCalledWith('16px KaTeX_Main');
    expect(load).toHaveBeenCalledWith('italic 16px KaTeX_Math');
  } finally {
    if (original) Object.defineProperty(document, 'fonts', original);
    else Reflect.deleteProperty(document, 'fonts');
  }
});

it('手机长目录保持原序、更新提示和续读地址，修饰键不关闭抽屉，正常点击站内切页', () => {
  vi.stubGlobal('innerWidth', 390);
  const push = vi.fn();
  router.mockReturnValue({ push });
  pathname.mockReturnValue('/wiki/part-80');
  useUIStore.setState({ currentSubjectSlug: 'first' });
  const client = setup();
  client.setQueryData(['pages', 'one'], Array.from({ length: 140 }, (_, i) => ({
    slug: 'part-' + i, title: 'Lesson ' + i, tags: [],
  })));
  client.setQueryData(['reading-progress-list', 'one'], {
    items: [{ slug: 'part-139', furthest: 72, hasUpdate: true }],
    continuing: [],
  });
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  const links = document.querySelectorAll<HTMLAnchorElement>('.workspace-sidebar-pages a');
  expect(links).toHaveLength(140);
  expect(links[80].getAttribute('aria-current')).toBe('page');
  const last = links[139];
  expect(last.getAttribute('href')).toBe('/wiki/part-139?s=first&resume=1');
  expect(last.getAttribute('aria-description')).toContain('72%');
  expect(last.querySelector('[data-reading-update]')).toBeTruthy();
  // 阻止 jsdom 执行默认的另开标签动作，同时记录应用有没有拦截点击。
  const native = vi.fn((event: Event) => {
    expect(event.defaultPrevented).toBe(false);
    event.preventDefault();
  });
  window.addEventListener('click', native, { once: true });
  fireEvent.click(last, { ctrlKey: true });
  expect(native).toHaveBeenCalledOnce();
  expect(useUIStore.getState().sidebarOpen).toBe(true);
  expect(push).not.toHaveBeenCalled();
  fireEvent.click(last);
  expect(push).toHaveBeenCalledWith('/wiki/part-139?s=first&resume=1');
  expect(useUIStore.getState().sidebarOpen).toBe(false);
});

it('目录缩短使浏览器自动限位后，仍跟随从末尾移到首位的当前文章', async () => {
  vi.stubGlobal('innerWidth', 390);
  pathname.mockReturnValue('/wiki/part-24');
  const client = setup();
  const pages = Array.from({ length: 25 }, (_, i) => ({
    slug: 'part-' + i, title: 'Part ' + i, tags: [],
  }));
  client.setQueryData(['pages', 'one'], pages);
  const bounds = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.matches('.workspace-sidebar-pages')) {
      Object.defineProperty(this, 'clientHeight', { value: 280, configurable: true });
      return new DOMRect(0, 100, 300, 280);
    }
    if (this.matches('.workspace-sidebar-pages [aria-current="page"]')) {
      const list = this.closest('.workspace-sidebar-pages')!;
      const index = [...list.querySelectorAll('a')].indexOf(this as HTMLAnchorElement);
      return new DOMRect(0, 100 + index * 44 - list.scrollTop, 300, 44);
    }
    return new DOMRect();
  });
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const list = document.querySelector<HTMLElement>('.workspace-sidebar-pages')!;
    expect(list.scrollTop).toBe(25 * 44 - 280);
    // 浏览器在内容少一行后、布局回调之前，将旧位置限制在新的滚动上限。
    Object.defineProperty(list, 'scrollHeight', { value: 24 * 44 + 12 });
    list.scrollTop = list.scrollHeight - list.clientHeight;
    act(() => { client.setQueryData(['pages', 'one'], [{ ...pages[24], title: 'Moved' }, ...pages.slice(0, 23)]); });
    await within(list).findByRole('link', { name: 'Moved' });
    expect(list.scrollTop).toBe(0);
  } finally {
    bounds.mockRestore();
  }
});

it('目录刷新跨过分批渲染边界时，同一篇文章的手动滚动位置仍保留', async () => {
  vi.stubGlobal('innerWidth', 390);
  pathname.mockReturnValue('/wiki/part-23');
  const client = setup();
  const pages = Array.from({ length: 25 }, (_, i) => ({
    slug: 'part-' + i, title: 'Part ' + i, tags: [],
  }));
  client.setQueryData(['pages', 'one'], pages.slice(0, 24));
  const bounds = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.matches('.workspace-sidebar-pages')) return new DOMRect(0, 100, 300, 280);
    if (this.matches('.workspace-sidebar-pages [aria-current="page"]')) {
      return new DOMRect(0, 456 - this.closest('.workspace-sidebar-pages')!.scrollTop, 300, 44);
    }
    return new DOMRect();
  });
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const list = document.querySelector<HTMLElement>('.workspace-sidebar-pages')!;
    const current = within(list).getByRole('link', { name: 'Part 23' });
    expect(list.scrollTop).toBe(120);
    list.scrollTop = 10;
    fireEvent.scroll(list);
    act(() => { client.setQueryData(['pages', 'one'], pages); });
    await within(list).findByRole('link', { name: 'Part 24' });
    expect(within(list).getByRole('link', { name: 'Part 23' })).not.toBe(current);
    expect(list.scrollTop).toBe(10);
  } finally {
    bounds.mockRestore();
  }
});

it.each([
  ['pages', 'Retry'],
  ['reading-progress-list', 'Retry loading reading progress'],
])('手机目录显示 %s 重试按钮后，当前文章仍在可见范围内', async (name, label) => {
  vi.stubGlobal('innerWidth', 390);
  pathname.mockReturnValue('/wiki/' + encodeURIComponent('概念'));
  const client = setup();
  const bounds = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.matches('.workspace-sidebar-pages')) return { top: 100, bottom: 380 } as DOMRect;
    if (this.matches('.workspace-sidebar-pages [aria-current="page"]')) {
      const list = this.closest('.workspace-sidebar-pages')!;
      const y = 456 + (list.textContent?.includes(label) ? 44 : 0) - list.scrollTop;
      return { top: y, bottom: y + 44 } as DOMRect;
    }
    return new DOMRect();
  });
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const list = document.querySelector<HTMLElement>('.workspace-sidebar-pages')!;
    expect(list.scrollTop).toBe(120);
    const query = client.getQueryCache().find({ queryKey: [name, 'one'] })!;
    act(() => query.setState({ status: 'error', error: new Error('503') }));
    await within(list).findByText(label);
    expect(list.scrollTop).toBe(164);
    list.scrollTop = 42;
    fireEvent.scroll(list);
    act(() => query.setState({ status: 'success', error: null }));
    await vi.waitFor(() => expect(within(list).queryByText(label)).toBeNull());
    expect(list.scrollTop).toBe(42);
  } finally {
    bounds.mockRestore();
  }
});

it('手机旋转或来源列表晚到时保证当前文章完整可见，用户已滚动后不再抢位置', async () => {
  vi.stubGlobal('innerWidth', 390);
  pathname.mockReturnValue('/wiki/' + encodeURIComponent('概念'));
  const client = setup();
  client.setQueryData(['sources', 'one'], []);
  let resize = () => {};
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: () => void) {}
    observe(target: Element) {
      if (target.matches('.workspace-sidebar-pages')) resize = this.callback;
    }
    unobserve() {}
    disconnect = disconnect;
  });
  let bottom = 380;
  const bounds = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.matches('.workspace-sidebar-pages')) return { top: 100, bottom } as DOMRect;
    if (this.matches('.workspace-sidebar-pages [aria-current="page"]')) {
      const y = 456 - this.closest('.workspace-sidebar-pages')!.scrollTop;
      return { top: y, bottom: y + 44 } as DOMRect;
    }
    return new DOMRect();
  });
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const list = document.querySelector<HTMLElement>('.workspace-sidebar-pages')!;
    expect(list.scrollTop).toBe(120);
    bottom = 280;
    const source = { id: 'doc', title: 'Paper', filename: 'a.pdf' };
    act(() => { client.setQueryData(['sources', 'one'], [source]); });
    await screen.findByText('Paper');
    expect(list.scrollTop).toBe(220);
    bottom = 230;
    act(() => resize());
    expect(list.scrollTop).toBe(270);
    // 末篇位于滚动区下沿。转竖屏时浏览器会先把位置限制在更小的最大值。
    Object.defineProperties(list, {
      scrollHeight: { value: 400 },
      clientHeight: { get: () => bottom - 100 },
    });
    bottom = 380;
    list.scrollTop = list.scrollHeight - list.clientHeight;
    fireEvent.scroll(list);
    act(() => resize());
    expect(list.scrollTop).toBe(120);
    bottom = 230;
    act(() => resize());
    expect(list.scrollTop).toBe(270);

    // 真实滚动发生在重新布局之前，即使随后限位、来源晚到也不要抢回当前项。
    list.scrollTop = 140;
    fireEvent.scroll(list);
    bottom = 250;
    act(() => resize());
    expect(list.scrollTop).toBe(140);
    act(() => { client.setQueryData(['sources', 'one'], [source, { ...source, id: 'more', title: 'Another' }]); });
    await screen.findByText('Another');
    expect(list.scrollTop).toBe(140);
    disconnect.mockClear();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(disconnect).toHaveBeenCalled();
  } finally {
    bounds.mockRestore();
  }
});

it('移动抽屉可用 Esc 关闭，打开设置时同步关闭抽屉', () => {
  setup();
  const toggle = screen.getByRole('button', { name: 'Open navigation' });
  fireEvent.click(toggle);
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(useUIStore.getState().sidebarOpen).toBe(false);
  fireEvent.click(toggle);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Open settings' }));
  expect(useUIStore.getState().settingsDialogOpen).toBe(true);
  expect(useUIStore.getState().sidebarOpen).toBe(false);
});

it('编辑使用真实页面身份，中文深链接保留侧栏、面包屑并收起检查器', () => {
  pathname.mockReturnValue('/wiki/edit/' + encodeURIComponent('概念'));
  useUIStore.setState({ contextPanelOpen: true });
  setup();
  expect(screen.getByRole('link', { name: 'Concept' }).getAttribute('aria-current')).toBe('page');
  const crumb = screen.getByRole('navigation', { name: 'Breadcrumb' });
  expect(crumb.textContent).toContain('Concept');
  expect(crumb.textContent).toContain('Editing');
  expect(screen.queryByRole('tab', {name: 'Outline'})).toBeNull();
});

it('管理页面不再显示原始 URL 路径', () => {
  pathname.mockReturnValue('/health');
  setup();
  expect(screen.getByRole('navigation', { name: 'Breadcrumb' }).textContent).toBe('Health');
});

it('侧栏普通页面、索引和探索入口不受另一标签页更改 cookie 的影响', () => {
  useUIStore.setState({ currentSubjectSlug: 'first' });
  setup();
  for (const [name, path] of [['Concept', '/wiki/概念'], ['Index', '/wiki/index'], ['Explore', '/']]) {
    const link = screen.getByRole('link', { name });
    expect(decodeURI(link.getAttribute('href')!)).toBe(path + '?s=first' + (name === 'Concept' ? '&resume=1' : ''));
  }
});

it('打开与收起导航不重挂原页面，抽屉退场不阻挡目标操作', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('TransitionEvent', Event);
  try {
    setup();
    const page = screen.getByRole('main');
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const drawer = screen.getByRole('dialog');
    fireEvent.click(within(drawer).getByRole('button', { name: 'Open settings' }));
    expect(useUIStore.getState().settingsDialogOpen).toBe(true);
    expect(drawer.isConnected).toBe(true);
    expect(drawer.hasAttribute('inert')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect(screen.queryByRole('separator', { name: 'Resize sidebar' })).toBeNull();
    expect(screen.getByRole('main')).toBe(page);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('调整宽度时不重读文章，列表刷新后仍能看到新标题', async () => {
  const client = setup();
  const key = ['pages', 'one'];
  const pages = client.getQueryData<{ title: string }[]>(key)!;
  const title = vi.fn(() => 'Concept');
  Object.defineProperty(pages[0], 'title', { get: title });
  const handle = screen.getByRole('separator', { name: 'Resize sidebar' });
  fireEvent.keyDown(handle, { key: 'ArrowRight' });
  expect(handle.getAttribute('aria-valuenow')).toBe('272');
  expect(title).not.toHaveBeenCalled();
  act(() => { client.setQueryData(key, [{ ...pages[0], title: 'New concept' }, pages[1]]); });
  expect(await screen.findByRole('link', { name: 'New concept' })).toBeTruthy();
});

it('侧栏宽度变化中途接手拖动，以当前渲染宽度为起点', () => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  try {
    useUIStore.setState({ sidebarWidth: 350 });
    setup();
    const dock = document.getElementById('desktop-navigation')!;
    vi.spyOn(dock, 'getBoundingClientRect').mockReturnValue({ width: 270 } as DOMRect);
    fireEvent.pointerDown(screen.getByRole('separator', { name: 'Resize sidebar' }), { button: 0, clientX: 270 });
    fireEvent.pointerMove(document, { clientX: 285 });
    expect(useUIStore.getState().sidebarWidth).toBe(285);
  } finally {
    fireEvent.pointerUp(document);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('侧栏分组收起时保留内容直到收拢结束，重开取消退场', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('TransitionEvent', Event);
  try {
    setup();
    const link = screen.getByRole('link', { name: 'Concept' });
    const group = screen.getByRole('button', { name: /Pages.*1/i });
    fireEvent.click(group);
    expect(link.isConnected).toBe(true);
    expect(link.closest('[inert]')).toBeTruthy();
    fireEvent.click(group);
    expect(screen.getByRole('link', { name: 'Concept' })).toBe(link);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('桌面两侧退出时失活，快速展开不丢原来的导航和阅读区', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('TransitionEvent', Event);
  try {
    pathname.mockReturnValue('/wiki/example');
    useUIStore.setState({ contextPanelOpen: true });
    setup();
    const panel = screen.getByText('Outline');
    const link = screen.getByRole('link', { name: 'Concept' });
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect(link.isConnected).toBe(true);
    expect(link.closest('[inert]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
    expect(screen.getByRole('link', { name: 'Concept' })).toBe(link);
    fireEvent.click(screen.getAllByRole('button', { name: /Close context/i })[0]);
    expect(panel.isConnected).toBe(true);
    expect(panel.closest('[inert]')).toBeTruthy();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('桌面辅助列表默认折叠，展开后保留主题、标签编码和来源路由', () => {
  useUIStore.setState({ currentSubjectSlug: 'first' });
  setup();
  for (const name of [/Tags.*1/, /Sources.*1/]) {
    const trigger = screen.getByRole('button', { name });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
  }
  expect(screen.getByRole('link', { name: 'A B' }).getAttribute('href')).toBe('/tags/A%20B?s=first');
  expect(screen.getByRole('link', { name: 'All sources' }).getAttribute('href')).toBe('/sources?s=first');
  expect(screen.getByRole('link', { name: 'Paper' }).getAttribute('href')).toBe('/sources/doc?s=first');
});

it('宽屏默认显示右栏，可独立调整宽度和复位，收起后不因窗口变化重开', () => {
  pathname.mockReturnValue('/wiki/example');
  setup();
  const handle = screen.getByRole('separator', {name: 'Resize context panel'});
  expect(handle.getAttribute('aria-valuenow')).toBe('304');
  fireEvent.keyDown(handle, {key:'ArrowLeft'});
  expect(handle.getAttribute('aria-valuenow')).toBe('320');
  fireEvent.keyDown(handle, {key:'Home'});
  expect(handle.getAttribute('aria-valuenow')).toBe('280');
  fireEvent.doubleClick(handle);
  expect(handle.getAttribute('aria-valuenow')).toBe('304');
  fireEvent.click(screen.getAllByRole('button', {name:'Close context panel'})[0]);
  vi.stubGlobal('innerWidth', 1920);
  fireEvent.resize(window);
  expect(screen.queryByText('Outline')).toBeNull();
  expect(JSON.parse(localStorage.getItem('ui-store')!).state.desktopContextOpen).toBe(false);
});

it('1280 默认仅导航，1024 手动打开右侧抽屉，Esc 不修改宽屏偏好', () => {
  vi.stubGlobal('innerWidth', 1280);
  pathname.mockReturnValue('/wiki/example');
  setup();
  expect(screen.queryByText('Outline')).toBeNull();
  vi.stubGlobal('innerWidth', 1024);
  fireEvent.resize(window);
  fireEvent.click(screen.getByRole('button', { name: 'Open context panel' }));
  const sheet = screen.getByRole('dialog');
  expect(within(sheet).getByText('Outline')).toBeTruthy();
  fireEvent.keyDown(sheet, {key: 'Escape'});
  expect(screen.queryByRole('dialog')).toBeNull();
  vi.stubGlobal('innerWidth', 1440);
  fireEvent.resize(window);
  expect(screen.getByText('Outline')).toBeTruthy();
});

it('阅读与专注模式临时调整两栏，Esc 尊重上层弹窗并恢复现场，主区不重建', () => {
  pathname.mockReturnValue('/wiki/example');
  setup();
  const main = screen.getByRole('main');
  fireEvent.click(screen.getByRole('button', {name:'Reading mode'}));
  expect(document.getElementById('desktop-navigation')).toBeNull();
  expect(screen.getByText('Outline')).toBeTruthy();
  const readingButton = screen.getByRole('button', { name: 'Reading mode' });
  expect(readingButton.getAttribute('aria-pressed')).toBe('true');
  expect(readingButton.className).toContain('bg-accent-subtle');
  expect(readingButton.className).toContain('text-accent-strong');
  expect(readingButton.className).not.toContain('bg-surface');
  const standardButton = screen.getByRole('button', { name: 'Standard mode' });
  expect(standardButton.getAttribute('aria-pressed')).toBe('false');
  expect(standardButton.className).not.toContain('bg-accent-subtle');
  fireEvent.click(screen.getByRole('button', {name:'Focus mode'}));
  expect(screen.queryByText('Outline')).toBeNull();
  const popup = document.createElement('div');
  popup.setAttribute('role', 'dialog');
  document.body.appendChild(popup);
  fireEvent.keyDown(window, {key:'Escape'});
  popup.remove();
  expect(document.getElementById('desktop-navigation')).toBeNull();
  fireEvent.keyDown(window, {key:'Escape'});
  expect(document.getElementById('desktop-navigation')).toBeTruthy();
  expect(screen.getByText('Outline')).toBeTruthy();
  expect(screen.getByRole('main')).toBe(main);
  expect(useUIStore.getState().desktopCollapsed).toBe(false);
  expect(useUIStore.getState().desktopContextOpen).toBeNull();
});

it('右栏拖动按左边界反向计算，调整到极值后仍为正文留出空间', () => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  pathname.mockReturnValue('/wiki/example');
  setup();
  const right = screen.getByRole('separator', { name: 'Resize context panel' });
  fireEvent.pointerDown(right, { button: 0, clientX: 1136 });
  fireEvent.pointerMove(window, { clientX: 1100 });
  fireEvent.pointerUp(window);
  expect(right.getAttribute('aria-valuenow')).toBe('340');
  expect(JSON.parse(localStorage.getItem('ui-store')!).state.contextPanelWidth).toBe(340);
  const left = screen.getByRole('separator', { name: 'Resize sidebar' });
  fireEvent.keyDown(left, { key: 'End' });
  fireEvent.keyDown(right, { key: 'End' });
  vi.stubGlobal('innerWidth', 1280);
  fireEvent.resize(window);
  fireEvent.click(screen.getByRole('button', { name: 'Open context panel' }));
  expect(Number(left.getAttribute('aria-valuenow')) + Number(screen.getByRole('separator', { name: 'Resize context panel' }).getAttribute('aria-valuenow'))).toBeLessThanOrEqual(640);
  vi.stubGlobal('innerWidth', 1600);
  fireEvent.resize(window);
  expect(left.getAttribute('aria-valuenow')).toBe('400');
  expect(screen.getByRole('separator', { name: 'Resize context panel' }).getAttribute('aria-valuenow')).toBe('360');
});

it('左栏收起后工具栏接管搜索和主题，切换阅读模式不覆盖偏好', () => {
  pathname.mockReturnValue('/wiki/example');
  setup();
  fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
  expect(screen.getAllByText('Switch subject')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Open search (Ctrl+K)' })).toBeTruthy();
  expect(JSON.parse(localStorage.getItem('ui-store')!).state.desktopCollapsed).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Focus mode' }));
  fireEvent.keyDown(window, { key: 'Escape', isComposing: true });
  expect(screen.queryByText('Outline')).toBeNull();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.getByText('Outline')).toBeTruthy();
  expect(document.getElementById('desktop-navigation')).toBeNull();
});

it('跨入手机布局退出临时模式，不把桌面右栏变成手机抽屉', () => {
  pathname.mockReturnValue('/wiki/example');
  setup();
  fireEvent.click(screen.getByRole('button', { name: 'Focus mode' }));
  vi.stubGlobal('innerWidth', 390);
  fireEvent.resize(window);
  expect(useUIStore.getState().contextPanelOpen).toBe(false);
  expect(screen.queryByRole('button', {name:'Reading mode'})).toBeNull();
  expect(screen.getAllByText('Switch subject')).toHaveLength(1);
  vi.stubGlobal('innerWidth', 1440);
  fireEvent.resize(window);
  expect(screen.getByText('Outline')).toBeTruthy();
  expect(screen.getByRole('button',{name:'Standard mode'}).getAttribute('aria-pressed')).toBe('true');
});

it('内容栏前后箭头调用路由历史，主题切换器保持单例', () => {
  const back = vi.fn();
  const forward = vi.fn();
  router.mockReturnValue({back, forward});
  setup();
  fireEvent.click(screen.getByRole('button', {name:'Back'}));
  fireEvent.click(screen.getByRole('button', {name:'Forward'}));
  expect(back).toHaveBeenCalledOnce();
  expect(forward).toHaveBeenCalledOnce();
  expect(screen.getAllByText('Switch subject')).toHaveLength(1);
});

it('已隐藏的 AI 外层保留对话子树时，不拦截专注模式的 Esc', () => {
  pathname.mockReturnValue('/wiki/example');
  setup();
  fireEvent.click(screen.getByRole('button', { name: 'Focus mode' }));
  const overlay = document.createElement('div');
  overlay.hidden = true;
  overlay.innerHTML = '<section role="dialog"></section>';
  document.body.appendChild(overlay);
  fireEvent.keyDown(window, { key: 'Escape' });
  overlay.remove();
  expect(screen.getByRole('button', { name: 'Standard mode' }).getAttribute('aria-pressed')).toBe('true');
});

it('深链接会滚动左栏，露出当前文章，不改变正文滚动', () => {
  const original = Element.prototype.scrollIntoView;
  const reveal = vi.fn();
  Element.prototype.scrollIntoView = reveal;
  try {
    pathname.mockReturnValue('/wiki/' + encodeURIComponent('概念'));
    setup();
    expect(reveal.mock.instances).toContain(screen.getByRole('link', { name: 'Concept' }));
    expect(reveal).toHaveBeenCalledWith({ block: 'nearest', behavior: 'instant' });
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});

it('普通布局左栏已收起时，专注模式的展开按钮仍能直接展开', () => {
  pathname.mockReturnValue('/wiki/example');
  setup();
  fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
  fireEvent.click(screen.getByRole('button', { name: 'Focus mode' }));
  fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
  expect(document.getElementById('desktop-navigation')).toBeTruthy();
});

it('新文章未与工作主题对齐前，禁止用上次的主题查询同名页或不存在的页面', () => {
  pathname.mockReturnValue('/wiki/example');
  setup('new-subject');
  expect(screen.queryByText('Outline')).toBeNull();
  act(() => useUIStore.setState({ currentSubjectId: 'two', currentSubjectSlug: 'new-subject' }));
  fireEvent.click(screen.getByRole('tab', {name:'Related'}));
  expect(screen.getByText('Related to example')).toBeTruthy();
  // 切换主题时先变更 store，旧正文仍在，也不能让旧页挂到新主题。
  act(() => useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'general' }));
  expect(screen.queryByText('Related to example')).toBeNull();
});

it('临时专注退出后还原此前打开的标签和折叠的页面分组', () => {
  pathname.mockReturnValue('/wiki/example');
  setup();
  fireEvent.click(screen.getByRole('button', {name:/Tags.*1/}));
  fireEvent.click(screen.getByRole('button', {name:/Pages.*1/}));
  fireEvent.click(screen.getByRole('button', {name:'Focus mode'}));
  fireEvent.keyDown(window, {key:'Escape'});
  expect(screen.getByRole('button', {name:/Tags.*1/}).getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByRole('button', {name:/Pages.*1/}).getAttribute('aria-expanded')).toBe('false');
});

it('阅读状态独立于掌握度，目录保留当前书签，已读更新仍计入完成数', async () => {
  pathname.mockReturnValue('/wiki/' + encodeURIComponent('概念'));
  const client = setup();
  await act(async () => {
    client.setQueryData(
      ['pages', 'one'],
      ['概念', 'a', 'b', 'c'].map((slug, i) => ({
        slug,
        title: ['Concept', 'Article', 'Done', 'New'][i],
        path: 'wiki/general/' + slug + '.md',
        tags: [],
      })),
    );
    client.setQueryData(['reading-progress-list', 'one'], {
      items: [
        { slug: '概念', furthest: 58, hasUpdate: false },
        { slug: 'a', furthest: 32, hasUpdate: false },
        { slug: 'b', furthest: 100, hasUpdate: true },
        { slug: 'elsewhere', furthest: 100, hasUpdate: false },
      ],
    });
  });
  expect(await screen.findByText('1/4')).toBeTruthy();
  const current = screen.getByRole('link', { name: 'Concept' });
  expect(current.getAttribute('aria-current')).toBe('page');
  expect(current.querySelector('.lucide-bookmark')).toBeTruthy();
  expect(current.getAttribute('aria-description')).toContain('58%');
  expect(screen.getByRole('link', { name: 'Article' }).getAttribute('title')).toContain('32%');
  const done = screen.getByRole('link', { name: 'Done' });
  expect(done.getAttribute('aria-description')).toContain('Read');
  expect(done.querySelector('[data-reading-update]')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'New' }).getAttribute('aria-description')).toBe('Unread');
});

it('双击来源分隔线仅复位宽度，不穿透触发空白区问答', async () => {
  const { ComparisonColumns } = await import('@/components/wiki/source-comparison');
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  render(
    <QueryClientProvider client={client}>
      <Shell>
        <ComparisonColumns expanded={false} source={<div>Text</div>}>
          <p>Body</p>
        </ComparisonColumns>
      </Shell>
    </QueryClientProvider>,
  );
  fireEvent.doubleClick(screen.getByRole('separator', { name: 'Resize source pane' }));
  expect(useUIStore.getState().askAiOpen).toBe(false);
  fireEvent.doubleClick(screen.getByRole('main'));
  expect(useUIStore.getState().askAiOpen).toBe(true);
});

it('阅读模式的宽度调整和复位不写入日常偏好', () => {
  pathname.mockReturnValue('/wiki/one');
  setup();
  const resizer = () => screen.getByRole('separator', { name: 'Resize context panel' });
  fireEvent.keyDown(resizer(), { key: 'ArrowLeft' });
  expect(useUIStore.getState().contextPanelWidth).toBe(320);
  fireEvent.click(screen.getByRole('button', { name: 'Reading mode' }));
  fireEvent.keyDown(resizer(), { key: 'End' });
  expect(resizer().getAttribute('aria-valuenow')).toBe('360');
  expect(useUIStore.getState().contextPanelWidth).toBe(320);
  fireEvent.doubleClick(resizer());
  expect(resizer().getAttribute('aria-valuenow')).toBe('304');
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(resizer().getAttribute('aria-valuenow')).toBe('320');
  expect(JSON.parse(localStorage.getItem('ui-store')!).state.contextPanelWidth).toBe(320);
});

it('离开文章后不再沿用旧抽屉，退场期间也不让旧主题看到新路径', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('TransitionEvent', Event);
  vi.stubGlobal('innerWidth', 1150);
  pathname.mockReturnValue('/wiki/one');
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, staleTime: Infinity } } });
  const draw = (slug: string) => (
    <QueryClientProvider client={client}><Shell><TestArticle subjectSlug={slug} /></Shell></QueryClientProvider>
  );
  const view = render(draw('general'));
  const open = () => fireEvent.click(screen.getByRole('button', { name: 'Open context panel' }));
  open();
  pathname.mockReturnValue('/');
  view.rerender(draw('general'));
  pathname.mockReturnValue('/wiki/two');
  view.rerender(draw('general'));
  expect(screen.queryByRole('dialog')).toBeNull();
  open();
  fireEvent.click(screen.getByRole('tab', { name: 'Related' }));
  expect(screen.getByText('Related to two')).toBeTruthy();
  fireEvent.keyDown(window, { key: 'Escape' });
  pathname.mockReturnValue('/wiki/three');
  view.rerender(draw('books'));
  expect(screen.queryByText('Related to three')).toBeNull();
});

it('窄桌面抽屉退场动画中切到另一主题时不查询新路径', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('TransitionEvent', Event);
  vi.stubGlobal('innerWidth', 1150);
  pathname.mockReturnValue('/wiki/one');
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  const draw = (slug: string) => (
    <QueryClientProvider client={client}><Shell><TestArticle subjectSlug={slug} /></Shell></QueryClientProvider>
  );
  const view = render(draw('general'));
  fireEvent.click(screen.getByRole('button', { name:'Open context panel' }));
  fireEvent.click(screen.getByRole('tab', { name: 'Related' }));
  expect(screen.getByText('Related to one')).toBeTruthy();
  fireEvent.keyDown(window, { key: 'Escape' });
  pathname.mockReturnValue('/wiki/target');
  view.rerender(draw('books'));
  expect(screen.queryByText('Related to target')).toBeNull();
});

it('记住页面不触发 Shell 和 Header 重新读取路由，重复记忆不广播或写存储', () => {
  setup();
  pathname.mockClear();
  router.mockClear();
  const remember = useUIStore.getState().rememberPage;
  act(() => remember('one', '/wiki/a'));
  expect(pathname).not.toHaveBeenCalled();
  expect(router).not.toHaveBeenCalled();
  const write = vi.spyOn(localStorage, 'setItem');
  const notify = vi.fn();
  const unsubscribe = useUIStore.subscribe(notify);
  try {
    act(() => remember('one', '/wiki/a'));
    expect(notify).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    act(() => remember('two', '/wiki/a'));
    expect(useUIStore.getState().lastPageBySubject.two).toBe('/wiki/a');
    expect(write).toHaveBeenCalledOnce();
  } finally {
    unsubscribe();
    write.mockRestore();
  }
});

it('同主题 loading 期间保留检查器及目录槽，暂停详情，跨主题立即撤下', () => {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  const draw = (ready: boolean) => (
    <QueryClientProvider client={client}>
      <Shell>{ready ? <TestArticle subjectSlug="general" /> : <div>Loading</div>}</Shell>
    </QueryClientProvider>
  );
  pathname.mockReturnValue('/wiki/a');
  const view = render(draw(true));
  const outline = screen.getByRole('tab', { name: 'Outline' });
  fireEvent.click(screen.getByRole('tab', { name: 'Related' }));
  expect(screen.getByText('Related to a')).toBeTruthy();
  pathname.mockReturnValue('/wiki/b');
  view.rerender(draw(false));
  expect(outline.isConnected).toBe(true);
  expect(screen.queryByText(/Related to/)).toBeNull();
  view.rerender(draw(true));
  expect(screen.getByText('Related to b')).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Outline' })).toBe(outline);
  view.rerender(draw(false));
  act(() => useUIStore.setState({ currentSubjectId: 'two', currentSubjectSlug: 'books' }));
  expect(outline.isConnected).toBe(false);
  view.rerender(draw(true));
  expect(screen.queryByRole('tab', { name: 'Outline' })).toBeNull();
});

it('即使主题 slug 相同也不能将旧阅读器的身份用于新 ID', () => {
  pathname.mockReturnValue('/wiki/a');
  function Article() {
    const report = useContext(ReaderLayoutContext);
    useLayoutEffect(() => {
      report({ slug: 'a', subjectSlug: 'general', subjectId: 'one', comparing: false });
      return () => report(null);
    }, [report]);
    return null;
  }
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  render(<QueryClientProvider client={client}><Shell><Article /></Shell></QueryClientProvider>);
  expect(screen.getByRole('tab', { name: 'Outline' })).toBeTruthy();
  act(() => useUIStore.setState({ currentSubjectId: 'two' }));
  expect(screen.queryByRole('tab', { name: 'Outline' })).toBeNull();
});
