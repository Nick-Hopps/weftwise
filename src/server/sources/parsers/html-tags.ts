import { ident, lexer, parse, type CssNode } from 'css-tree';

const svgDefinitions = new Set(['defs', 'symbol', 'desc', 'metadata', 'title', 'clipPath', 'mask', 'pattern',
  'marker', 'filter', 'linearGradient', 'radialGradient']);

/** 只采信 HTML 语义和内联声明，不加载外部样式或运行脚本。 */
export function isHiddenElement(node: Element): boolean {
  return node.hasAttribute('hidden')
    || (node.localName === 'input' && node.getAttribute('type')?.toLowerCase() === 'hidden')
    || (node.namespaceURI === 'http://www.w3.org/2000/svg' && svgDefinitions.has(node.localName))
    || ['script', 'style', 'template', 'noscript', 'datalist', 'mphantom', 'rp'].includes(node.localName);
}

const paintFields = ['fill', 'stroke', 'fill-opacity', 'stroke-opacity', 'stroke-width'] as const;
type Paint = Record<typeof paintFields[number], string>;
const initialPaint: Paint = { fill: 'black', stroke: 'none', 'fill-opacity': '1', 'stroke-opacity': '1', 'stroke-width': '1' };
const viewportFields = ['width', 'height', 'min-width', 'min-height', 'max-width', 'max-height', 'overflow'];
const properties = [
  ...viewportFields, 'margin-left', 'margin-right', 'padding-left', 'padding-right',
  'border-left-width', 'border-left-style', 'border-right-width', 'border-right-style',
  'display', 'flex-direction', 'column-gap', 'border-spacing', 'white-space-collapse', 'visibility', 'content-visibility',
  'opacity', 'color', 'font-size', ...paintFields,
];
const lineStyles = new Set(['solid', 'dotted', 'dashed', 'double', 'groove', 'ridge', 'inset', 'outset']);
const blockElements = new Set([
  'html', 'body', 'main', 'section', 'article', 'aside', 'div', 'p', 'header', 'footer', 'nav',
  'figure', 'figcaption', 'details', 'summary', 'dialog', 'legend', 'li', 'ul', 'ol', 'dl', 'dd', 'dt', 'blockquote', 'pre',
  'address', 'form', 'fieldset', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
]);

/** 只识别合法颜色值中明确为零的透明通道，不能把蓝色通道的 0 当成透明度。 */
function zeroAlpha(token: CssNode | null): boolean {
  if (token?.type === 'Hash') return /^(?:...0|......00)$/.test(token.value);
  if (token?.type !== 'Function') return false;
  const values = token.children.toArray();
  const alpha = values.at(-1);
  const divider = values.at(-2);
  if (divider?.type !== 'Operator' || !(divider.value === '/' || (divider.value === ',' && values.length === 7))) return false;
  return (alpha?.type === 'Number' || alpha?.type === 'Percentage') && Number(alpha.value) <= 0;
}

function defaultDisplay(tag: string) {
  if (tag === 'td' || tag === 'th') return 'table-cell';
  if (tag === 'li') return 'list-item';
  return blockElements.has(tag) ? 'block' : 'inline';
}

