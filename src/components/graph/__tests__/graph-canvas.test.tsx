// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
  return el;
}

function load(count = 2) {
  const nodes = Array.from({ length: count }, (_, id) => ({ id: String(id), label: String(id), linkCount: 0 }));
  request.mockResolvedValueOnce(Response.json({ nodes, edges: [] }));
  const compact = { current: host(300) };
  const view = renderHook((closing: boolean) => useWikiGraph(compact, undefined, 'overview', { closing }),
    { initialProps: false });
  return { ...view, compact: compact.current };
}

function widths(layers: NodeListOf<HTMLCanvasElement>) {
  return Array.from(layers, layer => layer.width);
}

it('退场保留完整像素，销毁后释放三层画布', async () => {
  const { compact, result, rerender, unmount } = load();
  await waitFor(() => expect(result.current.readyGraph).not.toBeNull());
  const layers = compact.querySelectorAll('canvas');
  rerender(true);
  expect(widths(layers)).toEqual([600, 600, 600]);
  unmount();
  expect(widths(layers)).toEqual([0, 0, 0]);
});

it('同一图进出全屏时只释放上一组画布，最后卸载时释放当前组', async () => {
  const { compact, result, unmount } = load();
  await waitFor(() => expect(result.current.readyGraph).not.toBeNull());
  const cy = result.current.readyGraph!;
  const first = compact.querySelectorAll('canvas');
  const full = host(1000);
  cy.mount(full);
  cy.resize();
  const expanded = full.querySelectorAll('canvas');
  expect(widths(first)).toEqual([0, 0, 0]);
  expect(widths(expanded)).toEqual([2000, 2000, 2000]);
  cy.mount(compact);
  cy.resize();
  const current = compact.querySelectorAll('canvas');
  expect(widths(expanded)).toEqual([0, 0, 0]);
  expect(widths(current)).toEqual([600, 600, 600]);
  unmount();
  expect(widths(current)).toEqual([0, 0, 0]);
});

it('分帧布局中断时卸下画布就释放像素，无需等待下一帧销毁实例', async () => {
  const { compact, result, unmount } = load(80);
  await waitFor(() => expect(result.current.cyRef.current).not.toBeNull());
  expect(result.current.readyGraph).toBeNull();
  const layers = compact.querySelectorAll('canvas');
  expect(widths(layers)).toEqual([600, 600, 600]);
  unmount();
  expect(widths(layers)).toEqual([0, 0, 0]);
});
