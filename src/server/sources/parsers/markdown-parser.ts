import { isMap, isScalar, isSeq, parseDocument } from 'yaml';
import type { RootContent } from 'mdast';
import { MARKDOWN_FRONTMATTER_START } from '@/lib/ingest-input';
import { createArticleParser } from '@/lib/article-toc';
import { validateFrontmatter } from '../../wiki/frontmatter';
import { extractWikiLinks } from '../../wiki/wikilinks';
import type { ParsedSource } from '../parser-registry';

function structuredHeader(node: unknown): boolean {
  return isMap(node) || (isSeq(node) && (!!node.flow || node.items.some(structuredHeader)));
}

const markdownParser = createArticleParser(true, { frontmatter: false });

/** 常规字段优先，包括序列内的映射。只把可能跨过行内标记的分隔符留给 Markdown 核实。 */
function hasYamlFields(node: unknown): boolean {
  if (isSeq(node)) return node.items.some(hasYamlFields);
  if (!isMap(node)) return false;
  return node.items.some(({ key }) => {
    if (isSeq(key)) return false; // Markdown 脚注和链接定义可能被 YAML 识别成序列键
    if (!isScalar(key) || key.type !== 'PLAIN') return true;
    const label = String(key.value);
    if (/^(?:[+*]|\d{1,9}[.)])\s+[*_~\x60$!\[]/.test(label)) return false;
    return label.startsWith('~~~') || !/[\x60$*~]/.test(label);
  });
}

