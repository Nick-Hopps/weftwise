import path from 'path';
import { encode, decode } from 'gpt-tokenizer';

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
  const merged = mergePieces(pieces, target);

  const chunks: SourceChunk[] = [];
  let currentHeading = '';
  for (let i = 0; i < merged.length; i += 1) {
    const raw = merged[i];
    // heading 基于未加 overlap 的 raw 判定；overlap 极少跨 H2 边界
    // （H2 是最高优先切点），已知取舍
    const heading = findLeadingHeading(raw) ?? currentHeading;
    let extra = i > 0 && overlap > 0 ? takeLastTokens(merged[i - 1], overlap) : '';
    // BPE 在拼接点可能重新分词，超限时只缩短重叠，不动当前块正文。
    while (extra && countTokens(extra + raw) > target + overlap) {
      extra = extra.slice(extra.codePointAt(0)! > 0xffff ? 2 : 1);
    }
    const withOverlap = extra + raw;
    chunks.push({
      id: `c${i}`,
      heading: kind === 'plain' ? '' : heading,
      text: withOverlap,
      tokenCount: countTokens(withOverlap),
    });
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

/** 取文本末尾约 n 个 token（用于 overlap）；剔除解码边界可能产生的残缺替换符。 */
function takeLastTokens(text: string, n: number): string {
  const tokens = encode(text, ordinaryText);
  if (tokens.length <= n) return text;
  for (let start = tokens.length - n; start < tokens.length; start++) {
    const suffix = decode(tokens.slice(start));
    if (text.endsWith(suffix) && countTokens(suffix) <= n) return suffix;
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
