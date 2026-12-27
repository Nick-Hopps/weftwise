import type { Root, RootContent } from 'mdast';
import { createArticleParser, isSafeAliasNode, visibleText } from '@/lib/article-toc';
import { normalizeMathWithOffsets } from '@/lib/math-delimiters';
import { extractWikiLinks, wikiLinkLabelRange } from '../../wiki/wikilinks';
import { markdownVisibility } from '../../wiki/markdown-visibility';

const parser = createArticleParser(true);
const formatting = /[*_~$\[|&\\<\x60\p{Cf}]|[^\S ]| {2}|^ *(?:>|#{1,6}\s|[-+]\s|\d+[.)]\s)/mu;

interface Prose {
  text: string;
  starts: number[];
  ends: number[];
}

/** 同段中文的折行可省略空格。保留词间和数字分组空格、块尾换行与原始坐标。 */
function comparableProse(prose: Prose, blocks: Array<{ to: number }>): Prose {
  const boundaries = new Set(blocks.map(block => block.to));
  const text = prose.text.replace(/[^\S ]/gu, (_, at) => boundaries.has(at) ? '\n' : ' ');
  const cjk = /[\p{Ideographic}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}，。！？、；：（）「」『』《》]/u;
  const omitted = new Set<number>();
  const folded = text.replace(/ +/g, (spaces, at) => {
    if (!cjk.test(text[at - 1] ?? '') && !cjk.test(text[at + spaces.length] ?? '')) return ' ';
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

/** 图片节点的 alt 已经反转义。使用原稿中的括号层级确定图注末尾，不能用 alt 的长度当偏移。 */
function imageLabelEnd(body: string, from: number, end: number): number {
  let nested = 0;
  for (let i = from; i < end; i++) {
    if (body[i] === '\\') i++;
    else if (body[i] === '[') nested++;
    else if (body[i] === ']') {
      if (nested === 0 && (i + 1 === end || body[i + 1] === '(' || body[i + 1] === '[')) return i;
      if (nested > 0) nested--;
    }
  }
  return end;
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

/** 先跳过成对反斜杠与转义的百分号。TeX 注释持续到当前行末。 */
export function withoutMathComments(value: string, skip?: (comment: string, index: number) => void) {
  return value.replace(/\\\\|\\%|%[^\r\n]*/g, (part, index) => {
    if (part[0] !== '%') return part;
    skip?.(part, index);
    return '';
  });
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

function articleProse(source: string, original?: Root) {
  // 必须先按整篇写入稿识别公式，再解析 Markdown。否则公式中的减号、强调等会被拆成多个节点。
  const offsets = normalizeMathWithOffsets(source);
  const body = offsets.text;
  const tree = body === source && original ? original : parser.parse(body);
  const prose: Prose = { text: '', starts: [], ends: [] };
  const { hidden } = markdownVisibility(tree, body);
  let masked: string[] | undefined;
  const rows = new Map<number, string>();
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
      const to = image ? imageLabelEnd(body, from, end) : end;
      const raw = body.slice(from, to);
      // 图注中的行内标签会被解析器原样放进 alt。与普通段落一样不让它隔断数字和符号。
      const value = image ? (node.alt ?? '').replace(/<\/?[a-z][\w:-]*(?:\s[^<>]*)?\/?>/gi, '')
        : node.value;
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
  return { ...prose, comparable: comparableProse(prose, blocks), blocks, rows, rowKeys, boundaries: masked?.join('') ?? source };
}

/** Markdown 三种换行均可结束一行。只在当前行内回溯，保留原稿偏移。 */
export function lineStart(text: string, at: number) {
  while (at > 0 && text[at - 1] !== '\n' && text[at - 1] !== '\r') at--;
  return at;
}

function splitsToken(text: string, at: number, markdown = true) {
  if (at <= 0 || at >= text.length) return false;
  const word = /[\p{Script=Latin}\p{N}_]/u;
  if (word.test(text[at - 1]) && word.test(text[at])) return true;
  const decimal = /\p{N}[.,．]\p{N}/u;
  if (decimal.test(text.slice(at - 1, at + 2)) || (at > 1 && decimal.test(text.slice(at - 2, at + 1)))) return true;
  const digit = /\p{N}/u;
  // 0.25 与 0.25% 表示不同的数。单位也可能用 TeX 转义或与数字间隔一个窄空格。
  if (digit.test(text[at - 1]) && /^[\p{Zs}\t]*\\?[%％﹪٪‰‱]/u.test(text.slice(at))) return true;
  // 普通空格和窄空格可作千分位。中文逗号仍能分隔两项表述。
  const separator = digit.test(text[at]) ? at - 1 : at;
  if (/\p{Zs}/u.test(text[separator]) && digit.test(text[separator - 1] ?? '')
    && /^\p{N}{3}(?!\p{N})/u.test(text.slice(separator + 1, separator + 5))) return true;
  // 省略零的 .25 也是小数。负号和数值之间可能有空格，但不能跨行或把列表标记当成负号。
  const point = /[.．]/;
  if (digit.test(text[at]) && point.test(text[at - 1])) return true;
  if (!digit.test(text[at]) && !(point.test(text[at]) && digit.test(text[at + 1] ?? ''))) return false;
  let sign = at - 1;
  while (sign >= 0 && /[\p{Zs}\t]/u.test(text[sign])) sign--;
  // 紧贴汉字和数字的 **−** 可能被 CommonMark 当作字面标点，仍不能据此去掉符号。
  if (/[*_~]/.test(text[sign] ?? '') && /(\*{1,3}|_{1,3}|~~)(?:[+＋−－-]|\p{N}+[.．,]?)\1$/u
    .test(text.slice(lineStart(text, sign), sign + 1))) return true;
  if (sign < 0 || !/[+＋−－-]/.test(text[sign]) || digit.test(text[sign - 1] ?? '')) return false;
  // 原稿行首的 - 暂留给解析结果判断。真正的列表会去掉标记，表格、公式和代码则会保留符号。
  const bullet = markdown && sign < at - 1 && /[+-]/.test(text[sign])
    && /^[ \t>]*$/.test(text.slice(lineStart(text, sign), sign));
  return !bullet;
}

/** 逐字范围不变，但选中数字前后的空白不能让负号、千分位或单位脱离数字。 */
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
      if (formatting.test(source) || source.includes(' ')) evidence.add(this.prose(source).comparable.text.trim());
    }
    return [...evidence];
  }

  find(text: string, quote: string, from = 0): number {
    // 先逐字定位。含数字时再核对可见范围，不能把 −**25%** 中的 25% 当成正数。
    const numeric = /\p{N}/u.test(quote);
    if (!formatting.test(text)) return findStatement(text, quote, from);
    return findStatement(text, quote, from, (start, end) => {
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
    });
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
