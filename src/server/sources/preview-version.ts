import { createHash } from 'node:crypto';

export class SourceChunkVersionError extends Error {
  readonly code = 'ingest-source-changed';
  constructor() {
    super('资料正文或分块与上次记录不符，或无法核对原版本。请确认后用当前正文从头采集。');
  }
}

/** 原文件可能完全相同，但旧进度中的块号无法再对应本轮的资料。 */
export class PdfChunkVersionError extends Error {
  readonly code = 'ingest-pdf-changed';
  constructor() {
    super('PDF 分块已变化或缺少上次的分块记录。请从头采集。');
  }
}

/** 网页重抓或 PDF 解析变化后仍可有相同的来源 ID 和块序号。摘要同时绑定内容与顺序。 */
export function chunkVersion(chunks: readonly { id: string; text: string }[]): string {
  const hash = createHash('sha256');
  for (const { id, text } of chunks) hash.update(JSON.stringify([id, text]));
  return hash.digest('hex');
}

export const PREVIEW_SOURCE_LIMIT = 512 * 1024;

/** 取文到首次采集之间尚未切块，按解析后的完整文字绑定这一轮研究的候选。 */
export function fetchedTextHash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}
