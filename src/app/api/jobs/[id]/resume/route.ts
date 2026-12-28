import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import { resolveSubjectFromRequest } from '@/server/middleware/subject';
import { CancelledIngestError, resumeStoppedIngest } from '@/server/services/cancelled-ingest';
import { ResearchApprovalServiceError } from '@/server/services/research-approval-service';
import { researchRunErrorResponse } from '../../../research-runs/error-response';

export const runtime = 'nodejs';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requireAuth(request) ?? requireCsrf(request);
  if (denied) return denied;
  const body = await request.json().catch(() => null);
  const resolution = resolveSubjectFromRequest(request, { required: true, body });
  if (resolution.error) return resolution.error;
  const { id } = await params;
  try {
    const result = await resumeStoppedIngest(resolution.subject, id, {
      allowRestart: body?.allowRestart === true, acceptSourceChange: body?.acceptSourceChange === true,
    });
    return NextResponse.json(result, { status: 202 });
  } catch (error) {
    if (error instanceof CancelledIngestError) {
      if (error.code === 'pdf-changed' || error.code === 'source-changed') {
        return NextResponse.json({ error: 'restart-required', reason: error.code }, { status: 409 });
      }
      return NextResponse.json({ error: error.code }, { status: error.code === 'not-found' ? 404 : 409 });
    }
    if (error instanceof ResearchApprovalServiceError) return researchRunErrorResponse(error);
    return NextResponse.json({ error: 'resume-failed' }, { status: 500 });
  }
}
