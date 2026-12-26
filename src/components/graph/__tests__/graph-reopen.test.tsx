// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ElementDefinition } from 'cytoscape';
import { useUIStore } from '@/stores/ui-store';
import { Explorer } from '@/components/dashboard/explorer';
import { useWikiGraph } from '../use-wiki-graph';
import { applyHighlight } from '../graph-stylesheet';

const { request, runs, makeGraph } = vi.hoisted(() => {
  const runs = vi.fn();
  const makeGraph = vi.fn(({ elements, container }: {
    elements: ElementDefinition[]; style: unknown; container: HTMLElement;
  }) => {
    const nodes = elements.filter(e => e.data.id).map((e, i) => {
      const point = e.position ?? { x: i + 0.25, y: -i };
      return {
        id: () => e.data.id, data: (key: string) => e.data[key],
        position: () => point, nonempty: () => true, outerWidth: () => 15.5,
      };
    });
    return {
      layout: () => {
        let finish: () => void;
        return {
          one: (_: string, callback: () => void) => { finish = callback; },
          run() { runs(); finish(); },
        };
      },
      nodes: () => Object.assign(nodes, {
        positions: (place: (node: unknown, index: number) => { x: number; y: number }) =>
          nodes.forEach((node, i) => Object.assign(node.position(), place(node, i))),
      }),
      container: () => container,
      width: () => container.clientWidth || 1000, height: () => container.clientHeight || 700,
      edges: () => [], fit: vi.fn(),
      autolock: vi.fn(), panningEnabled: vi.fn(), zoomingEnabled: vi.fn(),
      getElementById: (id: string) => nodes.find(node => node.id() === id),
      batch: vi.fn(), center: vi.fn(), on: vi.fn(), style: vi.fn(), destroy: vi.fn(), resize: vi.fn(),
    };
  });
  return { request: vi.fn(), runs, makeGraph };
});
vi.mock('cytoscape', () => ({ default: makeGraph }));
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('next/dynamic', async () => {
  const { FullMap } = await import('@/components/dashboard/full-map');
  return { default: () => FullMap };
});
vi.mock('../graph-labels', () => ({ GraphLabels: () => null }));
vi.mock('../graph-navigator', () => ({ GraphNavigator: () => null }));
vi.mock('@/lib/api-fetch', () => ({ useApiFetch: () => request }));
vi.mock('@/lib/theme/read-theme-vars', () => ({
  readGraphTheme: () => ({ node: useUIStore.getState().darkMode ? '#1e1f20' : '#e0ddda' }),
}));
const stopSimulation = vi.hoisted(() => vi.fn());
vi.mock('../force-simulation', () => ({ startForceSimulation: () => ({ stop: stopSimulation }) }));
vi.mock('../graph-stylesheet', async (original) => ({
  ...await original<typeof import('../graph-stylesheet')>(), applyHighlight: vi.fn(),
}));

afterEach(() => {
  cleanup();
  request.mockReset();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  useUIStore.setState(useUIStore.getInitialState());
});

class LayoutWorker {
  terminate = vi.fn();
  postMessage = vi.fn();
  onmessage?: (event: { data: unknown }) => void;
  onerror?: () => void;
}

function openExplorer() {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('TransitionEvent', Event);
  const page = { slug: 'a', title: 'A', summary: '', updatedAt: '2026-01-01', tags: [] };
  render(<Explorer subjectSlug="test" data={{ pages: [page], initial: 'a', edges: [] }} />);
  const trigger = screen.getByRole('button', { name: 'Full map' });
  trigger.focus();
  fireEvent.click(trigger);
  return { trigger, dialog: screen.getByRole('dialog') };
}

it('首页全图退场即取消取数，晚到响应不能建图，动画内重开单独取数', async () => {
  let resolve!: (response: Response) => void;
  request.mockReturnValueOnce(new Promise<Response>(done => { resolve = done; }));
  const { trigger, dialog } = openExplorer();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(dialog.isConnected).toBe(true);
  expect(dialog.hasAttribute('inert')).toBe(true);
  expect(document.activeElement).toBe(trigger);
  expect(request.mock.calls[0][1].signal.aborted).toBe(true);
  const response = Response.json({ nodes: [{ id: 'a', label: 'A', linkCount: 0 }], edges: [] });
  const json = vi.spyOn(response, 'json');
  await act(async () => resolve(response));
  expect(json).not.toHaveBeenCalled();
  expect(makeGraph).not.toHaveBeenCalled();
  request.mockReturnValueOnce(new Promise(() => {}));
  fireEvent.click(trigger);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][1].signal.aborted).toBe(false);
  expect(dialog.isConnected).toBe(false);
  expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
});

