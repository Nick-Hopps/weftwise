import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import * as cardsRepo from '@/server/db/repos/explain-cards-repo';

export const runtime = 'nodejs';

const PatchSchema = z.object({
  contentMd: z.string().max(65_536).optional(),
  collapsed: z.boolean().optional(),
}).refine((b) => b.contentMd !== undefined || b.collapsed !== undefined, {
  message: 'contentMd or collapsed is required',
});

/** 编辑卡片正文 / 切换收起态。merged 卡片只读（并入后正文归 vault 真源，卡片仅存档）。 */
export async function PATCH(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  const { id } = await ctx.params;
  const card = cardsRepo.getCard(id);
  if (!card) return NextResponse.json({ error: 'card not found' }, { status: 404 });

  const parsed = PatchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'invalid body' }, { status: 400 });
  }
  if (parsed.data.contentMd !== undefined) {
    if (card.status === 'merged') {
      return NextResponse.json({ error: 'merged card is read-only' }, { status: 409 });
    }
    cardsRepo.updateContent(id, parsed.data.contentMd, card.status === 'failed' ? 'ready' : undefined);
  }
  if (parsed.data.collapsed !== undefined) {
    cardsRepo.setCollapsed(id, parsed.data.collapsed);
  }
  return NextResponse.json({ card: cardsRepo.getCard(id) });
}

export async function DELETE(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  const { id } = await ctx.params;
  if (!cardsRepo.getCard(id)) return NextResponse.json({ error: 'card not found' }, { status: 404 });
  cardsRepo.deleteCard(id);
  return NextResponse.json({ ok: true });
}
