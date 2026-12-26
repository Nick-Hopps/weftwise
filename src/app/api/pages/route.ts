import { promisify } from 'node:util';
import { constants, gzip as compress } from 'node:zlib';
import { NextRequest, NextResponse } from 'next/server';
import * as pagesRepo from '@/server/db/repos/pages-repo';
import { requireAuth } from '@/server/middleware/auth';
import { resolveSubjectFromRequest } from '@/server/middleware/subject';
import { readReadingPath } from '@/server/reading-path/store';
import { sortByReadingPath } from '@/server/reading-path/sort';

export const runtime = 'nodejs';

const gzip = promisify(compress);
const MIN_GZIP_BYTES = 8 * 1024;

// 只在客户端明确接受 gzip 时启用。*;q=0 也排除未单列的 identity。
function shouldGzip(header: string | null, size: number) {
  let gzipWeight = 0;
  let identityWeight: number | undefined;
  let wildcardDisabled = false;
  for (const item of header?.split(',') ?? []) {
    const match = /^(gzip|identity|\*)(?:\s*;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/i.exec(item.trim());
    if (!match) continue;
    const weight = Number(match[2] ?? 1);
    if (match[1].toLowerCase() === 'gzip') {
      if (!weight) return false;
      gzipWeight = weight;
    } else if (match[1] === '*') {
      wildcardDisabled = weight === 0;
    } else {
      identityWeight = weight;
    }
  }
  if (!gzipWeight || gzipWeight < (identityWeight ?? 0)) return false;
  return size >= MIN_GZIP_BYTES || (identityWeight === undefined ? wildcardDisabled : identityWeight === 0);
}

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
  const json = JSON.stringify([...sortByReadingPath(content, order), ...meta]);
  const headers = new Headers({ 'Content-Type': 'application/json', Vary: 'Accept-Encoding' });
  if (!shouldGzip(request.headers.get('accept-encoding'), Buffer.byteLength(json))) {
    return new NextResponse(json, { headers });
  }
  // 大目录可能包含上千篇摘要。使用异步快速压缩，避免压缩计算阻塞请求线程。
  const body = await gzip(json, { level: constants.Z_BEST_SPEED });
  headers.set('Content-Encoding', 'gzip');
  return new NextResponse(body, { headers });
}
