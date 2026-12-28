import path from 'path';
import { encode, decode } from 'gpt-tokenizer';
import { digit, digitGroup, endsDigit, endsInComparison, hanDigit, readingSurface, rememberClippedLiterals, startsDigit, type LiteralRange } from './numeric-boundary';

/**
 * 结构感知递归切分器。
 *
 * 设计要点（见 spec A.2）：
 * - 按来源分流分隔符阶梯：markdown（md/html）从 H2 起按标题切；
 *   plain（pdf/txt）按段落→中英句末标点切（修复通用阶梯无句界、空格对中文失效）。
 * - 按 token 计长（gpt-tokenizer 近似），不按字符——中文 1 字 ≈ 2–3 token。
 * - 逐级回退：当前层切不动则降级，最后 code-point 级硬切（代理对安全）。
 */
export type SourceKind = 'markdown' | 'plain';

export interface SourceChunk {
  id: string;         // 'c0' / 'c1' ...，源内顺序稳定
  heading: string;    // 最近 markdown 标题，无则 ''（best-effort）
  text: string;
  tokenCount: number;
}

export const CHUNK_TARGET = 1000;  // token
export const CHUNK_OVERLAP = 120;  // token（~12%）

const MARKDOWN_SEPARATORS = [
  '\n## ', '\n### ', '\n#### ', '\n##### ', '\n###### ',
  '\n```',
  // HR 作为边界附着在后块开头；不改为 '---\n' 后缀模式——
  // 那会让行尾恰为 --- 的普通文本被误切（失去两侧行边界保护）
  '\n---\n',
  '\n\n', '\n',
  '。', '！', '？', '. ', '! ', '? ', '；', '，',
  ' ', '',
];

const PLAIN_SEPARATORS = [
  '\n\n', '\n',
  '。', '！', '？', '. ', '! ', '? ', '；', '，',
  ' ', '',
];

export function sourceKindFor(filename: string): SourceKind {
  const ext = path.extname(filename).toLowerCase();
  return ext === '.md' || ext === '.mdx' || ext === '.html' || ext === '.htm'
    ? 'markdown'
    : 'plain';
}

// 资料可能在介绍分词器本身。特殊标记在这里始终是原文，不解释为控制 token。
const ordinaryText = { disallowedSpecial: new Set<string>() };

export function countTokens(text: string): number {
  return text ? encode(text, ordinaryText).length : 0;
}

export function chunkText(
  cleanText: string,
  kind: SourceKind,
  opts?: { target?: number; overlap?: number },
): SourceChunk[] {
  const target = opts?.target ?? CHUNK_TARGET;
  const overlap = opts?.overlap ?? CHUNK_OVERLAP;
  if (!cleanText.trim()) return [];
  const text = cleanText;

  const separators = kind === 'markdown' ? MARKDOWN_SEPARATORS : PLAIN_SEPARATORS;
  const pieces = recursiveSplit(text, separators, target);
  const parts = mergePieces(pieces, target);
  const blocks: LiteralRange[] = [];
  const surface = parts.length > 1 ? readingSurface(text, blocks) : text;
  const remember = rememberClippedLiterals(text, blocks);
  const merged = protectReadings(text, surface, parts, target);
  let offset = 0;

  const chunks: SourceChunk[] = [];
  let currentHeading = '';
  for (let i = 0; i < merged.length; i += 1) {
    const raw = merged[i];
    // heading 基于未加 overlap 的 raw 判定；overlap 极少跨 H2 边界
    // （H2 是最高优先切点），已知取舍
    const heading = findLeadingHeading(raw) ?? currentHeading;
    const previous = merged[i - 1];
    const extra = i > 0 && overlap > 0
      ? contextTail(previous, surface.slice(offset - previous.length, offset), raw, target, overlap) : '';
    offset += raw.length;
    const withOverlap = extra + raw;
    chunks.push({
      id: `c${i}`,
      heading: kind === 'plain' ? '' : heading,
      text: withOverlap,
      tokenCount: countTokens(withOverlap),
    });
    remember(chunks[i], offset);
    const lastHeading = findLastHeading(raw);
    if (lastHeading) currentHeading = lastHeading;
  }
  return chunks;
}

/** 用当前最高层分隔符切；单片仍超限则降一级；阶梯耗尽则硬切。 */
function recursiveSplit(text: string, separators: string[], target: number): string[] {
  if (countTokens(text) <= target) return [text];

  const index = separators.findIndex(sep => text.includes(sep));
  const sep = separators[index];
  if (!sep) return hardSplit(text, target);
  const rest = separators.slice(index + 1);

  const parts = splitKeepingSeparator(text, sep);
  if (parts.length === 1) return recursiveSplit(text, rest, target);

  const out: string[] = [];
  for (const part of parts) {
    if (countTokens(part) <= target) out.push(part);
    else {
      // 数十万处分隔符仍在单页抓取上限之内，不能把所有片段展开成函数参数。
      for (const piece of recursiveSplit(part, rest, target)) out.push(piece);
    }
  }
  return out;
}

