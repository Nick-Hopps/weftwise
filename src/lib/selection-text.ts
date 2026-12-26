/** 选中文本作为对话上下文时的字符上限，防超长选区撑爆请求体。 */
export const MAX_SELECTION_CONTEXT_CHARS = 4000;

/**
 * 最近标题扫描所需的最小 DOM 结构子集。
 * 运行时传入真实 `Element`，测试时传入手搓假节点——两者结构兼容。
 */
export interface HeadingScanNode {
  readonly tagName: string;
  readonly textContent: string | null;
  readonly previousElementSibling: HeadingScanNode | null;
  readonly parentElement: HeadingScanNode | null;
}

/** 从 Range 端点向上查找 Markdown 顶层块所需的最小 DOM 子集。 */
export interface SelectionBlockScanNode {
  readonly parentElement: SelectionBlockScanNode | null;
  getAttribute(name: string): string | null;
}

export interface SelectionBlockRange {
  blockStart: number;
  blockEnd: number;
}

const HEADING_TAGS = new Set(['H1', 'H2', 'H3', 'H4']);

/** trim 选区文本；空或纯空白返回 null（调用方据此不弹按钮）。 */
export function normalizeSelectionText(raw: string): string | null {
  const trimmed = raw.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** 截断到上限；超出则截断并补省略号。 */
export function truncateForContext(text: string, max = MAX_SELECTION_CONTEXT_CHARS): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

/** 由选中文本派生稳定 id（同文本同 id → 引用列表去重）。djb2 哈希。 */
export function selectionRefId(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  }
  return `sel-${(hash >>> 0).toString(36)}`;
}

/** 从选区起点元素向上找最近的 h1~h4 标题文本；找不到返回 null。 */
export function findNearestHeadingText(start: HeadingScanNode | null): string | null {
  let node = start;
  while (node) {
    let sib: HeadingScanNode | null = node;
    while (sib) {
      if (HEADING_TAGS.has(sib.tagName)) {
        const t = sib.textContent?.trim();
        return t && t.length > 0 ? t : null;
      }
      sib = sib.previousElementSibling;
    }
    node = node.parentElement;
  }
  return null;
}

// 原地换题时保留正文块外壳供阅读进度和批注定位，临时题和操作区不属于 Markdown 原文。
const TRANSIENT_ATTR = 'data-md-transient';

function blockOffsets(start: SelectionBlockScanNode | null): SelectionBlockRange | null {
  let node = start;
  while (node) {
    if (node.getAttribute(TRANSIENT_ATTR) !== null) return null;
    const startRaw = node.getAttribute('data-md-block-start');
    const endRaw = node.getAttribute('data-md-block-end');
    if (startRaw !== null && endRaw !== null) {
      const blockStart = Number(startRaw);
      const blockEnd = Number(endRaw);
      if (
        Number.isSafeInteger(blockStart)
        && Number.isSafeInteger(blockEnd)
        && blockStart >= 0
        && blockEnd > blockStart
      ) {
        return { blockStart, blockEnd };
      }
      return null;
    }
    node = node.parentElement;
  }
  return null;
}

/** 合并 Range 首尾所属顶层块；缺少可信属性或倒置时拒绝生成写入锚点。 */
export function findSelectionBlockRange(
  start: SelectionBlockScanNode | null,
  end: SelectionBlockScanNode | null,
): SelectionBlockRange | null {
  const first = blockOffsets(start);
  const last = blockOffsets(end);
  if (!first || !last || first.blockStart > last.blockStart || first.blockEnd > last.blockEnd) {
    return null;
  }
  return { blockStart: first.blockStart, blockEnd: last.blockEnd };
}

// ── 块内渲染文本坐标（高亮 D3）───────────────────────────────────────────────
// 高亮的块内定位用**渲染后纯文本**坐标，不反算 Markdown 源码 offset：`**`、
// 链接、公式语法让源码与渲染文本长度不一致，反算既复杂又在页面重写后极易错位。

/** DOM 文本遍历所需的最小结构子集（真实 Node 与手搓假节点都满足）。 */
export interface TextScanNode {
  readonly nodeType: number;
  readonly textContent: string | null;
  readonly childNodes: ArrayLike<TextScanNode>;
  getAttribute?(name: string): string | null;
  /** 元素节点的 class；用于识别 KaTeX 的隐藏 MathML 子树。 */
  readonly className?: unknown;
}

