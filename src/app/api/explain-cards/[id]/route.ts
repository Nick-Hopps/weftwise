import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import * as cardsRepo from '@/server/db/repos/explain-cards-repo';

export const runtime = 'nodejs';

const PatchSchema = z.union([
  z.object({ releaseGeneration: z.string().datetime() }).strict(),
  z
    .object({
      contentMd: z.string().max(65_536).optional(),
      collapsed: z.boolean().optional(),
      base: z
        .object({ pageSlug: z.string().min(1), status: z.enum(['ready', 'failed']), contentMd: z.string() })
        .optional(),
    })
    .strict()
    .refine((b) => b.contentMd !== undefined || b.collapsed !== undefined, {
      message: 'contentMd or collapsed is required',
    }),
]);

/** 编辑卡片正文 / 切换收起态。并入正文的卡片会被删除，这里只服务仍存活的卡片。 */
export async function PATCH(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  const { id } = await ctx.params;
  const parsed = PatchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'invalid body' }, { status: 400 });
  }
  const card = cardsRepo.patchCard(id, parsed.data);
  if (card) return NextResponse.json({ card });
  if (!cardsRepo.getCard(id)) return NextResponse.json({ error: 'card not found' }, { status: 404 });
  return NextResponse.json({ error: 'Card has changed', code: 'CARD_CHANGED' }, { status: 409 });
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
