import { describe, it, expect } from 'vitest';
import {
  MAX_SELECTION_CONTEXT_CHARS,
  normalizeSelectionText,
  truncateForContext,
  selectionRefId,
  findNearestHeadingText,
  findSelectionBlockRange,
  textOffsetInBlock,
  computeTextOccurrence,
  visibleTextOf,
  type HeadingScanNode,
  type SelectionBlockScanNode,
  type TextScanNode,
} from '@/lib/selection-text';

/** 构造一个最小假节点，便于在 node 环境下测试标题扫描。 */
function node(
  tagName: string,
  opts: { text?: string; prev?: HeadingScanNode | null; parent?: HeadingScanNode | null } = {},
): HeadingScanNode {
  return {
    tagName,
    textContent: opts.text ?? null,
    previousElementSibling: opts.prev ?? null,
    parentElement: opts.parent ?? null,
  };
}

describe('normalizeSelectionText', () => {
  it('trims surrounding whitespace', () => {
    expect(normalizeSelectionText('  hello  ')).toBe('hello');
  });
  it('returns null for empty or whitespace-only', () => {
    expect(normalizeSelectionText('')).toBeNull();
    expect(normalizeSelectionText('   \n\t ')).toBeNull();
  });
});

describe('truncateForContext', () => {
  it('leaves short text unchanged', () => {
    expect(truncateForContext('short')).toBe('short');
  });
  it('leaves text at the limit unchanged', () => {
    const atMax = 'a'.repeat(MAX_SELECTION_CONTEXT_CHARS);
    expect(truncateForContext(atMax)).toBe(atMax);
  });
  it('truncates and appends an ellipsis past the limit', () => {
    const long = 'a'.repeat(MAX_SELECTION_CONTEXT_CHARS + 500);
    const out = truncateForContext(long);
    expect(out.length).toBe(MAX_SELECTION_CONTEXT_CHARS + 1);
    expect(out.endsWith('…')).toBe(true);
  });
});

describe('selectionRefId', () => {
  it('is deterministic for the same text', () => {
    expect(selectionRefId('hello world')).toBe(selectionRefId('hello world'));
  });
  it('differs for different text', () => {
    expect(selectionRefId('a')).not.toBe(selectionRefId('b'));
  });
  it('is prefixed with sel-', () => {
    expect(selectionRefId('x').startsWith('sel-')).toBe(true);
  });
});

describe('findNearestHeadingText', () => {
  it('returns the nearest preceding heading among siblings', () => {
    const h2 = node('H2', { text: 'Topic' });
    const p = node('P', { text: 'body', prev: h2 });
    expect(findNearestHeadingText(p)).toBe('Topic');
  });
  it('climbs ancestors when no sibling heading exists', () => {
    const h1 = node('H1', { text: 'Title' });
    const article = node('ARTICLE', { prev: null });
    // section <div> sits after the <h1>; the <p> lives inside it.
    const section = node('DIV', { prev: h1, parent: article });
    const p = node('P', { text: 'deep', prev: null, parent: section });
    expect(findNearestHeadingText(p)).toBe('Title');
  });
  it('returns null when there is no heading anywhere', () => {
    const p = node('P', { text: 'lonely' });
    expect(findNearestHeadingText(p)).toBeNull();
  });
  it('returns null for an empty-text heading', () => {
    const h2 = node('H2', { text: '  ' });
    const p = node('P', { prev: h2 });
    expect(findNearestHeadingText(p)).toBeNull();
  });
  it('returns null for a null start node', () => {
    expect(findNearestHeadingText(null)).toBeNull();
  });
});

function blockNode(
  attrs: Record<string, string> = {},
  parentElement: SelectionBlockScanNode | null = null,
): SelectionBlockScanNode {
  return {
    parentElement,
    getAttribute: (name) => attrs[name] ?? null,
  };
}

describe('findSelectionBlockRange', () => {
  it('从 Range 两端向上找到顶层块，并合并为完整连续范围', () => {
    const startBlock = blockNode({
      'data-md-block-start': '10',
      'data-md-block-end': '24',
    });
    const endBlock = blockNode({
      'data-md-block-start': '30',
      'data-md-block-end': '48',
    });

    expect(findSelectionBlockRange(
      blockNode({}, startBlock),
      blockNode({}, endBlock),
    )).toEqual({ blockStart: 10, blockEnd: 48 });
  });

  it('同一块选区返回该块完整范围', () => {
    const block = blockNode({
      'data-md-block-start': '4',
      'data-md-block-end': '19',
    });
    expect(findSelectionBlockRange(blockNode({}, block), blockNode({}, block)))
      .toEqual({ blockStart: 4, blockEnd: 19 });
  });

  it('缺少块属性或首尾倒置时 fail closed', () => {
    const valid = blockNode({
      'data-md-block-start': '20',
      'data-md-block-end': '30',
    });
    const earlier = blockNode({
      'data-md-block-start': '2',
      'data-md-block-end': '10',
    });
    expect(findSelectionBlockRange(blockNode(), valid)).toBeNull();
    expect(findSelectionBlockRange(valid, earlier)).toBeNull();
  });
});

// ── 块内渲染文本坐标（高亮）─────────────────────────────────────────────────

/** 构造最小文本扫描节点：元素传 children，文本节点传 text。 */
function el(children: TextScanNode[]): TextScanNode {
  return { nodeType: 1, textContent: children.map((c) => c.textContent ?? '').join(''), childNodes: children };
}
function txt(text: string): TextScanNode {
  return { nodeType: 3, textContent: text, childNodes: [] };
}