function labelSuffix(value: string) {
  return /^:[ \t]+/.test(value) && !/^:\s*["'\[{]/.test(value);
}

/** 链接定义、跨主题引用和清单也是合法 Markdown，不能仅凭方括号判断。 */
function markdownLine(text: string): boolean {
  const line = text.trim().replace(/^(?:[-+*]|\d{1,9}[.)])\s+/, '');
  if (/^!?\[[^\]\n]*\](?:\(|\[)/.test(line)) return true;
  if (/^\[[ xX]\]\s+/.test(line)) return true;
  if (!line.startsWith('[[')) return false;
  const link = extractWikiLinks(line)[0]?.raw;
  return !!link && line.startsWith(link) && !/[,{}]|:\s/.test(link)
    && (link === line || labelSuffix(line.slice(link.length)));
}

/** GFM 可把表格后的字段也当成一行。竖线在块标量、未闭合的引号或集合内时不能证明有两格。 */
function tableLine(line: string, secondCell: number | undefined) {
  if (!line.includes('|')) return false;
  const field = /^[^|:\n]+:[ \t]+/.exec(line);
  if (!field) return true;
  // 让 GFM 判断是否真的有下一格。转义的竖线或末尾的边界符不会增加单元格。
  if (secondCell === undefined) return false;
  const first = line.slice(0, secondCell).trimEnd();
  if (markdownLine(first.slice(field[0].length))) return true;
  const doc = parseDocument(first, { logLevel: 'silent' });
  if (doc.errors.length || !isMap(doc.contents)) return false;
  // 只有锚点、标签或注释的字段仍在等待后面的值。不要把块标量的竖线当成表格边界。
  const value = doc.contents.items[0]?.value;
  return value != null && !(isScalar(value) && value.type === 'PLAIN' && !value.source);
}

/** 仅识别完整的原生代码块。形如 <pre>: ... 的 YAML 字段依然按文件头处理。 */
function isClosedPre(block: RootContent): boolean {
  return block.type === 'html' && /^\s*<pre(?:\s[^>]*)?>(?!:(?:\s|$))/i.test(block.value)
    && /<\/pre\s*>\s*$/i.test(block.value);
}

/** 用文章的块语法辨认表格、脚注和公式。缩进不足的后续字段不能借 Markdown 懒续行混入正文。 */
function headerHints(header: string, invalidYaml: boolean) {
  const lines = header.split('\n');
  const blocks: RootContent[] = markdownParser.parse(header).children;
  // 短横线清单也可能是合法 YAML。只接受标题下逐项以公式或删除线标注的读数。
  // 混用粗体、链接、代码和数学标注时整组可能不是 YAML。按 Markdown 的实际列表范围核对读数。
  const measurements = blocks[0]?.type === 'heading' && blocks.length > 1 && blocks.slice(1).every(block =>
    block.type === 'list' && block.children.every(item => {
      const pos = item.position;
      if (!pos || pos.start.line !== pos.end.line) return false;
      const text = lines[pos.start.line - 1];
      const value = text.slice(text.lastIndexOf(':') + 1).trim();
      // 有效 YAML 内的非数字标量仍属于元数据。确定为 Markdown 的混合列表允许带符号、单位的读数。
      return !!value && (Number.isFinite(Number(value)) || (invalidYaml
        && /^[\p{Sm}\p{Sc}~\p{Pd}-]*\s*[.,]?\p{N}/u.test(value) && !/["'\[\]{}]/.test(value)));
    }));
  let markdown = false;
  function inspect(block: RootContent) {
    if (!block.position) return;
    if (block.type === 'list' || block.type === 'listItem') {
      block.children.forEach(inspect);
      return;
    }
    const start = block.position.start.line - 1;
    const end = block.position.end.line;
    const opening = lines[start].slice(block.position.start.column - 1);
    const marker = block.type === 'code' && opening.match(/^(?:\x60{3,}|~{3,})/)?.[0];
    // 已闭合的代码围栏可在语言后附带标题。波浪线指示符本身也可能是 YAML 键，仍按字段处理。
    const closing = marker && lines[end - 1].trim();
    const paired = marker && closing && end > start + 1 && closing.length >= marker.length
      && closing === marker[0].repeat(closing.length);
    const fenced = marker && (!/:(?:\s|$)/.test(opening) || (paired &&
      (marker[0] === '\x60' || (invalidYaml && !/^\S*:(?:\s|$)/.test(opening)))));
    if (block.type === 'paragraph') {
      // 只有 Markdown 标记内的冒号才忽略。字段名及其分隔符留在区间外，字段值可以含代码或公式。
      for (const child of [...block.children].reverse()) {
        if (!child.position || child.type === 'text' || child.type === 'break') continue;
        const { start, end } = child.position;
        if (start.line !== end.line) continue;
        const line = lines[start.line - 1];
        const before = line.slice(0, start.column - 1);
        const after = line.slice(end.column - 1);
        // 下划线可以是字段名的一部分。带引号或集合标记的损坏值也不能被当成强调正文。
        const measured = measurements && /^\s*-\s+$/.test(before) && ['inlineMath', 'delete'].includes(child.type);
        const label = labelSuffix(after) && (measured || /^\s*(?:[+*]|\d{1,9}[.)])\s+$/.test(before) || (invalidYaml
          && (line[start.column - 1] === '*' || ['link', 'image', 'inlineCode', 'linkReference'].includes(child.type))
          && /^\s*(?:[-+*]\s+)?$/.test(before)));
        lines[start.line - 1] = before + (label ? after.replace(/^:/, '') : after);
        markdown = true;
      }
    }
    const nextCells = new Map<number, number>();
    if (block.type === 'table') for (const row of block.children) {
      const pos = row.children[1]?.position?.start;
      if (pos) nextCells.set(pos.line - 1, pos.column - 1);
    }
    const pre = invalidYaml && isClosedPre(block);
    for (let i = start; i < end; i++) {
      const line = lines[i];
      if (fenced || pre || block.type === 'definition' || block.type === 'math'
        || (block.type === 'footnoteDefinition' && (i === start || /^(?: {4}|\t)/.test(line)))
        || (block.type === 'table' && tableLine(line, nextCells.get(i)))
        || (block.type === 'blockquote' && /^\s*>/.test(line))) {
        markdown = true;
        lines[i] = '';
      }
    }
  }
  blocks.forEach(inspect);
  for (const text of lines) {
    const line = text.trim();
    if (!line || line.startsWith('#')) continue;
    if (markdownLine(line)) markdown = true;
    else if (/^(?:-\s+)*(?:\[|\{)|:(?:[ \t]|$)/.test(line)) return { markdown, fieldHint: true };
  }
  return { markdown, fieldHint: false };
}

/** 有些代码示例本身包含 YAML 文档分隔线。只有已确认闭合的完整代码块才能跨过候选结束线。 */
function headerEnd(rest: string, explicit: boolean): RegExpExecArray | null {
  // 入参已把 CRLF 和 CR 统一为 LF。多行正则还承认 U+2028/U+2029，
  // 会在备注中间提前闭合文件头，导致其后的字段被当作正文。
  const delimiter = /(?:^|(?<=\n))(?:---|\.\.\.)(?:[ \t]+#[^\n]*)?[ \t]*(?:\n|$)/g;
  let end = delimiter.exec(rest);
  if (explicit || !end || !/(?:\x60{3,}|~{3,}|<pre[\s>])/i.test(rest.slice(0, end.index))) return end;
  function inspect(block: RootContent) {
    if (!end || !block.position) return;
    const start = block.position.start.offset, stop = block.position.end.offset;
    if (start === undefined || stop === undefined || start >= end.index || stop <= end.index) return;
    if (block.type === 'list' || block.type === 'listItem') {
      block.children.forEach(inspect);
      return;
    }
    if (block.type === 'code') {
      const opening = rest.slice(start, rest.indexOf('\n', start));
      const marker = opening.match(/^(?:\x60{3,}|~{3,})/)?.[0];
      const closing = rest.slice(rest.lastIndexOf('\n', stop - 1) + 1, stop).trim();
      if (!marker || closing.length < marker.length || closing !== marker[0].repeat(closing.length)
        || /^~{3,}\S*:(?:\s|$)/.test(opening)) return;
    } else if (!isClosedPre(block)) return;
    // 同一前缀也可能是完整的 YAML 映射。不能把潜在的本地字段直接当作代码发给模型。
    const first = parseDocument(rest.slice(0, end.index), { logLevel: 'silent' });
    if (!first.errors.length && hasYamlFields(first.contents)) {
      throw new Error('Markdown 文件头结束线与代码围栏重叠。若是文件头，请以 --- yaml 开头。若是正文，请在首条分隔线前加上标题。');
    }
    delimiter.lastIndex = stop;
    end = delimiter.exec(rest);
  }
  markdownParser.parse(rest).children.forEach(inspect);
  return end;
}

/** YAML 的 ... 结束数据，Wiki 的 --- 才结束文件头，两者之间仍可写本地注释。
 * 只在核查 Wiki 或重新采集具备完整 Wiki 字段的原件时使用。普通 Markdown 可在 ... 后直接写标题。 */
function afterHeader(rest: string, end: RegExpExecArray, data: Record<string, unknown>, wikiPage: boolean): string {
  const body = rest.slice(end.index + end[0].length);
  if (!end[0].startsWith('...') || (!wikiPage && !validateFrontmatter(data).valid)) return body;
  const close = /(?:^|\n)---(?:[ \t]+#[^\n]*)?[ \t]*\n?/.exec(body);
  const tail = body.slice(0, close?.index);
  if (tail.split('\n').some(line => line.trim() && !line.trimStart().startsWith('#'))) return body;
  return close ? body.slice(close.index + close[0].length) : '';
}

/** 只排除成对定界的结构化文件头。正文的分隔线和普通列表不应被 YAML 解析器吞掉。 */
function splitFrontmatter(content: string, wikiPage: boolean): { body: string; data: Record<string, unknown> } {
  const start = MARKDOWN_FRONTMATTER_START.exec(content);
  const plain = { body: content, data: {} };
  if (!start) return plain;
  const rest = content.slice(start[0].length);
  const end = headerEnd(rest, !!start[1]);
  const header = rest.slice(0, end?.index);
  if (start[1]?.toLowerCase() === 'json') {
    // Wiki 的显式 JSON 文件头必须完整。不能按宽松的 YAML 读取损坏的 JSON 后继续采集。
    if (end) {
      try {
        const value: unknown = JSON.parse(header);
        const data = value && typeof value === 'object' && !Array.isArray(value)
          ? value as Record<string, unknown> : { frontmatter: value };
        return { body: afterHeader(rest, end, data, wikiPage), data };
      } catch { /* 统一给出文件头错误，不把私有字段写到报错中。 */ }
    }
    throw new Error('Markdown 文件头不完整或格式有误，请检查 JSON 字段和结束分隔线。');
  }
  const invalid = () => new Error('Markdown 文件头不完整或格式有误，请检查 YAML 字段和结束分隔线。');
  // 首个字段也可能损坏。只有整段都没有可能的字段、序列或集合才直接视为分隔线后的正文。
  const looksStructured = /(?:^|\n)[ \t]*(?:[-?](?:\s|$)|\[|\{|&|!)/.test(header) || /:(?:[ \t\n]|$)/.test(header);
  if (!end && !start[1] && !looksStructured) return plain;
  if (!header.trim() && !start[1]) return plain;
  const doc = parseDocument(header, { logLevel: 'silent' });
  const hasFields = !doc.errors.length && hasYamlFields(doc.contents);
  const { fieldHint, markdown } = start[1] || hasFields
    ? { fieldHint: true, markdown: false } : headerHints(header, doc.errors.length > 0);
  if (markdown && !fieldHint) return plain;
  const structured = start[1] || structuredHeader(doc.contents);
  if (!end || !header.trim() || doc.errors.length || !structured) {
    if (fieldHint || structured) throw invalid();
    return plain;
  }
  try {
    const fields = doc.toJS({ maxAliasCount: 100 });
    const data = isMap(doc.contents) ? fields : { frontmatter: fields };
    return { body: afterHeader(rest, end, data, wikiPage), data };
  } catch {
    throw invalid();
  }
}

export function parseMarkdown(filename: string, content: string, { wikiPage = false } = {}): ParsedSource {
  const { body, data: frontmatterData } = splitFrontmatter(content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'), wikiPage);

  // Extract title from frontmatter or first heading
  let title = '';
  if (typeof frontmatterData.title === 'string') {
    title = frontmatterData.title;
  } else {
    const headingMatch = body.match(/(?:^|\n)#[ \t]+([^\n]+)/);
    if (headingMatch) {
      title = headingMatch[1].trim();
    } else {
      title = filename.replace(/\.[^.]+$/, '').replace(/[-_]/g, ' ');
    }
  }

  return {
    title,
    cleanText: body,
    metadata: frontmatterData,
  };
}