/**
 * 切分但保留分隔符：
 * - 以 \n 开头的分隔符（标题/段落/代码栅栏）属于「下一片的开头」；
 * - 标点类分隔符属于「上一片的结尾」（句子在标点处收尾）。
 */
function splitKeepingSeparator(text: string, sep: string): string[] {
  const parts = text.split(sep);
  if (parts.length === 1) return [text];
  const isPrefix = sep.startsWith('\n');
  const out: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    let piece = parts[i];
    if (isPrefix && i > 0) piece = sep + piece;
    if (!isPrefix && i < parts.length - 1) piece = piece + sep;
    // 递归切分的前导空白也可能是缩进或上一层分隔符的一部分。
    if (!piece) continue;
    if (!piece.trim() && out.length) out[out.length - 1] += piece;
    else out.push(piece);
  }
  return out.length > 0 ? out : [text];
}

/** 硬切只在完整码点之间落刀。按实际 token 校验，单个码点已超过小预算时仅保留它本身。 */
function hardSplit(text: string, target: number): string[] {
  const out: string[] = [];
  let width = Math.max(1, target);
  for (let start = 0; start < text.length;) {
    const min = text.codePointAt(start)! > 0xffff ? 2 : 1;
    let end = Math.min(text.length, start + Math.max(min, width));
    while (true) {
      if (/[\uDC00-\uDFFF]/.test(text[end] ?? '')) end--;
      const piece = text.slice(start, end);
      const size = countTokens(piece);
      width = Math.max(1, Math.floor(piece.length * target / Math.max(1, size)));
      if (size <= target || end === start + min) {
        out.push(piece);
        start = end;
        break;
      }
      end = start + Math.max(min, Math.min(width, piece.length - 1));
    }
  }
  return out;
}

/** 贪心合并相邻小片直到逼近 target。 */
function mergePieces(pieces: string[], target: number): string[] {
  const out: string[] = [];
  let buf = '';
  let bufTokens = 0;
  for (const piece of pieces) {
    const t = countTokens(piece);
    if (buf && bufTokens + t > target) {
      out.push(buf);
      buf = '';
      bufTokens = 0;
    }
    buf += piece;
    bufTokens += t;
  }
  if (buf) out.push(buf);
  // 拼接后实际分词可能与各片之和不同。
  return out.flatMap(part => countTokens(part) > target ? hardSplit(part, target) : [part]);
}

const startsGroup = new RegExp('^[*_~$\x60]*' + digitGroup, 'u');
const nextColumn = new RegExp('^[^\\S\\r\\n]+' + digit.source, 'u');
const startsHanDigit = new RegExp('^(?:' + hanDigit.source + ')', 'u');
const endsHanDigit = new RegExp('(?:' + hanDigit.source + ')$', 'u');

/** 连在数字上的链接、公式和强调符号一起保留，避免切掉标记后负号失去作用。
 * 符号、千分位和单位之间可有连续空白或一次段内换行，沿用核查的 Unicode 数字范围。 */
