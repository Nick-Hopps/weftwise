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
    on: (name: string, _selector: string, fn: (evt: unknown) => void) => events.set(name, fn),
    off: (name: string) => events.delete(name),
  } as unknown as cytoscape.Core;
  const handle = startForceSimulation(cy, { repulsion: 1, idealEdgeLen: 40 });
  const drag = () => events.get('grab')?.({ target: { id: () => 'one' } });
  return { media, request, cancel, handle, drag };
}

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