const TEXT_NODE = 3;

/**
 * KaTeX 为无障碍与复制保留一份**不可见**的 MathML（含符号重复与 LaTeX 源码），
 * 它在 `textContent` 里，却不在读者眼里。高亮的块内坐标必须建立在**可见文本**上，
 * 否则存下的 quote 会变成 `Ax=bA\mathbf{x}=\mathbf{b}Ax=b` 这种既不可读、又依赖
 * KaTeX 内部结构的串（spec O6）。
 */
const HIDDEN_TEXT_CLASS = 'katex-mathml';

/**
 * 临时内容和重复的 MathML 不参与正文坐标计算。原题的折叠答案
 * （`[data-quiz-answer][hidden]`）仍保留在投影里，避免展开时改变高亮的 occurrence。
 * SVG 的 className 可能是 SVGAnimatedString，仅对字符串检查类名。
 */
export function isHiddenTextSubtree(node: TextScanNode): boolean {
  if (node.nodeType === TEXT_NODE) return false;
  if (node.getAttribute?.(TRANSIENT_ATTR) != null) return true;
  const cls = node.className;
  return typeof cls === 'string' && cls.split(/\s+/).includes(HIDDEN_TEXT_CLASS);
}

/** 块的正文文本，跳过临时内容和 KaTeX 隐藏的 MathML 子树。 */
export function visibleTextOf(root: TextScanNode): string {
  if (isHiddenTextSubtree(root)) return '';
  if (root.nodeType === TEXT_NODE) return root.textContent ?? '';
  let out = '';
  for (let i = 0; i < root.childNodes.length; i++) {
    out += visibleTextOf(root.childNodes[i]);
  }
  return out;
}

/**
 * Range 端点在块渲染文本中的字符偏移。
 * `container` 为文本节点时偏移即节点内偏移，为元素时按其前 `offset` 个子节点计。
 * `container` 不在 `block` 内（含 block 自身不可达）时返回 null。
 */
export function textOffsetInBlock(
  block: TextScanNode,
  container: TextScanNode,
  offset: number,
): number | null {
  let consumed = 0;
  let found: number | null = null;

  const walk = (node: TextScanNode): boolean => {
    // 隐藏子树既不贡献偏移，也不接受落点——容器落在里面时整体返回 null。
    if (isHiddenTextSubtree(node)) return false;
    if (node === container) {
      if (node.nodeType === TEXT_NODE) {
        found = consumed + Math.max(0, offset);
      } else {
        // 元素容器：偏移是子节点下标，累加其前 offset 个子节点的文本长度。
        let inner = 0;
        for (let i = 0; i < Math.min(offset, node.childNodes.length); i++) {
          inner += visibleTextOf(node.childNodes[i]).length;
        }
        found = consumed + inner;
      }
      return true;
    }
    if (node.nodeType === TEXT_NODE) {
      consumed += node.textContent?.length ?? 0;
      return false;
    }
    for (let i = 0; i < node.childNodes.length; i++) {
      if (walk(node.childNodes[i])) return true;
    }
    return false;
  };

  return walk(block) ? found : null;
}

/**
 * `quote` 在 `blockText` 中位于 `startOffset` 处的出现序号（0 起）。
 * 起点处文本与 quote 不符时返回 null——此时选区含非文本内容（如公式、图片），
 * 渲染文本坐标无法忠实表达它，调用方据此禁用高亮而不是存一个会错位的锚点。
 */
export function computeTextOccurrence(
  blockText: string,
  startOffset: number,
  quote: string,
): number | null {
  if (!quote || startOffset < 0 || startOffset + quote.length > blockText.length) return null;
  if (blockText.slice(startOffset, startOffset + quote.length) !== quote) return null;

  let occurrence = 0;
  let from = 0;
  while (from < startOffset) {
    const hit = blockText.indexOf(quote, from);
    if (hit < 0 || hit >= startOffset) break;
    occurrence += 1;
    from = hit + 1;
  }
  return occurrence;
}
