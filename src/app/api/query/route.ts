import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  assessCoverageInBackground,
  NO_QUERY_CONTEXT_ANSWER,
  runQuery,
  streamAgenticQuery,
} from '@/server/services/query-service';
import {
  extractCitationsFromAnswer,
  extractWebCitationsFromAnswer,
} from '@/server/services/citation-extract';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import { resolveSubjectFromRequest } from '@/server/middleware/subject';
import { resolveUserId } from '@/server/middleware/user';
import { recordEvidenceBatch } from '@/server/services/record-evidence';
import * as queue from '@/server/jobs/queue';
import * as conversationsRepo from '@/server/db/repos/conversations-repo';
import { getSource } from '@/server/db/repos/sources-repo';
import { readSourcePresentation } from '@/server/sources/source-presentation';
import * as pagesRepo from '@/server/db/repos/pages-repo';
import { deriveConversationTitle } from '@/server/services/conversation-title';
import { summarizeToolArgs } from '@/lib/tool-activity';
import { checkedTextStream } from '@/server/llm/stream-aggregate';
import {
  classifyQueryIntent,
  queryModeForIntent,
  resolveDirectReenrichTarget,
} from '@/server/services/query-intent';
import { createPendingWorkflowActionPreview } from '@/server/services/pending-action-service';
import { MAX_USER_MESSAGE_REFERENCES } from '@/lib/chat-reference';
import { SelectionVersionSchema, type UserMessageReference, type WebCitation, type WikiCitation } from '@/lib/contracts';
import { readPageInSubject } from '@/server/wiki/wiki-store';
import { isCanonicalPageSlug } from '@/server/wiki/page-identity';
import { selectionVersion } from '@/server/reading-path/body-version';

export const runtime = 'nodejs';