function* readingSpans(text: string, surface: string) {
  let span: { start: number; end: number } | undefined;
  let last = '';
  let inRow = false;
  // 〇、〡等汉字也是数字，不能和普通汉字一起用作分隔符。
  for (const { 0: word, index } of surface.matchAll(/(?:[^\s\p{Script=Han}，。！？、；：]|\p{N})+/gu)) {
    const gap = span && text.slice(span.end, index);
    let end = last.length;
    while (end && /[*_~$\x60]/.test(last[end - 1])) end--;
    const before = last.slice(0, end);
    const together = gap && /^[^\S\r\n]*(?:(?:\r\n?|\n)[^\S\r\n]*)?$/u.test(gap);
    // 连续数表中，上行末列和下行首列不组成千分位。两侧都需能看到相邻数列。
    // 逐字核查会收拢紧邻汉字的排版空白，包括汉字数字两侧。
    const grouping = together && endsDigit.test(before) && (
      startsGroup.test(word)
      || (startsDigit.test(word) && (endsHanDigit.test(before) || startsHanDigit.test(word)))
    )
      && !(inRow && /[\r\n]/.test(gap) && nextColumn.test(surface.slice(index + word.length)));
    const marker = together && (
      endsInComparison(before, true)
      || /[-+＋−－]$/.test(before)
      || (before !== last && (startsDigit.test(word) || /^[.,．%％﹪٪‰‱*_~$\x60]/u.test(word)))
      || /^[$*_~\x60]+$/.test(last)
      || ((digit.test(last) || /[%％‰‱]/.test(last)) && /^(?:\\?[%％﹪٪‰‱]|[*_~$\x60])/u.test(word))
    );
    // 行中的减号、加号和大于号换到块首会变成列表或引用。连同它之前的
    // 同行字词一起保留。真正的行首保留缩进，不从前一行借用文字。
    let start = index;
    if (/^(?:[-+]$|>)/.test(word)) {
      while (start > 0 && /[\p{Zs}\t]/u.test(text[start - 1])) start--;
      if (start && start !== span?.end && !/[\r\n]/.test(text[start - 1])) {
        start -= /[\uDC00-\uDFFF]/.test(text[start - 1]) ? 2 : 1;
      }
    }
    if (span && (grouping || marker || start === span.end)) {
      span.end = index + word.length;
    } else {
      if (span && digit.test(text.slice(span.start, span.end))) yield span;
      span = { start, end: index + word.length };
    }
    inRow = !!gap && /^[^\S\r\n]+$/u.test(gap) && endsDigit.test(before) && startsDigit.test(word);
    last = word;
  }
  if (span && digit.test(text.slice(span.start, span.end))) yield span;
}

/** 只调整落在读数内部的切点。整项放得下就移到相邻块，放不下时单独成块。
 * 读数本身超过预算仍需硬切。正常片段不重新分词。 */
function protectReadings(text: string, surface: string, parts: string[], target: number): string[] {
  if (parts.length < 2 || !digit.test(text)) return parts;
  // 整段公式或代码超长时再检查里面的短读数。两个游标均只向前，长范围只比较一次预算。
  function guard(surface: string) {
    const spans = readingSpans(text, surface);
    let next = spans.next().value;
    return (at: number) => {
      while (next && next.end <= at) next = spans.next().value;
      if (!next || next.start >= at) return;
      const span = next;
      next = spans.next().value;
      if (countTokens(text.slice(span.start, span.end)) <= target) return span;
    };
  }
  const formatted = guard(surface);
  const literal = surface !== text ? guard(text) : undefined;
  let offset = 0, emitted = 0;
  const out: string[] = [];
  function append(end: number, join: boolean) {
    if (end <= emitted) return;
    const piece = text.slice(emitted, end);
    const last = out.at(-1);
    if (join && last && countTokens(last + piece) <= target) out[out.length - 1] += piece;
    else if (countTokens(piece) > target) {
      for (const sub of hardSplit(piece, target)) out.push(sub);
    } else out.push(piece);
    emitted = end;
  }
  for (const part of parts) {
    const start = offset;
    offset += part.length;
    if (offset <= emitted) continue;
    const span = formatted(offset) ?? literal?.(offset);
    if (span) {
      append(span.start, emitted > start);
      append(span.end, true);
      continue;
    }
    if (emitted === start) {
      out.push(part);
      emitted = offset;
    } else append(offset, true);
  }
  return out;
}

/** 重叠只复制上一块的原文后缀。若预算不够，从下一个完整行或句子开始，
 * 不把截掉负号、行名或词头的残片作为新的原文证据。 */
function contextTail(text: string, surface: string, raw: string, target: number, overlap: number): string {
  const tokens = encode(text, ordinaryText);
  const fits = (tail: string) => countTokens(tail) <= overlap && countTokens(tail + raw) <= target + overlap;
  if (tokens.length <= overlap && fits(text)) return text;
  // 解码仅用于估计窗口。实际文本始终从原稿按边界截取。
  const min = text.length - decode(tokens.slice(-overlap)).length;
  const ranges = readingSpans(text, surface);
  let next = ranges.next().value;
  for (const match of text.matchAll(/\r\n?|\n|[。！？]|[.!?](?=\s)/g)) {
    const start = match.index + match[0].length;
    if (start < min || start === text.length) continue;
    while (next && next.end <= start) next = ranges.next().value;
    if (next && next.start < start) continue;
    const tail = text.slice(start);
    if (!tail.trim()) break;
    if (fits(tail)) return tail;
  }
  return '';
}

function findLeadingHeading(text: string): string | null {
  const m = text.trimStart().match(/^#{1,6}\s+(.+)/);
  return m ? m[1].trim() : null;
}

function findLastHeading(text: string): string | null {
  const matches = [...text.matchAll(/^#{1,6}\s+(.+)$/gm)];
  return matches.length > 0 ? matches[matches.length - 1][1].trim() : null;
}
