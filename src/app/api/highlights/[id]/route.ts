import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import { HighlightColorSchema } from '@/lib/contracts';
import * as highlightsRepo from '@/server/db/repos/highlights-repo';

export const runtime = 'nodejs';

const PatchSchema = z.object({ color: HighlightColorSchema }).strict();

/** 改色。 */
export async function PATCH(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  const { id } = await ctx.params;
  if (!highlightsRepo.get(id)) {
    return NextResponse.json({ error: 'highlight not found' }, { status: 404 });
  }
  const parsed = PatchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'invalid body' }, { status: 400 });
  }
  highlightsRepo.setColor(id, parsed.data.color);
  return NextResponse.json({ highlight: highlightsRepo.get(id) });
}

export async function DELETE(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  const { id } = await ctx.params;
  if (!highlightsRepo.get(id)) {
    return NextResponse.json({ error: 'highlight not found' }, { status: 404 });
  }
  highlightsRepo.remove(id);
  return NextResponse.json({ ok: true });
}
