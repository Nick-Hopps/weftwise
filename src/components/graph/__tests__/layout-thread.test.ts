import cytoscape from 'cytoscape';
import { afterEach, expect, it, vi } from 'vitest';
import { readGraphTheme } from '@/lib/theme/read-theme-vars';
import { buildGraphElements } from '../graph-data';
import { buildStylesheet } from '../graph-stylesheet';
import { computeLayoutPreset, coseOptions } from '../graph-layout';
import { layoutInput, layoutOffThread, sameLayoutDimensions, type LayoutInput } from '../layout-thread';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('用相同的随机序列计算不同尺寸、孤立和多连通分量的节点，后台坐标与原画布的 grid 加 COSE 一致', async () => {
  const nodes = Array.from({ length: 57 }, (_, i) => ({
    id: 'page-' + i, label: 'Title ' + i, linkCount: 0,
  }));
  const edges = nodes.slice(0, 50).flatMap(({ id: source }, i) => [
    { source, target: nodes[i % 2].id },
    { source, target: nodes[(i + 4) % 50].id },
  ]);
  const { elements, stats } = buildGraphElements({ nodes, edges });
  const scope = { postMessage: vi.fn(), onmessage: null as null | ((e: { data: LayoutInput }) => void) };
  vi.stubGlobal('self', scope);
  await import('../cose.worker');
  expect(scope.postMessage).toHaveBeenCalledWith('ready');
  let seed = 42;
  vi.spyOn(Math, 'random').mockImplementation(() => (seed = (1664525 * seed + 1013904223) >>> 0) / 2 ** 32);
  const cy = cytoscape({
    headless: true, styleEnabled: true, elements,
    style: buildStylesheet(readGraphTheme()), layout: { name: 'preset', fit: false },
  });
  try {
    cy.width = () => 1050;
    cy.height = () => 740;
    // 浏览器创建带容器的实例时默认执行 grid。无画布实例须在设置实际尺寸后手动执行。
    cy.layout({ name: 'grid' }).run();
    expect(cy.nodes()[0].position()).not.toEqual(cy.nodes()[1].position());
    const input = layoutInput(cy);
    expect(new Set(input.sizes).size).toBeGreaterThan(1);
    expect(JSON.stringify(input)).not.toContain('page-');
    cy.layout({ ...coseOptions(computeLayoutPreset(stats.nodes, stats.edges)), animate: false, fit: true }).run();
    const expected = cy.nodes().toArray().flatMap(n => [n.position().x, n.position().y]);
    seed = 42;
    scope.onmessage!({ data: input });
    const [xy, options] = scope.postMessage.mock.calls[1];
    expect(Array.from(xy)).toEqual(expected);
    expect(options.transfer[0]).toBe(xy.buffer);
  } finally {
    cy.destroy();
  }
});

it('切换掌握度图层时按实际外径核对网格，单纯换色仍可复用', () => {
  const cy = cytoscape({
    headless: true, styleEnabled: true, style: buildStylesheet(readGraphTheme()),
    elements: [{ data: { id: 'a', label: 'A', size: 34 } }],
  });
  try {
    const input = layoutInput(cy);
    const node = cy.getElementById('a');
    cy.style(buildStylesheet(readGraphTheme(), 'mastery'));
    node.data('mastery', 'mastered');
    expect(sameLayoutDimensions(cy, input)).toBe(true);
    node.data('mastery', 'struggling');
    expect(node.outerWidth()).toBeGreaterThan(input.sizes[0]);
    expect(sameLayoutDimensions(cy, input)).toBe(false);
  } finally {
    cy.destroy();
  }
});

it('线程启动超时才回退，已经开始计算的线程不会超时重算', async () => {
  vi.useFakeTimers();
  const input: LayoutInput = { width: 800, height: 600, sizes: [], edges: [] };
  const worker = { terminate: vi.fn(), postMessage: vi.fn(), onmessage: vi.fn() };
  vi.stubGlobal('Worker', vi.fn(() => worker));
  const controller = new AbortController();
  const stuck = layoutOffThread(input, controller.signal);
  vi.advanceTimersByTime(2000);
  expect(await stuck).toBeNull();
  expect(worker.terminate).toHaveBeenCalledOnce();
  const slow = layoutOffThread(input, controller.signal);
  worker.onmessage({ data: 'ready' });
  vi.advanceTimersByTime(5000);
  expect(worker.terminate).toHaveBeenCalledOnce();
  controller.abort();
  expect(await slow).toBeNull();
  expect(worker.terminate).toHaveBeenCalledTimes(2);
});
