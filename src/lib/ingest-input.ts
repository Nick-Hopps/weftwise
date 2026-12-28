import { parseUrlLines } from './url-list';

export type InputKind = 'auto' | 'text' | 'markdown' | 'url';

// 自动粘贴和服务端必须认同一套起始标记，避免无标题文档按 TXT 发送文件头。
export const MARKDOWN_FRONTMATTER_START = /^\uFEFF?---(?:[^\S\r\n]*(yaml|yml|json))?(?:[^\S\r\n]+#[^\r\n]*)?[^\S\r\n]*(?:\r\n?|\n)/i;

/** 只将整行网址送入链接处理流程。正文中夹着链接时不自动发起网页采集。 */
export function validLinkList(value: string) {
  const { urls, invalid } = parseUrlLines(value);
  return (
    !invalid.length &&
    urls.length > 0 &&
    urls.every((line) => {
      if (/\s/u.test(line)) return false;
      try {
        return Boolean(new URL(line).hostname);
      } catch {
        return false;
      }
    })
  );
}

export function classifyInput(value: string): InputKind {
  if (!value.trim()) return 'auto';
  if (validLinkList(value)) return 'url';
  if (MARKDOWN_FRONTMATTER_START.test(value)) return 'markdown';
  if (
    /^ {0,3}(?:#{1,6}\s|[-*+]\s|\d+\.\s|>\s?|```|~~~)|\[[^\]\n]+\]\([^\n)]+\)|\*\*[^*\n]+\*\*|\[\[[^\]\n]+\]\]/m.test(
      value,
    )
  )
    return 'markdown';
  return 'text';
}
