import type { Root, RootContent } from 'mdast';
import { createArticleParser, isSafeAliasNode, visibleText } from '@/lib/article-toc';
import { texTokens } from '@/lib/math-delimiter-scan';
import { normalizeMathWithOffsets } from '@/lib/math-delimiters';
import { extractWikiLinks, wikiLinkLabelRange } from '../../wiki/wikilinks';
import { clippedLiterals, digit, digitGroup, endsInComparison, hanDigit } from '../../sources/numeric-boundary';
import { parseSourceMarkdown } from '../../sources/source-markdown';
import { markdownLabelEnd, markdownVisibility } from '../../wiki/markdown-visibility';

const parser = createArticleParser(true);
const formatting = /[*_~$\[|&\\<>\x60\p{Cf}]|[^\S ]| {2}|^ *(?:>|#{1,6}\s|[-+]\s|\d+[.)]\s)/mu;

interface Prose {
  text: string;
  starts: number[];
  ends: number[];
}

/** 同段中文的折行可省略空格。保留词间和数字分组空格、块尾换行与原始坐标。 */
function comparableProse(prose: Prose, blocks: Array<{ to: number }>, keepReferenceGap = false): Prose {
  const boundaries = new Set(blocks.map(block => block.to));
  const text = prose.text.replace(/[^\S ]/gu, (_, at) => boundaries.has(at) ? '\n' : ' ');
  const cjk = /[\p{Ideographic}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}，。！？、；：（）「」『』《》]/u;
  const joins = (char: string) => cjk.test(char) || hanDigit.test(char);
  const omitted = new Set<number>();
  const folded = text.replace(/ +/g, (spaces, at) => {
    const next = at + spaces.length;
    if (keepReferenceGap && /^[\[［] *\p{N}/u.test(text.slice(next, next + 96))) return ' ';
    if (!joins(preceding(text, at)) && !joins(character(text, next))) return ' ';
    for (let i = at; i < at + spaces.length; i++) omitted.add(i);
    return '';
  });
  if (folded.length === text.length) return { ...prose, text };
  return {
    text: folded,
    starts: prose.starts.filter((_, i) => text[i] !== ' ' || (!omitted.has(i) && text[i - 1] !== ' ')),
    ends: prose.ends.filter((_, i) => text[i] !== ' ' || (!omitted.has(i) && text[i + 1] !== ' ')),
  };
}

/** 只有局部修订要区分“甲组 [1]”的出处与“甲组[1]”的下标。严格摘录沿用原来的折行规则。 */
export function claimWords(source: ReturnType<typeof articleProse>) {
  return /\s[\[［]/u.test(source.text) ? comparableProse(source, source.blocks, true) : source.comparable;
}

/** 解析器会把字符实体和转义合并为可见文字。先恢复每个字符的原稿范围，再跳过图注中的排版标记。 */
function appendText(prose: Prose, from: number, raw: string, value: string, entities: Map<string, string>, literal = false) {
  const { starts, ends } = prose;
  const base = prose.text.length;
  prose.text += value;
  if (raw === value) {
    for (let i = from; i < from + raw.length; i++) {
      starts.push(i);
      ends.push(i + 1);
    }
    return;
  }

  let decoded = '';
  const left: number[] = [], right: number[] = [];
  const parts = literal ? /[\s\S]/g : /\\[!-/:-@[-\x60{-~]|&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z\d]{1,31});|[\s\S]/gi;
  for (const { 0: part, index } of raw.matchAll(parts)) {
    let chars = part;
    if (part.length > 1) {
      if (part[0] === '\\') chars = part.slice(1);
      else {
        // 用同一个 Markdown 解析器处理十进制、十六进制和命名实体，单篇内复用。
        chars = entities.get(part) ?? visibleText(parser.parse(part));
        entities.set(part, chars);
      }
    }
    decoded += chars;
    for (let i = 0; i < chars.length; i++) {
      left.push(from + index);
      right.push(from + index + part.length);
    }
  }

  // 图注的 alt 没有子节点位置信息。两端向内对齐，无法确定边界时保守覆盖该节点，不能跨到相邻原话。
  let first = -1, last = decoded.length;
  for (let i = 0; i < value.length; i++) {
    const j = value.length - i - 1;
    first = decoded.indexOf(value[i], first + 1);
    last = last > 0 ? decoded.lastIndexOf(value[j], last - 1) : -1;
    if (first < 0 || last < 0) {
      starts.length = ends.length = base + value.length;
      starts.fill(from, base);
      ends.fill(from + raw.length, base);
      return;
    }
    starts[base + i] = left[first];
    ends[base + j] = right[last];
  }
}

/** 跳过转义和字面命令。只剔除实际参与公式解析的百分号及其后的同行内容。 */
export function withoutMathComments(value: string, skip?: (comment: string, index: number) => void) {
  if (!value.includes('%')) return value;
  const tokens = texTokens();
  let start = 0, result = '';
  let token: RegExpExecArray | null;
  while ((token = tokens.exec(value))) {
    if (token[0] !== '%') continue;
    result += value.slice(start, token.index);
    while (tokens.lastIndex < value.length && !/[\r\n]/.test(value[tokens.lastIndex])) tokens.lastIndex++;
    skip?.(value.slice(token.index, tokens.lastIndex), token.index);
    start = tokens.lastIndex;
  }
  return result + value.slice(start);
}

// KaTeX 间距、字号与字体命令只影响排版。命令名止于字母，后接数字时也能辨认。
const mathLayout = [
  /\\(?:(?:text)?color|hspace\*?|[hm]skip|m?kern)\s*\{[^{}]*\}/g,
  /\\(?:[hm]skip|m?kern)\s*(?:[+-]\s*)?(?:\d+(?:\.\d*)?|\.\d+)\s*(?:mu|em|ex|pt|pc|cm|mm|in|bp|dd|cc|nd|nc|sp|px)/g,
  /(?<!\\)~|\\[,!:; >]|\\(?:q?quad|enspace|enskip|(?:neg)?(?:thin|med|thick)space|space|nobreakspace|nobreak|allowbreak)(?![a-zA-Z])/g,
  /\\(?:tiny|sixptsize|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|(?:display|text|script|scriptscript)style)(?![a-zA-Z])/g,
  /\\(?:boxed|hbox|boldsymbol|bm|bold|rm|sf|tt|bf|it|cal|Bbb|frak|emph)(?![a-zA-Z])/g,
  /\\(?:math(?:rm|bf|it|sf|sfit|tt|normal|bb|cal|frak|scr)|text(?:rm|bf|it|sf|tt|normal|md|up)?)(?![a-zA-Z])/g,
];

/** 只对照数字、符号和单位。保留运算及相邻参数的分隔，不计算公式。 */
export function formulaText(value: string) {
  let plain = value.replace(/\\%/g, '%').replace(/\$\$/g, '');
  for (const pattern of mathLayout) plain = plain.replace(pattern, '');
  // 简单数值可以把负号和数值分别分组。分数、二项式的首个参数不能和命令名连成一个词。
  if (!/\\[a-z]/i.test(plain)) return plain.replace(/[{}]/g, '');
  return plain.replace(/(?<!\}|\\(?:[cdt]?frac|[dt]?binom))\{|\}(?!\{)/g, '');
}

/** 跳过 Markdown 去掉的容器前缀，遮掉原位置上的公式注释，避免重复的数字对齐到注释中。 */
function projectMath(raw: string, value: string, skip: (from: number, length: number) => void) {
  // 位置映射也要跳过命令本身，避免把间距或颜色参数中的同值数字对齐到正文。
  for (const pattern of mathLayout) {
    for (const { index, 0: token } of raw.matchAll(pattern)) skip(index, token.length);
  }
  const percents = raw.matchAll(/%/g);
  let next = 0;
  const clean = withoutMathComments(value, (comment, at) => {
    for (const char of value.slice(next, at)) if (char === '%') percents.next();
    const index = percents.next().value?.index;
    if (index !== undefined) skip(index, comment.length);
    next = at + 1;
  });
  return formulaText(clean);
}

/** 对同一父节点下已经解码的文字只保留 Wiki 链接显示名。偏移映射与文字一起收拢。 */
function projectWikiLinks(prose: Prose, base: number, scan: string) {
  const links = extractWikiLinks(scan);
  if (!links.length) return;
  const { starts, ends, text } = prose;
  let cursor = base, write = base;
  const parts: string[] = [];
  const keep = (end: number) => {
    parts.push(text.slice(cursor, end));
    starts.copyWithin(write, cursor, end);
    ends.copyWithin(write, cursor, end);
    write += end - cursor;
  };
  for (const link of links) {
    // 目标本身必须在同一个文字节点，只有别名可横跨强调、公式和行内代码。
    const inline = link.raw.indexOf('\ufffc');
    if (inline >= 0 && (!link.alias || inline < link.raw.indexOf('|'))) continue;
    const label = wikiLinkLabelRange(link, inline >= 0);
    keep(base + link.position.start);
    cursor = base + label.start;
    keep(base + label.end);
    cursor = base + link.position.end;
  }
  keep(text.length);
  starts.length = ends.length = write;
  prose.text = text.slice(0, base) + parts.join('');
}

const mathSpaceTokens = new RegExp(texTokens().source + '|\\\\(?:text(?:rm|bf|it|sf|tt|normal|md|up)?|hbox|mbox)\\s*\\{|\\s+', 'g');

function articleProse(source: string, original?: Root) {
  // 必须先按整篇写入稿识别公式，再解析 Markdown。否则公式中的减号、强调等会被拆成多个节点。
  const offsets = normalizeMathWithOffsets(source);
  const body = offsets.text;
  const tree = body === source && original ? original : parseSourceMarkdown(body);
  const prose: Prose = { text: '', starts: [], ends: [] };
  const { hidden } = markdownVisibility(tree, body);
  let masked: string[] | undefined;
  const rows = new Map<number, string>();
  const mathSpaces = new Map<number, 'argument' | 'ordinary'>();
  const mathRanges: Array<{ start: number; end: number; value: string }> = [];
  const blocks: Array<{ start: number; end: number; from: number; to: number }> = [];
  const entities = new Map<string, string>();
  const visit = (node: Root | RootContent) => {
    if (hidden.has(node)) return;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    if (node.type === 'tableRow') {
      // 保留单元格次序和空列，不能将相邻行拼成依据，或仅凭一个相同数字认定为原话。
      const cells = node.children.filter(cell => !hidden.has(cell)).map(cell => {
        const offset = prose.text.length;
        visit(cell);
        return prose.text.slice(offset).trim();
      });
      if (cells.filter(Boolean).length > 1) rows.set(offsets.start(start), JSON.stringify(cells));
      return;
    }
    const blockStart = prose.text.length;
    const image = node.type === 'image' || node.type === 'imageReference';
    const formula = node.type === 'inlineMath' || node.type === 'math';
    if (node.type === 'text' || formula || node.type === 'inlineCode' || node.type === 'code' || image) {
      // 围栏首行的语言和元数据不在代码正文中。缩进代码内的字面围栏照常显示。
      const fence = node.type === 'code' && body.slice(start, end).match(/^(?:~{3,}|\x60{3,})[^\r\n]*(?:\r\n?|\n|$)/);
      const from = image ? start + 2 : fence ? start + fence[0].length : start;
      const to = image ? markdownLabelEnd(body, from, end) : end;
      const raw = body.slice(from, to);
      // 图注中的行内标签会被解析器原样放进 alt。与普通段落一样不让它隔断数字和符号。
      const value = image ? (node.alt ?? '').replace(/<\/?[a-z][\w:-]*(?:\s[^<>]*)?\/?>/gi, '')
        : node.value;
      if (formula) mathRanges.push({ start: offsets.start(start), end: offsets.end(end), value });
      if (formula && /\s/u.test(raw)) {
        // 只标记可省的公式空白，保留文本参数和字面命令。严格摘录仍用原坐标与原文。
        let literal = 0;
        for (const { index, 0: token } of raw.matchAll(mathSpaceTokens)) {
          if (token.startsWith('\\verb') || token === '\\{') continue;
          if (token.endsWith('{') && (literal || token !== '{')) literal++;
          else if (token === '}' && literal) literal--;
          else if (!literal && /^\s/u.test(token)) {
            // 这里还看得到参数括号。可见投影会去掉部分括号，不能把“}{”两侧的数字误当成分组数字。
            const around = raw[index - 1] + raw[index + token.length];
            const argument = /[{}()[\]]/u.test(around)
              || /\\(?:[cdt]?frac|[dt]?binom|sqrt)(?:\s*\p{N})?$/u.test(raw.slice(Math.max(0, index - 24), index));
            mathSpaces.set(offsets.start(from + index), argument ? 'argument' : 'ordinary');
          }
        }
      }
      const visible = formula
        ? projectMath(raw, value, (at, length) => {
          masked ??= body.split('');
          masked.fill('\0', from + at, Math.min(to, from + at + length));
        })
        : image && raw.includes('$') ? formulaText(value) : value;
      appendText(prose, from, masked ? masked.slice(from, to).join('') : raw, visible.replace(/\p{Cf}/gu, ''), entities,
        formula || node.type === 'code' || node.type === 'inlineCode');
    }
    if ('children' in node) {
      if (node.children.some(child => child.type === 'text' && child.value.includes('[['))) {
        let scan = '';
        for (const child of node.children) {
          const from = prose.text.length;
          visit(child);
          // 扫描时不把代码和数学里的方括号当成链接。显示名中的行内内容仍从原投影取回。
          if (child.type === 'text') scan += prose.text.slice(from);
          else scan += (isSafeAliasNode(child) ? '\ufffc' : '[').repeat(prose.text.length - from);
        }
        projectWikiLinks(prose, blockStart, scan);
      } else node.children.forEach(visit);
    }
    if (['paragraph', 'heading', 'tableCell', 'break', 'math', 'code'].includes(node.type)) {
      // 段内换行不截断直接引语。记录原稿与可见文字的边界，独立段落、列表项、表格单元格互不配对。
      if (node.type !== 'break') blocks.push({ start: offsets.start(start), end: offsets.end(end), from: blockStart, to: prose.text.length });
      prose.text += '\n';
      prose.starts.push(node.type === 'break' ? start : end);
      prose.ends.push(end);
    }
  };
  visit(tree);
  const rowKeys = new Set(rows.values());
  // 材料分块可能只有表体，解析器会当作普通段落。只取两端有竖线的完整一行。
  if (prose.text.includes('|')) {
    for (const raw of prose.text.split(/\r\n?|\n/)) {
      const line = raw.trim();
      if (line.startsWith('|') && line.endsWith('|')) {
        rowKeys.add(JSON.stringify(line.slice(1, -1).split('|').map(cell => cell.trim())));
      }
    }
  }
  if (source !== body) {
    prose.starts = prose.starts.map(offsets.start);
    prose.ends = prose.ends.map(offsets.end);
    if (masked) {
      const original = source.split('');
      for (let i = 0; i < masked.length; i++) if (masked[i] === '\0') original[offsets.start(i)] = '\0';
      masked = original;
    }
  }
  return { ...prose, comparable: comparableProse(prose, blocks), blocks, rows, rowKeys, mathSpaces, mathRanges, boundaries: masked?.join('') ?? source };
}

/** Markdown 三种换行均可结束一行。只在当前行内回溯，保留原稿偏移。 */
export function lineStart(text: string, at: number) {
  while (at > 0 && text[at - 1] !== '\n' && text[at - 1] !== '\r') at--;
  return at;
}

/** 内部坐标用 UTF-16 码元，判断词和读数边界时须看完整码点（如数学字体的 𝟚）。 */
function character(text: string, offset: number) {
  const code = text.codePointAt(offset);
  return code === undefined ? '' : String.fromCodePoint(code);
}

export function preceding(text: string, offset: number) {
  return character(text, offset - (/[\uDC00-\uDFFF]/.test(text[offset - 1] ?? '') ? 2 : 1));
}

const emphasizedSuffix = new RegExp('^(?:[.,．][*_~]+' + digit.source + '|\\p{Zs}[*_~]+' + digitGroup + ')', 'u');
const startsGroup = new RegExp('^' + digitGroup, 'u');
const markedGroup = new RegExp('^[*_~]*' + digitGroup, 'u');
const markedNumber = new RegExp('^[*_~]+[.．]?' + digit.source, 'u');
const emphasizedNumber = new RegExp('(\\*{1,3}|_{1,3}|~~)' + digit.source + '+[.．,]?\\1$', 'u');
const isWord = (char: string) => /[\p{Script=Latin}_]/u.test(char) || digit.test(char);

function splitsToken(text: string, at: number, markdown = true) {
  if (at <= 0 || at >= text.length) return false;
  if (/[\uDC00-\uDFFF]/.test(text[at])) return true;
  const left = preceding(text, at), right = character(text, at);
  if (isWord(left) && isWord(right)) return true;
  if (digit.test(left) && /[.,．]/.test(right) && digit.test(character(text, at + 1))) return true;
  if (digit.test(right) && /[.,．]/.test(left) && digit.test(preceding(text, at - 1))) return true;
  // 0.25 与 0.25% 表示不同的数。单位也可能用 TeX 转义或与数字间隔一个窄空格。
  if (digit.test(left) && /^[\p{Zs}\t]*[*_~]*\\?[%％﹪٪‰‱]/u.test(text.slice(at))) return true;
  // 字面强调记号可能仍留在数字、千分位和单位之间，边界两侧都不能只摘一半。
  if (digit.test(left) && emphasizedSuffix.test(text.slice(at))) return true;
  // 普通空格和窄空格可作千分位。中文逗号仍能分隔两项表述。
  const separator = digit.test(right) ? at - 1 : at;
  if (/\p{Zs}/u.test(text[separator]) && digit.test(preceding(text, separator))
    && startsGroup.test(text.slice(separator + 1, separator + 9))) return true;
  // 省略零的 .25 也是小数。负号和数值之间可能有空格，但不能跨行或把列表标记当成负号。
  const point = /[.．]/;
  if (digit.test(right) && point.test(left)) return true;
  if (!digit.test(right) && !(point.test(right) && digit.test(character(text, at + 1)))
    && !markedNumber.test(text.slice(at))) return false;
  let prefix = at;
  while (prefix > 0 && /[*_~]/.test(text[prefix - 1])) prefix--;
  if (prefix < at || /[*_~]/.test(right)) {
    if (/[.．]/.test(text[prefix - 1] ?? '')) return true;
    if (/[,\p{Zs}]/u.test(text[prefix - 1] ?? '') && digit.test(preceding(text, prefix - 1))
      && (text[prefix - 1] === ',' || markedGroup.test(text.slice(prefix)))) return true;
  }
  let sign = at - 1;
  while (sign >= 0 && /[\p{Zs}\t]/u.test(text[sign])) sign--;
  // 中文紧贴强调时，部分成对标记仍是字面文字。符号和数字可以分别带标记。
  if (/[*_~]/.test(text[sign] ?? '')) {
    if (emphasizedNumber.test(text.slice(lineStart(text, sign), sign + 1))) return true;
    while (sign >= 0 && /[\p{Zs}\t*_~]/u.test(text[sign])) sign--;
  }
  if (sign < 0) return false;
  if (endsInComparison(text.slice(0, sign + 1), !markdown)) return true;
  if (!/[+＋−－-]/.test(text[sign]) || digit.test(preceding(text, sign))) return false;
  // 原稿行首的 - 暂留给解析结果判断。真正的列表会去掉标记，表格、公式和代码则会保留符号。
  const bullet = markdown && /[ \t]/.test(text[sign + 1]) && /[+-]/.test(text[sign])
    && /^[ \t>]*$/.test(text.slice(lineStart(text, sign), sign));
  return !bullet;
}

/** 逐字范围不变。选中数字前后的空白不能让符号、千分位或单位脱离数字。 */
function wholeTokens(text: string, start: number, end: number, markdown = true) {
  if (splitsToken(text, start, markdown) || splitsToken(text, end, markdown)) return false;
  let left = start, right = end;
  while (left < right && /\s/.test(text[left])) left++;
  while (right > left && /\s/.test(text[right - 1])) right--;
  return (left === start || !splitsToken(text, left, markdown)) && (right === end || !splitsToken(text, right, markdown));
}

/** 全文对照与逐字摘录共用完整数值边界。多个分块可能先命中相似数值，再命中正确摘录。 */
export function findStatement(text: string, statement: string, from = 0, check?: (start: number, end: number) => boolean) {
  if (!statement) return -1;
  for (let i = text.indexOf(statement, from); i >= 0; i = text.indexOf(statement, i + 1)) {
    const end = i + statement.length;
    if (check ? check(i, end) : wholeTokens(text, i, end)) return i;
  }
  return -1;
}

/** 仅在一组候选修订中复用正文和材料的可见文本，避免每条摘录都解析一遍长文。 */
export class VerificationExcerpts {
  private readonly views = new Map<string, ReturnType<typeof articleProse>>();

  prose(text: string, tree?: Root) {
    let view = this.views.get(text);
    if (!view) {
      view = articleProse(text, tree);
      this.views.set(text, view);
    }
    return view;
  }

  statements(sources: string[]) {
    const evidence = new Set(sources);
    for (const source of sources) {
      if (formatting.test(source) || hanDigit.test(source) || source.includes(' ')) evidence.add(this.prose(source).comparable.text.trim());
    }
    return [...evidence];
  }

  private matchAt(text: string, quote: string) {
    // 先逐字定位。含数字时再核对可见范围，不能把 −**25%** 中的 25% 当成正数。
    const numeric = digit.test(quote);
    if (!formatting.test(text) && !hanDigit.test(text)) return (start: number, end: number) => wholeTokens(text, start, end);
    return (start: number, end: number) => {
      const { comparable: view, boundaries } = this.prose(text);
      if (!wholeTokens(boundaries, start, end)) return false;
      let first = view.ends.findIndex(offset => offset > start);
      let last = view.starts.findLastIndex(offset => offset < end);
      // 不能只命中链接地址、注释、隐藏单元格或空白。若后文另有可见摘录，继续逐字查找。
      if (first < 0 || last < first) return false;
      while (first <= last && /\s/u.test(view.text[first])) first++;
      while (last >= first && /\s/u.test(view.text[last])) last--;
      if (first > last) return false;
      if (!numeric) return true;
      return view.starts[first] >= start && view.ends[last] <= end
        && wholeTokens(view.text, first, last + 1, false);
    };
  }

  find(text: string, quote: string, from = 0): number {
    return findStatement(text, quote, from, this.matchAt(text, quote));
  }

  /** 原选块必须先命中。跨块时只用原位置排除假命中，不在其他材料中另找证据。 */
  hasSource(chunk: { text: string }, quote: string): boolean {
    const clipped = clippedLiterals(chunk);
    if (!clipped) return this.has(chunk.text, quote);
    const { source, offset, ranges } = clipped;
    const selected = this.matchAt(chunk.text, quote);
    let original: ((start: number, end: number) => boolean) | undefined;
    return findStatement(chunk.text, quote, 0, (a, b) => {
      if (!selected(a, b)) return false;
      const start = offset + a, end = offset + b;
      if (!ranges.every(range => range.start >= end || range.end <= start
        || (range.codeFrom !== undefined && start >= range.codeFrom && end <= range.end
          && wholeTokens(source, start, end, false)))) return false;
      // 原文只可否决当前命中，不能用其他块的同一句替代。未命中时不解析全文。
      original ??= this.matchAt(source, quote);
      return source.startsWith(quote, start) && original(start, end);
    }) >= 0;
  }

  has(text: string, quote: string): boolean {
    return this.find(text, quote) >= 0;
  }
}

/** 检索和应用修订均要求在正文唯一定位，不猜测重复片段的归属。 */
export function uniqueExcerptStart(body: string, excerpt: string, excerpts = new VerificationExcerpts()): number {
  if (!excerpt.trim()) return -1;
  const start = body.indexOf(excerpt);
  return start >= 0 && body.indexOf(excerpt, start + 1) < 0 && excerpts.has(body, excerpt) ? start : -1;
}
