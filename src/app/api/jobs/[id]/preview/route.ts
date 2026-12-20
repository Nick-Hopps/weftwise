import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/server/middleware/auth';
import { resolveSubjectFromRequest } from '@/server/middleware/subject';
import { getJob, isCancelRequested, isCancelledResult } from '@/server/db/repos/jobs-repo';
import { getRawDb } from '@/server/db/client';
import { ingestPreview, publishedPages } from '@/server/services/ingest-preview';
export const runtime = 'nodejs';
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = requireAuth(request);
  if (auth) return auth;
  const resolution = resolveSubjectFromRequest(request, { required: true });
  if (resolution.error) return resolution.error;
  const { subject } = resolution;
  const { id } = await params;
  const result = getRawDb().transaction(() => {
    const job = getJob(id);
    if (
      !job ||
      job.type !== 'ingest' ||
      job.subjectId !== subject.id ||
      isCancelRequested(id) ||
      (job.status === 'failed' && isCancelledResult(job.resultJson))
    )
      return null;
    if (request.nextUrl.searchParams.has('directory')) {
      if (job.status !== 'completed') return null;
      return { status: job.status, pages: publishedPages(job, subject).map(({ slug }) => ({ slug })) };
    }
    return ingestPreview(job, subject, request.nextUrl.searchParams);
  })();
  const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
  if (!result) return NextResponse.json({ error: 'Preview unavailable' }, { status: 404, headers });
  if (result instanceof Uint8Array)
    return new NextResponse(new Uint8Array(result), { headers: { ...headers, 'Content-Type': 'image/webp' } });
  return NextResponse.json(result, { headers });
}
