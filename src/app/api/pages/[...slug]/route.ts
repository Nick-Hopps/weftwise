import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import * as pagesRepo from '@/server/db/repos/pages-repo';
import { readPageSourceInfo, sourceLabel } from '@/server/sources/source-reader';
import { readingMetrics } from '@/lib/reading-metrics';
import { searchExcerpt } from '@/server/wiki/search-preview';
import { readPageInSubject, readPageRawInSubject } from '@/server/wiki/wiki-store';
import {
  assertEditorVersions,
  editorVersion,
  EditorVersionConflict,
  readEditorSnapshot,
} from '@/server/wiki/editor-version';
import { serializeWikiDocument } from '@/server/wiki/markdown';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import { resolveSubjectFromRequest } from '@/server/middleware/subject';
import {
  applyChangeset,
  captureSubjectMutationEpoch,
  createChangeset,
  validateChangeset,
} from '@/server/wiki/wiki-transaction';
import { buildWikiPath } from '@/server/wiki/page-identity';
import { parseFrontmatter } from '@/server/wiki/frontmatter';
import { rewriteBacklinkText } from '@/server/wiki/relink';
import { enqueueEmbedIndex } from '@/server/services/embedding-service';
import { validateDeleteTarget } from '@/server/services/page-write';
import { executePageDelete } from '@/server/wiki/page-ops';
import type { ChangesetEntry } from '@/lib/contracts';

export const runtime = 'nodejs';

const UpdatePageSchema = z.object({
  content: z.string().min(1),
  baseVersion: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  refreshReferences: z.boolean().optional(),
});

