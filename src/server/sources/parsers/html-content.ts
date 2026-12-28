import TurndownService from 'turndown';
import { hasSourceBody } from '../source-decoding';
import { prepareHtmlMath } from './html-math';
import { applyInlineVisibility, isHiddenElement } from './html-tags';

function withScript(content: string, node: Element) {
  if (!hasSourceBody(content)) return '';
  return (node.localName === 'sup' ? '^' : '_') + '{' + content + '}';
}

function positionedSpan(element: Element) {
  if (element.localName !== 'tspan') return false;
  if (element.hasAttribute('x') || element.hasAttribute('y')) return true;
  return ['dx', 'dy'].some(key => element.getAttribute(key)?.split(/[\s,]+/).some(value => {
    const delta = Number.parseFloat(value);
    return Number.isFinite(delta) && delta !== 0;
  }));
}

/** SVG 的纵坐标持续到下一次换行。相同 y 没有移动笔尖，不能拆开本来连续的数字。 */
function normalizeSvgBaselines(root: Element) {
  function pixels(value: string) {
    const raw = value.trim().replace(/px$/i, '');
    return raw && Number.isFinite(Number(raw)) ? Number(raw) : undefined;
  }
  for (const text of Array.from(root.querySelectorAll('svg text'))) {
    if (text.closest('math, .katex-html, defs, symbol')) continue;
    let y: number | undefined = 0;
    for (const el of [text, ...Array.from(text.querySelectorAll('tspan'))]) {
      if (isHiddenElement(el)) continue;
      const absolute = el.getAttribute('y');
      const dy = pixels(el.getAttribute('dy') ?? '0');
      if (absolute !== null) {
        const next = pixels(absolute);
        if (el !== text && next !== undefined && next === y) el.removeAttribute('y');
        y = next;
      }
      y = y !== undefined && dy !== undefined ? y + dy : undefined;
    }
  }
}

function svgLabel(content: string, element: Element) {
  if (positionedSpan(element)) return ' ' + content;
  return content.trim() ? '\n' + content.trim() + '\n' : '';
}

// Turndown 的默认块级元素没有收录这些容器。折叠段落保留可展开的正文，
// 标题和详情之间仍须有行界，避免读数连写。
const separateBlocks = new Set(['details', 'summary', 'dialog', 'legend']);

type FormatReference = (label: string, element: Element) => string;

function preText(
  node: Node,
  format?: { textNode: (node: Node) => string; link: FormatReference },
  children?: () => string,
): string {
  if (node.nodeType === 3) return format?.textNode(node) ?? node.textContent ?? '';
  if (node.nodeType !== 1) return '';
  const element = node as Element;
  const name = element.localName;
  if (isHiddenElement(element)) return '';
  if (name === 'br') return '\n';
  if (name === 'math') return element.textContent ?? '';
  if (name === 'img') return element.getAttribute('alt') || (Number(element.getAttribute('width')) > 0 ? ' ' : '');
  if (name === 'input' && element.getAttribute('type')?.toLowerCase() === 'checkbox') {
    return element.hasAttribute('checked') ? '[x] ' : '[ ] ';
  }
  const content = children?.() ?? Array.from(node.childNodes, child => preText(child, format)).join('');
  if (name === 'a' && format && hasSourceBody(content)) return format.link(content, element);
  // pre 直接取文会绕过 Turndown 的修订规则，保留与普通段落一致的修订边界。
  if (['del', 's', 'strike', 'ins'].includes(name) && hasSourceBody(content)) {
    return name === 'ins' ? '<ins>' + content + '</ins>' : '~~' + content + '~~';
  }
  if (name === 'svg') {
    // 图内各标签各自带行界，交接处只留一个换行，不改写外层代码块的缩进与空行。
    const labels = content.replace(/\n{2,}/g, '\n').trim();
    if (!labels) return '';
    return (node.previousSibling ? '\n' : '') + labels + (node.nextSibling ? '\n' : '');
  }
  if (element.namespaceURI === 'http://www.w3.org/2000/svg'
    && (name === 'text' || name === 'use' || positionedSpan(element))) return svgLabel(content, element);
  return name === 'sup' || name === 'sub' ? withScript(content, element) : content;
}

