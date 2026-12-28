import katex from 'katex';
import { createDocument } from '@mixmark-io/domino';
import { isHiddenElement } from './html-tags';
import { hasSourceBody } from '../source-decoding';

/** MathML 只转换结构明确的运算，其他表达式保留元素层级和数学属性。 */
const skip = new Set(['annotation', 'annotation-xml']);
const texEncoding = /^(?:application|text)\/(?:x-)?(?:la)?tex$/i;
const layoutAttributes = ['linethickness', 'open', 'close', 'separators', 'notation', 'mathvariant', 'accent', 'rowspan', 'columnspan'];

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function structure(node: Element): string {
  const tag = node.localName;
  if (isHiddenElement(node) || skip.has(tag)) return '';
  if (tag === 'semantics') {
    const body = semanticBody(node);
    if (body?.localName === 'annotation') return escapeXml(body.textContent!.trim());
    return body ? structure(body) : '';
  }
  if (!/^m[a-z]+$/.test(tag)) return '';
  let attributes = '';
  for (const key of layoutAttributes) {
    const value = node.getAttribute(key);
    if (value !== null) attributes += ` ${key}="${escapeXml(value)}"`;
  }
  const contents = Array.from(node.childNodes, child => {
    if (child.nodeType === 3) return escapeXml(child.textContent ?? '');
    return child.nodeType === 1 ? structure(child as Element) : '';
  });
  return `<${tag}${attributes}>${contents.join('')}</${tag}>`;
}

function scriptBase(node: Element, text: string): string {
  return ['mi', 'mo', 'mn'].includes(node.localName) ? text : '{' + text + '}';
}

/** 选择同一个有效表达式做完整性检查和取文，避免两个副本互相遮盖。 */
function semanticBody(node: Element): Element | undefined {
  const children = Array.from(node.children).filter(child => !isHiddenElement(child));
  return children.find(child => child.localName === 'annotation'
    && texEncoding.test(child.getAttribute('encoding') ?? '')
    && !child.children.length && hasSourceBody(child.textContent ?? ''))
    ?? children.find(child => !skip.has(child.localName));
}

function isSpacing(node: Element) {
  if (node.localName === 'mtext') return /^\s+$/u.test(node.textContent ?? '');
  if (node.localName !== 'mspace' && node.localName !== 'mpadded') return false;
  const width = node.getAttribute('width')?.trim();
  return !!width && !/^[-+]?0+(?:\.0+)?(?:[a-z]+|%)?$/i.test(width);
}

// MathML 的文字节点只表达字面符号。可信 TeX 注解在语义分支直接返回，不做二次转义。
function texLiteral(value: string) {
  return value.replace(/[\\%#&_$~^{}]/g, symbol => {
    if (symbol === '\\') return '\\backslash{}';
    if (symbol === '~') return '\\text{\\textasciitilde}';
    if (symbol === '^') return '\\text{\\textasciicircum}';
    return '\\' + symbol;
  });
}

function expression(node: Element): string {
  const tag = node.localName;
  if (isHiddenElement(node) || skip.has(tag)) return '';
  const children = Array.from(node.children);
  // 占位不是操作数，但不能把两侧的数值合并。只保留间隔，不包含不可见的原始值。
  if (tag === 'mspace') return isSpacing(node) ? '\\,' : '';
  if (tag === 'mpadded' && !hasSourceBody(visibleFormulaText(node))) {
    const space = node.hasAttribute('width') ? isSpacing(node) : children.some(isSpacing);
    return space ? '\\,' : '';
  }
  if (tag === 'semantics') {
    const body = semanticBody(node);
    if (body?.localName === 'annotation') return body.textContent!.trim();
    return body ? expression(body) : '';
  }
  if (node.hasAttribute('mathvariant')) {
    const text = node.textContent?.trim() ?? '';
    if (node.getAttribute('mathvariant') === 'bold' && !children.length && /^[a-zA-Z0-9]+$/.test(text)) {
      return '\\mathbf{' + text + '}';
    }
    return structure(node);
  }
  if (['math', 'mrow', 'mi', 'mo', 'mn', 'mtext', 'ms', 'mstyle', 'msqrt'].includes(tag)) {
    const content = Array.from(node.childNodes, child => {
      if (child.nodeType === 3) return texLiteral(child.textContent ?? '');
      return child.nodeType === 1 ? expression(child as Element) : '';
    }).join('');
    if (tag === 'mtext') return content.replace(/\s+/gu, '\\,');
    const value = content.trim();
    return tag === 'msqrt' ? '\\sqrt{' + value + '}' : value;
  }
  // 无分数线的上下排列也可能是组合数，不能推断为除法。
  if (tag === 'mfrac' && node.hasAttribute('linethickness')) return structure(node);
  if (children.length === 2 && ['mfrac', 'mroot', 'msub', 'msup'].includes(tag)) {
    const [base, arg] = children.map(expression);
    if (tag === 'mfrac') return '\\frac{' + base + '}{' + arg + '}';
    if (tag === 'mroot') return '\\sqrt[' + arg + ']{' + base + '}';
    return arg ? scriptBase(children[0], base) + (tag === 'msup' ? '^' : '_') + '{' + arg + '}' : base;
  }
  if (tag === 'msubsup' && children.length === 3) {
    const [base, sub, sup] = children.map(expression);
    if (!sub && !sup) return base;
    return scriptBase(children[0], base) + (sub ? '_{' + sub + '}' : '') + (sup ? '^{' + sup + '}' : '');
  }
  return structure(node);
}

