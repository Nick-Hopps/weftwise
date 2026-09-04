import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import { resolveSubjectFromRequest } from '@/server/middleware/subject';
import { HighlightColorSchema } from '@/lib/contracts';
import { createHighlight, listHighlights } from '@/server/services/highlight-service';

export const runtime = 'nodejs';

const BodySchema = z.object({
  pageSlug: z.string().trim().min(1),
  subjectId: z.string().optional(),
  subjectSlug: z.string().optional(),
  selection: z.object({
    quote: z.string().trim().min(1).max(4_001),
    section: z.string().trim().max(500).nullable(),
    blockStart: z.number().int().nonnegative(),
    blockEnd: z.number().int().positive(),
    occurrence: z.number().int().nonnegative(),
    color: HighlightColorSchema,
  }).strict().refine((s) => s.blockEnd > s.blockStart, {
    message: 'selection blockEnd must be greater than blockStart',
  }),
});

/** 该页全部高亮（阅读页初始加载）。 */
export async function GET(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const { subject, error } = resolveSubjectFromRequest(request, { required: true });
  if (error) return error;
  const pageSlug = request.nextUrl.searchParams.get('pageSlug')?.trim();
  if (!pageSlug) return NextResponse.json({ error: 'pageSlug is required' }, { status: 400 });
  return NextResponse.json({ highlights: listHighlights(subject!.id, pageSlug) });
}

/** 选区 → 高亮。跨块 / 半块选区在 service 里被拒，这里统一转 400。 */
export async function POST(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  const body = await request.json().catch(() => null);
  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'invalid body' }, { status: 400 });
  }
  const { subject, error } = resolveSubjectFromRequest(request, {
    required: true,
    body: body as Record<string, unknown>,
  });
  if (error) return error;

  try {
    const highlight = createHighlight(subject!, parsed.data.pageSlug, parsed.data.selection);
    return NextResponse.json({ highlight }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'failed to create highlight' },
      { status: 400 },
    );
  }
}
