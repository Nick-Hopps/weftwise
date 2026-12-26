// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import { MiniGraphView } from '@/components/graph/mini-graph-view';
import { FullMap } from '../full-map';

const graph = vi.hoisted(() => ({
  getElementById: vi.fn(), center: vi.fn(), mount: vi.fn(), animate: vi.fn(), elements: vi.fn(), fit: vi.fn(), resize: vi.fn(), use: vi.fn(), zoom: vi.fn(),
  minZoom: () => 0.25, maxZoom: () => 4, width: () => 360, height: () => 640,
  selected: null as string | null, select: vi.fn(),
}));
vi.mock('@/components/graph/use-wiki-graph', () => ({
  useWikiGraph: (...args: unknown[]) => {
    graph.use(...args);
    return {
      stats: { nodes: 3, edges: 2, orphans: 0 },
      cyRef: { current: graph }, simRef: { current: null }, resetMode: vi.fn(), mode: graph.selected ? 'mastery' : 'structure',
      selectedSlug: graph.selected, setSelectedSlug: graph.select,
    };
  },
}));
afterEach(() => {
  cleanup();
  graph.selected = null;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  useUIStore.setState(useUIStore.getInitialState());
});

it('全图可以按按钮围绕当前视口中心缩放，不越过比例边界', () => {
  render(<FullMap currentSlug="neural" onClose={vi.fn()} />);
  graph.zoom.mockReturnValue(3.9);
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  expect(graph.zoom).toHaveBeenLastCalledWith({ level: 4, renderedPosition: { x: 180, y: 320 } });
  graph.zoom.mockReturnValue(0.26);
  fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
  expect(graph.zoom).toHaveBeenLastCalledWith({ level: 0.25, renderedPosition: { x: 180, y: 320 } });
});

it('证据链接定位到当前主题，Esc 优先关闭证据再退出全图', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ mastery: null })));
  graph.selected = 'neural';
  useUIStore.setState({ currentSubjectId: 'two', currentSubjectSlug: 'cognition' });
  const onClose = vi.fn();
  render(<FullMap currentSlug="neural" onClose={onClose} />);
  const link = screen.getByRole('link', { name: 'Open page' });
  fireEvent.keyDown(link, { key: 'Escape' });
  expect(graph.select).toHaveBeenCalledWith(null);
  expect(onClose).not.toHaveBeenCalled();
  expect(link.getAttribute('href')).toBe('/wiki/neural?s=cognition');
  link.addEventListener('click', (event) => event.preventDefault());
  fireEvent.click(link, { ctrlKey: true });
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(link);
  expect(onClose).toHaveBeenCalledOnce();
});

it('从局部图展开时保留当前页，改变窗口尺寸后重新适配，关闭则停止适配', () => {
  const onClose = vi.fn();
  const initialLayout = { current: null };
  const { unmount } = render(<FullMap currentSlug="neural" onClose={onClose} initialLayout={initialLayout} />);
  expect(graph.use).toHaveBeenCalledWith(expect.anything(), 'neural', 'overview', { initialLayout, closing: false });
  expect(graph.fit).not.toHaveBeenCalled();
  fireEvent(window, new Event('resize'));
  expect(graph.resize).toHaveBeenCalledOnce();
  expect(graph.fit).toHaveBeenCalledOnce();
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(onClose).toHaveBeenCalledOnce();
  unmount();
  fireEvent(window, new Event('resize'));
  expect(graph.fit).toHaveBeenCalledOnce();
});

it('从阅读侧栏展开再退出时焦点回到展开按钮', () => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
  graph.zoom.mockReturnValue(1);
  render(<MiniGraphView currentSlug="a" />);
  const expand = () => screen.getByRole('button', { name: 'Expand graph to fullscreen' });
  expand().focus();
  fireEvent.click(expand());
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close fullscreen (Esc)' }));
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(expand());
});

it('退出时画布随外层收回，结束前只还焦点，不提前搬动画布或响应重复 Esc', () => {
  vi.stubGlobal('TransitionEvent', Event);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  graph.zoom.mockReturnValue(1);
  render(<MiniGraphView currentSlug="a" />);
  const expand = screen.getByRole('button', { name: 'Expand graph to fullscreen' });
  expand.focus();
  fireEvent.click(expand);
  const dialog = screen.getByRole('dialog');
  const mounts = graph.mount.mock.calls.length;
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(document.activeElement).toBe(expand);
  expect(dialog.isConnected).toBe(true);
  expect(dialog.hasAttribute('inert')).toBe(true);
  expect(graph.mount.mock.calls).toHaveLength(mounts);
  fireEvent(dialog, Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: 'opacity' }));
  expect(dialog.isConnected).toBe(false);
  expect(graph.mount.mock.calls).toHaveLength(mounts + 1);
});

it('减少动态效果时图谱定位不再播放镜头移动', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  graph.getElementById.mockReturnValue({ nonempty: () => true });
  render(<MiniGraphView currentSlug="a" />);
  const button = screen.getAllByRole('button')[0];
  fireEvent.click(button);
  expect(graph.animate).not.toHaveBeenCalled();
  expect(graph.center).toHaveBeenCalled();
});

it('阅读抽屉中从全图打开页面通知父层，新标签页不收起原窗口', () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ mastery: null })));
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  graph.selected = 'neural';
  const leave = vi.fn();
  render(<MiniGraphView currentSlug="a" onNavigate={leave} />);
  fireEvent.click(screen.getByRole('button', { name: 'Expand graph to fullscreen' }));
  const link = screen.getByRole('link', { name: 'Open page' });
  link.addEventListener('click', e => e.preventDefault());
  fireEvent.click(link, { metaKey: true });
  expect(leave).not.toHaveBeenCalled();
  fireEvent.click(link);
  expect(leave).toHaveBeenCalledOnce();
});

it('右下角操作提示也留出标签避让空间', () => {
  render(<FullMap currentSlug="a" onClose={vi.fn()} />);
  expect(screen.getByText('Esc').closest('[data-graph-control]')).not.toBeNull();
});

it('图例独立于可平移画布，不遮挡右上节点，节点检索收起前不退出全图', () => {
  render(<FullMap currentSlug="neural" onClose={vi.fn()} />);
  const legend = screen.getByText('Legend');
  expect(legend.closest('.graph-board')).toBeNull();
  expect(legend.closest('[data-graph-legend]')).toBeTruthy();
});

it('掌握度证据与检索共享侧栏，不能遮挡画布中的节点', () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ mastery: null })),
  );
  graph.selected = 'neural';
  render(<FullMap currentSlug="neural" onClose={vi.fn()} />);
  const inspector = screen.getByLabelText('Mastery evidence');
  expect(inspector.closest('.graph-board')).toBeNull();
  expect(inspector.closest('.graph-navigator')).toBeTruthy();
});
it('证据面板向读者显示真实标题，打开页面仍使用 slug，读取失败可原位重试', async () => {
  const { MasteryInspector } = await import('@/components/graph/mastery-inspector');
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ mastery: { state: 'unknown', confidence: 'none', recent: [] } }));
  vi.stubGlobal('fetch', request);
  render(<MasteryInspector slug="concept-3" title="Attention" subjectSlug="scope" onClose={vi.fn()} />);
  expect(screen.getByText('Attention')).toBeTruthy();
  expect(screen.getByRole('link').getAttribute('href')).toBe('/wiki/concept-3?s=scope');
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('No evidence recorded for this page yet.')).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);
});
