import { expect, it } from 'vitest';
import { placeLabels, fitFullscreen } from '../label-placement';
import type { Core } from 'cytoscape';

it.each([[390, 690], [1366, 738]])('长标题在 %i × %i 画布上避开其他标签、节点和控件', (w, h) => {
  const nodes = Array.from({ length: 5 }, (_, i) => ({
    id: String(i), x: w / 2 + [0, 0, 86, -86, 0][i],
    y: h / 2 + [0, -92, 0, 0, 92][i], radius: 22, width: 195,
  }));
  const labels = placeLabels(nodes, w, h, []);
  expect(labels).toHaveLength(nodes.length);
  for (const rect of labels) {
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.y).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(w);
    expect(rect.y + rect.height).toBeLessThanOrEqual(h);
    for (const other of labels) {
      if (other === rect) continue;
      expect(rect.x + rect.width <= other.x || rect.x >= other.x + other.width ||
        rect.y + rect.height <= other.y || rect.y >= other.y + other.height).toBe(true);
    }
    for (const node of nodes) {
      expect(Math.abs(rect.x + rect.width / 2 - node.x) >= rect.width / 2 + node.radius ||
        Math.abs(rect.y + rect.height / 2 - node.y) >= rect.height / 2 + node.radius).toBe(true);
    }
  }
});

it('平移后中心移出画布的节点仍保留可见热区，但不为它放置标签', () => {
  const nodes = [
    { id: 'read', x: 72, y: 100, radius: 23, width: 150 },
    { id: 'edge', x: -3, y: 140, radius: 22, width: 120 },
  ];
  const labels = placeLabels(nodes, 320, 280, []);
  expect(labels.map(l => l.id)).toEqual(['read']);
  const [rect] = labels;
  expect(rect.x >= 19 + 2 || rect.y + rect.height <= 118 - 2 || rect.y >= 162 + 2).toBe(true);
});

it('紧邻画布边缘或控件时不越界，不堆叠在重合的节点上', () => {
  const nodes = Array.from({length: 40}, (_, i) => ({ id: String(i), x: 10, y: 20, radius: 8, width: 210 }));
  const out = placeLabels(nodes, 390, 600, [{ x: 0, y: 0, width: 65, height: 99 }]);
  expect(out.length).toBeLessThan(5);
  expect(out.every(l => l.x >= 65 || l.y >= 99)).toBe(true);
  expect(placeLabels([{...nodes[0], x:-150}], 390, 600, [])).toEqual([]);
});

it('小图适应视口时约束极端放大，正常缩放按 fit 的结果保留', () => {
  for (const zoom of [0.7, 4]) {
    let value = zoom;
    const cy = { fit() {}, zoom(n?: number) { if (n) value=n; return value; }, center() {} };
    fitFullscreen(cy as unknown as Core);
    expect(value).toBe(Math.min(zoom, 2.25));
  }
});
