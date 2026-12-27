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
  const visible: NodeAnchor[] = [];
  const result: (Rect & { id: string })[] = [];
  const height = 24;
  // 以候选标签的上沿分行。障碍从自身上方一个标签高度开始影响候选，另留 2px 间距。
  const rows: Rect[][] = [];
  const rowAt = (y: number) => Math.floor(y / height);
  const block = (rect: Rect) => {
    const first = rowAt(Math.max(0, rect.y - height - 2));
    const last = rowAt(Math.min(h, rect.y + rect.height + 2));
    for (let row = first; row <= last; row++) (rows[row] ??= []).push(rect);
  };
  for (const control of controls) block(control);
  for (const node of nodes) {
    const { x, y, radius: r } = node;
    if (x + r < 0 || y + r < 0 || x - r > w || y - r > h) continue;
    // 部分露出的节点仍能被点到。只有中心进入画布才显示它的标题。
    block({ x: x - r, y: y - r, width: 2 * r, height: 2 * r });
    if (x >= 0 && y >= 0 && x <= w && y <= h) visible.push(node);
  }
  next: for (const n of visible) {
    let previousWidth = 0;
    for (const limit of [198, 106, 64]) {
      const width = Math.min(limit, n.width, w - 8);
      if (width <= 0 || width === previousWidth) continue;
      previousWidth = width;
      const dx = n.radius + 5;
      for (const [left, y] of [
        [n.x - width / 2, n.y + dx], [n.x - width / 2, n.y - dx - height],
        [n.x + dx, n.y - height / 2], [n.x - dx - width, n.y - height / 2],
      ]) {
        const x = Math.max(4, Math.min(left, w - width - 4));
        if (y < 2 || y + height > h - 2 || rows[rowAt(y)]?.some(r =>
          x < r.x + r.width + 2 && x + width + 2 > r.x &&
          y < r.y + r.height + 2 && y + height + 2 > r.y)) continue;
        const rect = { id: n.id, x, y, width, height };
        result.push(rect);
        block(rect);
        continue next;
      }
    }
  }
  return result;
}
