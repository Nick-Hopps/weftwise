import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { AugmentationLevelSchema, SubjectAppearanceSchema } from '@/lib/contracts';
import * as subjectsRepo from '@/server/db/repos/subjects-repo';
import { SubjectError } from '@/server/db/repos/subjects-repo';
import { MAX_SUBJECT_SLUG_LENGTH } from '@/lib/slug';
import { generateSubjectSlug } from '@/server/services/subject-metadata';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';

export const runtime = 'nodejs';

const CreateSubjectSchema = SubjectAppearanceSchema.partial().extend({
  augmentationLevel: AugmentationLevelSchema.optional(),
  slug: z.string().trim().min(1).max(MAX_SUBJECT_SLUG_LENGTH).optional(),
  name: z.string().trim().min(1).max(120),
  description: z.string().max(500).optional(),
});

/**
 * GET /api/subjects
 * Returns all subjects with their basic metadata, page and source counts.
 */
export async function GET(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;

  const subjects = subjectsRepo.listSubjects().map((s) => ({
    ...s,
    pageCount: subjectsRepo.countPages(s.id),
    sourceCount: subjectsRepo.countSources(s.id),
  }));

  return NextResponse.json(subjects);
}

/**
 * POST /api/subjects
 * Body: { slug?, name, description?, augmentationLevel?, icon?, color? }
 */
export async function POST(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = CreateSubjectSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request body', details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const { slug, ...fields } = parsed.data;
  try {
    if (slug !== undefined) {
      return NextResponse.json(subjectsRepo.create({ ...fields, slug }), { status: 201 });
    }

    let generated: string;
    try {
      generated = await generateSubjectSlug(fields.name, request.signal);
      request.signal.throwIfAborted();
    } catch {
      return NextResponse.json(
        { code: 'slug-generation-failed', error: 'Could not generate a slug. Retry or enter one manually.' },
        { status: 502 },
      );
    }
    const subject = subjectsRepo.createWithGeneratedSlug({ ...fields, slug: generated });
    return NextResponse.json(subject, { status: 201 });
  } catch (err) {
    if (err instanceof SubjectError) {
      const status = err.code === 'slug-conflict' ? 409 : 400;
      return NextResponse.json({ error: err.message, code: err.code }, { status });
    }
    throw err;
  }
}
