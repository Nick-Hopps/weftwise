import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import { resolveSubjectFromRequest } from '@/server/middleware/subject';
import { refetchResearchCandidates } from '@/server/services/research-approval-service';
import { researchRunErrorResponse } from '../../error-response';

export const runtime = 'nodejs';

/**
 * POST /api/research-runs/:id/refetch — awaiting-ingest 阶段重取 failed / auth-required 候选。
 * body: { subjectId, candidateIds, expectedVersion, credentials?: { cookie?, authorization? } }
 * credentials 只能配一条 auth-required 候选（grant 绑定新 coordinator 与该 source）。
 */
const RefetchBodySchema = z.object({
  subjectId: z.string().trim().min(1),
  candidateIds: z.array(z.string().regex(/^[0-9a-f]{64}$/)).min(1).max(100),
  expectedVersion: z.number().int().positive(),
  credentials: z.object({
    cookie: z.string().trim().min(1).max(8192).optional(),
    authorization: z.string().trim().min(1).max(8192).optional(),
  }).strict().refine((value) => value.cookie !== undefined || value.authorization !== undefined, {
    message: 'credentials require cookie or authorization',
  }).optional(),
}).strict().superRefine((body, context) => {
  if (new Set(body.candidateIds).size !== body.candidateIds.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['candidateIds'],
      message: 'candidateIds must not contain duplicates',
    });
  }
});

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid refetch request.' }, { status: 400 });
  }
  const parsed = RefetchBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid refetch request.' }, { status: 400 });
  }

  const { subject, error } = resolveSubjectFromRequest(request, {
    required: true,
    body: parsed.data,
  });
  if (error) return error;

  const { id } = await params;
  try {
    const result = refetchResearchCandidates({
      runId: id,
      subjectId: subject.id,
      candidateIds: parsed.data.candidateIds,
      expectedVersion: parsed.data.expectedVersion,
      ...(parsed.data.credentials ? { credentials: parsed.data.credentials } : {}),
    });
    return NextResponse.json(result, { status: 202 });
  } catch (routeError) {
    return researchRunErrorResponse(routeError);
  }
}
