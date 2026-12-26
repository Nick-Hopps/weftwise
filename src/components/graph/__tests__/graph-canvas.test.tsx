// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { useWikiGraph } from '../use-wiki-graph';

const request = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('@/lib/api-fetch', () => ({ useApiFetch: () => request }));
vi.mock('../graph-stylesheet', () => ({ buildStylesheet: () => [], applyHighlight: vi.fn() }));

beforeEach(() => {
  // 让 Cytoscape 自行创建、迁移和拆除画布。jsdom 只提供尺寸，不执行实际绘制。
  vi.stubGlobal('devicePixelRatio', 2);
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  request.mockReset();
});

function host(width: number) {
  const el = document.createElement('div');
  el.style.padding = '0px';
  Object.defineProperties(el, { clientWidth: { value: width }, clientHeight: { value: 500 } });
  // 保持宿主连接到测试结束，确保旧图层确实由 Cytoscape 拆下。
  onTestFinished(() => el.remove());
  return document.body.appendChild(el);
}

function load(count = 2) {
  const nodes = Array.from({ length: count }, (_, id) => ({ id: String(id), label: String(id), linkCount: 0 }));
  request.mockResolvedValueOnce(Response.json({ nodes, edges: [] }));
  const compact = { current: host(300) };
  const view = renderHook((closing: boolean) => useWikiGraph(compact, undefined, 'overview', { closing }),
    { initialProps: false });
  return { ...view, compact: compact.current };
}

function expectLayers(layers: NodeListOf<HTMLCanvasElement>, connected: boolean, width: number) {
  expect(layers).toHaveLength(3);
  layers.forEach(layer => {
    expect(layer.isConnected).toBe(connected);
    expect(layer.width).toBe(width);
  });
}

it('退场保留完整像素，销毁后释放三层画布', async () => {
  const { compact, result, rerender, unmount } = load();
  await waitFor(() => expect(result.current.readyGraph).not.toBeNull());
  const layers = compact.querySelectorAll('canvas');
  expectLayers(layers, true, 600);
  rerender(true);
  expectLayers(layers, true, 600);
  unmount();
  expectLayers(layers, false, 0);
});

it('旧图层中仍连接到文档的画布不清空', async () => {
  const { compact, result, unmount } = load();
  await waitFor(() => expect(result.current.readyGraph).not.toBeNull());
  const layers = compact.querySelectorAll('canvas');
  expectLayers(layers, true, 600);
  // 人为保留其中一层，单独验证释放前对每张画布的连接检查。
  host(300).appendChild(layers[0]);
  unmount();
  expect(layers[0].isConnected).toBe(true);
  expect(Array.from(layers, layer => layer.width)).toEqual([600, 0, 0]);
});

it('同一图进出全屏时只释放上一组画布，最后卸载时释放当前组', async () => {
  const { compact, result, unmount } = load();
  await waitFor(() => expect(result.current.readyGraph).not.toBeNull());
  const cy = result.current.readyGraph!;
  const first = compact.querySelectorAll('canvas');
  expectLayers(first, true, 600);
  const full = host(1000);
  cy.mount(full);
  cy.resize();
  const expanded = full.querySelectorAll('canvas');
  expectLayers(first, false, 0);
  expectLayers(expanded, true, 2000);
  cy.mount(compact);
  cy.resize();
  const current = compact.querySelectorAll('canvas');
  expectLayers(expanded, false, 0);
  expectLayers(current, true, 600);
  unmount();
  expectLayers(current, false, 0);
});

it('分帧布局中断时卸下画布就释放像素，无需等待下一帧销毁实例', async () => {
  const { compact, result, unmount } = load(80);
  await waitFor(() => expect(result.current.cyRef.current).not.toBeNull());
  expect(result.current.readyGraph).toBeNull();
  const layers = compact.querySelectorAll('canvas');
  expectLayers(layers, true, 600);
  unmount();
  expectLayers(layers, false, 0);
});
