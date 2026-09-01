import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/server/middleware/auth';
import * as cardsRepo from '@/server/db/repos/explain-cards-repo';

export const runtime = 'nodejs';

/** 卡片例图读取：base64 → 二进制响应（仿 /api/rendition-assets/[id]）。 */
export async function GET(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const { id } = await ctx.params;
  const asset = cardsRepo.getAsset(id);
  if (!asset) return NextResponse.json({ error: 'asset not found' }, { status: 404 });
  return new NextResponse(Buffer.from(asset.dataBase64, 'base64'), {
    headers: {
      'Content-Type': asset.mediaType,
      'Cache-Control': 'private, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