describe('textOffsetInBlock', () => {
  it('单个文本节点：偏移原样返回', () => {
    const t = txt('切线空间由 TBN 基定义');
    expect(textOffsetInBlock(el([t]), t, 6)).toBe(6);
  });

  it('跨多个文本节点：累加在先的文本长度（含 inline 元素）', () => {
    const a = txt('切线空间由 ');
    const strongInner = txt('TBN 基');
    const b = txt('定义。');
    const block = el([a, el([strongInner]), b]);
    expect(textOffsetInBlock(block, strongInner, 0)).toBe(6);
    expect(textOffsetInBlock(block, b, 1)).toBe(6 + 5 + 1); // 'TBN 基' 为 5 字符
  });

  it('容器是元素时：偏移按其前 offset 个子节点的文本长度计', () => {
    const a = txt('abc');
    const b = txt('de');
    const block = el([a, b]);
    expect(textOffsetInBlock(block, block, 1)).toBe(3);
    expect(textOffsetInBlock(block, block, 2)).toBe(5);
  });

  it('容器不在块内 → null', () => {
    const outside = txt('别处');
    expect(textOffsetInBlock(el([txt('abc')]), outside, 0)).toBeNull();
  });
});

describe('computeTextOccurrence', () => {
  const text = '重复词开头，中间重复词，末尾重复词。';

  it('首次出现 → 0', () => {
    expect(computeTextOccurrence(text, 0, '重复词')).toBe(0);
  });

  it('第二次出现 → 1', () => {
    expect(computeTextOccurrence(text, text.indexOf('重复词', 1), '重复词')).toBe(1);
  });

  it('第三次出现 → 2', () => {
    expect(computeTextOccurrence(text, text.lastIndexOf('重复词'), '重复词')).toBe(2);
  });

  it('起点处文本与 quote 不符 → null（选区含非文本节点等）', () => {
    expect(computeTextOccurrence(text, 1, '重复词')).toBeNull();
  });

  it('空 quote 或负偏移 → null', () => {
    expect(computeTextOccurrence(text, 0, '')).toBeNull();
    expect(computeTextOccurrence(text, -1, '重复词')).toBeNull();
  });
});

// ── 可见文本投影（跳过 KaTeX 隐藏的 MathML 份）───────────────────────────────

function katexLike(visible: string): TextScanNode {
  // KaTeX 结构：.katex > .katex-mathml（隐藏，含符号 + LaTeX 源码）+ .katex-html（可见）
  const mathml: TextScanNode = {
    nodeType: 1, className: 'katex-mathml', childNodes: [txt(visible), txt('\\LaTeX{source}')],
    textContent: visible + '\\LaTeX{source}',
  };
  const html: TextScanNode = {
    nodeType: 1, className: 'katex-html', childNodes: [txt(visible)], textContent: visible,
  };
  return { nodeType: 1, className: 'katex', childNodes: [mathml, html], textContent: mathml.textContent! + visible };
}

describe('visibleTextOf', () => {
  it('普通块与 textContent 一致', () => {
    expect(visibleTextOf(el([txt('abc'), el([txt('de')])]))).toBe('abcde');
  });

  it('跳过 .katex-mathml 子树，只保留可见的一份公式文本', () => {
    const block = el([txt('形如 '), katexLike('Ax=b'), txt(' 的方程')]);
    expect(visibleTextOf(block)).toBe('形如 Ax=b 的方程');
  });
});

describe('textOffsetInBlock 在可见投影上', () => {
  it('公式之后的偏移不计入隐藏份', () => {
    const after = txt(' 的方程');
    const block = el([txt('形如 '), katexLike('Ax=b'), after]);
    expect(textOffsetInBlock(block, after, 0)).toBe('形如 Ax=b'.length);
  });

  it('容器落在隐藏子树内 → null', () => {
    const k = katexLike('Ax=b');
    const hiddenText = k.childNodes[0].childNodes[0];
    expect(textOffsetInBlock(el([k]), hiddenText, 0)).toBeNull();
  });
});

describe('visibleTextOf 的隐藏判据边界', () => {
  it('可切换显示的内容（quiz 折叠答案）**计入**投影', () => {
    // 刻意如此：quiz 答案用 `hidden` 属性切换，文本始终在 DOM 里。若把它排除，
    // 读者一点「显示答案」投影就变长，同一高亮的 occurrence 随之失效、色带错位。
    // 只有 KaTeX 的 MathML 镜像才该跳过——它永久不可见，且是同一段文本的重复。
    const answer: TextScanNode = {
      nodeType: 1,
      className: '',
      hidden: true,
      childNodes: [txt('答案文本')],
      textContent: '答案文本',
    } as TextScanNode;
    const block = el([txt('问题？'), answer]);
    expect(visibleTextOf(block)).toBe('问题？答案文本');
  });

  it('className 不是字符串（SVG 的 SVGAnimatedString）时不抛错，按可见处理', () => {
    const svgLike = {
      nodeType: 1,
      className: { baseVal: 'katex-mathml', animVal: 'katex-mathml' },
      childNodes: [txt('svg 文本')],
      textContent: 'svg 文本',
    } as unknown as TextScanNode;
    expect(visibleTextOf(el([svgLike]))).toBe('svg 文本');
  });
});
