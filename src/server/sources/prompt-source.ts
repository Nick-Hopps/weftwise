import type { Source } from '@/lib/contracts';
import { normalizeSlug } from '@/lib/slug';

/**
 * 提示词来源：用户在「主题研究」弹窗确认的简报本身作为 source 文本落盘，
 * ingest 流水线据 `kind === 'prompt'` 切换为「按简报基于模型知识展开」。
 * 复用 raw source 的全部机制（vault/raw 文件、sidecar、page_sources 溯源、重新采集）。
 */
export const PROMPT_SOURCE_KIND = 'prompt' as const;

export interface PromptSourceReference {
  topic: string;
}

/** 文件名形如 `prompt-<topic-slug>-<yyyymmdd-hhmm>.md`；slug 为空（全符号主题）时退回 `topic`。 */
export function promptSourceFilename(topic: string, now: Date = new Date()): string {
  const slug = normalizeSlug(topic).replace(/\//g, '-').slice(0, 60) || 'topic';
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `prompt-${slug}-${stamp}.md`;
}

export function readPromptSourceReference(
  source: Pick<Source, 'metadataJson'>,
): PromptSourceReference | null {
  let metadata: unknown;
  try {
    metadata = JSON.parse(source.metadataJson);
  } catch {
    return null;
  }
  if (
    typeof metadata !== 'object'
    || metadata === null
    || Array.isArray(metadata)
    || (metadata as Record<string, unknown>).kind !== PROMPT_SOURCE_KIND
  ) {
    return null;
  }
  const topic = (metadata as Record<string, unknown>).topic;
  return { topic: typeof topic === 'string' && topic.trim() ? topic.trim() : '' };
}
