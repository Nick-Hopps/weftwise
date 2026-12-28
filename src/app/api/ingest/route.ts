import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import { resolveSubjectFromRequest } from '@/server/middleware/subject';
import { validateUrlList, ingestUrlBatch } from '@/server/sources/url-ingest';
import { checkSourceText, decodeSourceBytes, SourceEncodingError, uploadEncoding } from '@/server/sources/source-decoding';
import {
  acquireSubjectWriteLease,
  persistSourceAndEnqueueIngest,
  SubjectWriteLeaseError,
} from '@/server/sources/source-ingest-transaction';
import { enqueuePromptIngest, validatePromptIngestInput } from '@/server/services/prompt-ingest-service';
import * as queue from '@/server/jobs/queue';
import { getProgress } from '@/server/db/repos/checkpoints-repo';
import { ingestTaskFromJob } from '@/lib/ingest-task-list';
import { listIngestOverview } from '@/server/db/repos/jobs-repo';
import { selectLatestFindings } from '@/server/services/lint-latest';
import { normalizeRemediationContext } from '@/server/services/remediation-context';
import { MAX_RESEARCH_BATCH_JOBS } from '@/lib/research-plan';
import type { RemediationContext } from '@/lib/contracts';

export const runtime = 'nodejs';

const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB

/** 只返回列表用的字段，完整结果和事件留给用户选中的任务。 */
export async function GET(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const resolution = resolveSubjectFromRequest(request, { required: true });
  if (resolution.error) return resolution.error;
  const tasks = listIngestOverview(resolution.subject.id).map((job) =>
    ingestTaskFromJob({
      ...job,
      checkpointProgress: job.status === 'completed' ? null : getProgress(job.id),
    }),
  );
  return NextResponse.json(tasks, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  try {
    const contentType = request.headers.get('content-type') ?? '';

    let filename: string;
    let content: Buffer | string;
    let textEncoding: string | undefined;
    let force = false;
    let bodyForSubject: unknown = null;

    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      force = formData.get('force') === 'true';
      const file = formData.get('file') as File | null;

      if (!file) {
        return NextResponse.json(
          { error: 'No file provided in form data' },
          { status: 400 }
        );
      }

      if (file.size > MAX_FILE_SIZE) {
        return NextResponse.json(
          { error: `File too large (${(file.size / 1024 / 1024).toFixed(1)}MB). Maximum is 50MB.` },
          { status: 413 }
        );
      }

      filename = (formData.get('filename') as string | null) ?? file.name;
      if (!filename) {
        return NextResponse.json(
          { error: 'No filename provided' },
          { status: 400 }
        );
      }

      const arrayBuffer = await file.arrayBuffer();
      content = Buffer.from(arrayBuffer);
      if (!/\.pdf$/i.test(filename)) textEncoding = uploadEncoding(content, file.type);

      // Subject can be supplied via form fields too
      const formSubjectId = formData.get('subjectId');
      const formSubjectSlug = formData.get('subjectSlug');
      if (typeof formSubjectId === 'string' || typeof formSubjectSlug === 'string') {
        bodyForSubject = {
          subjectId: typeof formSubjectId === 'string' ? formSubjectId : undefined,
          subjectSlug: typeof formSubjectSlug === 'string' ? formSubjectSlug : undefined,
        };
      }
    } else {
      // request.json() 会静默替换损坏的 UTF-8，无法再区分原文和替代字符。
      const body = JSON.parse(decodeSourceBytes(Buffer.from(await request.arrayBuffer()), 'input.json')) as {
        text?: string;
        force?: boolean;
        filename?: string;
        urls?: unknown;
        prompt?: unknown;
        topic?: unknown;
        findingIds?: unknown;
        lintJobId?: unknown;
        subjectId?: string;
        subjectSlug?: string;
      };

      // ── 提示词分支：与 text / urls 互斥 ────────────────────────
      if (body.prompt !== undefined) {
        if (body.text !== undefined || body.urls !== undefined) {
          return NextResponse.json(
            { error: 'Provide only one of "prompt", "urls" or "text"' },
            { status: 400 },
          );
        }
        const validated = validatePromptIngestInput({ prompt: body.prompt, topic: body.topic });
        if ('error' in validated) {
          return NextResponse.json({ error: validated.error }, { status: 400 });
        }
        const resolution = resolveSubjectFromRequest(request, { body });
        if (resolution.error) return resolution.error;
        const { subject } = resolution;
        // Health finding 行发起：服务端按当前 lint 快照规范化 remediationContext，让行能跟踪该 job
        let remediationContext: RemediationContext | undefined;
        if (body.findingIds !== undefined || body.lintJobId !== undefined) {
          if (
            !Array.isArray(body.findingIds)
            || body.findingIds.length === 0
            || body.findingIds.length > MAX_RESEARCH_BATCH_JOBS
            || !body.findingIds.every((id) => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id))
            || typeof body.lintJobId !== 'string'
            || body.lintJobId.trim().length === 0
          ) {
            return NextResponse.json(
              { error: 'findingIds require a current lintJobId and 64 character hex IDs' },
              { status: 400 },
            );
          }
          const latestLint = queue.listLatestCompletedLint(subject.id);
          const latest = selectLatestFindings(latestLint ? [latestLint] : []);
          if (latest.jobId !== body.lintJobId) {
            return NextResponse.json({ error: 'Research lint snapshot is stale' }, { status: 409 });
          }
          remediationContext = normalizeRemediationContext({
            lintJobId: body.lintJobId,
            findingIds: body.findingIds as string[],
            action: 'research',
          });
        }
        const { sourceId, job } = enqueuePromptIngest({
          subject,
          prompt: validated.prompt,
          topic: validated.topic,
          ...(remediationContext ? { remediationContext } : {}),
        });
        return NextResponse.json(
          { jobId: job.id, sourceId, subjectId: subject.id, subjectSlug: subject.slug },
          { status: 202 },
        );
      }

      // ── URL 批量分支：与 text 互斥 ──────────────────────────────
      if (body.urls !== undefined) {
        if (body.text !== undefined) {
          return NextResponse.json(
            { error: 'Provide either "urls" or "text", not both' },
            { status: 400 },
          );
        }
        const validated = validateUrlList(body.urls);
        if ('error' in validated) {
          return NextResponse.json({ error: validated.error }, { status: 400 });
        }
        const resolution = resolveSubjectFromRequest(request, { body });
        if (resolution.error) return resolution.error;
        const { subject } = resolution;
        const lease = acquireSubjectWriteLease(subject.id);

        const results = await ingestUrlBatch(validated.urls, {
          persist: (url) => {
            const result = persistSourceAndEnqueueIngest({
              kind: 'url',
              subject,
              lease,
              url,
            });
            return { sourceId: result.sourceId, jobId: result.job.id };
          },
        });

        const anySuccess = results.some((r) => r.jobId);
        return NextResponse.json(
          anySuccess
            ? { results, subjectId: subject.id, subjectSlug: subject.slug }
            : { error: 'All URLs failed', results },
          { status: anySuccess ? 202 : 422 },
        );
      }

      const { text, filename: jsonFilename } = body;

      if (!text || typeof text !== 'string') {
        return NextResponse.json(
          { error: 'Missing or invalid "text" field in JSON body' },
          { status: 400 }
        );
      }
      if (!jsonFilename || typeof jsonFilename !== 'string') {
        return NextResponse.json(
          { error: 'Missing or invalid "filename" field in JSON body' },
          { status: 400 }
        );
      }

      force = body.force === true;
      filename = jsonFilename;
      content = checkSourceText(text);
      bodyForSubject = body;
    }

    const resolution = resolveSubjectFromRequest(request, { body: bodyForSubject });
    if (resolution.error) return resolution.error;
    const { subject } = resolution;

    const lease = acquireSubjectWriteLease(subject.id);
    const { sourceId, job, reused } = persistSourceAndEnqueueIngest({
      subject,
      lease,
      filename,
      content,
      textEncoding,
      force,
    });

    return NextResponse.json(
      {
        jobId: job.id, sourceId, subjectId: subject.id, subjectSlug: subject.slug,
        filename: JSON.parse(job.paramsJson).filename,
        ...(reused ? { reused, status: job.status } : {}),
      },
      { status: reused === 'completed' ? 200 : 202 }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof SourceEncodingError) return NextResponse.json({ error: message }, { status: 400 });
    if (error instanceof SubjectWriteLeaseError) {
      return NextResponse.json(
        { error: `Ingest conflict: ${message}`, code: error.code },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { error: `Ingest failed: ${message}` },
      { status: 500 }
    );
  }
}