const QueryBodySchema = z.object({
  question: z.string().min(1).optional(),
  userQuestion: z.string().trim().min(1).max(10_000).optional(),
  intentContext: z.literal('reset-confirmation').optional(),
  conversationId: z.string().optional(),
  saveAsPage: z.boolean().optional(),
  pageTitle: z.string().optional(),
  answer: z.string().optional(),
  citations: z.array(z.object({
    pageSlug: z.string(),
    excerpt: z.string(),
    subjectSlug: z.string().optional(),
  })).optional(),
  webCitations: z.array(z.object({
    url: z.string().url(),
    title: z.string(),
  })).optional(),
  messageReferences: z.array(z.object({
    pageSlug: z.string().trim().min(1).optional(),
    sourceId: z.string().trim().min(1).optional(),
    section: z.string().trim().max(500).nullable(),
    excerpt: z.string().trim().min(1).max(4_001),
  }).strict().refine((ref) => !(ref.pageSlug && ref.sourceId))).max(MAX_USER_MESSAGE_REFERENCES).optional(),
  pageSlug: z.string().trim().min(1).optional(),
  subjectId: z.string().optional(),
  subjectSlug: z.string().optional(),
  selection: z.object({
    sourceVersion: SelectionVersionSchema.optional(),
    quote: z.string().trim().min(1).max(4_001),
    section: z.string().trim().max(500).nullable(),
    blockStart: z.number().int().nonnegative(),
    blockEnd: z.number().int().positive(),
  }).strict().refine((selection) => selection.blockEnd > selection.blockStart, {
    message: 'selection blockEnd must be greater than blockStart',
  }).optional(),
});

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

  const parsed = QueryBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request body', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const resolution = resolveSubjectFromRequest(request, { body: parsed.data });
  if (resolution.error) return resolution.error;
  const { subject } = resolution;
  const userId = resolveUserId(request);

  const {
    question,
    userQuestion,
    saveAsPage,
    pageTitle,
    answer,
    citations,
    webCitations,
    messageReferences: requestedMessageReferences,
    pageSlug,
    selection,
  } = parsed.data;

  // Save-only mode: enqueue save-to-wiki job
  if (saveAsPage && pageTitle && pageTitle.trim().length > 0 && answer) {
    const job = queue.enqueue(
      'save-to-wiki',
      {
        answer,
        title: pageTitle.trim(),
        citations: citations ?? [],
        webCitations: webCitations ?? [],
        subjectId: subject.id,
      },
      subject.id,
    );
    return NextResponse.json({
      jobId: job.id,
      answer,
      citations: citations ?? [],
      webCitations: webCitations ?? [],
      subjectId: subject.id,
    }, { status: 202 });
  }

  if (!question || question.trim().length === 0) {
    return NextResponse.json({ error: 'question is required' }, { status: 400 });
  }

  // 会话与模型调用之前先检查当前页，过期的引用仍可作为纯文字重新发送。
  if (selection?.sourceVersion) {
    const page = pageSlug && isCanonicalPageSlug(pageSlug) && pagesRepo.getPageBySlug(subject.id, pageSlug)
      ? readPageInSubject(subject.slug, pageSlug) : null;
    if (!page || selectionVersion(page.body) !== selection.sourceVersion) {
      return NextResponse.json(
        { code: 'SELECTION_CHANGED', error: 'The selected page has changed. Select the passage again.' },
        { status: 409 },
      );
    }
  }

  // Save-as-page + question: one-shot JSON mode
  if (saveAsPage) {
    const result = await runQuery(question.trim(), subject, pageSlug);
    let saveJobId: string | null = null;
    if (pageTitle && pageTitle.trim().length > 0) {
      const job = queue.enqueue(
        'save-to-wiki',
        {
          answer: result.answer,
          title: pageTitle.trim(),
          citations: result.citations,
          webCitations: result.webCitations,
          subjectId: subject.id,
        },
        subject.id,
      );
      saveJobId = job.id;
    }
    return NextResponse.json({
      answer: result.answer,
      citations: result.citations,
      webCitations: result.webCitations,
      saveJobId,
      subjectId: subject.id,
    });
  }

  // 显式选文可以来自同一主题的另一页。不要用当前页覆盖它，也不据此授予当前页操作。
  const messageReferences: UserMessageReference[] = [];
  for (const reference of requestedMessageReferences ?? []) {
    const { section, excerpt, sourceId } = reference;
    const common = { subjectSlug: subject.slug, section, excerpt };
    if (sourceId) {
      const source = getSource(sourceId);
      if (!source || source.subjectId !== subject.id) {
        return NextResponse.json({ error: 'Referenced source is unavailable', code: 'REFERENCE_UNAVAILABLE' }, { status: 400 });
      }
      messageReferences.push({
        sourceId,
        sourceTitle: readSourcePresentation(source).title ?? source.filename,
        ...common,
      });
      continue;
    }
    const slug = reference.pageSlug ?? pageSlug;
    const page = slug && pagesRepo.getPageBySlug(subject.id, slug);
    if (!slug || !page) {
      return NextResponse.json({ error: 'Referenced page is unavailable', code: 'REFERENCE_UNAVAILABLE' }, { status: 400 });
    }
    messageReferences.push({ pageSlug: slug, pageTitle: page.title, ...common });
  }

  // Default: streaming SSE mode
  const encoder = new TextEncoder();
  const trimmedQuestion = question.trim();
  const intentQuestion = userQuestion?.trim() || trimmedQuestion;

  const MAX_HISTORY_MESSAGES = 8;

  // 确定/创建会话（跨 subject 的 conversationId 静默当新会话，防泄漏他 subject 历史）
  const requestedConvId = parsed.data.conversationId;
  let activeConversationId: string;
  if (requestedConvId) {
    const existing = conversationsRepo.getConversation(requestedConvId);
    activeConversationId =
      existing && existing.subjectId === subject.id
        ? existing.id
        : conversationsRepo.createConversation(subject.id, deriveConversationTitle(intentQuestion)).id;
  } else {
    activeConversationId = conversationsRepo.createConversation(
      subject.id,
      deriveConversationTitle(intentQuestion),
    ).id;
  }

  const history = conversationsRepo
    .listMessages(activeConversationId)
    .slice(-MAX_HISTORY_MESSAGES)
    .map((m) => ({ role: m.role, content: m.content }));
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
        controller.enqueue(
          encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
        );
      };

      /**
       * D2 选区追问 + D3 引用命中：挂在**服务端已有的落库点**上，不新增客户端请求。
       *
       * 两者都是 negative——「问到了这一页」说明当时没能自己读懂。但 strength 差一档：
       * 选区追问是读者明确指着一段说「这里没看懂」（strong）；引用命中可能只是在查资料
       * （weak，规则 5 只让它落 exposed）。
       */
      const recordTurnEvidence = (cits: WikiCitation[]) => {
        recordEvidenceBatch(
          messageReferences.filter((ref) => 'pageSlug' in ref).map((reference) => ({
            userId,
            subjectId: subject.id,
            slug: reference.pageSlug,
            kind: 'selection-ask' as const,
            anchor: reference.section || null,
          })),
        );
        recordEvidenceBatch(
          cits
            // 跨 subject 引用不记：证据按 (user, subject, slug) 归属，把外主题的 slug
            // 挂到当前 subject 上就是凭空造出一条指向不存在页面的证据。
            .filter((c) => !c.subjectSlug || c.subjectSlug === subject.slug)
            .map((c) => ({
              userId,
              subjectId: subject.id,
              slug: c.pageSlug,
              kind: 'citation-hit' as const,
            })),
        );
      };

      const persistTurn = (
        answer: string,
        cits: WikiCitation[],
        webCits: WebCitation[] = [],
      ) => {
        try {
          conversationsRepo.appendMessage(
            activeConversationId,
            'user',
            intentQuestion,
            messageReferences.length > 0 ? JSON.stringify(messageReferences) : null,
          );
          conversationsRepo.appendMessage(
            activeConversationId,
            'assistant',
            answer,
            // wiki 与 web 条目共用同一个数组（见 lib/wiki-citation::splitAnswerCitations）
            JSON.stringify([...cits, ...webCits]),
          );
          conversationsRepo.touchConversation(activeConversationId);
        } catch (err) {
          console.error('[query] persist conversation turn failed', err);
        }
        recordTurnEvidence(cits);
      };


      const onAbort = () => closeStream();
      request.signal.addEventListener('abort', onAbort, { once: true });

      try {
        const intent = await classifyQueryIntent(intentQuestion, {
          phase: parsed.data.intentContext ?? 'request',
          hasSelection: selection !== undefined,
          hasCurrentPage: pageSlug !== undefined,
        });
        if (request.signal.aborted) return;

        if (parsed.data.intentContext === 'reset-confirmation') {
          const decision = intent.intent === 'reset-confirm'
            ? 'confirm'
            : intent.intent === 'reset-cancel'
              ? 'cancel'
              : 'unclear';
          const answer = decision === 'confirm'
            ? '已确认重置请求，正在执行…'
            : decision === 'cancel'
              ? '好的，已取消重置，wiki 保持不变。'
              : '我没太确定你的意思。请明确确认执行重置，或取消重置。';
          emit('reset-confirmation', { decision });
          emit('answer-delta', { delta: answer });
          emit('citations', { citations: [], webCitations: [] });
          persistTurn(answer, []);
          emit('done', { subjectId: subject.id, conversationId: activeConversationId });
          return;
        }

        if (intent.intent === 'reset-request') {
          const answer = '你确定要重置当前 Wiki 吗？这会清空当前 Subject 的所有页面、数据源和任务记录，且无法恢复。请明确确认执行，或取消。';
          emit('reset-confirmation', { decision: 'requested' });
          emit('answer-delta', { delta: answer });
          emit('citations', { citations: [], webCitations: [] });
          persistTurn(answer, []);
          emit('done', { subjectId: subject.id, conversationId: activeConversationId });
          return;
        }

        const directReenrichSlug = resolveDirectReenrichTarget(intent, pageSlug);
        // 明确的 re-enrich 是控制面命令，不需要让 Query LLM 再做一次工具选择。
        // 直接生成审批预览可避免模型首个 tool-call 最长等待 route timeout。
        if (directReenrichSlug) {
          const action = await createPendingWorkflowActionPreview({
            conversationId: activeConversationId,
            subject,
            input: {
              operation: 'workflow-reenrich-start',
              payload: { slug: directReenrichSlug },
            },
          });
          const answer = `已生成页面 \`${directReenrichSlug}\` 的重新丰富审批预览，请确认后启动任务。`;
          emit('tool-call', { toolName: 'workflow.reenrich.start', args: directReenrichSlug });
          emit('pending-action', action);
          emit('answer-delta', { delta: answer });
          emit('citations', { citations: [], webCitations: [] });
          persistTurn(answer, []);
          emit('done', { subjectId: subject.id, conversationId: activeConversationId });
          return;
        }

        const mode = queryModeForIntent(intent);
        const { stream: answerStream, accessed } = streamAgenticQuery({
          question: trimmedQuestion,
          subject,
          history,
          currentPageSlug: pageSlug,
          conversationId: activeConversationId,
          mode,
          onPendingAction: (action) => emit('pending-action', action),
          selection,
          abortSignal: request.signal,
        });

        let fullAnswer = '';
        for await (const part of checkedTextStream(answerStream.fullStream)) {
          if (request.signal.aborted) return;
          if (part.type === 'text-delta') {
            fullAnswer += part.text;
            emit('answer-delta', { delta: part.text });
          } else if (part.type === 'tool-call') {
            emit('tool-call', {
              toolName: part.toolName,
              args: summarizeToolArgs(part.toolName, part.input),
            });
          }
        }
        if (request.signal.aborted) return;

        if (fullAnswer.trim().length === 0) {
          fullAnswer = NO_QUERY_CONTEXT_ANSWER;
          emit('answer-delta', { delta: NO_QUERY_CONTEXT_ANSWER });
        }

        const citations = extractCitationsFromAnswer(fullAnswer, accessed, subject.slug);
        const webCitations = extractWebCitationsFromAnswer(fullAnswer, accessed);
        emit('citations', { citations, webCitations });
        persistTurn(fullAnswer, citations, webCitations);
        emit('done', { subjectId: subject.id, conversationId: activeConversationId });
        assessCoverageInBackground(subject, intentQuestion, fullAnswer);
      } catch (error) {
        if (!request.signal.aborted) {
          const message = error instanceof Error ? error.message : String(error);
          emit('error', { error: message });
        }
      } finally {
        request.signal.removeEventListener('abort', onAbort);
        closeStream();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  });
}
