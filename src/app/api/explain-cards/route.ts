import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import { resolveSubjectFromRequest } from '@/server/middleware/subject';
import { getWikiLanguage } from '@/server/db/repos/settings-repo';
import * as cardsRepo from '@/server/db/repos/explain-cards-repo';
import {
  prepareExplainCard,
  finalizeExplainCard,
  failExplainCard,
} from '@/server/services/explain-card-service';
import {
  EXPLAIN_CARD_SYSTEM_PROMPT,
  buildExplainCardUserPrompt,
} from '@/server/llm/prompts/explain-card-prompt';
import { checkedTextStream } from '@/server/llm/stream-aggregate';
import { streamTextResponse } from '@/server/llm/provider-registry';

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
  }).strict().refine((s) => s.blockEnd > s.blockStart, {
    message: 'selection blockEnd must be greater than blockStart',
  }),
});

/** 该页全部卡片（阅读页初始加载）。 */
export async function GET(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const { subject, error } = resolveSubjectFromRequest(request, { required: true });
  if (error) return error;
  const pageSlug = request.nextUrl.searchParams.get('pageSlug')?.trim();
  if (!pageSlug) return NextResponse.json({ error: 'pageSlug is required' }, { status: 400 });
  return NextResponse.json({ cards: cardsRepo.listForPage(subject!.id, pageSlug) });
}

/** 选区 → 深入解释卡片：建卡 + SSE 流式生成（card-created / delta / done / error）。 */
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
  const { subject, error } = resolveSubjectFromRequest(request, { required: true, body: body as Record<string, unknown> });
  if (error) return error;

  let prepared;
  try {
    prepared = prepareExplainCard(subject!, parsed.data.pageSlug, parsed.data.selection);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'prepare failed' }, { status: 400 });
  }

  const encoder = new TextEncoder();
  const { card } = prepared;
  const userPrompt = buildExplainCardUserPrompt({
    quote: card.quote,
    anchorMarkdown: prepared.anchorMarkdown,
    pageTitle: prepared.pageTitle,
    pageSummary: prepared.pageSummary,
    section: card.section,
    difficulties: prepared.difficulties,
    readerContext: subject!.description?.trim() || undefined,
    ctx: { language: getWikiLanguage() },
  });

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const closeStream = () => {
        if (closed) return;
        closed = true;
        try { controller.close(); } catch { /* already closed */ }
      };
      const emit = (event: string, data: unknown) => {
        if (closed) return;
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      emit('card-created', { card });
      try {
        const result = streamTextResponse('explain:card', EXPLAIN_CARD_SYSTEM_PROMPT, userPrompt, request.signal);
        let fullText = '';
        for await (const part of checkedTextStream(result.fullStream)) {
          if (part.type !== 'text-delta') continue;
          const delta = part.text;
          fullText += delta;
          emit('delta', { delta });
        }
        request.signal.throwIfAborted();
        if (!fullText.trim()) throw new Error('empty explanation');
        const { imageQueued } = finalizeExplainCard({
          cardId: card.id,
          subjectId: subject!.id,
          pageSlug: card.pageSlug,
          section: card.section,
          fullText,
        });
        emit('done', { card: cardsRepo.getCard(card.id), imageQueued });
      } catch (err) {
        failExplainCard(card.id);
        emit('error', { message: err instanceof Error ? err.message : 'generation failed' });
      } finally {
        closeStream();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
