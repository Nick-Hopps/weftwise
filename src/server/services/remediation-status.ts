import type {
  HealthSnapshot,
  HandledFinding,
  Job,
  LintLatestResult,
  RemediationContext,
  RemediationPlan,
  RemediationStatus,
  ResearchCandidate,
  ResearchRunView,
} from '@/lib/contracts';
import { readRemediationContext } from './remediation-context';
import { routeFinding } from './remediation-router';

export const MAX_REMEDIATION_JOBS = 200;

interface ContextJob {
  job: Job;
  context: RemediationContext;
}

interface FindingContextJob extends ContextJob {
  findingId: string;
}

interface RecentOutcomeEntry {
  subjectId: string;
  findingId: string;
  outcome: RemediationStatus;
}

const WRITE_SEMANTIC_STATUSES = new Set([
  'not-needed',
  'clean',
  'residual',
  'failed',
]);

export function buildHealthSnapshot(
  lint: LintLatestResult,
  jobs: Job[],
  options: { readOnly?: boolean; researchRuns?: ResearchRunView[] } = {},
): HealthSnapshot {
  const contextJobs = [...jobs]
    .sort(compareJobs)
    .slice(-MAX_REMEDIATION_JOBS)
    .flatMap((job): ContextJob[] => {
      const context = readRemediationContext(job);
      return context && job.subjectId ? [{ job, context }] : [];
    });
  const latestByFinding = new Map<string, FindingContextJob>();
  const researchRunsByJob = new Map<string, ResearchRunView>();
  for (const run of options.researchRuns ?? []) {
    researchRunsByJob.set(researchJobKey(run.subjectId, run.researchJobId), run);
    // 采集阶段的多源 / 提示词 ingest job 继承同一份 remediationContext，会顶掉 research job
    // 成为该 finding 的最新 context job。不按它反查 run，采集成功也会掉进
    // `researchOutcome`（结果里没有 candidates）被判成 failed。
    for (const candidate of run.candidates) {
      const ingestJobId = candidate.delivery?.ingestJobId;
      if (ingestJobId) researchRunsByJob.set(researchJobKey(run.subjectId, ingestJobId), run);
    }
  }

  for (const contextJob of contextJobs) {
    for (const findingId of contextJob.context.findingIds) {
      latestByFinding.set(
        findingKey(contextJob.job.subjectId!, findingId),
        { ...contextJob, findingId },
      );
    }
  }

  const remediations: Record<string, RemediationPlan> = {};
  const currentKeys = new Set<string>();
  const visibleFindings: typeof lint.findings = [];
  const projectedOutcomes: RecentOutcomeEntry[] = [];
  const handledFindings: HandledFinding[] = [];

  for (const finding of lint.findings) {
    const key = findingKey(finding.subjectId, finding.id);
    currentKeys.add(key);

    const initial = routeFinding(finding, options);
    const related = latestByFinding.get(key);
    const plan = related
      ? applyCurrentJob(initial, related, lint.ranAt, researchRunsByJob)
      : initial;
    const handledOutcome = related
      ? readHandledOutcome(related, lint, researchRunsByJob)
      : null;
    if (related && handledOutcome && !isUnresolvedOutcome(related.context.action, handledOutcome)) {
      // 仅保存仍有原始检查内容的本次记录，不能从 recentOutcomes 反推问题或触发重试。
      if (handledOutcome === 'fixed' || handledOutcome === 'failed' || handledOutcome === 'skipped') {
        handledFindings.push({ finding, outcome: handledOutcome, jobId: related.job.id });
      }
      projectedOutcomes.push({
        subjectId: finding.subjectId,
        findingId: finding.id,
        outcome: handledOutcome,
      });
      continue;
    }

    visibleFindings.push(finding);
    remediations[finding.id] = plan;
  }

  const recentEntries: RecentOutcomeEntry[] = [...projectedOutcomes];
  const recentIdCounts = new Map<string, number>();
  for (const entry of projectedOutcomes) {
    recentIdCounts.set(
      entry.findingId,
      (recentIdCounts.get(entry.findingId) ?? 0) + 1,
    );
  }

  for (const [key, contextJob] of latestByFinding) {
    if (currentKeys.has(key)) continue;

    const outcome = readRecentOutcome(contextJob, lint.ranAt, researchRunsByJob);
    if (!outcome) continue;

    recentEntries.push({
      subjectId: contextJob.job.subjectId!,
      findingId: contextJob.findingId,
      outcome,
    });
    recentIdCounts.set(
      contextJob.findingId,
      (recentIdCounts.get(contextJob.findingId) ?? 0) + 1,
    );
  }

  const recentOutcomes: Record<string, RemediationStatus> = {};
  for (const entry of recentEntries) {
    const key = recentIdCounts.get(entry.findingId) === 1
      ? entry.findingId
      : findingKey(entry.subjectId, entry.findingId);
    recentOutcomes[key] = entry.outcome;
  }

  const bySeverity = {
    critical: visibleFindings.filter((finding) => finding.severity === 'critical').length,
    warning: visibleFindings.filter((finding) => finding.severity === 'warning').length,
    info: visibleFindings.filter((finding) => finding.severity === 'info').length,
  };

  return {
    ...lint,
    findings: visibleFindings,
    ...(handledFindings.length ? { handledFindings } : {}),
    bySeverity,
    remediations,
    recentOutcomes,
  };
}