function inlineVisibility(style: string, tag: string, parentDisplay = 'inline') {
  const declarations = parse(style, { context: 'declarationList' });
  const values = new Map<string, { important: boolean; value: string }>();
  if (declarations.type === 'DeclarationList') declarations.children.forEach(declaration => {
    if (declaration.type !== 'Declaration' || declaration.value.type !== 'Value') return;
    let property = ident.decode(declaration.property).toLowerCase();
    const edge = /^(margin|padding)(?:-(left|right|inline(?:-start|-end)?))?$/.exec(property);
    const border = /^border(?:-(left|right|inline(?:-start|-end)?))?(?:-(style|width))?$/.exec(property);
    if (!edge && !border && property !== 'white-space' && !properties.includes(property) && property !== 'all' && property !== 'font' && property !== 'flex-flow' && property !== 'gap') return;
    const priority = declaration.important;
    if (typeof priority === 'string' && ident.decode(priority).toLowerCase() !== 'important') return;
    for (const token of declaration.value.children) {
      if (token.type === 'Identifier') token.name = ident.decode(token.name).toLowerCase();
    }
    const match = lexer.matchProperty(property, declaration.value);
    if (match.error) return;
    const save = (key: string, value: string) => {
      if (priority || !values.get(key)?.important) values.set(key, { important: !!priority, value });
    };
    if (property === 'white-space') {
      const modes = declaration.value.children.toArray().map(t => t.type === 'Identifier' && t.name);
      const explicit = modes.find(v => v && /^(?:preserve|preserve-breaks|break-spaces|inherit|unset)$/.test(v));
      save('white-space-collapse', explicit || (modes.includes('pre-line') ? 'preserve-breaks'
        : modes.includes('pre') || modes.includes('pre-wrap') ? 'preserve' : 'collapse'));
      return;
    }
    if (edge || border) {
      // 物理边距按上右下左展开。逻辑边距按原文的行首和行尾处理，保留各边的声明优先级。
      const side = edge?.[2] ?? border?.[1];
      const tokens = declaration.value.children.toArray();
      const [first, second = first, , fourth = second] = tokens;
      const size = (node: CssNode) => node.type === 'Dimension' || node.type === 'Percentage' ? node.value : '0';
      const width = (node: CssNode) => node.type === 'Identifier' ? '1' : size(node);
      const style = (node: CssNode) => node.type === 'Identifier' && lineStyles.has(node.name);
      function apply(dir: string, token: CssNode) {
        const key = 'border-' + dir;
        if (edge) save(edge[1] + '-' + dir, size(token));
        else if (border?.[2] === 'style') save(key + '-style', style(token) ? 'line' : 'none');
        else if (border?.[2] === 'width') save(key + '-width', width(token));
        else {
          // 简写省略样式时没有边框，省略宽度时用非零的默认宽度。透明边框仍留空间。
          const length = tokens.find(t => t.type === 'Dimension' || t.type === 'Number');
          save(key + '-style', tokens.some(style) ? 'line' : 'none');
          save(key + '-width', length ? width(length) : '1');
        }
      }
      if (side !== 'right' && side !== 'inline-end') apply('left', side ? first : fourth);
      if (side !== 'left' && side !== 'inline-start') apply('right', second);
      return;
    }
    let first = declaration.value.children.first;
    if (property === 'gap') {
      // 单值同时设置行列间距，双值中的第二项是列间距。
      property = 'column-gap';
      first = declaration.value.children.last;
    }
    if (property === 'flex-flow') {
      property = 'flex-direction';
      first = declaration.value.children.toArray().find(t => t.type === 'Identifier'
        && /^(?:column|row)(?:-reverse)?$/.test(t.name)) ?? declaration.value.children.first;
    }
    if (property === 'font') {
      // 简写可能含字重、字号和行高，按 CSS 语法区分其中的数值。
      property = 'font-size';
      if ('isProperty' in match && typeof match.isProperty === 'function') {
        for (const token of declaration.value.children) {
          if (match.isProperty(token, 'font-size')) { first = token; break; }
        }
      }
    }
    const relativeSize = property === 'font-size' && (first?.type === 'Percentage'
      || (first?.type === 'Dimension' && /^(?:em|ex|ch|ic|cap)$/i.test(first.unit))) && Number(first.value) > 0;
    const value = relativeSize ? 'relative' : property === 'display' && first?.type === 'Identifier'
      ? declaration.value.children.toArray().map(token => token.type === 'Identifier' ? token.name : '').join(' ')
      : first?.type === 'Identifier' ? first.name :
      ['color', 'fill', 'stroke'].includes(property) ? (zeroAlpha(first) ? 'transparent' : 'visible') :
      first?.type === 'Number' || first?.type === 'Percentage' || first?.type === 'Dimension' ? first.value : '';
    for (const key of property === 'all' ? properties : [property]) save(key, value);
  });
  const declared = values.get('display')?.value;
  const display = !declared || declared === 'revert' || declared === 'revert-layer' ? defaultDisplay(tag) :
    declared === 'inherit' ? parentDisplay : declared;
  const modes = display.split(' ');
  // 普通行内文本不形成独立的内容容器。块级或独立容器才能用 content-visibility 隐藏子项。
  const container = modes.some(value => /^(?:inline-block|flex|grid|flow-root|inline-flex|inline-grid|table-cell)$/.test(value))
    || (!modes.some(value => ['inline', 'table', 'ruby'].includes(value))
      && modes.some(value => ['block', 'flow', 'list-item'].includes(value)));
  const opacity = values.get('opacity')?.value;
  const skipped = container && values.get('content-visibility')?.value === 'hidden';
  const suppressed = display === 'none' || (!!opacity && Number(opacity) <= 0) || skipped;
  const marker = modes.includes('list-item');
  return { display, suppressed, removed: display === 'none', skipped, marker, visibility: values.get('visibility')?.value,
    color: values.get('color')?.value, values };
}

