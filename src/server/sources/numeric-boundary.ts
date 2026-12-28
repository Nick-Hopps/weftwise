import type { Root, RootContent } from 'mdast';
import { normalizeMathWithOffsets } from '@/lib/math-delimiters';
import { markdownVisibility } from '../wiki/markdown-visibility';
import { extractWikiLinks } from '../wiki/wikilinks';
import { parseSourceMarkdown } from './source-markdown';

export interface LiteralRange {
  start: number;
  end: number;
  invisible: boolean;
  /** 代码正文的起点。跨块的 HTML 和公式缺少完整结构，不提供字面引证。 */
  codeFrom?: number;
}

// 只在本轮内保留多块资料的原文位置、发生截断或原本不可见的范围。原料与位置不加入模型输入、断点或来源侧车。
const clips = new WeakMap<object, { source: string; offset: number; ranges: LiteralRange[] }>();

export function copyLiteralContext<T extends object>(from: object, to: T): T {
  const context = clips.get(from);
  if (context) clips.set(to, context);
  return to;
}

export function clippedLiterals(chunk: object) {
  return clips.get(chunk);
}

/** 分块窗口的起止位置均单调前进。重叠带回了完整可见容器时按常规核查。 */
export function rememberClippedLiterals(source: string, blocks: LiteralRange[]) {
  let first = 0;
  return (chunk: { text: string }, end: number) => {
    const offset = end - chunk.text.length;
    while (first < blocks.length && blocks[first].end <= offset) first++;
    const ranges: LiteralRange[] = [];
    for (let i = first; i < blocks.length && blocks[i].start < end; i++) {
      const block = blocks[i];
      if (block.invisible || block.start < offset || block.end > end) ranges.push(block);
    }
    // 链接或脚注的定义可能在另一块，符号与数字都在本块时仍须复核原位置。
    if (chunk.text.length !== source.length) clips.set(chunk, { source, offset, ranges });
  };
}

/** 先按整篇写入后的语法确认可见范围，再映回原文。行内公式、地址、属性和注释
 * 也可能长于单块。分块不能使地址或注释成为普通文字，或让负号成为列表标记。 */