export function visibleHeading(doc: Document): string | undefined {
  for (const heading of Array.from(doc.querySelectorAll('h1'))) {
    if (heading.closest('[hidden], svg, template, noscript')) continue;
    const value = preText(heading).replace(/\s+/g, ' ').trim();
    if (value) return value;
  }
}

function fenced(code: string, language: string): string {
  let fence = '```';
  for (const match of code.matchAll(/^ *(`{3,})/gm)) {
    if (match[1].length >= fence.length) fence = match[1] + '`';
  }
  return '\n\n' + fence + language + '\n' + code + '\n' + fence + '\n\n';
}

function preformatted(node: Element): string {
  const code = preText(node).replace(/\n$/, '');
  const language = node.querySelector('code')?.getAttribute('class')?.match(/\blanguage-([\w+-]+)/)?.[1] ?? '';
  return fenced(code, language);
}

/** 在每个段落或单元格内合并行内片段。空白使用它所在文本节点的样式，
 * 不跟随相邻标签。这样即使整段缩进单独位于两个链接之间，也会进入同一段代码。 */
function preserveStyledWhitespace(
  root: Element, { whitespace: styles, automaticBreaks, blockLines }: ReturnType<typeof applyInlineVisibility>, link: FormatReference,
) {
  if (!styles.size && !root.querySelector('pre *')) return;
  const doc = root.ownerDocument;
  const structure = new WeakSet<Element>();
  const lines = new WeakSet<Element>();
  const containers = new Set(['pre', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'ul', 'ol',
    'li', 'dl', 'dt', 'dd', 'blockquote', 'img', 'button', 'textarea', 'select',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
  const blocks = new Set(['p', 'div', 'section', 'article']);
  function mark(set: WeakSet<Element>, el: Element) {
    for (let p: Element | null = el; p && !set.has(p); p = p.parentElement) set.add(p);
  }
  for (const el of Array.from(root.querySelectorAll('*'))) {
    if (containers.has(el.localName)) mark(structure, el);
    if (blocks.has(el.localName) || blockLines.has(el)) mark(lines, el);
  }
  const modes = new WeakMap<Element, string>();
  function modeOf(node: Element | null): string {
    if (!node) return '';
    const cached = modes.get(node);
    if (cached !== undefined) return cached;
    const rule = styles.get(node);
    // 无文档类型的兼容模式下，浏览器默认在 table 上重置父级的空白样式。
    const mode = rule === 'break-spaces' ? 'preserve' :
      rule ?? (node.localName === 'pre' ? 'preserve'
        : node.localName === 'table' && doc.compatMode === 'BackCompat' ? '' : modeOf(node.parentElement));
    modes.set(node, mode);
    return mode;
  }

  function preservesLines(node: Element | null) {
    const mode = modeOf(node);
    return mode === 'preserve' || mode === 'preserve-breaks';
  }

  function visit(element: Element) {
    const tag = element.localName;
    if (isHiddenElement(element) || ['svg', 'math'].includes(tag)) return;
    const group: Node[] = [];
    const flush = (byLine = false) => {
      if (!group.length) return;
      const nodes = group.splice(0);
      const containerMode = byLine ? modeOf(element) : '';
      let preserve = containerMode === 'preserve', breaks = containerMode === 'preserve-breaks';
      let space = false, edgeSpace = false;
      const textNode = (node: Node) => {
        const text = node.nodeValue ?? '';
        const mode = modeOf(node.parentElement);
        if (mode === 'preserve') {
          preserve = true;
          edgeSpace ||= /^ | $/.test(text);
          space = false;
          return text;
        }
        breaks ||= mode === 'preserve-breaks';
        const collapsed = mode === 'preserve-breaks'
          ? text.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n')
          : text.replace(/[ \t\n\r\f]+/g, ' ');
        // 连续的普通空白即使分在相邻的标签中也只占一个空格。
        const value = space && collapsed.startsWith(' ') ? collapsed.slice(1) : collapsed;
        if (collapsed) space = collapsed.endsWith(' ');
        if (mode && node.parentElement?.closest('code')) node.nodeValue = value;
        return value;
      };
      const format = { textNode, link };
      // 按 DOM 顺序向外传递子树两侧的行界，先取完整内容，再在原位置添加链接、修订等标记。
      // 相邻的隐式行界取较宽者。原生 br、空白及其他正文会分别消耗它们两侧的行界。
      function readLines(children: Node[]): {
        text: string; before: number; after: number; leftSpace: boolean; rightSpace: boolean;
      } {
        const parts: string[] = [];
        let before = 0, pending = 0, leftSpace = false, rightSpace = false;
        for (const node of children) {
          const boundary = automaticBreaks.get(node);
          if (boundary !== undefined) {
            pending = Math.max(pending, boundary);
            continue;
          }
          const edge = blockLines.get(node) ?? 0;
          pending = Math.max(pending, edge);
          let after = edge;
          let left = node.nodeType === 3 && modeOf(node.parentElement) !== 'preserve';
          let right = left;
          const part = preText(node, format, () => {
            const inner = readLines(Array.from(node.childNodes));
            pending = Math.max(pending, inner.before);
            after = Math.max(after, inner.after);
            // normal 等样式会折叠本行首尾空格。嵌套 pre 保留的空格不能一起裁掉。
            if (edge) return inner.text.slice(inner.leftSpace ? 1 : 0, inner.rightSpace ? -1 : undefined);
            left = inner.leftSpace;
            right = inner.rightSpace;
            return inner.text;
          });
          if (part) {
            if (!parts.length) {
              before = pending;
              leftSpace = left && part.startsWith(' ');
            } else if (pending) parts.push('\n'.repeat(pending));
            rightSpace = right && part.endsWith(' ');
            parts.push(part);
            pending = 0;
          }
          pending = Math.max(pending, after);
        }
        return { text: parts.join(''), before, after: pending, leftSpace, rightSpace };
      }
      let text = byLine ? readLines(nodes).text : nodes.map(node => preText(node, format)).join('');
      if (breaks && !preserve) text = text.replace(/ *\n */g, '\n');
      const significant = edgeSpace || /[\n\r\t]|  /.test(text);
      if (tag !== 'pre' && ((!preserve && !breaks) || !hasSourceBody(text) || !significant)) return;
      const pre = tag === 'pre' ? element : doc.createElement('pre');
      const code = tag === 'code' ? element : nodes.find(node => node.nodeName === 'CODE') as Element | undefined;
      // 外层行内 code 若完整转成一个块，替换它本身，避免 Turndown 再把围栏压成一行。
      if (element === code && nodes.length === element.childNodes.length) element.parentNode?.replaceChild(pre, element);
      else if (pre !== element) element.insertBefore(pre, nodes[0]);
      for (const node of nodes) element.removeChild(node);
      // 仅保留语言提示，文字和修订标记已经按各自样式提取。
      const language = code?.getAttribute('class')?.match(/\blanguage-([\w+-]+)/)?.[0];
      if (language) {
        const wrapper = pre.appendChild(doc.createElement('code'));
        wrapper.className = language;
        wrapper.textContent = text;
      } else pre.textContent = text;
    };
    // 编辑器常用块标签表示一行，首尾和中间也可能是普通文字或行内标签。
    // 按能连续取文的片段处理，表格、列表、另一个 pre 和独立段落仍各自转换。
    let byLine = false;
    const finish = () => {
      flush(byLine);
      byLine = false;
    };
    const children = Array.from(element.childNodes);
    const preserved = preservesLines(element) || (element.childElementCount > 1
      && Array.from(element.children).every(child => modeOf(child) === 'preserve'));
    for (const node of children) {
      const child = node.nodeType === 1 ? node as Element : null;
      // 紧邻一整段多行代码的外部链接仍可独立点击。中间有空白时由整组决定布局。
      const next = node.nextSibling;
      const outside = child?.localName === 'a' && !node.previousSibling && next?.nodeName === 'CODE'
        && /^\S.*\n/.test(next.textContent ?? '') && !/\s$/.test(child.textContent ?? '');
      // 兄弟文本属于外层。子元素覆盖 white-space 只影响它内部的文字。
      if (preserved && child && lines.has(child) && !structure.has(child)) {
        const last = group.at(-1);
        const paragraph = child.localName === 'p' && tag !== 'pre' && !styles.has(child)
          && last?.textContent?.trim().includes('\n')
          && preservesLines(last.nodeType === 1 ? last as Element : last.parentElement);
        if (!paragraph) {
          byLine = true;
          group.push(node);
          continue;
        }
      }
      if (tag === 'pre' || !child || (!structure.has(child) && !lines.has(child) && !outside)) group.push(node);
      else {
        finish();
        visit(child);
      }
    }
    finish();
  }
  visit(root);
}

/** 保留表格的行、列和空值。复杂表仅保留表格标签和数字跨度，不复制原始 HTML。 */
function tableRules(service: TurndownService) {
  const layouts = new WeakMap<Element, boolean>();
  function spans(node: Element) {
    const table = node.closest('table');
    if (!table) return false;
    if (!layouts.has(table)) layouts.set(table, !!table.querySelector('[rowspan], [colspan], table, pre, math, code'));
    return layouts.get(table);
  }
  service.addRule('cell', {
    filter: ['td', 'th'],
    replacement(content, node) {
      const visible = isHiddenElement(node) ? '' : content.trim();
      const text = node.querySelector('pre, math, code') ? visible : visible.replace(/ *\n+ */g, '<br>');
      if (!spans(node)) return ' ' + text.replace(/\|/g, '\\|') + ' |';
      let attrs = '';
      for (const key of ['rowspan', 'colspan']) {
        const value = node.getAttribute(key);
        if (value && /^\d+$/.test(value)) attrs += ' ' + key + '="' + value + '"';
      }
      return '<' + node.localName + attrs + '>' + text + '</' + node.localName + '>';
    },
  });
  service.addRule('row', {
    filter: 'tr',
    replacement: (content, node) => spans(node) ? '\n<tr>' + content + '</tr>\n' : '\n|' + content + '\n',
  });
  service.addRule('rowGroup', { filter: ['thead', 'tbody', 'tfoot'], replacement: content => content });
  service.addRule('caption', { filter: 'caption', replacement: content => '\n' + content + '\n' });
  service.addRule('table', {
    filter: 'table',
    replacement(content, node) {
      if (!spans(node)) return '\n\n' + content + '\n\n';
      const table = '<table>' + content + '</table>';
      // 最外层用代码围栏保留跨度和单元格中的预格式化内容，阅读预览也无需放开 HTML。
      return node.parentElement?.closest('table') ? table : fenced(table, 'html');
    },
  });
}

/** 在克隆前根据实际参与编号的条目固定序号，保留 start、reversed 和逐项的 value。 */
function prepareNumbers(root: Element, { skipped, unnumbered }: ReturnType<typeof applyInlineVisibility>) {
  function integer(node: Element, key: string, fallback: number) {
    const value = node.getAttribute(key)?.trim();
    return value && /^[+-]?\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : fallback;
  }
  for (const list of Array.from(root.querySelectorAll('ol'))) {
    const items = Array.from(list.children).filter(item => item.localName === 'li' && !isHiddenElement(item));
    const step = list.hasAttribute('reversed') ? -1 : 1;
    // content-visibility 跳过的项不贡献默认倒序起点，但仍推进列表计数。
    const start = step === 1 ? 1 : items.filter(item => !unnumbered.has(item) && !skipped.has(item)).length;
    let ordinal = integer(list, 'start', start);
    for (const item of items) {
      if (unnumbered.has(item)) {
        item.removeAttribute('value');
        continue;
      }
      ordinal = integer(item, 'value', ordinal);
      item.setAttribute('value', String(ordinal));
      ordinal += step;
    }
  }
}

/** 使用最终页面所在的目录，不引入任何网络读取。 */
function linkRules(service: TurndownService, baseUrl?: string): FormatReference {
  let base: string | undefined;
  const replacement: FormatReference = (content, node) => {
    const image = node.localName === 'img';
    const label = image ? service.escape(node.getAttribute('alt') ?? '') : content;
    const ref = node.getAttribute(image ? 'src' : 'href');
    if (!ref) return label;
    const title = node.getAttribute('title')?.replace(/"/g, '\\"');
    if (base === undefined) {
      const href = baseUrl && node.ownerDocument.querySelector('base[href]')?.getAttribute('href');
      // 本地相对路径原样保留。虚拟基址只用于检查协议和凭据。
      base = (href && URL.parse(href, baseUrl)?.href) || baseUrl || 'https://example.invalid/';
    }
    const url = URL.parse(ref, base);
    if (!url || url.username || url.password || !['http:', 'https:', 'mailto:', 'tel:'].includes(url.protocol)) return label;
    const escaped = (baseUrl ? url.href : ref).replace(/([<>()])/g, '\\$1');
    const target = (/\s/.test(escaped) ? '<' + escaped + '>' : escaped) + (title ? ' "' + title + '"' : '');
    return (image ? '!' : '') + '[' + label + '](' + target + ')';
  };
  if (baseUrl) service.addRule('webReference', { filter: ['a', 'img'], replacement });
  return replacement;
}

/** 只复制本页直接引用的文字和样式上下文。引用目标在 use 的位置继承画笔，定义区的父级不参与。 */
function resolveSvgText(root: Element) {
  const svg = 'http://www.w3.org/2000/svg';
  const doc = root.ownerDocument;
  const uses: Element[] = [];
  for (const el of Array.from(root.querySelectorAll('svg, svg *'))) {
    if (el.namespaceURI !== svg || el.closest('math, .katex-html')) continue;
    if (el.localName === 'use') {
      el.textContent = '';
      if (!el.closest('defs, symbol, use use')) uses.push(el);
    }
    // 图形容器中的裸文本没有对应的绘制操作。文字标签里的分段、链接和空格仍按原顺序处理。
    if (!el.closest('text')) {
      for (const node of Array.from(el.childNodes)) if (node.nodeType === 3) node.nodeValue = '';
    }
  }
  const cache = new Map<Element, { copy: Element; bytes: number } | null>();
  // 输入本身很短也可能重复引用很长的标签。额外创建的文字子树与网页抓取使用同样的容量上限。
  let remaining = 5 * 1024 * 1024;
  function label(node: Element, inText: boolean): Element | null {
    if (node.namespaceURI !== svg || node.localName === 'use' || node.hasAttribute('hidden')
      || (isHiddenElement(node) && node.localName !== 'symbol')) return null;
    const text = inText || node.localName === 'text';
    const viewport = node.localName === 'symbol' || node.localName === 'svg';
    const copy = doc.createElementNS(svg, text ? node.localName : viewport ? 'svg' : 'g');
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3 && text) copy.appendChild(child.cloneNode());
      if (child.nodeType !== 1 || (child as Element).localName === 'symbol') continue;
      const part = label(child as Element, text);
      if (part) copy.appendChild(part);
    }
    if (!copy.firstChild) return null;
    for (const attr of Array.from(node.attributes)) if (
      /^(?:style|display|visibility|opacity|color|font-size|width|height|viewBox|overflow|fill(?:-opacity)?|stroke(?:-opacity|-width)?|d?[xy])$/.test(attr.name)
    ) copy.setAttribute(attr.name, attr.value);
    return copy;
  }
  for (const use of uses) {
    const ref = use.getAttribute('href') ?? use.getAttribute('xlink:href');
    if (!ref?.startsWith('#')) continue;
    const target = doc.getElementById(ref.slice(1));
    if (!target || !['g', 'text', 'symbol', 'svg'].includes(target.localName)) continue;
    if (!cache.has(target)) {
      const copy = label(target, false);
      cache.set(target, copy ? { copy, bytes: Buffer.byteLength(copy.outerHTML) } : null);
    }
    const entry = cache.get(target);
    if (!entry) continue;
    remaining -= entry.bytes;
    if (remaining < 0) throw new Error('SVG 文字引用展开超过 5 MB，请拆分资料后重新采集。');
    const copy = entry.copy.cloneNode(true) as Element;
    // 对 symbol 或 svg 的引用创建新视口，宽高以这次引用为准。g、text 不受其影响。
    if (copy.localName === 'svg') for (const key of ['width', 'height']) {
      const size = use.getAttribute(key);
      if (size && size !== 'auto') copy.setAttribute(key, size);
    }
    use.appendChild(copy);
  }
}

/** 按静态 HTML 的初始选择读取显示名称。仅看标签和正文，不能把提交用的 value 当作读数。 */
function prepareSelections(root: Element) {
  for (const select of Array.from(root.querySelectorAll('select'))) {
    for (const el of Array.from(select.querySelectorAll('script, style, noscript, template'))) el.remove();
    const options = Array.from(select.querySelectorAll('option'));
    const multiple = select.hasAttribute('multiple');
    const list = multiple || Number.parseInt(select.getAttribute('size') ?? '', 10) > 1;
    const selected = (option: Element) => option.hasAttribute('selected');
    const current = options.findLast(selected) ?? (list ? undefined : options.find(option =>
      !option.hasAttribute('disabled') && !option.closest('optgroup[disabled]')));
    const label = (option: Element) => (option.getAttribute('label') || option.textContent || '')
      .replace(/[ \t\r\n\f]+/g, ' ').trim();
    const text = list ? options.filter(option => !option.closest('[hidden]')).map(option => {
      const checked = multiple ? selected(option) : option === current;
      const name = label(option);
      return name ? (checked ? '☑ ' : '☐ ') + name : '';
    }).join(' ').trim() : current && label(current);
    select.textContent = text || '';
  }
}

export function htmlContent(doc: Document, baseUrl?: string): string {
  // 浏览器不显示这些元素内的回退标记。先清除子树，避免它进入标题、同页引用和正文判空。
  // 媒体和原生进度、计量控件只保留位置。不请求内嵌文档，也不从 value 推测读数。
  const media = Array.from(doc.querySelectorAll('iframe, video, audio, canvas, meter, progress, noembed, noframes'));
  for (const el of media) el.textContent = '';
  // 先看 DOM 中的有效内容，避免空标题、删除线、链接、表格和代码围栏自己构成正文。
  const visible = new WeakMap<Node, boolean>();
  function hasContent(node: Node): boolean {
    if (node.nodeType === 3) return hasSourceBody(node.textContent ?? '');
    if (node.nodeType !== 1) return false;
    const el = node as Element;
    if (visible.has(el)) return visible.get(el)!;
    let found = false;
    if (!isHiddenElement(el) && el.localName !== 'title') {
      if (el.localName === 'math') found = hasSourceBody(el.textContent ?? '');
      else if (el.localName === 'img') found = hasSourceBody(el.getAttribute('alt') ?? '');
      else if (el.localName === 'input') found = el.getAttribute('type')?.toLowerCase() === 'checkbox';
      else {
        for (let child = el.firstChild; child && !found; child = child.nextSibling) found = hasContent(child);
      }
    }
    visible.set(el, found);
    return found;
  }
  const needsContent = new Set([
    'a', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'code', 'li', 'blockquote',
    'sub', 'sup', 'del', 'ins', 'strike', 's', 'strong', 'b', 'em', 'i',
  ]);
  const service = new TurndownService({
    headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', preformattedCode: true,
    // Turndown 对没有文本节点的元素先走空白规则，替代公式也要保留。
    blankReplacement(content, node) {
      if (isHiddenElement(node) || (node.localName === 'li' && !content.trim())) return '';
      if (node.localName === 'math') return node.textContent ?? '';
      if (content.trim()) return content;
      return (node as HTMLElement & { isBlock?: boolean }).isBlock ? '\n\n' : '';
    },
  });
  service.remove('title');
  service.addRule('separateBlocks', {
    filter: node => separateBlocks.has(node.localName),
    replacement: content => content.trim() ? '\n\n' + content.trim() + '\n\n' : '',
  });
  const escape = service.escape.bind(service);
  service.escape = text => escape(text).replace(/^\\-(?=\d)/, '-');
  service.addRule('scriptPosition', {
    filter: ['sub', 'sup'],
    replacement: withScript,
  });
  service.addRule('math', { filter: node => node.localName === 'math', replacement: (_, node) => node.textContent ?? '' });
  service.addRule('deleted', {
    filter: node => ['s', 'del', 'strike'].includes(node.localName),
    replacement: content => '~~' + content + '~~',
  });
  service.addRule('inserted', { filter: 'ins', replacement: content => '<ins>' + content + '</ins>' });
  service.addRule('pre', { filter: 'pre', replacement: (_, node) => preformatted(node) });
  service.addRule('checkedItem', {
    filter: node => node.localName === 'input' && node.getAttribute('type')?.toLowerCase() === 'checkbox',
    replacement: (_, node) => node.hasAttribute('checked') ? '[x] ' : '[ ] ',
  });
  service.addRule('imageText', {
    filter: node => node.localName === 'img' && (!node.getAttribute('src') || /^data:/i.test(node.getAttribute('src')!)),
    replacement: (_, node) => node.getAttribute('alt') ?? '',
  });
  tableRules(service);
  service.addRule('svgText', {
    filter: node => node.namespaceURI === 'http://www.w3.org/2000/svg' && (['text', 'use'].includes(node.localName)
      || positionedSpan(node)),
    replacement: svgLabel,
  });
  service.addRule('numberedItem', {
    filter: node => node.localName === 'li' && node.parentElement?.localName === 'ol',
    replacement(content, node) {
      const prefix = node.hasAttribute('value') ? node.getAttribute('value') + '.  ' : '';
      return prefix + content.trim().replace(/\n/g, '\n' + ' '.repeat(prefix.length)) + '\n';
    },
  });
  const link = linkRules(service, baseUrl);
  // 隐藏的单元格仍需占住列位置，以免后面的数字错列。
  service.addRule('hidden', {
    filter: node => node.localName !== 'td' && node.localName !== 'th'
      && (isHiddenElement(node) || (needsContent.has(node.localName) && !hasContent(node))),
    replacement: () => '',
  });
  // 直接复用 Turndown 的 Node DOM 解析器。字符串入口会丢掉 html 和 body 自身的隐藏属性。
  if (doc.body?.querySelector('svg')) resolveSvgText(doc.body);
  const visibility = applyInlineVisibility(doc.documentElement);
  for (const el of media) {
    const occupies = !isHiddenElement(el) && !['noembed', 'noframes'].includes(el.localName)
      && (el.localName !== 'audio' || el.hasAttribute('controls'));
    el.parentNode?.replaceChild(doc.createTextNode(occupies ? ' ' : ''), el);
  }
  if (isHiddenElement(doc.documentElement) || !doc.body) return '';
  if (doc.body.querySelector('select')) prepareSelections(doc.body);
  normalizeSvgBaselines(doc.body);
  prepareNumbers(doc.body, visibility);
  prepareHtmlMath(doc.body);
  // Turndown 会在替换规则外补回节点首尾空白。完成选择、编号和公式核对后，
  // 移除不参与显示的子树，避免隐藏块或控件在分组时截断程序。隐藏单元格仍占原列。
  for (const el of Array.from(doc.body.querySelectorAll('*'))) {
    if (!isHiddenElement(el)) continue;
    if (el.localName === 'td' || el.localName === 'th') el.textContent = '';
    else el.remove();
  }
  // 无正文的控件、行内盒子和图形不读属性值，只在两侧文字间保留其实际占位。
  for (const { box, before, after } of visibility.boxes) {
    const src = box.localName === 'img' && box.getAttribute('src');
    if (!(src && !/^data:/i.test(src)) && !hasContent(box) && !box.querySelector('br')) {
      box.parentNode?.replaceChild(doc.createTextNode(' '), box);
      continue;
    }
    if (before) box.parentNode?.insertBefore(doc.createTextNode(' '), box);
    if (after) box.parentNode?.insertBefore(doc.createTextNode(' '), box.nextSibling);
  }
  // HTML 的引号与注音边界由浏览器排版生成。只包裹可见内容，不让标点自身构成正文。
  for (const el of Array.from(doc.body.querySelectorAll('q, rt'))) {
    if (!hasContent(el) || el.closest('svg, math')) continue;
    const [open, close] = el.localName === 'rt' ? '〔〕' : el.parentElement?.closest('q') ? '‘’' : '“”';
    el.insertBefore(doc.createTextNode(open), el.firstChild);
    el.appendChild(doc.createTextNode(close));
  }
  if (!hasContent(doc.body)) return '';
  preserveStyledWhitespace(doc.body, visibility, link);
  return service.turndown(doc.body);
}