/** 缺失操作数向外层传播。公式左侧的变量和等号不能证明右侧分式完整。 */
function mathContent(node: Node, paired: boolean): 'empty' | 'complete' | 'incomplete' | 'operator' {
  if (node.nodeType === 3) {
    const value = node.textContent ?? '';
    if (!hasSourceBody(value)) return 'empty';
    // 排版空格和空分组不能充当运算符右侧的值。无可见副本时原样保留。
    if (paired && /^[\s.,;:，。；：、!?！？]+$/.test(value)) return 'empty';
    return paired && /[=+\u2212×÷⋅*/<>≤≥≠≈∈∉±→-][\s.,;:，。；：、!?！？]*$/u.test(value) ? 'operator' : 'complete';
  }
  if (node.nodeType !== 1) return 'empty';
  const element = node as Element;
  const tag = element.localName;
  if (tag === 'annotation-xml') return 'empty';
  // 有可见副本时不能仅凭剩余的运算符或部分数字判定这一份内容完整。
  if (isHiddenElement(element)) {
    return paired && !skip.has(tag) && hasSourceBody(element.textContent ?? '')
      ? 'incomplete' : 'empty';
  }
  if (tag === 'annotation' && !texEncoding.test(element.getAttribute('encoding') ?? '')) return 'empty';
  if (tag === 'semantics') {
    const body = semanticBody(element);
    // 完整 TeX 会用 KaTeX 独立核对，星号等源码字符不能当作末尾缺失操作数。
    if (body?.localName === 'annotation') return 'complete';
    const content = body ? mathContent(body, paired) : 'empty';
    return paired && content === 'empty' ? 'incomplete' : content;
  }
  if (['mfrac', 'mroot', 'msub', 'msup', 'msubsup', 'munder', 'mover', 'munderover'].includes(tag)) {
    const arity = ['msubsup', 'munderover'].includes(tag) ? 3 : 2;
    if (element.children.length !== arity) return 'incomplete';
    const optionalScripts = !paired && ['msub', 'msup', 'msubsup'].includes(tag);
    return Array.from(element.children).every((child, i) => {
      const part = mathContent(child, paired);
      return part === 'complete' || (optionalScripts && i > 0 && part === 'empty');
    }) ? 'complete' : 'incomplete';
  }
  const parts = Array.from(element.childNodes, child => mathContent(child, paired)).filter(part => part !== 'empty');
  if (parts.includes('incomplete')) return 'incomplete';
  if (parts.length) return parts[parts.length - 1];
  return tag === 'msqrt' || (paired && (tag === 'mn' || tag === 'mi')) ? 'incomplete' : 'empty';
}

function visibleFormulaText(node: Node): string {
  if (node.nodeType === 3) return node.textContent ?? '';
  if (node.nodeType !== 1 || isHiddenElement(node as Element)) return '';
  if (skip.has((node as Element).localName)) return '';
  return Array.from(node.childNodes, visibleFormulaText).join('');
}

const layouts = '.mfrac, .msupsub, .sqrt, .mtable, .vlist-t, .vlist, svg';