function maskBlocks(text: string, blocks: LiteralRange[]) {
  if (!/[\x60$[|]|~{3}|\\\(|<[a-z!/?]|^(?: {4}|\t|---)/im.test(text)) return text;
  const offsets = normalizeMathWithOffsets(text);
  const body = offsets.text;
  const tree = parseSourceMarkdown(body);
  const { hidden } = markdownVisibility(tree, body);
  const parts: string[] = [];
  let at = 0;
  function visit(node: Root | RootContent) {
    const invisible = hidden.has(node) || node.type === 'definition' || node.type === 'yaml';
    if (invisible || node.type === 'html' || node.type === 'code' || node.type === 'inlineCode' || node.type === 'math' || node.type === 'inlineMath'
      || node.type === 'image' || node.type === 'imageReference' || node.type === 'link' || node.type === 'linkReference') {
      const from = node.position?.start.offset;
      const to = node.position?.end.offset;
      if (from === undefined || to === undefined) return;
      const start = offsets.start(from), end = offsets.end(to);
      const range: LiteralRange = { start, end, invisible };
      if (!invisible && (node.type === 'code' || node.type === 'inlineCode')) {
        const header = node.type === 'code' && /^(?:\x60{3,}|~{3,})[^\r\n]*(?:\r\n?|\n|$)/.exec(body.slice(from, to));
        range.codeFrom = header ? offsets.start(from + header[0].length) : start;
      }
      blocks.push(range);
      parts.push(text.slice(at, start), '*'.repeat(end - start));
      at = end;
    } else if ('children' in node) node.children.forEach(visit);
  }
  visit(tree);
  const masked = at ? parts.join('') + text.slice(at) : text;
  // Wiki 链接可以跨越多个行内节点。按同一份等长文本取范围，代码里的字面链接已被遮住。
  if (masked.includes('[[')) {
    for (const link of extractWikiLinks(masked)) blocks.push({ ...link.position, invisible: false });
    blocks.sort((a, b) => a.start - b.start);
  }
  return masked;
}

/** Node 22.22.0 内置 Unicode 16，22.23.2 内置 Unicode 17。补齐后者新增的 13 个数字，
 * 只用于判断边界，不替换原稿的字符或码元。 */
export const digit = /[\p{N}\u{11de0}-\u{11de9}\u{16ff4}-\u{16ff6}]/u;
export const hanDigit = /(?=\p{N})\p{Script=Han}|[\u{16ff4}-\u{16ff6}]/u;
export const startsDigit = new RegExp('^' + digit.source, 'u');
export const endsDigit = new RegExp(digit.source + '$', 'u');
export const digitGroup = digit.source + '{3}(?!' + digit.source + ')';

/** 分块和逐字核查共用的读数限定符。Markdown 里的尖括号先交给解析器区分标签和引用。 */
export function endsInComparison(text: string, visible: boolean): boolean {
  if (/[≤≥≠≈±∓≦≧]$|!=$/u.test(text)) return true;
  return visible && /(?:[<>]=?|\\(?:[lg](?:t|eq?)|neq?|approx|pm|mp))$/.test(text);
}

/** 只用于寻找切点。按 UTF-16 等长遮蔽排版，不修改入库和核查的原文。
 * 例如 −<span class="value">25%</span> 的属性空格、公式中的词间距都不是可切的空白。
 * 配对标记按出现顺序收拢。未闭合的标记不阻止后面的普通读数独立分块。 */
export function readingSurface(source: string, blocks: LiteralRange[]): string {
  // 纯文字也可能只在注释里出现。只在标出不可见位置之后跳过数字相关处理。
  const text = maskBlocks(source, blocks);
  if (!digit.test(source)) return source;
  if (!/[\p{Cf}<&$[\\\x60]/u.test(text)) return text;
  const mask = (s: string) => '*'.repeat(s.length);
  const input = text.replace(/\\(?=[\r\n])|\p{Cf}|&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z\d]{1,31});|<!--(?:(?!-->|<!--)[\s\S])*-->|<\/?[a-z](?:[^<>"']|"[^"]*"|'[^']*')*>/giu, mask);
  const open = new Map<string, number>();
  const brackets: number[] = [];
  const destination: number[] = [];
  const ranges: Array<{ start: number; end: number }> = [];
  for (const { 0: symbol, index } of input.matchAll(/\\[\\$\x60()[\]]|\$+|\x60+|[()[\]]/g)) {
    let start: number | undefined;
    if (symbol === '(') {
      if (destination.length || input[index - 1] === ']') destination.push(index);
    } else if (symbol === ')') start = destination.pop();
    else if (symbol === '[') brackets.push(input[index - 1] === '!' ? index - 1 : index);
    else if (symbol === ']') start = brackets.pop();
    else if (symbol === '\\(' || symbol === '\\[') open.set(symbol === '\\(' ? '\\)' : '\\]', index);
    else if (open.has(symbol)) {
      start = open.get(symbol);
      open.delete(symbol);
    } else if (symbol[0] !== '\\') open.set(symbol, index);
    if (start === undefined) continue;
    while (ranges.length && ranges.at(-1)!.end > start) start = Math.min(start, ranges.pop()!.start);
    ranges.push({ start, end: index + symbol.length });
  }
  if (!ranges.length) return input;
  const parts: string[] = [];
  let last = 0;
  for (const { start, end } of ranges) {
    // 符号、数字或单位均可单独成为链接或公式。隐藏完整标记，使外部间隙也能与相邻读数合并。
    parts.push(input.slice(last, start), mask(input.slice(start, end)));
    last = end;
  }
  return parts.join('') + input.slice(last);
}
