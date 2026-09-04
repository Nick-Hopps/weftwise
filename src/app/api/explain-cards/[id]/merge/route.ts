import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import { resolveSubjectFromRequest } from '@/server/middleware/subject';
import * as cardsRepo from '@/server/db/repos/explain-cards-repo';
import { mergeExplainCardIntoPage } from '@/server/services/explain-card-service';

export const runtime = 'nodejs';

/** 卡片一键并入正文：直接 Saga 写入（前端二次确认），成功后卡片删除。 */
export async function POST(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const { subject, error } = resolveSubjectFromRequest(request, { required: true, body });
  if (error) return error;

  const { id } = await ctx.params;
  try {
    await mergeExplainCardIntoPage(subject!, id);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'merge failed';
    const status = /not found/i.test(message) ? 404 : 422;
    return NextResponse.json({ error: message }, { status });
  }
  // 并入即终态：卡片已删，没有可回传的实体（前端据此把卡片从列表移除）。
  return NextResponse.json({ merged: true, cardId: id });
}
