import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import { resolveSubjectFromRequest } from '@/server/middleware/subject';
import { mergeExplainCardIntoPage } from '@/server/services/explain-card-service';

export const runtime = 'nodejs';

const mergeBase = z.object({ pageSlug: z.string().min(1), contentMd: z.string() });
const changed = () =>
  NextResponse.json({ code: 'CARD_CHANGED', error: 'Refresh the card before merging.' }, { status: 409 });

/** 卡片二次确认后直接走 Saga。写入成功与是否清除了原卡分别报告。 */
export async function POST(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return changed();
  const { subject, error } = resolveSubjectFromRequest(request, { required: true, body });
  if (error) return error;

  const { id } = await ctx.params;
  const base = mergeBase.safeParse(body.base);
  if (!base.success) return changed();
  try {
    const result = await mergeExplainCardIntoPage(subject!, id, base.data);
    if (result === 'changed') return changed();
    return NextResponse.json({ merged: true, cardId: id, cardRetained: result === 'retained' });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'merge failed';
    const status = /not found/i.test(message) ? 404 : 422;
    return NextResponse.json({ error: message }, { status });
  }
}
