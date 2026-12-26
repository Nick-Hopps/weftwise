import { describe, expect, it } from 'vitest';
import { computeLayoutPreset, layoutKey, layoutSchedule } from '../graph-layout';

it('只为可见且容量受限的图生成复用键，节点尺寸与顺序参与比较', () => {
  const a = { data: { id: 'a', size: 4, label: 'old label', summary: 'private text' } };
  const b = { data: { id: 'b', size: 4 } };
  const key = layoutKey('alpha', 800, 600, [a, b]);
  expect(key).toBeTruthy();
  expect(key).not.toContain('private text');
  expect(key).not.toContain('old label');
  expect(layoutKey('alpha', 800, 600, [b, a])).not.toBe(key);
  expect(layoutKey('alpha', 800, 600, [a, { data: { id: 'b', size: 6 } }])).not.toBe(key);
  expect(layoutKey(null, 800, 600, [a])).toBeNull();
  expect(layoutKey('alpha', 800, 0, [a])).toBeNull();
  expect(layoutKey('alpha', 800, 600, Array(8193).fill(a))).toBeNull();
  expect(layoutKey('alpha', 800, 600, [{ data: { id: 'x'.repeat(131_072) } }])).toBeNull();
});

it('小图一次完成，大图按节点对和边数收紧每帧计算量，至少推进一轮', () => {
  expect(layoutSchedule(12, 15).animate).toBe(false);
  const medium = layoutSchedule(100, 100);
  expect(medium.animate).toBe(true);
  expect(layoutSchedule(100, 500).refresh).toBeLessThan(medium.refresh!);
  expect(layoutSchedule(220, 440).refresh).toBeLessThan(medium.refresh!);
  expect(layoutSchedule(600, 1200).refresh).toBe(2);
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
