import { NextRequest, NextResponse } from 'next/server';
import * as queue from '@/server/jobs/queue';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import { resolveSubjectFromRequest } from '@/server/middleware/subject';
import { selectLatestFindings } from '@/server/services/lint-latest';
import {
  generateResearchBriefs,
  MAX_BRIEF_TOPIC_LENGTH,
  ResearchBriefError,
} from '@/server/services/research-brief-service';
import {
  ResearchScopeError,
  resolveTopicsFromFindingIds,
} from '@/server/services/research-scope';
import { MAX_RESEARCH_BATCH_JOBS } from '@/lib/research-plan';

export const runtime = 'nodejs';

/**
 * POST /api/research/brief — 为主题同步生成概括性提示词（不入队、不落库）。
 * body: { topics: string[] } | { findingIds: string[], lintJobId: string }（二选一）
 *  - 1–MAX_RESEARCH_BATCH_JOBS 条；topics 每条 ≤ MAX_BRIEF_TOPIC_LENGTH 字。
 *  - findingIds 分支要求 lintJobId 精确匹配最新 completed lint 快照（同 /api/research）。
 * LLM 失败 → 502 `brief-generation-failed`，前端保留空文本框让用户手写。
 */
export async function POST(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  let parsedBody: unknown = {};
  try {
    parsedBody = (await request.json()) ?? {};
  } catch {
    parsedBody = {};
  }
  const body = isRecord(parsedBody) ? parsedBody : {};

  const resolution = resolveSubjectFromRequest(request, { required: true, body });
  if (resolution.error) return resolution.error;
  const { subject } = resolution;

  const hasTopics = Object.prototype.hasOwnProperty.call(body, 'topics');
  const hasFindingIds = Object.prototype.hasOwnProperty.call(body, 'findingIds');
  if (hasTopics === hasFindingIds) {
    return NextResponse.json({ error: 'Provide either topics or findingIds' }, { status: 400 });
  }

  let topics: string[];
  if (hasTopics) {
    if (
      !Array.isArray(body.topics)
      || body.topics.length === 0
      || body.topics.length > MAX_RESEARCH_BATCH_JOBS
      || !body.topics.every(
        (topic) => typeof topic === 'string'
          && topic.trim().length > 0
          && topic.trim().length <= MAX_BRIEF_TOPIC_LENGTH,
      )
    ) {
      return NextResponse.json(
        { error: `topics must be 1-${MAX_RESEARCH_BATCH_JOBS} non-empty strings of at most ${MAX_BRIEF_TOPIC_LENGTH} characters` },
        { status: 400 },
      );
    }
    topics = (body.topics as string[]).map((topic) => topic.trim());
  } else {
    if (
      !Array.isArray(body.findingIds)
      || body.findingIds.length === 0
      || body.findingIds.length > MAX_RESEARCH_BATCH_JOBS
      || !body.findingIds.every(
        (findingId) => typeof findingId === 'string' && /^[0-9a-f]{64}$/.test(findingId),
      )
      || typeof body.lintJobId !== 'string'
      || body.lintJobId.trim().length === 0
    ) {
      return NextResponse.json(
        { error: `findingIds require a current lintJobId and 1-${MAX_RESEARCH_BATCH_JOBS} 64 character hex IDs` },
        { status: 400 },
      );
    }
    const findingIds = body.findingIds as string[];
    const lintJobId = body.lintJobId;
    const latestLint = queue.listLatestCompletedLint(subject.id);
    const latest = selectLatestFindings(latestLint ? [latestLint] : []);
    if (latest.jobId !== lintJobId) {
      return NextResponse.json({ error: 'Research lint snapshot is stale' }, { status: 409 });
    }
    try {
      topics = resolveTopicsFromFindingIds(subject.id, lintJobId, findingIds);
    } catch (error) {
      if (error instanceof ResearchScopeError) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      console.error('[research:brief] unexpected finding scope error', error);
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
  }

  try {
    const briefs = await generateResearchBriefs({ subject, topics, abortSignal: request.signal });
    return NextResponse.json({ briefs });
  } catch (error) {
    if (error instanceof ResearchBriefError) {
      console.error('[research:brief] generation failed', error.cause ?? error);
      return NextResponse.json({ error: 'brief-generation-failed' }, { status: 502 });
    }
    console.error('[research:brief] unexpected error', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
