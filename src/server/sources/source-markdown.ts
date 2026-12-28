import type { Root, RootContent } from 'mdast';
import { createArticleParser } from '@/lib/article-toc';

const parser = createArticleParser(true);

interface Rows {
  header: string;
  offsets: number[];
  end: number;
}

function move(node: RootContent, lines: number, units: number) {
  if (node.position) {
    const { start, end } = node.position;
    node.position = {
      start: { line: start.line + lines, column: start.column, offset: start.offset! + units },
      end: { line: end.line + lines, column: end.column, offset: end.offset! + units },
    };
  }
  if ('children' in node) for (const child of node.children) move(child, lines, units);
}

/**
 * GFM 插件在一次解析中反复移动所有单元格。对长资料中前后独立、无跨行标记的表格，
 * 仍用同一个解析器识别表头和数据行，只把过多的行分批交给它。原稿不参与替换。
 */
export function parseSourceMarkdown(text: string): Root {
  if (text.length < 16_384 || !text.includes('|') || /[\x60<$\\]|~{3}|(?<![^\r\n])(?:---|[ \t>])|\[\^/.test(text)) {
    return parser.parse(text);
  }
  const tables = new Map<number, Rows>();
  // 只处理整个段落都是顶格竖线行的情况。保留表头、分隔行、正文的长度和所有换行，
  // 整篇中的引用定义仍可前后互相识别。表内可能引用外部定义时不分段。
  // 仅 CR、LF 分行，避免把单元格里的 U+2028 或 U+2029 当成新行，恰好在分批处拆散读数。
  const bare = text.replace(/(?<![^\r\n])(?:\|[^\r\n]*\|(?:\r\n?|\n|$))+/g, (group, start: number) => {
    if (group.includes('[') || (start && !/[\r\n]{2}$/.test(text.slice(Math.max(0, start - 4), start).replace(/\r\n/g, '\n')))) return group;
    const after = start + group.length;
    if (after < text.length && !/[\r\n]/.test(text[after])) return group;
    const offsets = Array.from(group.matchAll(/(?<![^\r\n])\|/g), m => m.index);
    if (offsets.length < 10 || !/^\|(?:[ \t]*:?-+:?[ \t]*\|)+$/.test(group.slice(offsets[1], offsets[2]).trimEnd())) return group;
    const header = group.slice(0, offsets[2]);
    tables.set(start, { header, offsets: offsets.slice(2), end: group.length });
    return header + group.slice(header.length).replace(/[^\r\n]/g, ' ');
  });
  if (!tables.size) return parser.parse(text);
  const tree = parser.parse(bare);
  for (const table of tree.children) {
    const from = table.position?.start.offset;
    if (table.type !== 'table' || from === undefined) continue;
    const rest = tables.get(from);
    if (!rest) continue;
    const { header, offsets, end } = rest;
    const size = 128;
    for (let i = 0; i < offsets.length; i += size) {
      const raw = text.slice(from + offsets[i], from + (offsets[i + size] ?? end));
      const part = parser.parse(header + raw);
      const section = part.children[0];
      if (part.children.length !== 1 || section?.type !== 'table'
        || section.children.length !== Math.min(size, offsets.length - i) + 1) return parser.parse(text);
      for (const row of section.children.slice(1)) {
        move(row, table.position!.start.line - 1 + i, from + offsets[i] - header.length);
        table.children.push(row);
      }
    }
    table.position!.end = table.children.at(-1)!.position!.end;
    tables.delete(from);
  }
  return tables.size ? parser.parse(text) : tree;
}
