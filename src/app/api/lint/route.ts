import { NextRequest, NextResponse } from 'next/server';
import * as queue from '@/server/jobs/queue';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import { resolveSubjectFromRequest } from '@/server/middleware/subject';

export const runtime = 'nodejs';

/**
 * POST /api/lint
 *
 * subject-scoped 开放式发现；`{ allSubjects: true }` 触发全量发现。
 * Health 的 Fix/Curate 闭环不入队 lint——修后判定由处置自身的 postcondition
 * 经 `remediation-status.ts` 投影到最新快照上。
 */
export async function POST(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  let body: unknown = null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }

  const bodyRecord = isRecord(body) ? body : null;

  if (bodyRecord?.allSubjects === true) {
    const job = queue.enqueue('lint', {}, null);
    return NextResponse.json({ jobId: job.id, scope: 'all-subjects' });
  }

  const resolution = resolveSubjectFromRequest(request, { body });
  if (resolution.error) return resolution.error;
  const { subject } = resolution;

  const job = queue.enqueue('lint', { subjectId: subject.id }, subject.id);
  return NextResponse.json({
    jobId: job.id,
    subjectId: subject.id,
    subjectSlug: subject.slug,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
