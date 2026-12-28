import { createDocument } from '@mixmark-io/domino';
import { htmlContent, visibleHeading } from './html-content';
import type { ParsedSource } from '../parser-registry';

/** 越界的字符引用按原文显示，避免 HTML 解析器把它们转换成不明字符。 */
function preserveInvalidEntities(html: string) {
  return html.replace(/&#(x[\da-f]+|\d+);/gi, (entity, digits: string) => {
    const code = /^x/i.test(digits) ? Number.parseInt(digits.slice(1), 16) : Number.parseInt(digits, 10);
    return code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? '&amp;' + entity.slice(1) : entity;
  });
}

function readMetaContent(doc: Document, keys: string[]): string | undefined {
  for (const tag of Array.from(doc.head?.querySelectorAll('meta[content]') ?? [])) {
    const key = tag.getAttribute('name') ?? tag.getAttribute('property') ?? '';
    if (!keys.includes(key.toLowerCase())) continue;
    const value = tag.getAttribute('content')?.replace(/\s+/g, ' ').trim();
    if (value) return value;
  }
  return undefined;
}

export function parseHtml(filename: string, content: string, baseUrl?: string): ParsedSource {
  // 标题、展示说明和正文共用 DOM，注释、脚本和局部图形的标签均不能冒充文档元数据。
  const doc = createDocument(preserveInvalidEntities(content));
  const cleanText = htmlContent(doc, baseUrl);
  const webTitle = doc.head?.querySelector('title')?.textContent?.replace(/\s+/g, ' ').trim()
    || readMetaContent(doc, ['og:title', 'twitter:title']) || visibleHeading(doc);
  const title = webTitle || filename.replace(/\.[^.]+$/, '').replace(/[-_]/g, ' ');
  const description = readMetaContent(doc, ['description', 'og:description', 'twitter:description']);

  return {
    title,
    cleanText,
    metadata: {
      ...(webTitle ? { webTitle } : {}),
      ...(description ? { description } : {}),
    },
  };
}