function applyCurrentJob(
  plan: RemediationPlan,
  { job, context, findingId }: FindingContextJob,
  lintRanAt: string | null,
  researchRunsByJob: Map<string, ResearchRunView>,
): RemediationPlan {
  let status: RemediationStatus;
  // 只在确实读到持久化 run 时透出，供行内审批入口直接取数；缺失时不猜测。
  const run = context.action === 'research'
    ? researchRunsByJob.get(researchJobKey(job.subjectId!, job.id))
    : undefined;
  const runId: string | undefined = run?.id;

  if (job.status === 'pending' || job.status === 'running') {
    status = 'queued';
  } else if (job.status === 'failed') {
    status = 'failed';
  } else if (context.action === 'research') {
    status = run
      ? researchRunOutcome(run, findingId)
      : researchJobOutcome(job);
  } else if (context.action === 'fix' || context.action === 'curate') {
    if (lintRanAt === null || job.completedAt === null) {
      status = 'queued';
    } else {
      const outcome = readPerFindingOutcome(job.resultJson, findingId)
        ?? completedWriteOutcome(job.resultJson);
      // baseline 之后的任务结果由任务内 postcondition 直接收敛；更新的 lint 仍可重新发现问题。
      status = job.completedAt > lintRanAt
        ? outcome
        : outcome === 'fixed' ? 'failed' : outcome;
    }
  } else if (
    lintRanAt === null
    || job.completedAt === null
    || job.completedAt > lintRanAt
  ) {
    status = 'queued';
  } else {
    status = 'failed';
  }

  return {
    ...plan,
    status,
    jobId: job.id,
    ...(runId === undefined ? {} : { runId }),
  };
}

function readRecentOutcome(
  { job, context, findingId }: FindingContextJob,
  lintRanAt: string | null,
  researchRunsByJob: Map<string, ResearchRunView>,
): RemediationStatus | null {
  if (job.status === 'pending' || job.status === 'running') return null;
  if (context.action === 'research') {
    const run = researchRunsByJob.get(researchJobKey(job.subjectId!, job.id));
    // 提示词采集没有 run，按自己的写入结果结算（fixed / failed 都进近期摘要）。
    if (!run) return isPromptIngestJob(job) ? promptIngestOutcome(job.resultJson) : null;
    if (researchRunImportFailed(run)) return null;
    const outcome = researchRunOutcome(run, findingId);
    return outcome === 'fixed' || outcome === 'failed' || outcome === 'skipped'
      ? outcome
      : null;
  }
  if (job.status === 'failed') return 'failed';
  if (context.action === 'fix' || context.action === 'curate') {
    if (job.completedAt === null) return null;
    return readPerFindingOutcome(job.resultJson, findingId)
      ?? completedWriteOutcome(job.resultJson);
  }
  if (
    lintRanAt === null
    || job.completedAt === null
    || job.completedAt > lintRanAt
  ) {
    return null;
  }
  if (context.action === 're-ingest') return 'fixed';

  return completedWriteOutcome(job.resultJson);
}

