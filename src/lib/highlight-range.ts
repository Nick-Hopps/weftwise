import { visibleTextOf, isHiddenTextSubtree, type TextScanNode } from './selection-text';

/**
 * 把高亮锚点的块内坐标（quote + occurrence）还原成一个 DOM `Range`。
 *
 * 坐标系是块的**可见**文本（跳过 KaTeX 隐藏的 MathML 子树，见 selection-text
 * 的 `visibleTextOf`）：先在拼接后的可见文本里定位第 occurrence 次出现，再按可见
 * 文本节点的长度把全局偏移换算回 (节点, 节点内偏移)。找不到就返回 null——正文被
 * 改写后宁可不渲染，也不猜一个近似位置去错位上色（spec D9）。
 */
export function findQuoteRange(
  blockEl: Element,
  quote: string,
  occurrence: number,
): Range | null {
  if (!quote || occurrence < 0) return null;

  const text = visibleTextOf(blockEl as unknown as TextScanNode);
  let start = -1;
  let from = 0;
  for (let i = 0; i <= occurrence; i++) {
    start = text.indexOf(quote, from);
    if (start < 0) return null;
    from = start + 1;
  }
  const end = start + quote.length;

  const nodes = visibleTextNodes(blockEl);
  const startPoint = locate(nodes, start);
  const endPoint = locate(nodes, end);
  if (!startPoint || !endPoint) return null;

  const range = blockEl.ownerDocument.createRange();
  range.setStart(startPoint.node, startPoint.offset);
  range.setEnd(endPoint.node, endPoint.offset);
  return range;
}

interface TextPoint {
  node: Text;
  offset: number;
}

/**
 * 块内按文档顺序的**可见**文本节点。
 * 隐藏判据必须与 `visibleTextOf` 用**同一个**函数：搜索文本和 offset→节点换算
 * 若口径不同（例如一处按 `className` 字符串、另一处按 `classList`，对 SVG 的
 * `SVGAnimatedString` 行为相反），同一次 `findQuoteRange` 就会算出错位的 offset。
 */
export function visibleTextNodes(blockEl: Element): Text[] {
  const out: Text[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out.push(node as Text);
      return;
    }
    if (isHiddenTextSubtree(node as unknown as TextScanNode)) return;
    for (let i = 0; i < node.childNodes.length; i++) walk(node.childNodes[i]);
  };
  walk(blockEl);
  return out;
}

/** 可见文本的全局偏移 → (文本节点, 节点内偏移)。 */
function locate(nodes: readonly Text[], target: number): TextPoint | null {
  let consumed = 0;
  let last: Text | null = null;
  for (const node of nodes) {
    const len = node.data.length;
    // 用 `<=` 收尾：区间终点落在节点末尾时仍归属该节点。
    if (target <= consumed + len) return { node, offset: target - consumed };
    consumed += len;
    last = node;
  }
  // 目标恰好是全块文本末尾，落回最后一个文本节点末端。
  return last && target === consumed ? { node: last, offset: last.data.length } : null;
}