function layoutOf(root: Element) {
  // 字符相同也可能有不同的层级、字体和位置。箭头等符号还需比较 SVG 路径和几何属性。
  const result: unknown[] = [];
  function visit(node: Node) {
    if (node.nodeType === 3) {
      const value = (node.textContent ?? '').normalize('NFC').replace(/\u200b/g, '');
      if (value) result.push(value);
      return;
    }
    if (node.nodeType !== 1 || isHiddenElement(node as Element)) return;
    const el = node as Element;
    const blank = el.classList.contains('mspace') || (el.classList.contains('smash')
      && el.querySelector('.mspace') && !el.querySelector('svg'));
    if (blank && !hasSourceBody(el.textContent ?? '')) {
      // 透明占位转换后的可见宽度不详，按正间隔比较。保留零宽和负间距的区别。
      const margin = el.getAttribute('style')?.match(/margin-right\s*:\s*([-+.\d]+)/i)?.[1];
      result.push(['mspace', margin === undefined ? 1 : Math.sign(Number(margin))]);
      return;
    }
    // x^2 与 x^{2} 只差一层无样式的普通分组，不改变字号、位置或运算符。
    if (!el.hasAttribute('style') && el.childNodes.length === 1 && el.firstElementChild?.classList.contains('mord')
      && el.classList.contains('mord') && Array.from(el.classList).every(name => name === 'mord' || name === 'mtight')) {
      visit(el.firstElementChild);
      return;
    }
    const svg = el.namespaceURI === 'http://www.w3.org/2000/svg';
    const attrs = svg
      ? Array.from(el.attributes, a => [a.name, a.value.trim()]).sort(([a], [b]) => a.localeCompare(b))
      : el.getAttribute('style')?.trim().replace(/\s+/g, ' ').replace(/ ?([:;]) ?/g, '$1').replace(/;$/, '');
    result.push([el.localName, Array.from(el.classList).sort(), attrs]);
    for (let child = node.firstChild; child; child = child.nextSibling) visit(child);
    result.push(null);
  }
  visit(root);
  return JSON.stringify(result);
}

/** 用本地 KaTeX 核对注解生成的可见字符与排版结构。不依赖命令名与变量名碰巧相同。 */
function matchesTypeset(formula: string, other: Element, displayMode: boolean, logical?: Element): boolean {
  try {
    const html = katex.renderToString(formula, {
      output: logical ? 'htmlAndMathml' : 'html', displayMode, throwOnError: true, trust: false, strict: 'ignore', maxExpand: 1000, maxSize: 100,
    });
    const doc = createDocument(html);
    const rendered = doc.querySelector('.katex-html');
    if (!rendered) return false;
    // 精简副本没有完整排版树。此时即使是普通空格，也不能忽略两个数值之间的分隔。
    if (!other.querySelector('.base, ' + layouts)) {
      const linear = (el: Element) => visibleFormulaText(el).normalize('NFC').replace(/\u200b/g, '').trim();
      if (other.querySelector('br, .mspace, sup, sub') || linear(rendered) !== linear(other)) return false;
      if (!logical) return true;
      // 精简副本不能仅凭相同数位证明指数、分式或字距。只有两棵树分别证明不同的
      // 逻辑顺序和排版顺序时，才用注解恢复分母先于分子的排版。
      const math = doc.querySelector('math');
      return !!math && linear(logical) !== linear(other) && linear(math) === linear(logical);
    }
    // TeX 文本里的不换行空格也是读数边界。完整布局中的普通排版空白由逐节点比较核对。
    const text = (el: Element) => visibleFormulaText(el).normalize('NFC').replace(/[ \t\n\r\f\u200b]/g, '');
    if (text(rendered) !== text(other)) return false;
    return layoutOf(rendered) === layoutOf(other);
  } catch {
    return false;
  }
}

/** 原生展示树有空操作数时，注解只能补空位，不能修改任何已知数字、变量或运算结构。 */
function compatibleCompletion(body: Element, annotation: string): boolean {
  function unwrap(el: Element): Element {
    while (el.localName === 'mrow' && !el.attributes.length && el.children.length === 1
      && !Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent?.trim())) {
      el = el.children[0];
    }
    return el;
  }
  function matches(original: Element, supplied: Element): boolean {
    const a = unwrap(original), b = unwrap(supplied);
    if (isHiddenElement(a) || (a.localName === 'mrow' && !a.children.length && !a.textContent?.trim())) {
      return mathContent(b, false) === 'complete' && hasSourceBody(visibleFormulaText(b));
    }
    if (a.localName !== b.localName || a.children.length !== b.children.length
      || layoutAttributes.some(key => a.getAttribute(key) !== b.getAttribute(key))) return false;
    const text = (el: Element) => Array.from(el.childNodes, n => n.nodeType === 3 ? n.textContent : '').join('').trim().normalize('NFC');
    return text(a) === text(b) && Array.from(a.children).every((el, i) => matches(el, b.children[i]));
  }
  try {
    const html = katex.renderToString(annotation, {
      output: 'mathml', throwOnError: true, trust: false, strict: 'ignore', maxExpand: 1000, maxSize: 100,
    });
    const expression = createDocument(html).querySelector('math > semantics')?.firstElementChild;
    return !!expression && matches(body, expression);
  } catch {
    return false;
  }
}

