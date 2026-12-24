import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { SelectionVersionSchema } from '@/lib/contracts';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import { subjectReaderContext } from '@/server/profile/subject-reader-context';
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

const PageSchema = z.object({
  pageSlug: z.string().trim().min(1),
  subjectId: z.string().optional(),
  subjectSlug: z.string().optional(),
});

const BodySchema = PageSchema.extend({
  retryCardId: z.string().trim().min(1).optional(),
  selection: z
    .object({
      sourceVersion: SelectionVersionSchema.optional(),
      quote: z.string().trim().min(1).max(4_001),
      section: z.string().trim().max(500).nullable(),
      blockStart: z.number().int().nonnegative(),
      blockEnd: z.number().int().positive(),
    })
    .strict()
    .refine((s) => s.blockEnd > s.blockStart, {
      message: 'selection blockEnd must be greater than blockStart',
    })
    .optional(),
}).refine((data) => Boolean(data.selection) !== Boolean(data.retryCardId), {
  message: 'Provide either a selection or a failed card ID.',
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

/** 同页批量折叠，保留生成中的内容和停止入口。 */
export async function PATCH(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;
  const parsed = PageSchema.extend({ collapsed: z.boolean() }).safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) return NextResponse.json({ error: 'Invalid collapse request' }, { status: 400 });
  const { subject, error } = resolveSubjectFromRequest(request, { required: true, body: parsed.data });
  if (error) return error;
  cardsRepo.setPageCollapsed(subject!.id, parsed.data.pageSlug, parsed.data.collapsed);
  return NextResponse.json({ ok: true });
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
  const { subject, error } = resolveSubjectFromRequest(request, {
    required: true,
    body: body as Record<string, unknown>,
  });
  if (error) return error;

  let prepared;
  try {
    prepared = prepareExplainCard(
      subject!,
      parsed.data.pageSlug,
      parsed.data.selection ?? { retryCardId: parsed.data.retryCardId! },
    );
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'prepare failed' }, { status: 400 });
  }

  const encoder = new TextEncoder();
  const { card } = prepared;
  // 浏览器取消 reader 与 HTTP 连接中断都要终止本次调用。先标记终态，
  // 避免提供方迟到的异常将用户刚重试的同一张卡再次置为失败。
  const generation = new AbortController();
  let settled = false;
  const abort = () => {
    if (settled) return;
    settled = true;
    generation.abort();
    failExplainCard(card.id, card.updatedAt);
  };
  const stream = new ReadableStream<Uint8Array>({
    cancel: abort,
    async start(controller) {
      const emit = (event: string, data: unknown) => {
        if (generation.signal.aborted) return;
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      request.signal.addEventListener('abort', abort, { once: true });
      try {
        if (request.signal.aborted) {
          abort();
          return;
        }
        emit('card-created', { card });
        const userPrompt = buildExplainCardUserPrompt({
          quote: card.quote,
          anchorMarkdown: prepared.anchorMarkdown,
          pageTitle: prepared.pageTitle,
          pageSummary: prepared.pageSummary,
          section: card.section,
          difficulties: prepared.difficulties,
          readerContext: subjectReaderContext(subject!.id),
          ctx: { language: getWikiLanguage() },
        });
        const result = streamTextResponse(
          'explain:card',
          EXPLAIN_CARD_SYSTEM_PROMPT,
          userPrompt,
          generation.signal,
        );
        let fullText = '';
        for await (const part of checkedTextStream(result.fullStream)) {
          generation.signal.throwIfAborted();
          // 兼容接口在流自然断开但未收到正常终帧时仍可能上报 finish / unknown。
          // 解释卡能直接并入正文，截断、过滤或缺失结束原因的内容只能重试。
          if (part.type === 'finish' && part.finishReason !== 'stop') {
            throw new Error('Explanation was interrupted before completion.');
          }
          if (part.type !== 'text-delta') continue;
          fullText += part.text;
          emit('delta', { delta: part.text });
        }
        generation.signal.throwIfAborted();
        if (!fullText.trim()) throw new Error('empty explanation');
        const { imageQueued } = finalizeExplainCard({
          cardId: card.id,
          generation: card.updatedAt,
          subjectId: subject!.id,
          pageSlug: card.pageSlug,
          section: card.section,
          fullText,
        });
        settled = true;
        emit('done', { card: cardsRepo.getCard(card.id), imageQueued });
      } catch (err) {
        if (!settled) {
          settled = true;
          failExplainCard(card.id, card.updatedAt);
          emit('error', { message: err instanceof Error ? err.message : 'generation failed' });
        }
      } finally {
        request.signal.removeEventListener('abort', abort);
        try {
          controller.close();
        } catch {
          /* reader 可能已取消 */
        }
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