/**
 * Fix / Curate 的 `skipped`（未触达）与 `failed`（处置没成功）语义都是**问题还在原地**。
 * 隐藏它们就是谎报已处理：用户点完 Tidy 看到问题消失，下次手动 discovery 又原样发现同一个
 * 稳定 ID（2026-07-28 `mongol-empire` 的 orphan 复发闭环）。所以 2026-07-15「完成验证即
 * 隐藏」的投影只保留给 `fixed`，其余留在列表并由 `applyCurrentJob` 标注真实状态，用户可以
 * 直接重试。
 *
 * Research 的 `skipped` 不在此列 —— 它来自 dismissed / empty run，是用户显式忽略或检索
 * 确实没有候选，属于「已处理」而非「未解决」。
 */
function isUnresolvedOutcome(
  action: RemediationContext['action'],
  outcome: RemediationStatus,
): boolean {
  return (outcome === 'skipped' || outcome === 'failed')
    && (action === 'fix' || action === 'curate');
}

/**
 * Health 中的 finding 是一次 discovery 快照，不是实时问题表。关联处置在该快照之后
 * 完成自身验证后即视为已处理；真实 fixed/failed/skipped 结果仍进入近期摘要。
 * 是否真的隐藏由调用方结合 `isUnresolvedOutcome` 决定。
 */
function readHandledOutcome(
  { job, context, findingId }: FindingContextJob,
  lint: LintLatestResult,
  researchRunsByJob: Map<string, ResearchRunView>,
): RemediationStatus | null {
  if (job.status !== 'completed') return null;

  if (context.action === 'fix' || context.action === 'curate') {
    if (!completedAfterSnapshot(job.completedAt, context.lintJobId, lint)) return null;
    return readPerFindingOutcome(job.resultJson, findingId)
      ?? readCompletedWriteOutcome(job.resultJson);
  }

  if (context.action !== 'research') return null;
  const run = researchRunsByJob.get(researchJobKey(job.subjectId!, job.id));
  if (!run) {
    if (!completedAfterSnapshot(job.completedAt, context.lintJobId, lint)) return null;
    // 提示词采集零产出记 failed，但**不当作已处理**：问题还在原地，行要留在列表可重试。
    if (isPromptIngestJob(job)) {
      return promptIngestOutcome(job.resultJson) === 'fixed' ? 'fixed' : null;
    }
    return researchOutcome(job.resultJson) === 'skipped' ? 'skipped' : null;
  }
  if (researchRunImportFailed(run)) return null;
  if (
    !['completed', 'partial', 'failed', 'dismissed', 'empty'].includes(run.status)
    || !completedAfterSnapshot(run.completedAt, context.lintJobId, lint)
  ) {
    return null;
  }
  return researchRunOutcome(run, findingId);
}

function researchRunImportFailed(run: ResearchRunView): boolean {
  return run.status === 'failed'
    && run.verificationLintJobId === null
    && run.findings.every((finding) => finding.verificationStatus === 'pending');
}

function completedAfterSnapshot(
  completedAt: string | null,
  baselineLintJobId: string,
  lint: Pick<LintLatestResult, 'jobId' | 'ranAt'>,
): boolean {
  if (completedAt === null || lint.ranAt === null) return false;
  return completedAt > lint.ranAt
    || (completedAt === lint.ranAt && baselineLintJobId === lint.jobId);
}

/** 新 Fix / Curate 优先使用目标 finding 自身结果；缺失或损坏则回退旧 job-level 逻辑。 */
function readPerFindingOutcome(
  resultJson: string | null,
  findingId: string,
): 'fixed' | 'failed' | 'skipped' | null {
  const result = parseRecord(resultJson);
  const outcomes = result?.perFindingOutcomes;
  if (!isRecord(outcomes)) return null;
  const outcome = outcomes[findingId];
  return outcome === 'fixed' || outcome === 'failed' || outcome === 'skipped'
    ? outcome
    : null;
}

function completedWriteOutcome(resultJson: string | null): RemediationStatus {
  return readCompletedWriteOutcome(resultJson) ?? 'failed';
}