function readMath(node: Element): string {
  if (isHiddenElement(node)) return '';
  const other = node.closest('.katex-mathml')?.parentElement?.querySelector('.katex-html');
  const visible = other ? visibleFormulaText(other) : '';
  const paired = hasSourceBody(visible) || !!other?.querySelector('svg');
  const display = node.getAttribute('display') === 'block';
  const marker = display ? '$$' : '$';
  // 没有独立的可见副本时，从内向外按原生展示树取值。仅在展示树不完整时使用替代注解。
  if (!paired) {
    for (const semantics of Array.from(node.querySelectorAll('semantics')).reverse()) {
      const parts = Array.from(semantics.children);
      // 被明确隐藏的直接子项与嵌套在空行内的子项相同，不能当作从未提供展示树。
      const body = parts.find(child => !skip.has(child.localName));
      // 展示树既可能有正常数据，也可能明确仅作占位。注解只用于补全残缺运算或缺席的展示树。
      if (body && (mathContent(body, false) !== 'incomplete' || !hasSourceBody(visibleFormulaText(body)))) {
        for (const child of parts) if (skip.has(child.localName)) child.remove();
      } else if (body) {
        const replacement = semanticBody(semantics);
        if (replacement?.localName === 'annotation' && !compatibleCompletion(body, replacement.textContent ?? '')) {
          throw new Error('网页公式的注解与可见操作数不符，无法可靠补全。请核对公式原文。');
        }
      }
    }
  }
  const read = (tree: Element) => mathContent(tree, paired) === 'complete' ? expression(tree) : '';
  let formula = read(node);
  if (paired && other) {
    if (node.querySelector('annotation')) {
      const compact = !other.querySelector('.base, ' + layouts);
      if (!compact && formula && matchesTypeset(formula, other, display)) return marker + formula + marker;
      // 注解可能损坏。重新读取展示树，避免注解把原本完整的分子、分母或变量遮掉。
      const presentation = node.cloneNode(true) as Element;
      for (const annotation of Array.from(presentation.querySelectorAll('annotation'))) annotation.remove();
      const direct = read(presentation);
      if (compact && direct && matchesTypeset(direct, other, display)) return marker + direct + marker;
      if (compact && formula && matchesTypeset(formula, other, display, presentation)) return marker + formula + marker;
      if (compact) return '';
      formula = direct;
    }
    // 线性式也可能丢失负号、小数点或交换了操作数。只有完整排版相符时才隐藏可见副本。
    if (!formula || !matchesTypeset(formula, other, display)) return '';
  }
  if (!formula && hasSourceBody(visibleFormulaText(node))) {
    throw new Error('网页公式缺少操作数，无法可靠读取。请检查原文或提供含 TeX 公式的版本。');
  }
  // 只有原件未提供展示树时才使用 alttext，不能让空白、占位或隐藏的内容重新出现。
  if (!formula && !node.children.length) formula = node.getAttribute('alttext') ?? '';
  return hasSourceBody(formula) ? marker + formula + marker : '';
}

function hiddenInDocument(node: Element) {
  for (let current: Element | null = node; current; current = current.parentElement) {
    if (isHiddenElement(current)) return true;
  }
  return false;
}

