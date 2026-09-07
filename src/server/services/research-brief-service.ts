/**
 * Research brief 生成：给 1–N 个主题各写一段概括性提示词，供「提示词弹窗」展示与编辑。
 *
 * 同步调用（不走 job）：主动触发要求弹窗立开；非 ingest job 在 worker 串行，排队会让
 * 弹窗在别的任务后面干等。结果不持久化——主动触发关窗即丢，批量由客户端存 sessionStorage。
 */
import { generateStructuredOutput } from '../llm/provider-registry';
import { getWikiLanguage } from '../db/repos/settings-repo';
import {
  buildResearchBriefUserPrompt,
  RESEARCH_BRIEF_SYSTEM_PROMPT,
  ResearchBriefSchema,
} from '../llm/prompts/research-prompt';
import type { PromptContext } from '../llm/prompts/prompt-context';
import { MAX_RESEARCH_BRIEF_LENGTH } from '@/lib/research-plan';

export const MAX_BRIEF_TOPIC_LENGTH = 500;

export class ResearchBriefError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = 'ResearchBriefError';
  }
}

export interface GenerateResearchBriefsInput {
  subject: { id: string; slug: string; name: string; description: string };
  topics: string[];
  abortSignal?: AbortSignal;
}

/** 返回与 topics 等长、顺序对应的 brief；LLM 少给的位置补空串（前端允许手写）。 */
export async function generateResearchBriefs(input: GenerateResearchBriefsInput): Promise<string[]> {
  const { subject, topics } = input;
  const promptCtx: PromptContext = {
    language: getWikiLanguage(),
    subject: { slug: subject.slug, name: subject.name, description: subject.description },
  };

  let result;
  try {
    result = await generateStructuredOutput(
      'research:brief',
      ResearchBriefSchema,
      RESEARCH_BRIEF_SYSTEM_PROMPT,
      buildResearchBriefUserPrompt(topics, promptCtx),
      {},
      // 推理型模型偶发只吐 reasoning、可见文本为空（NoObjectGeneratedError）：开 2 次 schema 定向重试
      { usageSubjectId: subject.id, abortSignal: input.abortSignal, schemaRetries: 2 },
    );
  } catch (error) {
    throw new ResearchBriefError(
      error instanceof Error ? error.message : String(error),
      error,
    );
  }

  if (result.briefs.length !== topics.length) {
    console.warn(
      `[research:brief] expected ${topics.length} brief(s), got ${result.briefs.length}; padding by position`,
    );
  }
  return topics.map((_, index) => (result.briefs[index] ?? '').trim().slice(0, MAX_RESEARCH_BRIEF_LENGTH));
}
