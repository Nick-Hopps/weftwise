import type { ElementDefinition } from 'cytoscape';
import { GRAPH_GROUP_COLORS } from '@/lib/theme/graph-groups';
import { computeNodeSize } from './graph-layout';

export type Edge = [string, string];
export type Direction = 'in' | 'out' | 'both';

export function visibleEdges(nodeIds: Set<string>, edges: Edge[]) {
  const seen = new Set<string>();
  return edges.filter(([from, to]) => {
    if (from === to || !nodeIds.has(from) || !nodeIds.has(to)) return false;
    const key = from + '\0' + to;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function connections(edges: Edge[]) {
  const graph = new Map<string, Map<string, Direction>>();
  function add(from: string, to: string, direction: Direction) {
    const neighbors = graph.get(from) ?? new Map<string, Direction>();
    const previous = neighbors.get(to);
    neighbors.set(to, previous && previous !== direction ? 'both' : direction);
    graph.set(from, neighbors);
  }
  for (const [from, to] of edges) {
    add(from, to, 'out');
    add(to, from, 'in');
  }
  return graph;
}

interface GraphData {
  nodes: Array<{ id: string; label: string; linkCount: number; summary?: string; tags?: string[] }>;
  edges: Array<{ source: string; target: string }>;
}

/** API 的 linkCount 是入链数。图上只要有一条可见入链或出链，就不是孤立页面。 */
export function buildGraphElements(data: GraphData) {
  const ids = new Set(data.nodes.map((node) => node.id));
  const edges = visibleEdges(
    ids,
    data.edges.map(({ source, target }) => [source, target]),
  );
  const graph = connections(edges);
  let max = 0;
  for (const neighbors of graph.values()) max = Math.max(max, neighbors.size);

  const labels = new Map<string, number>();
  const frequencies = new Map<string, number>();
  for (const { id, tags, label } of data.nodes) {
    labels.set(label, (labels.get(label) ?? 0) + 1);
    const tag = tags?.[0];
    if (tag && graph.has(id)) frequencies.set(tag, (frequencies.get(tag) ?? 0) + 1);
  }
  const groups = [...frequencies.keys()]
    .sort((a, b) => frequencies.get(b)! - frequencies.get(a)! || a.localeCompare(b))
    .slice(0, GRAPH_GROUP_COLORS.length);
  const elements: ElementDefinition[] = data.nodes.map(({ id, label, summary, tags }) => {
    const count = graph.get(id)?.size ?? 0;
    const group = tags?.length && count ? groups.indexOf(tags[0]) : -1;
    return {
      data: {
        id,
        label,
        duplicateLabel: (labels.get(label) ?? 0) > 1,
        summary,
        tags,
        ...(group >= 0 ? { group } : {}),
        size: computeNodeSize(count, max),
        orphan: count ? 0 : 1,
      },
    };
  });
  // 边交由 Cytoscape 生成 ID，避免与 e-0 等合法页面 slug 冲突。
  for (const [source, target] of edges) elements.push({ data: { source, target } });
  return {
    elements,
    stats: {
      nodes: ids.size,
      edges: edges.length,
      orphans: ids.size - graph.size,
      ...(groups.length ? { groups } : {}),
    },
  };
}