it('首页全图退场时终止在途布局，旧线程不能在新画布上应用结果', async () => {
  const worker = new LayoutWorker();
  vi.stubGlobal('Worker', vi.fn(() => worker));
  const nodes = Array.from({ length: 220 }, (_, i) => ({ id: String(i), label: 'Page ' + i, linkCount: 0 }));
  request.mockResolvedValueOnce(Response.json({ nodes, edges: [] }));
  const { trigger, dialog } = openExplorer();
  await waitFor(() => expect(worker.postMessage).toHaveBeenCalledOnce());
  const late = worker.onmessage!;
  const cy = makeGraph.mock.results[0].value;
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(dialog.isConnected).toBe(true);
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(cy.destroy).toHaveBeenCalledOnce();
  request.mockResolvedValueOnce(Response.json({ nodes: nodes.slice(0, 1), edges: [] }));
  fireEvent.click(trigger);
  await act(async () => late({ data: new Float64Array(440) }));
  expect(makeGraph).toHaveBeenCalledTimes(2);
  expect(cy.fit).not.toHaveBeenCalled();
  expect(cy.destroy).toHaveBeenCalledOnce();
  expect(runs).toHaveBeenCalledOnce();
});

it('已显示的全图退场暂停模拟和证据请求，保留末帧至重开，新会话重置图层和选点', async () => {
  const nodes = [{ id: 'a', label: 'A', linkCount: 0 }];
  request.mockResolvedValueOnce(Response.json({ nodes, edges: [] }));
  const { trigger, dialog } = openExplorer();
  await waitFor(() => expect(runs).toHaveBeenCalledOnce());
  const cy = makeGraph.mock.results[0].value;
  request.mockResolvedValueOnce(Response.json({ masteryBySlug: {} }));
  await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'Mastery' })); });
  request.mockReturnValueOnce(new Promise(() => {}));
  const tap = cy.on.mock.calls.find(([name]: string[]) => name === 'tap')[2];
  act(() => tap({ target: cy.getElementById('a') }));
  expect(request.mock.calls[2][0]).toBe('/api/mastery?slug=a');
  fireEvent.click(screen.getByRole('button', { name: 'Close fullscreen (Esc)' }));
  expect(stopSimulation).toHaveBeenCalledOnce();
  expect(request.mock.calls[2][1].signal.aborted).toBe(true);
  expect(dialog.isConnected).toBe(true);
  expect(cy.destroy).not.toHaveBeenCalled();
  fireEvent(window, new Event('resize'));
  expect(cy.resize).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(Response.json({ nodes, edges: [] }));
  fireEvent.click(trigger);
  await waitFor(() => expect(runs).toHaveBeenCalledTimes(2));
  expect(cy.destroy).toHaveBeenCalledOnce();
  expect(stopSimulation).toHaveBeenCalledOnce();
  expect(screen.getByRole('radio', { name: 'Structure' }).getAttribute('aria-checked')).toBe('true');
  expect(screen.queryByLabelText('Mastery evidence')).toBeNull();
});

it('按住节点退出全图时立即锁住节点与视口，重开的画布仍能交互', async () => {
  const data = { nodes: [{ id: 'a', label: 'A', linkCount: 0 }], edges: [] };
  request.mockResolvedValueOnce(Response.json(data));
  const { trigger, dialog } = openExplorer();
  await waitFor(() => expect(runs).toHaveBeenCalledOnce());
  const cy = makeGraph.mock.results[0].value;
  expect(cy.autolock).not.toHaveBeenCalled();
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(dialog.isConnected).toBe(true);
  expect(cy.destroy).not.toHaveBeenCalled();
  expect(cy.autolock).toHaveBeenCalledWith(true);
  expect(cy.panningEnabled).toHaveBeenCalledWith(false);
  expect(cy.zoomingEnabled).toHaveBeenCalledWith(false);
  const target = { addClass: vi.fn(), removeClass: vi.fn() };
  for (const [name, , callback] of cy.on.mock.calls) {
    if (name === 'mouseover' || name === 'mouseout') callback({ target, cy });
  }
  expect(target.addClass).not.toHaveBeenCalled();
  expect(target.removeClass).not.toHaveBeenCalled();

  request.mockResolvedValueOnce(Response.json(data));
  fireEvent.click(trigger);
  await waitFor(() => expect(runs).toHaveBeenCalledTimes(2));
  expect(cy.destroy).toHaveBeenCalledOnce();
  const next = makeGraph.mock.results[1].value;
  expect(next.autolock).not.toHaveBeenCalled();
  expect(next.panningEnabled).not.toHaveBeenCalled();
  expect(next.zoomingEnabled).not.toHaveBeenCalled();
});

