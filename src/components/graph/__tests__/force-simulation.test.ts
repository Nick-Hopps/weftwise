// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import type cytoscape from 'cytoscape';
import { startForceSimulation } from '../force-simulation';

afterEach(() => vi.unstubAllGlobals());

function scenario(reduce: boolean) {
  const events = new Map<string, (event: unknown) => void>();
  const media = Object.assign(new EventTarget(), { matches: reduce });
  vi.stubGlobal('matchMedia', () => media);
  const request = vi.fn(() => 1);
  const cancel = vi.fn();
  vi.stubGlobal('requestAnimationFrame', request);
  vi.stubGlobal('cancelAnimationFrame', cancel);
  const cy = {
    nodes: () => [],
    edges: () => [],
    on: (name: string, _selector: string, fn: (evt: unknown) => void) => events.set(name, fn),
    off: (name: string) => events.delete(name),
  } as unknown as cytoscape.Core;
  const handle = startForceSimulation(cy, { repulsion: 1, idealEdgeLen: 40 });
  const drag = () => events.get('grab')?.({ target: { id: () => 'one' } });
  return { media, request, cancel, handle, drag };
}

it('每帧每个节点只读一次位置，保留斥力、弹力、重力和拖动中的坐标', () => {
  let tick!: FrameRequestCallback;
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    tick = fn;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const events = new Map<string, (event: unknown) => void>();
  const point = (id: string, x: number) => {
    const pos = { x, y: 0 };
    const position = vi.fn((arg?: typeof pos | keyof typeof pos) => {
      if (typeof arg === 'string') return pos[arg];
      if (arg) Object.assign(pos, arg);
      return pos;
    });
    return { id: () => id, position, pos };
  };
  const a = point('a', 0);
  const b = point('b', 100);
  const source = vi.fn(() => a);
  const cy = {
    nodes: () => [a, b],
    edges: () => [{ source, target: () => b }],
    extent: () => ({ x1: 0, x2: 100, y1: 0, y2: 100 }),
    batch: (fn: () => void) => fn(),
    on: (name: string, _selector: string, fn: (evt: unknown) => void) => events.set(name, fn),
    off: (name: string) => events.delete(name),
  } as unknown as cytoscape.Core;
  const handle = startForceSimulation(cy, { repulsion: 1000, idealEdgeLen: 40 });
  try {
    tick(0);
    // 两节点相隔 100，斥力 0.1、弹力 0.6、重力每轴 0.25。
    const dx = (0.6 - 0.1 + 0.25) * 0.992 * 0.6;
    expect(a.pos.x).toBeCloseTo(dx, 8);
    expect(b.pos.x).toBeCloseTo(100 - dx, 8);
    expect(a.pos.y).toBeCloseTo(0.25 * 0.992 * 0.6, 8);
    events.get('grab')!({ target: a });
    a.pos.x = 60;
    tick(16);
    expect(a.pos.x).toBe(60);
    expect(b.pos.x).toBeLessThan(100 - dx);
    expect(a.position).toHaveBeenCalledTimes(3); // 两次读，一次写。
    expect(b.position).toHaveBeenCalledTimes(4);
    expect(source).toHaveBeenCalledOnce();
  } finally {
    handle.stop();
  }
});

it('冻结后不再空转，拖动后只续一次，销毁后不能恢复', () => {
  const { handle, request, cancel, drag } = scenario(false);
  handle.freeze();
  expect(cancel).toHaveBeenCalledWith(1);
  drag();
  drag();
  expect(request).toHaveBeenCalledTimes(2);
  handle.stop();
  drag();
  expect(request).toHaveBeenCalledTimes(2);
});

it('减少动态效果时不启动持续运动，偏好改变后按需恢复', () => {
  const { handle, media, request, cancel, drag } = scenario(true);
  drag();
  expect(request).not.toHaveBeenCalled();
  media.matches = false;
  media.dispatchEvent(new Event('change'));
  drag();
  expect(request).toHaveBeenCalledOnce();
  media.matches = true;
  media.dispatchEvent(new Event('change'));
  expect(cancel).toHaveBeenCalledOnce();
  handle.stop();
});

it('在设置中减弱动效立刻停止布局运动，拖动也不会重新启动', async () => {
  const { applyReducedMotion } = await import('@/lib/device-appearance');
  const { handle, cancel, drag, request } = scenario(false);
  try {
    applyReducedMotion(true);
    expect(cancel).toHaveBeenCalledOnce();
    drag();
    expect(request).toHaveBeenCalledOnce();
    applyReducedMotion(false);
    drag();
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    handle.stop();
    applyReducedMotion(false);
  }
});
