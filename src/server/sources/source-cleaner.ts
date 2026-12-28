import path from 'path';
import type { RootContent } from 'mdast';
import { createArticleParser } from '@/lib/article-toc';
import { isPdfTableValue } from './parsers/pdf-layout';

/**
 * 切分前的按来源预清洗。
 * - markdown（md/html→turndown 产物）：已结构化，仅做最小归一化，避免破坏标题/代码块。
 * - text（txt 等）：保留单位、分数和结构化空白。
 * - pdf（PDF.js 位置还原后的文字）：保留分页、表格行和上下标，合并段落内断行与断词。
 */
export type CleanerKind = 'markdown' | 'text' | 'pdf';

export function cleanerKindFor(filename: string): CleanerKind {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.md' || ext === '.mdx' || ext === '.html' || ext === '.htm') return 'markdown';
  if (ext === '.pdf') return 'pdf';
  return 'text';
}

export function cleanSourceText(raw: string, kind: CleanerKind): string {
  if (kind === 'markdown') return cleanMarkdown(raw.replace(/\r\n?/g, '\n'));
  if (kind === 'text') {
    const text = raw.replace(/\r\n?/g, '\n');
    // 只对简单行文保留旧的折叠规则。代码、引号、表格及单位等不能做整段 NFKC。
    if (!/^[\p{Letter}\p{Number}（），。！？、 ]+$/u.test(text) || /^ | $/.test(text)) return text;
    const normalized = text.replace(/[Ａ-Ｚａ-ｚ０-９]+/g, s => s.normalize('NFKC'));
    return /\p{Number}/u.test(text) ? normalized : normalized.replace(/ {2,}/g, ' ');
  }
  // pdf 完整清洗链（顺序敏感）
  // 只折叠全角字母数字、半角假名及连字。对整段做 NFKC 会把 10² 变成 102。
  let text = raw.replace(/\r\n?/g, '\n').normalize('NFC')
    .replace(/[\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A\uFF61-\uFF9F\uFB00-\uFB06]+/g, s => s.normalize('NFKC'));
  text = text.replace(/\u00AD/g, ''); // 软连字符（不可见，必须用转义写法）
  text = text.includes('\f') ? text.replace(/\f/g, '\n\n') : stripNumberedHeaders(text);
  text = mergeSoftNewlines(text); // 软换行合并
  return normalizeWhitespace(text);
}

const markdown = createArticleParser(true, { frontmatter: false });

/** 只收拢普通段落间的空行。代码、公式和原生 HTML 的边界由文章语法确定，包含列表内的块。 */
function cleanMarkdown(text: string): string {
  if (!text.includes('\n\n\n')) return text;
  let offset = 0;
  const pieces: string[] = [];
  function keep(block: RootContent) {
    if (block.type === 'list' || block.type === 'listItem' || block.type === 'blockquote' || block.type === 'footnoteDefinition') {
      block.children.forEach(keep);
    } else if (block.type === 'code' || block.type === 'math' || block.type === 'html') {
      const start = block.position?.start.offset;
      const end = block.position?.end.offset;
      if (start === undefined || end === undefined) return;
      pieces.push(text.slice(offset, start).replace(/\n{3,}/g, '\n\n'), text.slice(start, end));
      offset = end;
    }
  }
  markdown.parse(text).children.forEach(keep);
  pieces.push(text.slice(offset).replace(/\n{3,}/g, '\n\n'));
  return pieces.join('');
}

/** 行尾出现这些字符视为「句子/段落收尾」，换行保留 */
const SENTENCE_END = /[。！？．.!?:：;；]$/;

/**
 * CJK 字符范围（用于判断 CJK 行合并时不插入空格），端点全部用 \u 转义避免字面量歧义：
 * - U+3000-303F CJK 标点（含全角空格、「」。等）
 * - U+3040-30FF 平假名 + 片假名
 * - U+3400-4DBF CJK 扩展 A
 * - U+4E00-9FFF CJK 基本汉字
 * - U+F900-FAFF CJK 兼容表意文字
 * - U+FF00-FFEF 全角形式（有意包含：行尾全角括号/标点与下一行汉字合并不应插空格）
 */