it('切换到掌握度期间退出立即停止请求，退场结束时只销毁一次画布', async () => {
  const nodes = [{ id: 'a', label: 'A', linkCount: 0 }];
  request.mockResolvedValueOnce(Response.json({ nodes, edges: [] }));
  const { dialog } = openExplorer();
  await waitFor(() => expect(runs).toHaveBeenCalledOnce());
  const cy = makeGraph.mock.results[0].value;
  let resolve!: (response: Response) => void;
  request.mockReturnValueOnce(new Promise<Response>(done => { resolve = done; }));
  fireEvent.click(screen.getByRole('radio', { name: 'Mastery' }));
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(request.mock.calls[1][1].signal.aborted).toBe(true);
  await act(async () => resolve(Response.json({ masteryBySlug: {} })));
  expect(cy.style).not.toHaveBeenCalled();
  expect(cy.destroy).not.toHaveBeenCalled();
  fireEvent(dialog, Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: 'opacity' }));
  expect(dialog.isConnected).toBe(false);
  expect(stopSimulation).toHaveBeenCalledOnce();
  expect(cy.destroy).toHaveBeenCalledOnce();
});

async function pendingGraph() {
  const worker = new LayoutWorker();
  vi.stubGlobal('Worker', vi.fn(() => worker));
  const nodes = Array.from({ length: 220 }, (_, i) => ({ id: 'page-' + i, label: 'private title', linkCount: 0 }));
  request.mockResolvedValueOnce(Response.json({ nodes, edges: [] }));
  const host = { current: document.createElement('div') };
  const hook = renderHook(() => useWikiGraph(host));
  await waitFor(() => expect(makeGraph).toHaveBeenCalledOnce());
  expect(worker.postMessage).toHaveBeenCalledOnce();
  expect(JSON.stringify(worker.postMessage.mock.calls)).not.toMatch(/private title|page-/);
  expect(runs).not.toHaveBeenCalled();
  expect(hook.result.current.readyGraph).toBeNull();
  return { ...hook, worker, cy: makeGraph.mock.results[0].value };
}

it('大图只传几何信息，完成后释放线程并一次性应用坐标', async () => {
  const { worker, cy, result, unmount } = await pendingGraph();
  const xy = Float64Array.from({ length: 440 }, (_, i) => i / 2);
  await act(async () => worker.onmessage?.({ data: xy }));
  expect(result.current.readyGraph).toBe(cy);
  expect(cy.getElementById('page-219').position()).toEqual({ x: 219, y: 219.5 });
  expect(cy.fit).toHaveBeenCalledOnce();
  expect(runs).not.toHaveBeenCalled();
  unmount();
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(worker.onmessage).toBeNull();
  expect(worker.onerror).toBeNull();
});

it('关闭时立即停止后台布局，晚到的结果不会重启绘图或分帧回退', async () => {
  const { worker, cy, unmount } = await pendingGraph();
  const late = worker.onmessage!;
  unmount();
  expect(worker.terminate).toHaveBeenCalledOnce();
  await act(async () => late({ data: new Float64Array(440) }));
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(cy.fit).not.toHaveBeenCalled();
  expect(cy.destroy).toHaveBeenCalledOnce();
  expect(runs).not.toHaveBeenCalled();
});

it.each(['error', 'length', 'NaN'])('后台布局 %s 时释放线程并回退到分帧 COSE', async kind => {
  const { worker, result, cy } = await pendingGraph();
  await act(async () => {
    if (kind === 'error') worker.onerror?.();
    else worker.onmessage?.({ data: kind === 'length' ? new Float64Array(2) : new Float64Array(440).fill(NaN) });
  });
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(result.current.readyGraph).toBe(cy);
  expect(runs).toHaveBeenCalledOnce();
});