/** 在 Turndown 折叠空白和转义 Markdown 之前保护原有 TeX，不处理代码示例或已经排版的公式。 */
function preserveDelimitedText(parent: Element) {
  for (const node of Array.from(parent.childNodes)) {
    if (node.nodeType === 1) {
      const child = node as Element;
      if (!isHiddenElement(child) && !['math', 'pre', 'code', 'svg'].includes(child.localName)
        && !child.classList.contains('katex-html')) preserveDelimitedText(child);
      continue;
    }
    if (node.nodeType !== 3) continue;
    const text = node.textContent ?? '';
    if (!/[$\\]/.test(text)) continue;
    // 各种定界符分别配对。单价中的 $、未闭合的左括号等不能屏蔽后面的完整公式。
    const pending = new Map<string, number>();
    const lastDollar = new Map<string, number>();
    const spans: Array<{ start: number; end: number }> = [];
    function cover(start: number, end: number) {
      // 嵌套的定界符只写一次，公式内侧的空格、反斜杠和换行都属于原文。
      while (spans.length && spans.at(-1)!.end > start) {
        const previous = spans.pop()!;
        start = Math.min(start, previous.start);
        end = Math.max(end, previous.end);
      }
      spans.push({ start, end });
    }
    for (const match of text.matchAll(/\\[\\$()[\]]|\$+/g)) {
      const symbol = match[0];
      const start = pending.get(symbol);
      if (start !== undefined) {
        cover(start, match.index + symbol.length);
        pending.delete(symbol);
        if (symbol[0] === '$') lastDollar.set(symbol, match.index);
      } else if (symbol === '\\(') pending.set('\\)', match.index);
      else if (symbol === '\\[') pending.set('\\]', match.index);
      else if (symbol[0] === '$') pending.set(symbol, match.index);
    }
    // 奇数个美元标记可能以单价开头。歧义区间同样保持字面符号，不猜哪一个标记属于价格。
    for (const [symbol, index] of pending) {
      const last = lastDollar.get(symbol);
      if (last !== undefined) cover(last, index + symbol.length);
    }
    let cursor = 0;
    for (const { start, end } of spans) {
      if (start > cursor) parent.insertBefore(parent.ownerDocument.createTextNode(text.slice(cursor, start)), node);
      parent.insertBefore(formulaNode(parent.ownerDocument, text.slice(start, end)), node);
      cursor = end;
    }
    if (cursor) node.nodeValue = text.slice(cursor);
  }
}

/** 公式值是纯文本。preformattedCode 避免改写间距或把公式当作 HTML 解释。 */
function formulaNode(doc: Document, text: string) {
  const math = doc.createElement('math');
  const literal = doc.createElement('code');
  literal.textContent = text;
  math.appendChild(literal);
  return math;
}

/** 先在原始 DOM 上选择公式，再交给 Turndown。保留注解里的换行，避免 TeX 行注释吞掉后文。 */
export function prepareHtmlMath(root: Element) {
  const formulas = new Map<Element, string>();
  for (const node of Array.from(root.querySelectorAll('math'))) {
    if (hiddenInDocument(node)) continue;
    const other = node.closest('.katex-mathml')?.parentElement?.querySelector('.katex-html');
    // 排版副本只包含空白时仍能判定没有正文，不可回退到携带隐藏值的注解。
    if (other && !hiddenInDocument(other) && other.querySelector('.base, .mspace')
      && !other.querySelector('svg') && !hasSourceBody(visibleFormulaText(other))) {
      node.parentNode?.replaceChild(node.ownerDocument.createTextNode(' '), node);
      other.remove();
    } else {
      formulas.set(node, readMath(node));
    }
  }
  for (const node of Array.from(root.querySelectorAll('.katex-html'))) {
    if (hiddenInDocument(node)) continue;
    const other = node.parentElement?.querySelector('.katex-mathml math');
    if (other && formulas.get(other)) node.setAttribute('hidden', '');
    // 竖直定位的分母可能出现在分子之前，串接纯文本会构造错误的数字。
    else if (node.querySelector('svg') || (node.querySelector(layouts) && hasSourceBody(visibleFormulaText(node)))) {
      throw new Error('网页公式缺少完整的数学内容，无法可靠还原排版。请检查原文或提供含 TeX 公式的版本。');
    } else {
      const simple = !node.querySelector('.base');
      for (const gap of Array.from(node.querySelectorAll('.mspace'))) {
        if (simple && !gap.textContent) {
          const margin = gap.getAttribute('style')?.match(/margin-right\s*:\s*([-+.\d]+)/i)?.[1];
          if (margin === undefined || Number(margin) > 0) gap.textContent = ' ';
          continue;
        }
        // 普通运算符周围也有排版间距，只对会连写数字的空位显式分隔。
        if (!gap.textContent && /\p{N}$/u.test(gap.previousSibling?.textContent ?? '')
          && /^[.,]?\p{N}/u.test(gap.nextSibling?.textContent ?? '')) gap.textContent = ' ';
      }
    }
  }
  for (const [node, value] of formulas) {
    if (!value && Array.from(node.querySelectorAll('mspace, mtext, mpadded')).some(isSpacing)) {
      // 整个公式都用于占位时保留前后词界。空白节点本身不构成正文。
      node.parentNode?.replaceChild(node.ownerDocument.createTextNode(' '), node);
      continue;
    }
    if (value) node.parentNode?.replaceChild(formulaNode(node.ownerDocument, value), node);
    else node.textContent = '';
  }
  preserveDelimitedText(root);
}