/** SVG 展示属性先于内联样式生效。单个属性不能插入第二条样式。 */
function svgPresentation(element: Element) {
  let result = '';
  for (const key of properties) {
    const value = element.getAttribute(key)?.trim();
    if (!value || /[;{}!]/.test(value)) continue;
    // SVG 的无单位宽高按用户坐标计。转换为 CSS 声明时须补单位，内联样式才能正确覆盖。
    const pixels = (key === 'width' || key === 'height') && /^[+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value);
    result += key + ':' + value + (pixels ? 'px' : '') + ';';
  }
  return result;
}

/** 仅判断直接文字标签从右侧裁剪边界外起笔的情况。变换、反向、锚点或内部再定位
 * 都能把字形移回视口。尺寸或坐标不能直接比较时保留原文。 */
function pastSvgRightEdge(text: Element) {
  const viewport = text.parentElement;
  if (viewport?.localName !== 'svg' || text.firstElementChild || !text.hasAttribute('x')
    || text.closest('[viewBox], [transform], [rotate], [text-anchor], [direction], [dir], [dx], [style], [class], [overflow]')) return false;
  const pixels = (s: string | null) => s && /^\s*[+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:px)?\s*$/i.test(s) ? parseFloat(s) : NaN;
  return pixels(text.getAttribute('x')) >= pixels(viewport.getAttribute('width'));
}

/** 最外层 SVG 的视口由内联样式和尺寸属性共同确定。嵌套视口按几何属性裁剪，
 * 显式允许溢出时，零尺寸的嵌套图仍能绘字。此时同页引用已经在使用处展开。 */
function emptySvgViewport(el: Element, rules: ReturnType<typeof inlineVisibility> | undefined): boolean {
  const box = el.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
  if (box?.length === 4 && box.every(Number.isFinite) && (box[2] === 0 || box[3] === 0)) return true;
  const nested = !!el.parentElement?.closest('svg');
  const value = (property: string) => rules?.values.get(property)?.value;
  const numeric = (key: string) => value(key) ? Number(value(key)) : NaN;
  if (nested && value('overflow') === 'visible') return false;
  return ['width', 'height'].some(key => {
    if (!nested) {
      if (numeric('min-' + key) > 0) return false;
      if (numeric('max-' + key) === 0) return true;
      if (Number.isFinite(numeric(key))) return numeric(key) === 0;
    }
    const attr = el.getAttribute(key)?.trim();
    return !!attr && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:%|px|pt|pc|em|rem|ex|cm|mm|in)?$/i.test(attr)
      && parseFloat(attr) === 0;
  });
}

