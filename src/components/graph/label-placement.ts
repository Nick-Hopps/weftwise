import type { Core } from 'cytoscape';

interface Rect { x: number; y: number; width: number; height: number }
interface NodeAnchor { id: string; x: number; y: number; width: number; radius: number }

export function fitFullscreen(cy: Core) {
  cy.fit(undefined, 36);
  if (cy.zoom() > 2.25) {
    cy.zoom(2.25);
    cy.center();
  }
}

/** 所有坐标均为屏幕像素。给节点和操作区留空，密集时通过页面选择器查阅完整标题。 */
export function placeLabels(nodes: NodeAnchor[], w: number, h: number, controls: Rect[]) {
  const visible = nodes.filter(n => n.x >= 0 && n.y >= 0 && n.x <= w && n.y <= h);
  const obstacles = [...controls, ...visible.map(({ x, y, radius: r }) =>
    ({ x: x - r, y: y - r, width: 2 * r, height: 2 * r }))];
  const result: (Rect & { id: string })[] = [];
  const height = 24;
  next: for (const n of visible) {
    for (const limit of [198, 106, 64]) {
      const width = Math.min(limit, n.width, w - 8);
      if (width <= 0) continue;
      const dx = n.radius + 5;
      for (const [left, y] of [
        [n.x - width / 2, n.y + dx], [n.x - width / 2, n.y - dx - height],
        [n.x + dx, n.y - height / 2], [n.x - dx - width, n.y - height / 2],
      ]) {
        const x = Math.max(4, Math.min(left, w - width - 4));
        if (y < 2 || y + height > h - 2 || obstacles.some(r =>
          x < r.x + r.width + 2 && x + width + 2 > r.x &&
          y < r.y + r.height + 2 && y + height + 2 > r.y)) continue;
        const rect = { id: n.id, x, y, width, height };
        result.push(rect);
        obstacles.push(rect);
        continue next;
      }
    }
  }
  return result;
}
