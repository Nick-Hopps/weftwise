import { NextRequest, NextResponse } from 'next/server';
import * as queue from '@/server/jobs/queue';
import { requireAuth } from '@/server/middleware/auth';
import { z } from 'zod';
import { TaskFilterSchema, type Job } from '@/lib/contracts';
import { taskOverview, taskPage, trackedTasks } from '@/server/db/repos/task-center-repo';
import { resolveSubjectFromRequest } from '@/server/middleware/subject';
import * as checkpointsRepo from '@/server/db/repos/checkpoints-repo';

export const runtime = 'nodejs';

const CenterParams = z.object({
  status: TaskFilterSchema.default('all'),
  subjectId: z.string().min(1).max(128).optional(),
  q: z.string().trim().max(256).optional(),
  selected: z.string().min(1).max(128).optional(),
  before: z.string().min(1).max(128).optional(),
});
const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;

  const { searchParams } = request.nextUrl;
  const view = searchParams.get('view');
  if (view === 'tracked') {
    const ids = z.array(z.string().min(1).max(128)).min(1).max(40).safeParse(searchParams.getAll('id'));
    if (!ids.success) return NextResponse.json({ error: 'Invalid task IDs' }, { status: 400, headers });
    return NextResponse.json(trackedTasks(ids.data), { headers });
  }
  if (view === 'overview') return NextResponse.json(taskOverview(), { headers });
  if (view === 'center') {
    const parsed = CenterParams.safeParse(Object.fromEntries(searchParams));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid task filter' }, { status: 400, headers });
    if (parsed.data.subjectId) {
      const resolved = resolveSubjectFromRequest(request, { required: true });
      if (resolved.error) return resolved.error;
      parsed.data.subjectId = resolved.subject.id;
    }
    return NextResponse.json(taskPage(parsed.data), { headers });
  }

  const status = searchParams.get('status') as Job['status'] | null;
  const type = searchParams.get('type') as Job['type'] | null;
  const subjectId = searchParams.get('subjectId');

  const jobs = queue.list({
    ...(status ? { status } : {}),
    ...(type ? { type } : {}),
    ...(subjectId ? { subjectId } : {}),
  });

  const withProgress = jobs.map((j) => ({
    ...j,
    checkpointProgress: checkpointsRepo.getProgress(j.id),
  }));

  return NextResponse.json(withProgress);
}
