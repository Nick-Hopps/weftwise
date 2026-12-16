import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { ReadingWriteSchema } from '@/lib/contracts';
import { continueReading } from '@/lib/reading-navigation';
import { listProgress } from '@/server/db/repos/reading-progress-repo';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import { resolveSubjectFromRequest } from '@/server/middleware/subject';
import { readProgress, saveProgress, ReadingError } from '@/server/reading-path/progress';

export const runtime = 'nodejs';

const schema = z.object({ subjectId: z.string().min(1), write: ReadingWriteSchema }).strict();

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

function failure(error: unknown) {
  if (error instanceof ReadingError) {
    return json({ code: error.code, current: error.current }, error.code === 'missing' ? 404 : 409);
  }
  console.error('[reading-progress]', error);
  return json({ code: 'unavailable' }, 500);
}

export function GET(request: NextRequest) {
  const auth = requireAuth(request);
  if (auth) return auth;
  const { subject, error } = resolveSubjectFromRequest(request, { required: true });
  if (error) return error;
  const query = request.nextUrl.searchParams;
  const slug = query.get('slug');
  const diff = query.get('diff') === '1';
  if ((diff && !slug) || slug === '') return json({ code: 'invalid' }, 400);
  try {
    if (!slug) {
      const items = listProgress(subject.id);
      return json({ items, continuing: continueReading(items) });
    }
    return json(readProgress(subject, slug, diff));
  } catch (err) {
    return failure(err);
  }
}

export async function POST(request: NextRequest) {
  const auth = requireAuth(request);
  if (auth) return auth;
  const csrf = requireCsrf(request);
  if (csrf) return csrf;
  const input = schema.safeParse(await request.json().catch(() => null));
  if (!input.success) return json({ code: 'invalid' }, 400);
  const { subject, error } = resolveSubjectFromRequest(request, { required: true, body: input.data });
  if (error) return error;
  if (subject.id !== input.data.subjectId) return json({ code: 'invalid' }, 400);
  try {
    return json(saveProgress(subject, input.data.write));
  } catch (err) {
    return failure(err);
  }
}
