import { isHiddenTextSubtree, type TextScanNode } from './selection-text';
import type { LinkTextPoint } from './contracts';

interface LinkSpan {
  offset: number;
  visible: number;
  literal: string;
  title: string;
}

/** 同一次遍历生成两种可见文本。自动标题始终是独立的纯文本节点，不展开显式别名。 */
function linkProjection(nodes: Text[]) {
  const spans: LinkSpan[] = [];
  let original = '', displayed = '';
  for (const node of nodes) {
    const literal = node.parentElement?.getAttribute('data-wiki-literal');
    if (literal) spans.push({ offset: original.length, visible: displayed.length, literal, title: node.data });
    original += literal || node.data;
    displayed += node.data;
  }
  return { original, displayed, spans };
}

function pointAt(spans: LinkSpan[], start: number) {
  let offset = start;
  for (const span of spans) {
    if (start < span.visible) break;
    if (start < span.visible + span.title.length) return { offset: span.offset, inset: start - span.visible };
    offset += span.literal.length - span.title.length;
  }
  return { offset, inset: 0 };
}

export function linkTextPoint(block: Element, start: number, length?: number): LinkTextPoint | undefined {
  if (!block.querySelector('[data-wiki-literal]')) return;
  const { spans } = linkProjection(visibleTextNodes(block));
  if (!spans.length) return;
  const first = pointAt(spans, start);
  return length ? { ...first, last: pointAt(spans, start + length - 1) } : first;
}

/** 旧高亮先按原始链接文本定位，再把范围投到标题上。旧标签内的部分选区必须仍可唯一定位。 */
function originalRange(spans: LinkSpan[], offset: number, limit: number) {
  let start = offset, end = limit;
  for (const { literal, title, offset: left, visible } of spans) {
    const right = left + literal.length;
    if (limit <= left) break;
    const delta = title.length - literal.length;
    if (offset >= right) {
      start += delta;
      end += delta;
    } else if (offset <= left && limit >= right) {
      end += delta;
    } else {
      const part = literal.slice(Math.max(0, offset - left), limit - left);
      const index = title.indexOf(part);
      if (index < 0 || index !== title.lastIndexOf(part)) return null;
      if (offset >= left) start = visible + index;
      else if (index !== 0) return null;
      if (limit <= right) end = visible + index + part.length;
      else if (index + part.length !== title.length) return null;
      else end += delta;
    }
  }
  return { start, end };
}

/**
 * 把高亮锚点的块内坐标（quote + occurrence）还原成一个 DOM `Range`。
 *
 * 跳过 KaTeX 的隐藏 MathML 和临时题。旧记录按原始链接投影恢复，新记录含链接位置时
 * 再逐字核对所选内容。找不到就不渲染，不能因目录改名而高亮另一个同名词。
 */
export function findQuoteRange(
  blockEl: Element,
  quote: string,
  occurrence: number,
  linkPoint?: LinkTextPoint,
): Range | null {
  if (!quote || occurrence < 0) return null;
  const nodes = visibleTextNodes(blockEl);
  const { original, displayed, spans } = linkProjection(nodes);
  let start: number, end: number;
  if (linkPoint) {
    const { offset, inset } = linkPoint;
    const label = spans.find(span => span.offset === offset);
    if (inset && (!label || inset >= label.title.length)) return null;
    const position = originalRange(spans, offset, offset);
    if (!position) return null;
    start = position.start + inset;
    if (!displayed.startsWith(quote, start)) return null;
    end = start + quote.length;
    if (linkPoint.last) {
      const last = pointAt(spans, end - 1);
      if (last.offset !== linkPoint.last.offset || last.inset !== linkPoint.last.inset) return null;
    }
  } else {
    let at = -1;
    for (let i = 0; i <= occurrence; i++) {
      at = original.indexOf(quote, at + 1);
      if (at < 0) return null;
    }
    const range = originalRange(spans, at, at + quote.length);
    if (!range) return null;
    ({ start, end } = range);
  }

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