it('阅读小图加载期间切页使用最新文章居中，完成后不再覆盖手动视口', async () => {
  const el = document.createElement('div');
  const nodes = ['a', 'b'].map(id => ({ id, label: id, linkCount: 0 }));
  request.mockResolvedValueOnce(Response.json({ nodes, edges: [] }));
  const { result, rerender } = renderHook((slug) => useWikiGraph({ current: el }, slug), { initialProps: 'a' });
  rerender('b');
  await waitFor(() => expect(result.current.readyGraph).not.toBeNull());
  const cy = makeGraph.mock.results[0].value;
  expect(cy.center).toHaveBeenCalledWith(cy.getElementById('b'));
  expect(applyHighlight).toHaveBeenLastCalledWith(cy, 'b', 'page');
  rerender('a');
  expect(cy.center).toHaveBeenCalledOnce();
  expect(applyHighlight).toHaveBeenLastCalledWith(cy, 'a', 'page');
});

it('结构图选择只更新高亮，加载期间换页取最新焦点，明暗和掌握度变化时才替换样式', async () => {
  const el = document.createElement('div');
  const nodes = ['a', 'b', 'c'].map(id => ({ id, label: id, linkCount: 0 }));
  let resolve!: (r: Response) => void;
  request.mockReturnValueOnce(new Promise<Response>(done => { resolve = done; }));
  const { result, rerender } = renderHook((slug) => useWikiGraph({ current: el }, slug, 'overview'), {
    initialProps: 'a',
  });
  rerender('b');
  resolve(Response.json({ nodes, edges: [] }));
  await waitFor(() => expect(result.current.readyGraph).not.toBeNull());
  const cy = makeGraph.mock.results[0].value;
  expect(applyHighlight).toHaveBeenLastCalledWith(cy, 'b', 'overview');
  expect(applyHighlight).toHaveBeenCalledOnce();
  expect(cy.style).not.toHaveBeenCalled();
  act(() => result.current.setSelectedSlug('c'));
  expect(applyHighlight).toHaveBeenLastCalledWith(cy, 'c', 'overview');
  rerender('c');
  expect(applyHighlight).toHaveBeenCalledTimes(2);
  expect(cy.style).not.toHaveBeenCalled();
  act(() => useUIStore.setState(s => ({ darkMode: !s.darkMode })));
  expect(cy.style).toHaveBeenCalledOnce();
  request.mockResolvedValueOnce(Response.json({ masteryBySlug: {} }));
  await act(() => result.current.setMode('mastery'));
  expect(cy.style).toHaveBeenCalledTimes(2);
  act(() => result.current.resetMode());
  expect(cy.style).toHaveBeenCalledTimes(3);
  expect(runs).toHaveBeenCalledOnce();
});

it('阅读图迁移画布时恢复当前配色与图层，之后切页只改变高亮', async () => {
  useUIStore.setState({ darkMode: false });
  const nodes = ['a', 'b'].map(id => ({ id, label: id, linkCount: 0 }));
  request.mockResolvedValueOnce(Response.json({ nodes, edges: [] }));
  const host = { current: document.createElement('div') };
  const { result, rerender } = renderHook(slug => useWikiGraph(host, slug), { initialProps: 'a' });
  await waitFor(() => expect(result.current.readyGraph).not.toBeNull());
  const cy = makeGraph.mock.results[0].value;
  const options = makeGraph.mock.calls[0][0];
  const mount = () => {
    // Cytoscape 3.33.1 的 mount 先装回构造时的样式，再同步通知 mount 监听。
    cy.style(options.style);
    for (const [name, callback] of cy.on.mock.calls) if (name === 'mount') callback();
    return cy.style.mock.calls.at(-1)[0];
  };
  expect(mount()).toBe(options.style);
  expect(cy.style).toHaveBeenCalledOnce();
  act(() => useUIStore.setState({ darkMode: true }));
  const dark = cy.style.mock.calls.at(-1)[0];
  expect(dark).not.toEqual(options.style);
  expect(mount()).toEqual(dark);
  const installed = cy.style.mock.calls.length;
  rerender('b');
  expect(cy.style).toHaveBeenCalledTimes(installed);
  request.mockResolvedValueOnce(Response.json({ masteryBySlug: {} }));
  await act(() => result.current.setMode('mastery'));
  const mastery = cy.style.mock.calls.at(-1)[0];
  expect(mastery).not.toEqual(dark);
  expect(mount()).toEqual(mastery);
  act(() => result.current.resetMode());
  expect(mount()).toEqual(dark);
  expect(runs).toHaveBeenCalledOnce();
});

