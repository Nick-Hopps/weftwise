import { parseUrlLines } from './url-list';

export type InputKind = 'auto' | 'text' | 'markdown' | 'url';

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
  if (
    /^ {0,3}(?:#{1,6}\s|[-*+]\s|\d+\.\s|>\s?|```|~~~)|\[[^\]\n]+\]\([^\n)]+\)|\*\*[^*\n]+\*\*|\[\[[^\]\n]+\]\]/m.test(
      value,
    )
  )
    return 'markdown';
  return 'text';
}