/** 在 Turndown 克隆前标记不可见节点。display:none 隐藏子树，visibility 可由子元素显式恢复。 */
export function applyInlineVisibility(root: Element) {
  const spaces = new Set<Element>();
  const whitespace = new Map<Element, string>();
  const automaticBreaks = new WeakMap<Node, number>();
  const blockLines = new WeakMap<Node, number>();
  const boxes: { box: Element; before: boolean; after: boolean }[] = [];
  // Turndown 只按标签名区分块。自内向外传递行首和行尾，让普通文字、包裹层与隐藏节点
  // 两侧的独立块也能保留行界。原生段落由 Turndown 分隔，标题与 pre 直接取字需单独处理。
  const starts = new WeakSet<Node>();
  const ends = new WeakSet<Node>();
  function separate(element: Element, display: string, items: boolean) {
    const native = blockElements.has(element.localName);
    const nested = !!element.parentElement?.closest('pre, h1, h2, h3, h4, h5, h6');
    const literal = nested || /^(?:pre|h[1-6])$/.test(element.localName);
    let first: Node | undefined;
    let last: Node | undefined;
    for (let node = element.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === 3) {
        if (!(literal ? /[^\t ]/ : /\S/).test(node.nodeValue ?? '')) continue;
      } else if (node.nodeType !== 1 || isHiddenElement(node as Element)) continue;
      const separateItems = items && (last?.nodeType === 1 || node.nodeType === 1);
      if (last && (ends.has(last) || starts.has(node) || separateItems) && last.nodeName !== 'BR' && node.nodeName !== 'BR'
        && !(literal && (/\n[ \t]*$/.test(last.nodeValue ?? '') || /^[ \t]*\n/.test(node.nodeValue ?? '')))) {
        // 分行程序会重新计算普通块的行界。网格、纵向布局等子项仍需保留独立间隔。
        const br = element.insertBefore(element.ownerDocument.createElement('br'), node);
        automaticBreaks.set(br, separateItems ? 1 : 0);
      }
      first ??= node;
      last = node;
    }
    const block = !display.includes('inline')
      && /(?:^| )(?:block|flow|flow-root|flex|grid|list-item|table(?:-cell|-row|-caption|-(?:row|header|footer)-group)?)(?: |$)/.test(display);
    // innerText 单独处理 p，即使行内显示也保留段落边界。
    if (element.localName === 'p') blockLines.set(element, 2);
    else if (block) blockLines.set(element, 1);
    if ((native && !nested) || /^(?:td|th|tr|thead|tbody|tfoot)$/.test(element.localName)) return;
    // 独立空块同样让前后文字分行，只标记一侧以免在代码里造出两次换行。
    if (block || (first && starts.has(first))) starts.add(element);
    if (last && (block || ends.has(last))) ends.add(element);
  }
  const skipped = new WeakSet<Element>();
  const unnumbered = new WeakSet<Element>();
  function visit(element: Element, inherited: boolean, clear: boolean, parentDisplay: string, inheritedPaint: Paint,
    parentZero = false, parentItems = false, parentTableGap = false): boolean {
    if (isHiddenElement(element)) {
      if (element.localName === 'mphantom' && !element.hasAttribute('hidden')) spaces.add(element);
      return false;
    }
    const svg = element.namespaceURI === 'http://www.w3.org/2000/svg';
    const style = (svg ? svgPresentation(element) : '') + (element.getAttribute('style') ?? '');
    const rules = style && /(?:display|visibility|opacity|color|all|font|fill|stroke|width|height|overflow|border|margin|padding|white-space|\\)/i.test(style)
      ? inlineVisibility(style, element.localName, parentDisplay) : undefined;
    if (element.localName === 'li' && rules) {
      if (rules.skipped) skipped.add(element);
      if (!rules.marker) unnumbered.add(element);
    }
    const collapse = rules?.values.get('white-space-collapse')?.value;
    if (collapse && collapse !== 'inherit' && collapse !== 'unset') whitespace.set(element, collapse);
    else if (element.localName === 'textarea') whitespace.set(element, 'preserve');
    const popup = !svg && (element.hasAttribute('popover')
      || (element.localName === 'dialog' && !element.hasAttribute('open')));
    const specified = rules?.values.get('display')?.value;
    if (popup && (!specified || specified === 'revert' || specified === 'revert-layer')) {
      // 静态页面没有触发打开弹窗的操作。浏览器默认不显示，显式内联 display 可覆盖。
      element.setAttribute('hidden', '');
      return false;
    }
    const horizontal = (key: string) => Number(rules?.values.get(key)?.value);
    const occupies = horizontal('min-width') > 0 || (horizontal('width') !== 0 && horizontal('max-width') !== 0);
    const outerSvg = svg && element.localName === 'svg' && !element.parentElement?.closest('svg, math, .katex');
    if (rules?.display === 'contents' && (outerSvg || ['input', 'select', 'textarea', 'img', 'meter', 'progress'].includes(element.localName))) {
      element.setAttribute('hidden', '');
      return false;
    }
    if (rules?.suppressed) {
      element.setAttribute('hidden', '');
      if (!rules.removed && (!outerSvg || occupies)) spaces.add(element);
      return false;
    }
    if (svg && ((element.localName === 'svg' && emptySvgViewport(element, rules))
      || (element.localName === 'text' && pastSvgRightEdge(element)))) {
      // 零高视口不绘制文字，独立 SVG 仍可能占据水平空间。
      if (outerSvg && occupies) spaces.add(element);
      element.setAttribute('hidden', '');
      return false;
    }
    const hidden = rules?.visibility === 'hidden' || rules?.visibility === 'collapse'
      || (inherited && rules?.visibility !== 'visible' && rules?.visibility !== 'initial');
    const mathColor = element.getAttribute('mathcolor');
    const color = rules?.color ?? (mathColor && element.closest('math')
      ? inlineVisibility('color:' + mathColor, element.localName).color : undefined);
    const transparent = color === 'transparent' || (clear && (!color || ['inherit', 'unset', 'currentcolor'].includes(color)));
    const size = rules?.values.get('font-size')?.value;
    const zero = (!!size && Number(size) === 0) || (parentZero && (!size
      ? !['select', 'button', 'input', 'textarea'].includes(element.localName)
      : ['inherit', 'unset', 'relative', 'smaller', 'larger'].includes(size)));
    let paint = inheritedPaint;
    if (svg && rules) {
      paint = { ...inheritedPaint };
      for (const key of paintFields) {
        const value = rules.values.get(key)?.value;
        if (value && value !== 'inherit' && value !== 'unset') paint[key] = value === 'initial' ? initialPaint[key] : value;
      }
    }
    const unpainted = (part: 'fill' | 'stroke') => ['none', 'transparent'].includes(paint[part])
      || (part === 'stroke' && Number(paint['stroke-width']) === 0)
      || (paint[part] === 'currentcolor' && transparent) || Number(paint[part + '-opacity' as keyof Paint]) <= 0;
    const invisible = hidden || (zero && !['img', 'input'].includes(element.localName)) || (svg
      ? !!element.closest('text') && unpainted('fill') && unpainted('stroke')
      : transparent && !['img', 'input'].includes(element.localName));
    // contents 本身不生成盒子，内部子项仍参加外层网格或纵向弹性布局。
    // 按资料顺序分隔各项，不推断样式表和视觉重排。
    const display = rules?.display ?? defaultDisplay(element.localName);
    const gap = Number(rules?.values.get('column-gap')?.value);
    const column = rules?.values.get('flex-direction')?.value.startsWith('column');
    const items = display === 'contents' ? parentItems : /(?:^| |inline-)grid(?: |$)/.test(display)
      || (/(?:^| |inline-)flex(?: |$)/.test(display) && (gap > 0 || !!column));

    // 表格的横向 border-spacing 也会被内层行内表格继承。只看首值，纵向距离不分隔数字。
    const tableGap = Number.isFinite(horizontal('border-spacing')) ? horizontal('border-spacing') > 0 :
      element.localName === 'table' ? element.getAttribute('cellspacing') !== '0' : parentTableGap;
    const width = horizontal('min-width') > 0 || (horizontal('width') > 0 && horizontal('max-width') !== 0);
    const inlineBox = display.includes('inline') && /(?:block|flow-root|flex|grid|table)/.test(display);
    const control = display !== 'contents' && ['input', 'button', 'select', 'textarea'].includes(element.localName);
    const image = element.localName === 'img' && occupies && (width || Number(element.getAttribute('width')) > 0);
    const space = (side: string) => display.includes('inline') && (
      horizontal('padding-' + side) > 0 || horizontal('margin-' + side) > 0 ||
      (rules?.values.get('border-' + side + '-style')?.value === 'line' && horizontal('border-' + side + '-width') !== 0)
    );
    const label = control && element.localName !== 'input';
    const before = label || space('left'), after = label || space('right');
    if ((control || image || (outerSvg && occupies) || before || after || (inlineBox && (width || (tableGap && display.includes('table')))))
      && !element.closest('math, .katex, .katex-html') && !element.parentElement?.closest('svg')) {
      boxes.push({ box: element, before, after });
    }
    let visibleChild = false;
    for (let child = element.firstElementChild; child; child = child.nextElementSibling) {
      if (visit(child, hidden, transparent, display, paint, zero, items, tableGap)) visibleChild = true;
    }
    if (invisible && !visibleChild) {
      element.setAttribute('hidden', '');
      // 零字号本身不占字距。列表仍要保留序号，公式仍要保留操作数的位置。
      if (!zero || element.localName === 'li' || element.parentElement?.closest('math, .katex-html')) spaces.add(element);
    } else if (invisible) {
      for (let node = element.firstChild; node; node = node.nextSibling) {
        if (node.nodeType === 3 && node.nodeValue) node.nodeValue = zero ? '' : ' ';
      }
    }
    if ((!invisible || visibleChild) && !svg && !element.closest('math, .katex, svg')) {
      separate(element, display, items);
    }
    return !invisible || visibleChild;
  }
  visit(root, false, false, 'block', initialPaint);
  // opacity 和 visibility 仍参与布局。行内留一个分隔，列表项只留空壳参与编号。
  // MathML 的操作数、表格的列位置由各自的结构规则处理。
  for (const el of spaces) {
    if (el === root || el.localName === 'body') continue;
    if (el.parentElement?.closest('math')) {
      if (el.localName === 'annotation' || el.localName === 'annotation-xml') continue;
      const gap = el.ownerDocument.createElement('mspace');
      gap.setAttribute('width', '1em');
      el.parentNode?.replaceChild(gap, el);
    } else if (el.parentElement?.closest('.katex-html')) {
      const gap = el.ownerDocument.createElement('span');
      gap.className = 'mspace';
      gap.textContent = ' ';
      el.parentNode?.replaceChild(gap, el);
    } else if (el.localName === 'li') {
      el.textContent = '';
      el.removeAttribute('hidden');
    } else if (el.namespaceURI === 'http://www.w3.org/2000/svg' && el.parentElement?.closest('svg') && !el.parentElement.closest('text')) {
      // 独立标签之间已有行界，只有同一标签中的不可见分段需要保留占位。
      el.remove();
    } else if (!['td', 'th', 'tr', 'thead', 'tbody', 'tfoot'].includes(el.localName)) {
      el.parentNode?.replaceChild(el.ownerDocument.createTextNode(' '), el);
    }
  }
  return { skipped, unnumbered, boxes, whitespace, automaticBreaks, blockLines };
}
