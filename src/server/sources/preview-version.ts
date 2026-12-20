import { createHash } from 'node:crypto';

/** 相同 URL 的来源 ID 和块序号可以复用。只记录本次有序分块的摘要，不把正文写进事件。 */
export function chunkVersion(chunks: readonly { id: string; text: string }[]): string {
  const hash = createHash('sha256');
  for (const { id, text } of chunks) hash.update(JSON.stringify([id, text]));
  return hash.digest('hex');
}

export const PREVIEW_SOURCE_LIMIT = 512 * 1024;