it.each(['width', 'height', '节点外径'] as const)('线程等待期间改变 %s 后回退，混合尺寸的布局不写缓存', async axis => {
  useUIStore.setState({ currentSubjectId: 'alpha' });
  const snapshot = { current: null };
  const size = { width: 1000, height: 700 };
  const host = { current: document.createElement('div') };
  Object.defineProperties(host.current, {
    clientWidth: { get: () => size.width }, clientHeight: { get: () => size.height },
  });
  const nodes = Array.from({ length: 220 }, (_, i) => ({ id: String(i), label: String(i), linkCount: 0 }));
  const edges: { source: string; target: string }[] = [];
  const workers: LayoutWorker[] = [];
  vi.stubGlobal('Worker', vi.fn(() => {
    const worker = new LayoutWorker();
    workers.push(worker);
    return worker;
  }));
  const open = () => {
    request.mockResolvedValueOnce(Response.json({ nodes, edges }));
    return renderHook(() => useWikiGraph(host, undefined, 'overview', { initialLayout: snapshot }));
  };
  const first = open();
  await waitFor(() => expect(workers).toHaveLength(1));
  if (axis === '节点外径') {
    request.mockResolvedValueOnce(Response.json({ masteryBySlug: { '6': { state: 'struggling' } } }));
    await act(() => first.result.current.setMode('mastery'));
    // 模拟掌握度样式将该节点描边从 1.5 加粗至 3，画布宽高不变。
    const node = makeGraph.mock.results[0].value.getElementById('6');
    node.outerWidth = () => 17;
    expect(workers[0].postMessage.mock.calls[0][0].sizes[6]).toBe(15.5);
  } else size[axis] -= 100;
  await act(async () => workers[0].onerror!());
  expect(first.result.current.readyGraph).not.toBeNull();
  expect(runs).toHaveBeenCalledOnce();
  expect(snapshot.current).toBeNull();
  first.unmount();

  if (axis !== '节点外径') size[axis] += 100;
  const second = open();
  await waitFor(() => expect(workers).toHaveLength(2));
  await act(async () => workers[1].onerror!());
  expect(runs).toHaveBeenCalledTimes(2);
  expect(snapshot.current).not.toBeNull();
  second.unmount();
  const third = open();
  await waitFor(() => expect(third.result.current.readyGraph).not.toBeNull());
  expect(makeGraph.mock.calls[2][0]).toMatchObject({ layout: { name: 'preset' } });
  expect(workers).toHaveLength(2);
  third.unmount();

  if (axis === '节点外径') edges.push({ source: '0', target: '6' });
  else size[axis] -= 100;
  const changed = open();
  await waitFor(() => expect(workers).toHaveLength(3));
  changed.unmount();
});

it('重开大图复用初始位置，仍拉取最新标注，拓扑、视口和主题变化后重新布局', async () => {
  useUIStore.setState({ currentSubjectId: 'alpha', currentSubjectSlug: 'a' });
  const snapshot = { current: null };
  const el = document.createElement('div');
  let width = 1000;
  Object.defineProperties(el, { clientWidth: { get: () => width }, clientHeight: { value: 700 } });
  const nodes = Array.from({ length: 60 }, (_, i) => ({ id: String(i), label: String(i), linkCount: 0 }));
  const open = async (target = '2') => {
    request.mockResolvedValueOnce(Response.json({ nodes, edges: [{ source: '0', target }] }));
    const { result, unmount } = renderHook(() => useWikiGraph({ current: el }, '0', 'overview', { initialLayout: snapshot }));
    await waitFor(() => expect(result.current.readyGraph).not.toBeNull());
    const instance = makeGraph.mock.results.at(-1)!.value;
    expect(instance.getElementById('1').position().x).toBe(1.25);
    instance.getElementById('1').position().x = 555;
    unmount();
    expect(instance.destroy).toHaveBeenCalledOnce();
  };
  await open();
  nodes[1].label = 'updated title';
  await open();
  await open();
  expect(request).toHaveBeenCalledTimes(3);
  expect(runs).toHaveBeenCalledOnce();
  expect(makeGraph.mock.calls[0][0]).toMatchObject({ layout: { name: 'grid' } });
  expect(makeGraph.mock.calls[1][0]).toMatchObject({ layout: { name: 'preset' } });
  expect(makeGraph.mock.calls[2][0].elements[1].data.label).toBe('updated title');
  expect(makeGraph.mock.calls[2][0].elements[3].position).toEqual({ x: 3.25, y: -3 });
  await open('3');
  expect(runs).toHaveBeenCalledTimes(2);
  width = 900;
  await open('3');
  expect(runs).toHaveBeenCalledTimes(3);
  useUIStore.setState({ currentSubjectId: 'beta', currentSubjectSlug: 'b' });
  await open('3');
  expect(runs).toHaveBeenCalledTimes(4);
});
