// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { useContext, useLayoutEffect } from 'react';
import { useUIStore } from '@/stores/ui-store';
import { ReaderLayoutContext } from '../workspace-layout';
import { Shell } from '../shell';

const pathname = vi.hoisted(() => vi.fn(() => '/wiki/one'));
vi.mock('next/navigation', () => ({ usePathname: pathname, useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../sidebar', () => ({
  Sidebar: () => null,
  MobileSidebar: () => null,
  useSidebarSections: () => null,
}));
vi.mock('../subject-switcher', () => ({ SubjectSwitcher: () => null }));
vi.mock('../context-panel-context-tab', () => ({ ContextPanelContextTab: () => null }));

function Article({ comparing = false }: { comparing?: boolean }) {
  const report = useContext(ReaderLayoutContext);
  useLayoutEffect(() => {
    report({ slug: 'one', subjectSlug: 'general', comparing });
    return () => report(null);
  }, [comparing, report]);
  return <p>Article</p>;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  useUIStore.setState(useUIStore.getInitialState());
});
const ui = () => useUIStore.getState();
function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(['subjects'], [{ name: 'Mathematics', id: 'study', slug: 'general' }]);
  client.setQueryData(['pages', 'study'], [{ slug: 'one', title: 'Calculus', tags: [] }]);
  client.setQueryData(['page-detail', 'study', 'one'], { title: 'Calculus', content: 'Read this chapter.' });
  client.setQueryData(['conversations', 'study'], []);
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  vi.stubGlobal('innerWidth', 1440);
  useUIStore.setState({
    ...useUIStore.getInitialState(),
    currentSubjectId: 'study',
    currentSubjectSlug: 'general',
  });
  const tree = (comparing = false) => (
    <QueryClientProvider client={client}>
      <Shell>
        <Article comparing={comparing} />
      </Shell>
    </QueryClientProvider>
  );
  const view = render(tree());
  act(() => ui().openAskAi());
  return { compare: (value: boolean) => view.rerender(tree(value)), ...view };
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
it('重复唤起和划词不替换输入框，停靠与最小化后恢复原助手分页、原草稿和引用', async () => {
  const request = vi.fn<(url: string) => Promise<Response>>(async () => Response.json([]));
  vi.stubGlobal('fetch', request);
  const { container } = mount();
  const field = screen.getByRole('textbox') as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: 'My draft' } });
  act(() => ui().openAskAi({ x: 100, y: 250 }));
  expect(screen.getByRole('textbox')).toBe(field);
  act(() => ui().askAboutSelection({ section: null, text: 'Integral' }));
  expect(screen.getByRole('textbox')).toBe(field);
  expect(field.value).toBe('My draft');
  fireEvent.click(screen.getByRole('tab', { name: 'Related' }));
  click('Dock on right');
  expect(screen.queryByRole('tab', { name: 'Related' })).toBeNull();
  expect(container.querySelector('[data-ai-docked]')).toBeTruthy();
  expect(screen.getByRole('textbox')).toBe(field);
  click('Minimize Ask AI');
  expect(screen.getByRole('tab', { name: 'Related' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.queryByRole('textbox')).toBeNull();
  click('Restore conversation');
  expect(screen.getByRole('textbox')).toBe(field);
  expect(screen.getByText(/Integral/)).toBeTruthy();
  click('Close Ask AI');
  act(() => ui().openAskAi());
  expect(screen.getByRole('textbox')).toBe(field);
  expect(field.value).toBe('My draft');
  expect(request.mock.calls.some((args) => String(args[0]) === '/api/query')).toBe(false);
});
it('生成期间停靠、收起、恢复和进入对照只保留同一条流，显式停止才取消', async () => {
  const cancel = vi.fn();
  const fetch = vi.fn(async (url: string) =>
    url === '/api/query'
      ? new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode('event: answer-delta\ndata: {"delta":"Streaming here"}\n\n'),
              );
            },
            cancel,
          }),
        )
      : Response.json([]),
  );
  vi.stubGlobal('fetch', fetch);
  const { compare, container } = mount();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'First question' } });
  click('Send');
  await screen.findByText('Streaming here');
  click('Dock on right');
  click('Minimize Ask AI');
  click('Answering…');
  compare(true);
  expect(container.querySelector('[data-ai-docked]')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Dock on right' })).toBeNull();
  expect(screen.getByText('Streaming here')).toBeTruthy();
  expect(cancel).not.toHaveBeenCalled();
  click('Stop generating');
  await waitFor(() => expect(cancel).toHaveBeenCalledOnce());
  expect(fetch.mock.calls.filter(([url]) => url === '/api/query')).toHaveLength(1);
  expect(ui().askAiBusy).toBe(false);
});
it('窄桌面不提供停靠，切换主题清除旧面板与选区，不向新主题请求旧页面', async () => {
  const request = vi.fn(async (url: string) => Response.json(url.startsWith('/api/pages/') ? {} : []));
  vi.stubGlobal('fetch', request);
  mount();
  act(() => {
    vi.stubGlobal('innerWidth', 1180);
    window.dispatchEvent(new Event('resize'));
  });
  expect(screen.queryByRole('button', { name: 'Dock on right' })).toBeNull();
  act(() => ui().askAboutSelection({ section: null, text: 'Old quotation' }));
  act(() => ui().setCurrentSubject({ id: 'new', slug: 'new' }));
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(request.mock.calls.map(([url]) => url)).not.toContain('/api/pages/one?subjectId=new');
});

it.each(['focus', 'edit'])('停靠中的生成切到 %s 后可主动恢复为悬浮，并停止同一条回答', async (mode) => {
  pathname.mockReturnValue('/wiki/one');
  const cancel = vi.fn();
  const request = vi.fn(async (url: string) => url === '/api/query'
    ? new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('event: answer-delta\ndata: {"delta":"In progress"}\n\n'));
      }, cancel,
    })) : Response.json([]));
  vi.stubGlobal('fetch', request);
  const { compare, container } = mount();
  const editor = screen.getByRole('textbox');
  fireEvent.change(editor, { target: { value: 'What is this?' } });
  click('Send');
  await screen.findByText('In progress');
  click('Dock on right');
  if (mode === 'focus') click('Focus mode');
  else {
    pathname.mockReturnValue('/wiki/edit/one');
    compare(false);
  }
  expect(ui().askAiMinimized).toBe(true);
  click('Answering…');
  expect(ui().askAiOpen).toBe(true);
  expect(screen.getByRole('textbox')).toBe(editor);
  expect(container.querySelector('[data-ai-docked]')).toBeNull();
  click('Minimize Ask AI');
  act(() => ui().askAboutSelection({ section: null, text: 'New excerpt' }));
  expect(screen.getByRole('textbox')).toBe(editor);
  expect(cancel).not.toHaveBeenCalled();
  click('Stop generating');
  await waitFor(() => expect(cancel).toHaveBeenCalledOnce());
  expect(request.mock.calls.filter(([url]) => url === '/api/query')).toHaveLength(1);
  pathname.mockReturnValue('/wiki/one');
});

it('窄桌面阅读助手独占交互，Esc 先关助手再恢复原问答和草稿', () => {
  pathname.mockReturnValue('/wiki/one');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json([])));
  mount();
  const field = screen.getByRole<HTMLTextAreaElement>('textbox');
  fireEvent.change(field, { target: { value: 'Keep me' } });
  vi.stubGlobal('innerWidth', 1150);
  fireEvent.resize(window);
  click('Open context panel');
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(screen.getByRole('textbox')).toBe(field);
  expect(field.value).toBe('Keep me');
  expect(ui().askAiOpen).toBe(true);
});
