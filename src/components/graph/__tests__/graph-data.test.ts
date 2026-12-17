import { expect, it } from 'vitest';
import { buildGraphElements } from '../graph-data';

it('孤立表示在当前主题没有任何邻居，节点大小以不同邻居数计算', () => {
  const nodes = ['a', 'b', 'c', 'e-0'].map((id) => ({ id, label: id, linkCount: id === 'b' ? 3 : 0 }));
  const edges = [
    ['a', 'b'], ['a', 'b'], ['b', 'a'], ['c', 'b'],
    ['e-0', 'e-0'], ['b', 'missing'], ['missing', 'e-0'],
  ].map(([source, target]) => ({ source, target }));
  const { elements, stats } = buildGraphElements({ nodes, edges });
  expect(stats).toEqual({ nodes: 4, edges: 3, orphans: 1 });
  const byId = new Map(elements.slice(0, 4).map(({ data }) => [data.id, data]));
  expect(byId.get('c')?.orphan).toBe(0);
  expect(byId.get('e-0')?.orphan).toBe(1);
  expect(byId.get('a')?.size).toBe(byId.get('c')?.size);
  expect(byId.get('b')?.size).toBeGreaterThan(byId.get('c')?.size);
  expect(elements.slice(4).some(({ data }) => byId.has(data.id))).toBe(false);
});

it('结构分组只对实际关联页面按首个标签计数，同组同色，孤立节点不占用图例', () => {
  const nodes = ['Model', 'Training', 'Training', 'Model', 'Model', 'Isolated'].map((tag, index) => ({
    id: String(index),
    label: String(index),
    tags: [tag],
    linkCount: 0,
  }));
  const { elements, stats } = buildGraphElements({
    nodes,
    edges: [
      { source: '0', target: '1' },
      { source: '1', target: '2' },
      { source: '2', target: '3' },
      { source: '3', target: '4' },
    ],
  });
  expect(stats.groups).toEqual(['Model', 'Training']);
  expect(elements.slice(0, 6).map((item) => item.data.group)).toEqual([0, 1, 1, 0, 0, undefined]);
});