/**
 * GET /api/pages/<...slug>
 * Reads a page within the active subject.
 *
 * On 404 within the active subject we attempt to find the slug in any other
 * subject and return a hint so the UI can suggest "did you mean to switch?".
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string[] }> },
) {
  const authError = requireAuth(request);
  if (authError) return authError;

  const resolution = resolveSubjectFromRequest(request);
  if (resolution.error) return resolution.error;
  const { subject } = resolution;

  const { slug: slugParts } = await params;
  const slug = slugParts.join('/');

  const page = pagesRepo.getPageBySlug(subject.id, slug);
  if (!page) {
    const canonicalSlug = pagesRepo.resolvePageAlias(subject.id, slug);
    if (canonicalSlug) {
      const target = new URL(request.url);
      target.pathname = `/api/pages/${canonicalSlug}`;
      return NextResponse.redirect(target, 308);
    }
    const elsewhere = pagesRepo.findPageBySlugAcrossSubjects(slug);
    return NextResponse.json(
      {
        error: 'Page not found',
        otherSubjects: elsewhere
          .filter((p) => p.subjectId !== subject.id)
          .map((p) => ({
            subjectId: p.subjectId,
            slug: p.slug,
            title: p.title,
          })),
      },
      { status: 404 }
    );
  }

  if (request.nextUrl.searchParams.get('view') === 'edit') {
    const snapshot = readEditorSnapshot(subject, slug, page.title);
    if (!snapshot) return NextResponse.json({ error: 'Page not found' }, { status: 404 });
    return NextResponse.json(snapshot, { headers: { 'Cache-Control': 'private, no-store' } });
  }
  if (request.nextUrl.searchParams.get('view') === 'search-preview') {
    const doc = readPageInSubject(subject.slug, slug);
    if (!doc) return NextResponse.json({ error: 'Page not found' }, { status: 404 });
    return NextResponse.json({ subjectId: subject.id, slug, ...searchExcerpt(doc.body, page.summary) },
      { headers: { 'Cache-Control': 'private, no-store' } });
  }
  const backlinks = pagesRepo.getBacklinks(subject.id, slug);
  const outgoing = pagesRepo.getOutgoingPages(subject.id, slug);
  if (request.nextUrl.searchParams.get('view') === 'preview') {
    const neighbors = new Set([...backlinks, ...outgoing].map(link => link.subjectId + ':' + link.slug));
    neighbors.delete(subject.id + ':' + slug);
    return NextResponse.json({
      title: page.title,
      subjectName: subject.name,
      summary: page.summary,
      tags: page.tags.slice(0, 2),
      relatedCount: neighbors.size,
    });
  }
  const doc = readPageInSubject(subject.slug, slug);

  const meta = request.nextUrl.searchParams.get('view') === 'meta';
  const fields = doc?.frontmatter;
  const sourceInfo = readPageSourceInfo(subject, slug, fields?.sources ?? []);
  const detail = {
    frontmatter: meta && fields ? { ...fields, sources: fields.sources.map(sourceLabel) } : fields ?? null,
    ...(sourceInfo.length && { sourceInfo }),
    outgoing: outgoing.map(({ subjectId, slug, title }) => ({ subjectId, slug, title })),
    backlinks: backlinks.map(({ subjectId, slug, title }) => ({ subjectId, slug, title })),
  };
  if (meta) {
    return NextResponse.json({
      slug,
      subjectId: subject.id,
      subjectSlug: subject.slug,
      title: page.title,
      wordCount: readingMetrics(doc?.body ?? '').words,
      ...detail,
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  }
  return NextResponse.json({
    ...page,
    ...detail,
    content: doc?.body ?? '',
    raw: doc ? serializeWikiDocument(doc) : '',
    links: doc?.links ?? [],
  });
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ slug: string[] }> }) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  const body = await request.json().catch(() => null);

  const resolution = resolveSubjectFromRequest(request, { body, required: true });
  if (resolution.error) return resolution.error;
  const { subject } = resolution;
  const mutationEpoch = captureSubjectMutationEpoch(subject.id);

  const { slug: slugParts } = await params;
  const slug = slugParts.join('/');

  const existing = pagesRepo.getPageBySlug(subject.id, slug);
  if (!existing) {
    return NextResponse.json({ error: 'Page not found' }, { status: 404 });
  }

  const parsed = UpdatePageSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request body', details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const { baseVersion } = parsed.data;
  if (!baseVersion) {
    return NextResponse.json(
      { error: 'Page version required', code: 'PAGE_VERSION_REQUIRED' },
      { status: 428 },
    );
  }
  const versions = new Map([[slug, baseVersion]]);
  const oldTitle = existing.title;
  let newTitle: string;
  try {
    newTitle = parseFrontmatter(parsed.data.content).data.title;
  } catch {
    return NextResponse.json({ error: 'Invalid frontmatter', code: 'INVALID_FRONTMATTER' }, { status: 400 });
  }

  const entries: ChangesetEntry[] = [
    {
      action: 'update',
      path: buildWikiPath(subject.slug, slug),
      content: parsed.data.content,
    },
  ];

  // 标题变了且开启联动时，把本 subject 内以旧标题书写的引用一并重写进同一事务。
  let referencesUpdated = 0;
  const refresh = parsed.data.refreshReferences ?? true;
  if (refresh && newTitle && newTitle !== oldTitle) {
    const backlinks = pagesRepo
      .getBacklinks(subject.id, slug)
      .filter((b) => b.subjectId === subject.id && b.slug !== slug);
    for (const bl of backlinks) {
      const sourceRaw = readPageRawInSubject(subject.slug, bl.slug);
      if (sourceRaw === null) continue;
      const rewritten = rewriteBacklinkText(sourceRaw, oldTitle, newTitle, subject.slug);
      if (rewritten !== sourceRaw) {
        versions.set(bl.slug, editorVersion(subject.id, bl.slug, sourceRaw));
        entries.push({
          action: 'update',
          path: buildWikiPath(subject.slug, bl.slug),
          content: rewritten,
        });
        referencesUpdated += 1;
      }
    }
  }

  const changeset = createChangeset(crypto.randomUUID(), subject, entries, mutationEpoch);

  const validation = validateChangeset(changeset);
  if (!validation.valid) {
    return NextResponse.json(
      { error: 'Changeset validation failed', details: validation.errors },
      { status: 400 },
    );
  }

  try {
    await applyChangeset(changeset, undefined, {
      assertBaseVersion: () => assertEditorVersions(subject, versions),
    });
  } catch (error) {
    if (!(error instanceof EditorVersionConflict)) throw error;
    const current = pagesRepo.getPageBySlug(subject.id, slug);
    const latest = current && readEditorSnapshot(subject, slug, current.title);
    if (!latest) return NextResponse.json({ error: 'Page not found' }, { status: 404 });
    const code = error.slug === slug ? 'PAGE_VERSION_CONFLICT' : 'REFERENCE_VERSION_CONFLICT';
    return NextResponse.json({ code, latest }, { status: 409 });
  }
  // 归一后的内容才是本次真正保存的基准，不回读可能已经被下一次提交替换的文件。
  const raw = changeset.entries[0].content!;
  enqueueEmbedIndex(subject.id);
  return NextResponse.json({
    ok: true,
    slug,
    subjectId: subject.id,
    referencesUpdated,
    title: newTitle || slug,
    raw,
    version: editorVersion(subject.id, slug, raw),
  });
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string[] }> },
) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  const resolution = resolveSubjectFromRequest(request);
  if (resolution.error) return resolution.error;
  const { subject } = resolution;

  const { slug: slugParts } = await params;
  const slug = slugParts.join('/');

  const existing = pagesRepo.getPageBySlug(subject.id, slug);
  const validationError = validateDeleteTarget(slug, existing);
  if (validationError) {
    return NextResponse.json({ error: validationError }, { status: existing ? 400 : 404 });
  }

  const { brokenBacklinks } = await executePageDelete(crypto.randomUUID(), subject, slug);
  // 删除后触发向量回填（prune 孤儿；未配置 embedding 时 no-op）
  enqueueEmbedIndex(subject.id);
  return NextResponse.json({ ok: true, slug, subjectId: subject.id, brokenBacklinks });
}
