/**
 * 提示词采集：把用户在「主题研究」弹窗确认的简报作为 prompt source 落库并入队一个单源 ingest job。
 * 供 `POST /api/ingest` 的 prompt 分支与聊天 PendingAction 批准路径共用；两处都不得透传客户端 provenance。
 */
import type { Job, RemediationContext, Subject } from '@/lib/contracts';
import { MAX_PROMPT_TOPIC_LENGTH, MAX_RESEARCH_BRIEF_LENGTH } from '@/lib/research-plan';
import { checkSourceText, SourceEncodingError } from '../sources/source-decoding';
import {
  acquireSubjectWriteLease,
  persistSourceAndEnqueueIngest,
} from '../sources/source-ingest-transaction';

export { MAX_PROMPT_TOPIC_LENGTH };

export interface PromptIngestInput {
  prompt: string;
  topic: string;
}

export function validatePromptIngestInput(
  raw: { prompt: unknown; topic: unknown },
): PromptIngestInput | { error: string } {
  if (typeof raw.prompt !== 'string' || raw.prompt.trim().length === 0) {
    return { error: 'Missing or invalid "prompt" field in JSON body' };
  }
  if (raw.prompt.length > MAX_RESEARCH_BRIEF_LENGTH) {
    return { error: `"prompt" must be at most ${MAX_RESEARCH_BRIEF_LENGTH} characters` };
  }
  if (typeof raw.topic !== 'string' || raw.topic.trim().length === 0) {
    return { error: 'Missing or invalid "topic" field in JSON body' };
  }
  if (raw.topic.trim().length > MAX_PROMPT_TOPIC_LENGTH) {
    return { error: `"topic" must be at most ${MAX_PROMPT_TOPIC_LENGTH} characters` };
  }
  try {
    return { prompt: checkSourceText(raw.prompt), topic: checkSourceText(raw.topic).trim() };
  } catch (error) {
    if (error instanceof SourceEncodingError) return { error: error.message };
    throw error;
  }
}

export function enqueuePromptIngest(input: {
  subject: Pick<Subject, 'id' | 'slug'>;
  prompt: string;
  topic: string;
  /** 来自 Health finding 行的处置上下文（服务端规范化后传入），让 finding 行能跟踪该 job。 */
  remediationContext?: RemediationContext;
}): { sourceId: string; job: Job } {
  const lease = acquireSubjectWriteLease(input.subject.id);
  return persistSourceAndEnqueueIngest({
    kind: 'prompt',
    subject: input.subject,
    lease,
    prompt: checkSourceText(input.prompt),
    topic: input.topic,
    ...(input.remediationContext
      ? { jobParams: { remediationContext: input.remediationContext } }
      : {}),
  });
}
