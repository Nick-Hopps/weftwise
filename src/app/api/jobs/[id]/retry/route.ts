import { parseResearchProvenance, resolveRefetchTarget } from '@/server/services/ingest-retry';
import { ingestRestartReason } from '@/server/db/repos/jobs-repo';
import { CancelledIngestError, resumeStoppedIngest } from '@/server/services/cancelled-ingest';
import { NextRequest, NextResponse } from 'next/server';
import * as queue from '@/server/jobs/queue';
import * as events from '@/server/jobs/events';
import * as sourcesRepo from '@/server/db/repos/sources-repo';
import * as subjectsRepo from '@/server/db/repos/subjects-repo';
import { saveUrlSource } from '@/server/sources/source-store';
import { createUrlSourceIdentity } from '@/server/sources/url-source';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import { ResearchApprovalServiceError, retryResearchIngestJob, retryResearchMultiIngestJob } from '@/server/services/research-approval-service';
import { researchRunErrorResponse } from '../../../research-runs/error-response';

export const runtime = 'nodejs';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  const { id } = await params;
  const job = queue.get(id);
  if (!job) {
    return NextResponse.json({ error: 'Job not found' }, { status: 404 });
  }
  if (job.type !== 'ingest') {
    return NextResponse.json({ error: 'Only ingest jobs can be retried' }, { status: 422 });
  }
  if (job.status !== 'failed') {
    return NextResponse.json(
      { error: `Cannot retry a job with status "${job.status}"` },
      { status: 409 },
    );
  }

  // 旧窗口的失败重试不能代替对已取消任务的明确继续或从头运行确认。
  let cancelled = false;
  try {
    cancelled = !!(JSON.parse(job.resultJson ?? '{}') as { cancelled?: unknown }).cancelled;
  } catch {
    // result 不可解析 → 视为可重试
  }
  if (cancelled) {
    return NextResponse.json(
      { error: 'Resume cancelled ingests from the ingest workspace.' },
      { status: 409 },
    );
  }

  // 同页冲突或不可复用的旧计划必须由用户明确选择从头采集，并在锁内复查轮次及来源。
  const restartReason = ingestRestartReason(job);
  if (restartReason) {
    const body = await request.json().catch(() => null);
    const subject = job.subjectId && subjectsRepo.getById(job.subjectId);
    if (!subject || body?.allowRestart !== true) {
      const reason = restartReason === 'pdf-changed' || restartReason === 'source-changed'
        ? { code: 'restart-required', reason: restartReason } : { code: restartReason };
      return NextResponse.json({ error: 'Confirm a new ingest to start over.', ...reason }, { status: 409 });
    }
    try {
      const result = await resumeStoppedIngest(subject, id, {
        allowRestart: true, acceptSourceChange: body.acceptSourceChange === true, restartAttempt: job.attemptCount,
      });
      return NextResponse.json({ ...queue.get(id), researchRun: result.researchRun }, { status: 202 });
    } catch (error) {
      if (error instanceof CancelledIngestError && error.code === 'source-changed') {
        return NextResponse.json({ code: 'restart-required', reason: error.code }, { status: 409 });
      }
      if (error instanceof CancelledIngestError) return NextResponse.json({ error: error.code }, { status: 409 });
      if (error instanceof ResearchApprovalServiceError) return researchRunErrorResponse(error);
      return NextResponse.json({ error: 'Could not restart the ingest.' }, { status: 500 });
    }
  }

  let jobParams: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(job.paramsJson ?? '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      jobParams = parsed as Record<string, unknown>;
    }
  } catch {
    // 损坏 params 保持既有兼容路径，后续 worker 会给出权威错误。
  }
  // source 已被删除（如通过 Health 页 orphan-source 的 Delete source）时不可重试：
  // 原始文件已不在磁盘，requeue 会让 worker 在 loadCleanText 立即报 "Source file not found"。
  // 与 POST /api/sources/[id]/reingest 的存在性校验保持一致，堵住这一条独立的重试路径。
  let sourceId: string | undefined;
  try {
    sourceId = (jobParams ?? JSON.parse(job.paramsJson ?? '{}') as Record<string, unknown>)
      .sourceId as string | undefined;
  } catch {
    // params 不可解析 → 跳过校验（不太可能发生，ingest job 入队时总是写合法 JSON）
  }
  if (sourceId && !sourcesRepo.getSource(sourceId)) {
    // 采集失败被回滚掉的 URL source 是另一回事：它不是用户主动删的，重试就该重新抓一次。
    // 回滚依据是删源事务写入的来源 ID，或旧版失败结果里的 sourceRolledBack 标记，
    // 而不是「source 不在了」——后者也涵盖 Health 页的主动删源，那种仍不可重试。
    const refetch = resolveRefetchTarget(job, jobParams);
    if (refetch) {
      const subject = subjectsRepo.getById(refetch.subjectId);
      if (!subject) {
        return NextResponse.json({ error: 'Subject for this ingest no longer exists.' }, { status: 409 });
      }
      // 同 URL 的 source 行可能已经被别的途径重新建起来（甚至已成功摄入、挂着页面引用）。
      // `saveUrlSource` 遇到同 identity 会**复用既有行并把 parsedAt 清空**，那等于绕过
      // `/api/sources/[id]/reingest` 的 already-referenced / in-flight 两道守卫，所以这里
      // 先自己查一次：已经有行就不认领，让用户走重新摄入。
      let identity;
      try {
        identity = createUrlSourceIdentity(refetch.originUrl);
      } catch {
        return NextResponse.json({ error: 'The URL for this ingest is no longer valid.' }, { status: 409 });
      }
      if (sourcesRepo.getSourceByIdentity(subject.id, identity.contentHash, identity.filename)) {
        return NextResponse.json(
          { error: 'This URL already has a source again. Re-ingest that source instead.' },
          { status: 409 },
        );
      }
      const saved = saveUrlSource(subject, refetch.originUrl);
      const requeued = queue.requeueJobWithParams(id, {
        sourceId: saved.id,
        filename: saved.filename,
        // 旧 grant 绑定的是老 sourceId，重建后必然解不开；显式丢弃（JSON 序列化会丢掉 undefined 键），
        // 密文本身由 TTL 回收。
        sourceAuthGrantId: undefined,
        rolledBackSourceId: undefined,
      });
      if (!requeued) {
        return NextResponse.json(
          { error: 'This ingest changed before the retry could start. Refresh and try again.' },
          { status: 409 },
        );
      }
      events.emit(id, 'job:retrying', 'Manual retry — fetching the URL again', {
        manual: true,
        refetched: true,
      });
      return NextResponse.json(requeued, { status: 202 });
    }
    return NextResponse.json(
      { error: 'The source file for this ingest was deleted. Start a new ingest instead.' },
      { status: 409 },
    );
  }

  const provenance = parseResearchProvenance(jobParams?.researchProvenance);
  if (jobParams && Object.prototype.hasOwnProperty.call(jobParams, 'researchProvenance')) {
    if (!provenance || !job.subjectId) {
      return NextResponse.json(
        { error: 'Research provenance for this ingest is invalid.' },
        { status: 409 },
      );
    }
    try {
      const result = 'candidateIds' in provenance
        ? retryResearchMultiIngestJob({
            runId: provenance.runId,
            approvalId: provenance.approvalId,
            ingestJobId: id,
            subjectId: job.subjectId,
          })
        : retryResearchIngestJob({
            ...provenance,
            ingestJobId: id,
            subjectId: job.subjectId,
          });
      events.emit(id, 'job:retrying', 'Manual retry — resuming Research ingest from checkpoint', {
        manual: true,
        research: true,
        runId: provenance.runId,
      });
      return NextResponse.json({ ...queue.get(id), researchRun: result.run }, { status: 202 });
    } catch (error) {
      return researchRunErrorResponse(error);
    }
  }

  // 手动重试允许业务失败，但不能覆盖并发取消。
  if (!queue.requeue(id)) {
    return NextResponse.json({ error: 'This ingest changed before the retry could start.' }, { status: 409 });
  }
  events.emit(id, 'job:retrying', 'Manual retry — resuming from checkpoint', { manual: true });

  return NextResponse.json(queue.get(id), { status: 202 });
}
