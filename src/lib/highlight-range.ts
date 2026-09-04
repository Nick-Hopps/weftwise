/**
 * 把高亮锚点的块内坐标（quote + occurrence）还原成一个 DOM `Range`。
 *
 * 坐标系是**块的渲染文本**（`textContent`）：先在拼接后的文本里定位第 occurrence
 * 次出现，再按文本节点长度把全局偏移换算回 (节点, 节点内偏移)。找不到就返回
 * null——正文被改写后宁可不渲染，也不猜一个近似位置去错位上色（spec D9）。
 */
export function findQuoteRange(
  blockEl: Element,
  quote: string,
  occurrence: number,
): Range | null {
  if (!quote || occurrence < 0) return null;

  const text = blockEl.textContent ?? '';
  let start = -1;
  let from = 0;
  for (let i = 0; i <= occurrence; i++) {
    start = text.indexOf(quote, from);
    if (start < 0) return null;
    from = start + 1;
  }
  const end = start + quote.length;

  const startPoint = locate(blockEl, start);
  const endPoint = locate(blockEl, end);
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

/** 块渲染文本的全局偏移 → (文本节点, 节点内偏移)。 */
function locate(blockEl: Element, target: number): TextPoint | null {
  const walker = blockEl.ownerDocument.createTreeWalker(blockEl, NodeFilter.SHOW_TEXT);
  let consumed = 0;
  let last: Text | null = null;
  let node = walker.nextNode() as Text | null;
  while (node) {
    const len = node.data.length;
    // 用 `<=` 收尾：区间终点落在节点末尾时仍归属该节点。
    if (target <= consumed + len) return { node, offset: target - consumed };
    consumed += len;
    last = node;
    node = walker.nextNode() as Text | null;
  }
  // 目标恰好是全块文本末尾（浮点式边界），落回最后一个文本节点末端。
  return last && target === consumed ? { node: last, offset: last.data.length } : null;
}
