import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import type { PendingActionResearchOverride } from '@/lib/contracts';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import { resolveSubjectFromRequest } from '@/server/middleware/subject';
import { approvePendingAction } from '@/server/services/pending-action-service';
import { pendingActionErrorResponse } from '../../error-response';

export const runtime = 'nodejs';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  let body: unknown = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const { subject, error } = resolveSubjectFromRequest(request, { required: true, body });
  if (error) return error;

  const { id } = await params;
  const override = readPayloadOverride(body);
  if (override === 'invalid') {
    return NextResponse.json({ error: 'Invalid payloadOverride.', code: 'INVALID_OVERRIDE' }, { status: 400 });
  }
  try {
    const action = await approvePendingAction({
      id,
      subject,
      ...(override ? { payloadOverride: override } : {}),
    });
    return NextResponse.json({ action });
  } catch (routeError) {
    return pendingActionErrorResponse(routeError);
  }
}

/** 研究卡片内嵌编辑的 override：brief ≤4000 字 + webSearch 布尔；缺省 null，畸形 'invalid'。 */
function readPayloadOverride(body: unknown): PendingActionResearchOverride | null | 'invalid' {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const raw = (body as { payloadOverride?: unknown }).payloadOverride;
  if (raw === undefined) return null;
  const parsed = z.object({
    brief: z.string().max(4000),
    webSearch: z.boolean(),
  }).strict().safeParse(raw);
  return parsed.success ? parsed.data : 'invalid';
}
