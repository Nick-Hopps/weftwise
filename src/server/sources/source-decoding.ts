import { createDocument } from '@mixmark-io/domino';

export class SourceEncodingError extends Error {
  constructor() {
    super('资料编码无法识别或内容损坏。请确认字符集声明，或将原文转为 UTF-8 后重新采集。');
  }
}

/** JSON 文本在转成 Buffer 前也要检查，避免未配对字符被自动改成替代符。 */
export function checkSourceText(text: string): string {
  if (text.includes('\0') || /[\uD800-\uDFFF]/u.test(text)) throw new SourceEncodingError();
  return text;
}

/** 只检查是否有正文，不从有效文字中删除连接符、格式符或空白。 */
export function hasSourceBody(text: string): boolean {
  return /[^\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u.test(text);
}

/** 长度仍按前端使用的 UTF-16 计数，边界不能留下半个字符。 */
export function sourceTextPrefix(text: string, limit: number): string {
  const end = Math.min(limit, text.length);
  return text.slice(0, /[\uD800-\uDBFF]/.test(text[end - 1] ?? '') ? end - 1 : end);
}

export function charsetParameter(value: string): string | undefined {
  const match = /(?:^|;)\s*charset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^;\s]*))/i.exec(value);
  return match ? (match[1] ?? match[2] ?? match[3]).trim() : undefined;
}

/** 上传时仅保存显式声明的规范名称。无声明或有 BOM 时，原件本身已经包含全部解码依据。 */
export function uploadEncoding(bytes: Buffer, contentType: string): string | undefined {
  if (bomEncoding(bytes)) return;
  const label = charsetParameter(contentType);
  if (label === undefined) return;
  try {
    return new TextDecoder(label, { fatal: true }).encoding;
  } catch {
    throw new SourceEncodingError();
  }
}

export function storedEncoding(metadataJson?: string): string | undefined {
  if (!metadataJson?.includes('"textEncoding"')) return;
  const value = JSON.parse(metadataJson)?.textEncoding;
  if (value === undefined) return;
  if (typeof value !== 'string') throw new SourceEncodingError();
  return value;
}

/** 只读文档开头的声明，正文里的示例、注释和脚本不参与编码选择。 */
function htmlCharset(bytes: Buffer): string | undefined {
  const head = bytes.toString('latin1', 0, 4096)
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<(script|style|title|template|noscript)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
  const xml = /^\s*<\?xml\s+[^>]*?\bencoding\s*=\s*["']([^"']+)["']/i.exec(head);
  if (xml) return xml[1];
  const prefix = head.split(/<\/head\s*>/i, 1)[0];
  if (!/<meta\b/i.test(prefix)) return;
  // 只认 head 的直接子元素。出现正文文字也会隐式结束 head，不能据其后的标签解码。
  for (const tag of Array.from(createDocument(prefix).head.children)) {
    if (tag.localName !== 'meta') continue;
    const charset = tag.getAttribute('charset');
    if (charset !== null) return charset.trim();
    if (tag.getAttribute('http-equiv')?.toLowerCase() === 'content-type') {
      const encoding = charsetParameter(tag.getAttribute('content') ?? '');
      if (encoding !== undefined) return encoding;
    }
  }
}

function bomEncoding(bytes: Buffer): string | undefined {
  if (bytes.length >= 4 && (bytes.readUInt32BE(0) === 0xfffe0000 || bytes.readUInt32BE(0) === 0xfeff)) {
    throw new SourceEncodingError(); // UTF-32 LE 的前两个字节也会命中 UTF-16 LE
  }
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
}

/** 先核对原件字节，再用同一份字节严格解码。无声明时只接受 UTF-8。 */
export function decodeSourceBytes(bytes: Buffer, filename: string, declared?: string): string {
  const encoding = bomEncoding(bytes) ?? declared
    ?? (/\.html?$/i.test(filename) ? htmlCharset(bytes) : undefined)
    ?? 'utf-8';
  try {
    return checkSourceText(new TextDecoder(encoding, { fatal: true }).decode(bytes));
  } catch {
    throw new SourceEncodingError();
  }
}
