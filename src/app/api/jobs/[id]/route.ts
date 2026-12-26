import { NextRequest, NextResponse } from 'next/server';
import * as queue from '@/server/jobs/queue';
import { CancelledIngestError, deleteCancelledIngest } from '@/server/services/cancelled-ingest';
import { resolveSubjectFromRequest } from '@/server/middleware/subject';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import * as checkpointsRepo from '@/server/db/repos/checkpoints-repo';

export const runtime = 'nodejs';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = requireAuth(request);
  if (authError) return authError;

  const { id } = await params;
  const job = queue.get(id);

  if (!job) {
    return NextResponse.json({ error: 'Job not found' }, { status: 404 });
  }

  return NextResponse.json({ ...job, checkpointProgress: checkpointsRepo.getProgress(id) });
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requireAuth(request) ?? requireCsrf(request);
  if (denied) return denied;
  const resolution = resolveSubjectFromRequest(request, { required: true });
  if (resolution.error) return resolution.error;
  const { id } = await params;
  try {
    return NextResponse.json(await deleteCancelledIngest(resolution.subject, id));
  } catch (error) {
    if (error instanceof CancelledIngestError) {
      return NextResponse.json({ error: error.code }, { status: error.code === 'not-found' ? 404 : 409 });
    }
    return NextResponse.json({ error: 'delete-failed' }, { status: 500 });
  }
}
