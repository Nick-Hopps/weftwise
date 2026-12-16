// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { createRef } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import WikiLink from '@/components/wiki/wiki-link';
import { ArticleToc } from '@/components/wiki/article-toc';
import { MermaidPreview } from '@/components/wiki/mermaid-preview';
import { SaveToWikiButton } from '@/components/chat/save-to-wiki-button';
import { SubjectSwitcher } from '../subject-switcher';

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('@/components/wiki/mermaid-svg', () => ({ MermaidSvg: () => <span>Diagram</span> }));

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('TransitionEvent', Event);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function checkClosing(el: HTMLElement) {
  expect(el.isConnected).toBe(true);
  const layer = el.closest('[inert]')!;
  expect(layer).toBeTruthy();
  fireEvent(layer, Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: 'opacity' }));
  expect(el.isConnected).toBe(false);
}

it('主题切换器在 Esc 后淡出，退出期间重新打开时清空筛选并聚焦', () => {
  const client = new QueryClient();
  client.setQueryData(['subjects'], [{ id: 'one', slug: 'one', name: 'One' }]);
  render(<QueryClientProvider client={client}><SubjectSwitcher /></QueryClientProvider>);
  const trigger = screen.getByRole('button');
  fireEvent.click(trigger);
  const field = screen.getByRole('combobox');
  fireEvent.change(field, { target: { value: 'One' } });
  fireEvent.keyDown(field, { key: 'Escape' });
  expect(field.closest('[inert]')).toBeTruthy();
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  const fresh = screen.getByRole('combobox') as HTMLInputElement;
  expect(fresh.value).toBe('');
  expect(document.activeElement).toBe(fresh);
  fireEvent.keyDown(fresh, { key: 'Escape' });
  checkClosing(fresh);
});

it('紧凑目录退场后焦点归还书签，目录链接不会重复接管按键', () => {
  const article = createRef<HTMLDivElement>();
  render(<div ref={article}><ArticleToc containerRef={article}
    headings={[{ id: 'a', text: 'Intro', depth: 2 }, { id: 'b', text: 'Details', depth: 2 }]} /></div>);
  const trigger = screen.getByRole('button');
  fireEvent.click(trigger);
  const menu = document.getElementById(trigger.getAttribute('aria-controls')!)!;
  fireEvent.keyDown(menu, { key: 'Escape' });
  expect(document.activeElement).toBe(trigger);
  checkClosing(menu);
});

it('保存回答菜单关闭后立即移除点击遮罩，保留退场菜单', () => {
  render(<SaveToWikiButton answer="Example" citations={[]} />);
  fireEvent.click(screen.getByRole('button'));
  const dialog = screen.getByRole('dialog');
  const shade = dialog.previousElementSibling!;
  fireEvent.click(shade);
  expect(shade.isConnected).toBe(false);
  checkClosing(dialog);
});

it('图表预览退场即释放滚动并停止处理 Escape', () => {
  const close = vi.fn();
  const tree = render(<MermaidPreview open code="graph TD; A-->B" onClose={close} />);
  const dialog = screen.getByRole('dialog');
  tree.rerender(<MermaidPreview open={false} code="graph TD; A-->B" onClose={close} />);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(close).not.toHaveBeenCalled();
  expect(document.body.style.overflow).not.toBe('hidden');
  checkClosing(dialog);
});

it('指针离开时取消迟到的链接预览，已显示的卡片保持原内容直到淡出', async () => {
  vi.useFakeTimers();
  let release!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { release = resolve; });
  vi.stubGlobal('fetch', vi.fn().mockReturnValueOnce(pending)
    .mockResolvedValueOnce(Response.json({ title: 'On time', summary: 'Ready' })));
  const view = (slug: string) => <WikiLink slug={slug} href={'/wiki/' + slug}>Reference</WikiLink>;
  const tree = render(view('late'));
  const hover = () => fireEvent.mouseEnter(screen.getByRole('link').parentElement!);
  const leave = () => fireEvent.mouseLeave(screen.getByRole('link').parentElement!);
  hover();
  await act(async () => { await vi.advanceTimersByTimeAsync(360); });
  leave();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(220);
    release(Response.json({ title: 'Late', summary: 'Stale' }));
  });
  expect(screen.queryByText('Late')).toBeNull();
  tree.rerender(view('next'));
  hover();
  await act(async () => { await vi.advanceTimersByTimeAsync(360); });
  const result = screen.getByText('On time');
  leave();
  await act(async () => { await vi.advanceTimersByTimeAsync(210); });
  checkClosing(result);
});

it('复用链接组件后，新页面预览失败不能露出旧标题', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ title: 'First only', summary: 'Old' }))
    .mockRejectedValueOnce(new Error('offline')));
  const view = (slug: string) => <WikiLink slug={slug} href={'/wiki/' + slug}>Target</WikiLink>;
  const tree = render(view('first-target'));
  const hover = () => fireEvent.mouseEnter(screen.getByRole('link').parentElement!);
  hover();
  await act(async () => { await vi.advanceTimersByTimeAsync(370); });
  expect(screen.getByText('First only')).toBeTruthy();
  tree.rerender(view('not-reachable'));
  hover();
  await act(async () => { await vi.advanceTimersByTimeAsync(370); });
  expect(screen.queryByText('First only')).toBeNull();
});

it('Mermaid 预览也可拖动查看大图，用键盘缩放和复位，退出后恢复焦点',()=>{
  const close=vi.fn();
  const start=document.createElement('button');
  document.body.appendChild(start);
  start.focus();
  try{
    const view=render(<MermaidPreview open code="graph TD; A-->B" onClose={close}/>);
    const dialog=screen.getByRole('dialog');
    const viewport=screen.getByText('Diagram').parentElement!.parentElement!;
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!,{key:'+'});
    expect(screen.getByText('125%')).toBeTruthy();
    fireEvent(viewport,new MouseEvent('pointerdown',{button:0,clientX:125,clientY:108,bubbles:true,cancelable:true}));
    fireEvent(window,new MouseEvent('pointermove',{clientX:72,clientY:57}));
    fireEvent.pointerUp(window);
    expect([viewport.scrollLeft,viewport.scrollTop]).toEqual([53,51]);
    fireEvent.keyDown(document.activeElement!,{key:'0'});
    expect([viewport.scrollLeft,viewport.scrollTop]).toEqual([0,0]);
    expect(screen.getByText('100%')).toBeTruthy();
    fireEvent.keyDown(window,{key:'Escape'});
    expect(close).toHaveBeenCalledOnce();
    view.unmount();
    expect(document.activeElement).toBe(start);
  } finally { start.remove(); }
});
