import { createHash } from 'node:crypto';

/** 仅比较 Markdown 正文。标题、标签、修改时间以及换行编码不产生更新提醒。 */
export function readingVersion(body: string): string {
  return createHash('sha256').update(normalizeReadingBody(body)).digest('hex');
}

export function normalizeReadingBody(body: string): string {
  return body.replace(/\r\n?/g, '\n');
}
