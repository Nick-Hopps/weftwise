import { NextRequest, NextResponse } from 'next/server';
import * as pagesRepo from '@/server/db/repos/pages-repo';
import { listSubjects } from '@/server/db/repos/subjects-repo';
import { requireAuth } from '@/server/middleware/auth';
import { resolveSubjectFromRequest } from '@/server/middleware/subject';

export const runtime = 'nodejs';

/**
 * GET /api/search?q=search+term
 * 省略范围时只查当前主题。命令面板默认显式传 scope=all，覆盖全部主题。
 */
export async function GET(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;

  const resolution = resolveSubjectFromRequest(request);
  if (resolution.error) return resolution.error;

  const q = request.nextUrl.searchParams.get('q')?.trim() ?? '';
  const recent = !q && request.nextUrl.searchParams.get('recent') === '1';
  if (!q && !recent) {
    return NextResponse.json({ results: [] });
  }

  const all = request.nextUrl.searchParams.get('scope') === 'all';
  const subjects = new Map((all ? listSubjects() : [resolution.subject]).map((s) => [s.id, s]));
  const scope = all ? { all: true as const } : { subjectId: resolution.subject.id };
  const hits = recent ? pagesRepo.recentlyReadPages(scope) : pagesRepo.searchWorkspacePages(scope, q);
  const results = hits.flatMap((hit) => {
    const subject = subjects.get(hit.page.subjectId);
    return subject
      ? [
          {
            ...hit,
            subjectSlug: subject.slug,
            subjectName: subject.name,
            appearance: { icon: subject.icon, color: subject.color },
          },
        ]
      : [];
  });
  return NextResponse.json({ results }, { headers: { 'Cache-Control': 'private, no-store' } });
}