function readCompletedWriteOutcome(resultJson: string | null): RemediationStatus | null {
  const result = parseRecord(resultJson);
  const writes = result?.writes;
  const semanticStatus = result?.semanticStatus;
  if (
    !result
    || typeof writes !== 'number'
    || !Number.isSafeInteger(writes)
    || writes < 0
    || (result.postconditionStatus !== 'clean' && result.postconditionStatus !== 'residual')
    || typeof semanticStatus !== 'string'
    || !WRITE_SEMANTIC_STATUSES.has(semanticStatus)
  ) {
    return null;
  }
  if (
    result.postconditionStatus !== 'clean'
    || semanticStatus === 'residual'
    || semanticStatus === 'failed'
  ) {
    return 'failed';
  }
  if (writes === 0) return 'skipped';
  return semanticStatus === 'not-needed' || semanticStatus === 'clean'
    ? 'fixed'
    : 'failed';
}

/**
 * research context 的**非** research job，只可能是「提示词采集」那条路建的 prompt ingest job
 * （不勾联网时确认提示词直接入队）：它没有 research run，也没有 `candidates`，按 job 自己的
 * 写入结果结算。多源采集 job 走不到这里——它有 run，由 `researchRunOutcome` 负责。
 */
function isPromptIngestJob(job: Job): boolean {
  return job.type === 'ingest';
}

function researchJobOutcome(job: Job): RemediationStatus {
  return isPromptIngestJob(job)
    ? promptIngestOutcome(job.resultJson)
    : researchOutcome(job.resultJson);
}

/**
 * 采集写出了页（新建或更新）就算已处置——与 `re-ingest` 同档的证据标准（两者都没有独立验证）。
 * 零产出或结果损坏记 `failed`：问题还在原地，留在列表可重试，不谎报已处理。
 */
function promptIngestOutcome(resultJson: string | null): 'fixed' | 'failed' {
  const result = parseRecord(resultJson);
  const created = result?.pagesCreated;
  const updated = result?.pagesUpdated;
  if (!Array.isArray(created) || !Array.isArray(updated)) return 'failed';
  return created.length + updated.length > 0 ? 'fixed' : 'failed';
}

function researchOutcome(
  resultJson: string | null,
): 'awaiting-approval' | 'skipped' | 'failed' {
  const result = parseRecord(resultJson);
  if (!result || !Array.isArray(result.candidates)) return 'failed';
  if (result.candidates.length === 0) return 'skipped';
  return result.candidates.every(isResearchCandidate)
    ? 'awaiting-approval'
    : 'failed';
}

function researchRunOutcome(
  run: ResearchRunView,
  findingId: string,
): RemediationStatus {
  // awaiting-ingest：原文已取到、等用户确认采集，同样是「需要处理」的行内入口。
  if (run.status === 'awaiting-approval' || run.status === 'awaiting-ingest') return 'awaiting-approval';
  if (run.status === 'importing' || run.status === 'verifying') return 'queued';
  if (run.status === 'dismissed' || run.status === 'empty') return 'skipped';

  if (run.origin === 'topic') {
    return run.status === 'completed' ? 'fixed' : 'failed';
  }
  const finding = run.findings.find((item) => item.findingId === findingId);
  if (!finding) return 'failed';
  return finding.verificationStatus === 'fixed' ? 'fixed' : 'failed';
}

function isResearchCandidate(value: unknown): value is ResearchCandidate {
  if (!isRecord(value)) return false;
  return (
    typeof value.url === 'string'
    && typeof value.title === 'string'
    && typeof value.snippet === 'string'
    && (
      value.score === null
      || (
        typeof value.score === 'number'
        && Number.isInteger(value.score)
        && value.score >= 0
        && value.score <= 3
      )
    )
    && (typeof value.reason === 'string' || value.reason === null)
  );
}

function parseRecord(resultJson: string | null): Record<string, unknown> | null {
  if (!resultJson) return null;
  try {
    const value: unknown = JSON.parse(resultJson);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function compareJobs(left: Job, right: Job): number {
  return left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);
}

function findingKey(subjectId: string, findingId: string): string {
  return JSON.stringify([subjectId, findingId]);
}

function researchJobKey(subjectId: string, researchJobId: string): string {
  return JSON.stringify([subjectId, researchJobId]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
