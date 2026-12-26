import { describe, expect, it } from 'vitest';
import { computeLayoutPreset, layoutSchedule } from '../graph-layout';

it('小图一次完成，大图按节点对和边数收紧每帧计算量，至少推进一轮', () => {
  expect(layoutSchedule(12, 15).animate).toBe(false);
  const medium = layoutSchedule(100, 100);
  expect(medium.animate).toBe(true);
  expect(layoutSchedule(100, 500).refresh).toBeLessThan(medium.refresh!);
  expect(layoutSchedule(220, 440).refresh).toBeLessThan(medium.refresh!);
  expect(layoutSchedule(5000, 10000).refresh).toBe(1);
});

describe('computeLayoutPreset', () => {
  it('小而稀疏的图保持基准参数不变', () => {
    const base = computeLayoutPreset(10, 8);
    expect(base.idealEdgeLength).toBe(90);
    expect(base.nodeRepulsion).toBe(6000);
    expect(base.gravity).toBeCloseTo(0.3);
    expect(computeLayoutPreset(40, 100)).toEqual(base);
  });

  it('结点越多间距参数越大、重力越小（单调）', () => {
    const mid = computeLayoutPreset(80, 100);
    const big = computeLayoutPreset(120, 150);
    expect(mid.idealEdgeLength).toBeGreaterThan(90);
    expect(big.idealEdgeLength).toBeGreaterThan(mid.idealEdgeLength);
    expect(mid.nodeRepulsion).toBeGreaterThan(6000);
    expect(big.nodeRepulsion).toBeGreaterThan(mid.nodeRepulsion);
    expect(mid.gravity).toBeLessThan(0.3);
    expect(big.gravity).toBeLessThan(mid.gravity);
  });

  it('结点不多但边密度高的图同样升档（如 26 结点 212 边）', () => {
    const dense = computeLayoutPreset(26, 212);
    expect(dense.idealEdgeLength).toBeGreaterThan(90);
    expect(dense.nodeRepulsion).toBeGreaterThan(6000);
  });

  it('升档有封顶，不随规模无限放大', () => {
    expect(computeLayoutPreset(500, 5000)).toEqual(computeLayoutPreset(120, 600));
  });

  it('空图不除零', () => {
    expect(() => computeLayoutPreset(0, 0)).not.toThrow();
  });
});
