import { NextRequest, NextResponse } from 'next/server';
import * as pagesRepo from '@/server/db/repos/pages-repo';
import { requireAuth } from '@/server/middleware/auth';
import { resolveSubjectFromRequest } from '@/server/middleware/subject';
import { readReadingPath } from '@/server/reading-path/store';
import { sortByReadingPath } from '@/server/reading-path/sort';

export const runtime = 'nodejs';

/**
 * GET /api/pages
 * Returns wiki pages within the active subject (resolved from query / cookie).
 * Use `?subjectId=<id>` or `?s=<slug>` to override.
 *
 * 内容页按主题学习路线清单排列（不在清单的按标题追加），meta 页（index/log）排在最后。
 * 见 docs/specs/2026-09-28-reading-path.md。
 */
export async function GET(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;

  const resolution = resolveSubjectFromRequest(request);
  if (resolution.error) return resolution.error;

  const pages = pagesRepo.getAllPages(resolution.subject.id);
  const content = pages.filter((p) => !pagesRepo.isMetaPage(p));
  const meta = pages.filter((p) => pagesRepo.isMetaPage(p));
  const { order } = readReadingPath(resolution.subject.slug);
  return NextResponse.json([...sortByReadingPath(content, order), ...meta]);
}
