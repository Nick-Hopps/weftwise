// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import { useWikiGraph } from '../use-wiki-graph';

const { push, request, cy } = vi.hoisted(() => ({
  push: vi.fn(),
  request: vi.fn(),
  cy: {
    on: vi.fn(), destroy: vi.fn(), unmount: vi.fn(), batch: vi.fn(), style: vi.fn(), nodes: () => [],
    layout: vi.fn(() => ({ one: vi.fn(), run: vi.fn(), stop: vi.fn() })),
  },
}));
vi.mock('cytoscape', () => ({ default: () => cy }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/lib/api-fetch', () => ({ useApiFetch: () => request }));
vi.mock('@/lib/theme/read-theme-vars', () => ({ readGraphTheme: () => ({}) }));

beforeEach(() => {
  useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'ml' });
  request.mockResolvedValueOnce(Response.json({
    nodes: [{ id: 'a', label: 'A', linkCount: 0 }], edges: [],
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  request.mockReset();
  vi.clearAllMocks();
  useUIStore.setState(useUIStore.getInitialState());
});

async function setup() {
  const onNavigate = vi.fn();
  const host = { current: document.createElement('div') };
  const { result } = renderHook(() => useWikiGraph(host, 'a', 'page', { onNavigate }));
  await waitFor(() => expect(cy.on).toHaveBeenCalledWith('tap', 'node', expect.any(Function)));
  const tap = () => cy.on.mock.calls.find(([name]) => name === 'tap')![2]({ target: { id: () => 'a' } });
  return { result, tap, onNavigate };
}

it('点击结构节点使用当前主题地址并收起全图，证据模式只选中节点', async () => {
  const { result, tap, onNavigate } = await setup();
  request.mockResolvedValueOnce(Response.json({ masteryBySlug: {} }));
  await act(() => result.current.setMode('mastery'));
  act(tap);
  expect(result.current.selectedSlug).toBe('a');
  expect(push).not.toHaveBeenCalled();
  expect(onNavigate).not.toHaveBeenCalled();
  act(() => result.current.resetMode());
  act(tap);
  expect(onNavigate).toHaveBeenCalledOnce();
  expect(push).toHaveBeenCalledWith('/wiki/a?s=ml');
});

it('关闭全图后晚到的掌握度请求不会把阅读页锁在证据模式', async () => {
  const { result } = await setup();
  let resolve!: (response: Response) => void;
  request.mockReturnValueOnce(new Promise<Response>((done) => { resolve = done; }));
  const loading = result.current.setMode('mastery');
  act(() => result.current.resetMode());
  await act(async () => {
    resolve(Response.json({ masteryBySlug: {} }));
    await loading;
  });
  expect(result.current.mode).toBe('structure');
  expect(result.current.masteryDist).toBeNull();
});

it('全屏点结构节点先预览，不直接切走阅读页面', async () => {
  const { result, onNavigate } = await setup();
  act(() => cy.on.mock.calls.find(([name]) => name === 'tap')![2]({
    target: { id: () => 'a', hasClass: (name: string) => name === 'fullscreen-title' },
  }));
  expect(result.current.selectedSlug).toBe('a');
  expect(onNavigate).not.toHaveBeenCalled();
});

it('请求未完成时退出会取消下载，迟到的响应不再解析和建图', async () => {
  request.mockReset();
  let resolve!: (response: Response) => void;
  request.mockReturnValueOnce(new Promise<Response>(done => { resolve = done; }));
  const host = { current: document.createElement('div') };
  const { unmount } = renderHook(() => useWikiGraph(host));
  const signal = request.mock.calls[0][1]?.signal;
  unmount();
  const response = Response.json({ nodes: [], edges: [] });
  const parse = vi.spyOn(response, 'json');
  await act(async () => { resolve(response); });
  expect(signal?.aborted).toBe(true);
  expect(parse).not.toHaveBeenCalled();
  expect(cy.layout).not.toHaveBeenCalled();
});

it('大图分帧计算且只显示完成位置，退出时先停止布局再销毁画布', async () => {
  request.mockReset();
  const nodes = Array.from({ length: 220 }, (_, i) => ({ id: String(i), label: String(i), linkCount: 0 }));
  request.mockResolvedValueOnce(Response.json({ nodes, edges: [] }));
  const host = { current: document.createElement('div') };
  const { result, unmount } = renderHook(() => useWikiGraph(host));
  await waitFor(() => expect(cy.layout).toHaveBeenCalledOnce());
  expect(cy.layout).toHaveBeenCalledWith(expect.objectContaining({
    name: 'cose', animate: true, animationThreshold: Infinity, numIter: 800,
  }));
  expect(result.current.readyGraph).toBeNull();
  const layout = cy.layout.mock.results[0].value;
  // COSE.stop() 同步发出 layoutstop，不能在释放过程中重新启动模拟。
  layout.stop.mockImplementation(() => layout.one.mock.calls[0][1]());
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn));
  unmount();
  expect(layout.stop).toHaveBeenCalledOnce();
  // 仍有一帧 COSE 的位置提交需要渲染器。先卸载画布和事件，下一帧再释放实例。
  expect(cy.destroy).not.toHaveBeenCalled();
  expect(cy.unmount).toHaveBeenCalledOnce();
  expect(result.current.cyRef.current).toBeNull();
  frames.forEach(frame => frame(0));
  expect(cy.destroy).toHaveBeenCalledOnce();
  expect(layout.stop.mock.invocationCallOrder[0]).toBeLessThan(cy.destroy.mock.invocationCallOrder[0]);
  expect(cy.on).not.toHaveBeenCalledWith('grab', 'node', expect.any(Function));
});

it('布局启动失败立即释放画布，退出时不再销毁第二次', async () => {
  cy.layout.mockImplementationOnce(() => { throw new Error('layout failure'); });
  const host = { current: document.createElement('div') };
  const { result, unmount } = renderHook(() => useWikiGraph(host));
  await waitFor(() => expect(result.current.loadFailed).toBe(true));
  expect(cy.destroy).toHaveBeenCalledOnce();
  expect(result.current.cyRef.current).toBeNull();
  unmount();
  expect(cy.destroy).toHaveBeenCalledOnce();
});
