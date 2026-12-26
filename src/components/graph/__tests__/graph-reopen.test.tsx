// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ElementDefinition } from 'cytoscape';
import { useUIStore } from '@/stores/ui-store';
import { useWikiGraph } from '../use-wiki-graph';
import { applyHighlight } from '../graph-stylesheet';

const { request, runs, makeGraph } = vi.hoisted(() => {
  const runs = vi.fn();
  const makeGraph = vi.fn(({ elements }: { elements: ElementDefinition[] }) => {
    const nodes = elements.filter(e => e.data.id).map((e, i) => {
      const point = e.position ?? { x: i + 0.25, y: -i };
      return { id: () => e.data.id, position: () => point, nonempty: () => true };
    });
    return {
      layout: () => {
        let finish: () => void;
        return {
          one: (_: string, callback: () => void) => { finish = callback; },
          run() { runs(); finish(); },
        };
      },
      nodes: () => nodes,
      getElementById: (id: string) => nodes.find(node => node.id() === id),
      batch: vi.fn(), center: vi.fn(), on: vi.fn(), style: vi.fn(), destroy: vi.fn(),
    };
  });
  return { request: vi.fn(), runs, makeGraph };
});
vi.mock('cytoscape', () => ({ default: makeGraph }));
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('@/lib/api-fetch', () => ({ useApiFetch: () => request }));
vi.mock('@/lib/theme/read-theme-vars', () => ({ readGraphTheme: () => ({}) }));
vi.mock('../force-simulation', () => ({ startForceSimulation: () => ({ stop: vi.fn() }) }));
vi.mock('../graph-stylesheet', async (original) => ({
  ...await original<typeof import('../graph-stylesheet')>(), applyHighlight: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useUIStore.setState(useUIStore.getInitialState());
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
