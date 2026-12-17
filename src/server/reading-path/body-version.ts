import { createHash } from 'node:crypto';

/** 仅比较 Markdown 正文。标题、标签、修改时间以及换行编码不产生更新提醒。 */
export function readingVersion(body: string): string {
  return selectionVersion(normalizeReadingBody(body));
}

/** 仅用于精确块坐标。CRLF 和 LF 在 Markdown 解析器中的偏移不同。 */
export function selectionVersion(body: string): string {
  return createHash('sha256').update(body).digest('hex');
}

export function normalizeReadingBody(body: string): string {
  return body.replace(/\r\n?/g, '\n');
}