const CJK_CHAR = /[\u3000-\u303F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;

function joinSoftLines(a: string, b: string): string {
  const last = a[a.length - 1] ?? '';
  const first = b[0] ?? '';
  return CJK_CHAR.test(last) && CJK_CHAR.test(first) ? a + b : `${a} ${b}`;
}

/** 只保护能辨出多列的连续数表。单列短行仍可能是公式的上下标或正文里的年份。 */
function numericTableRows(lines: string[]): Uint8Array {
  const rows = new Uint8Array(lines.length);
  let start = 0;
  let end = 0;
  let width = 0;
  let labeled = 0;
  let firstLabel: string | undefined;
  let confirmed = false;
  for (let i = 0; i <= lines.length; i++) {
    const value = lines[i]?.trim();
    const cells = value ? value.split(/\s+/) : [];
    // 按单元格辨认数字，保留科学计数法、单位、比较符和缺值标记。已有明确列距时也容许行名。
    const numeric = cells.filter(isPdfTableValue).length;
    // 没有可分列的表头时，由多个不同行名后面的等宽数据确认列数。
    if ((width < 2 || (!confirmed && cells.length > width))
      && cells.length > 1 && numeric === cells.length - 1 && !/\p{N}/u.test(cells[0])) {
      width = cells.length;
      firstLabel = cells[0];
      labeled = 0;
    }
    const aligned = width >= 2 && cells.length <= width && numeric >= cells.length - 1;
    if (cells.length && (numeric === cells.length || aligned)) {
      // 孤立文字也可能是下一段开头，只有后续多列行能确认它是缺值的行名。
      if (cells.length > 1) {
        if (cells.length === width) labeled++;
        if (numeric === cells.length || (labeled >= 2 && firstLabel !== cells[0])) confirmed = true;
        end = i + 1;
      } else if (numeric > 0 && end === i && end > start) end = i + 1;
      continue;
    }
    if (confirmed && end > start) rows.fill(1, start, value ? end : i);
    start = i + 1;
    end = start;
    width = cells.length;
    labeled = 0;
    firstLabel = undefined;
    confirmed = !!value?.includes('\t');
  }
  return rows;
}

function mergeSoftNewlines(text: string): string {
  const lines = text.split('\n');
  const numericRows = numericTableRows(lines);
  const paragraphs: string[] = [];
  let buf = '';
  for (const [i, line] of lines.entries()) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (buf) {
        paragraphs.push(buf);
        buf = '';
      }
      continue;
    }
    // PDF.js 有时把整行紧凑数表合成一个片段，列间只剩普通空格。保留行界，避免空值错列。
    const sparse = /^\t|\t\t/.test(line);
    if (sparse || trimmed.includes('\t') || numericRows[i]) {
      if (buf) paragraphs.push(buf);
      // 连续或开头的制表符代表缺失的列，压成空格就无法区分数值属于哪一列。
      paragraphs.push(sparse ? line : trimmed.replace(/\t/g, ' '));
      buf = '';
    } else if (!buf) {
      buf = trimmed;
    } else if (/[A-Za-z]-$/.test(buf) && /^[a-z]/.test(trimmed)) {
      buf = buf.slice(0, -1) + trimmed;
    } else if (SENTENCE_END.test(buf)) {
      paragraphs.push(buf);
      buf = trimmed;
    } else {
      buf = joinSoftLines(buf, trimmed);
    }
  }
  if (buf) paragraphs.push(buf);
  return paragraphs.join('\n\n');
}

/** 兼容没有显式分页的纯文本输入，只接受贯穿全文的同一页眉和连续尾页码。 */
function stripNumberedHeaders(text: string): string {
  if (text.includes('\n\n')) return text;
  const lines = text.split('\n');
  const header = lines[0].trim();
  if (header.length > 40 || !/\p{L}{2}/u.test(header)) return text;
  let start = 0;
  let page = 1;
  const bodies: string[] = [];
  for (let i = 1; i <= lines.length; i++) {
    if (i !== lines.length && lines[i].trim() !== header) continue;
    if (i - start < 3 || lines[i - 1].trim() !== String(page)) return text;
    bodies.push(lines.slice(start + 1, i - 1).join('\n'));
    start = i;
    page++;
  }
  return bodies.length >= 3 ? bodies.join('\n\n') : text;
}

function normalizeWhitespace(text: string): string {
  return text
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '') // 控制字符（不含 \t \n \r）
    .replace(/ {2,}/g, ' ')
    .replace(/ +\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^[ \n]+|[ \n]+$/g, '');
}
