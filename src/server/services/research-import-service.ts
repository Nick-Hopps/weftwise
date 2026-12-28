/**
 * research-import coordinator：候选批准后的**取文阶段**。
 *
 * 按采集并发上限逐候选 claim → 落 URL source 行 → 现场抓取并解析 → 成功写 reader text 置 `fetched`；
 * 需要登录置 `auth-required`（保留 source 行承接授权）；其它失败回滚 source 行置 `failed`。
 * 全部处理完 run 置 `awaiting-ingest`，等用户在候选弹窗确认后由
 * `POST /api/research-runs/:id/ingest` 入队**一个**多源 ingest job。本 job 不再入队 ingest。
 *
 * 同一 job 类型也承担 refetch：params 带 `candidateIds` 时只处理这些候选，可选 `sourceAuthGrantId`
 * 为其中一条需要登录的候选提供凭据（grant 绑定本 coordinator job 与该 source）。
 */
import type { Job, ResearchCandidateIngestStatus } from '@/lib/contracts';
import { describeErrorMessage } from '@/lib/error-format';
import { mapConcurrent } from '@/lib/concurrency';
import { AgentCancelled } from '../agents/runtime/errors';
import { getIngestConcurrency } from '../db/repos/settings-repo';
import * as queue from '../jobs/queue';
import * as subjectsRepo from '../db/repos/subjects-repo';
import * as sourcesRepo from '../db/repos/sources-repo';
import * as researchRepo from '../db/repos/research-provenance-repo';
import { registerHandler } from '../jobs/worker';
import {
  acquireSubjectWriteLease,
  persistUrlSourceOnly,
} from '../sources/source-ingest-transaction';
import { loadSourceForIngest } from '../sources/source-loader';
import { deleteSourceAuthGrant, readSourceAuthGrant } from '../sources/source-auth-grant';
import { rollbackUnfetchedUrlSource } from '../sources/source-rollback';
import { updateSourcePresentation, updateUrlSourceReaderText } from '../sources/source-store';
import { fetchedTextHash } from '../sources/preview-version';
import { UrlAuthenticationRequiredError } from '../sources/url-fetcher';
import {
  canonicalizeResearchSelection,
  validateStoredResearchCandidates,
} from './research-provenance';

/** 抓取（10s/跳 × 最多 5 跳）+ 解析可能超过 1 分钟；租约给足，写回前再续一次。 */
const DELIVERY_LEASE_MS = 180_000;
const REQUIRED_PARAM_KEYS = ['runId', 'approvalId', 'subjectId'] as const;
// `remediationContext` 由 repo 从发起 research job 继承而来，本 handler 不消费，只需放行：
// 参数是严格白名单，漏掉它会让 findings 发起的取文阶段当场抛「unknown field」。
const OPTIONAL_PARAM_KEYS = ['candidateIds', 'sourceAuthGrantId', 'remediationContext', 'fetchedTextHashes'] as const;
const PARAM_KEYS = new Set<string>([...REQUIRED_PARAM_KEYS, ...OPTIONAL_PARAM_KEYS]);
const SENSITIVE_ERROR_PATTERN = /(?:https?:\/\/|file:\/\/|\/(?:Users|home|private|var|etc)\/|[a-z]:\\|bearer\s+|sk-[a-z0-9_-]+|(?:api[-_ ]?key|token|authorization|password|credential)\s*[:=])/i;

interface ResearchImportParams {
  runId: string;
  approvalId: string;
  subjectId: string;
  /** refetch：只处理这些候选；缺省处理审批选中的全部候选。 */
  candidateIds?: string[];
  /** refetch：为需要登录的候选提供凭据；grant 绑定本 job 与目标 source。 */
  sourceAuthGrantId?: string;
}

type Emit = (
  type: string,
  message: string,
  data?: Record<string, unknown>,
) => void;

export interface ResearchImportDependencies {
  /** 抓取器注入点（测试用）；缺省用真实 `fetchUrlSource`。 */
  fetchUrlSource?: (
    url: string,
    options?: { credentials?: { origin: string; cookie?: string; authorization?: string } },
  ) => Promise<{ filename: string; content: string }>;
}

export interface ResearchImportResult extends Record<string, unknown> {
  deliveries: Array<{
    candidateId: string;
    status: ResearchCandidateIngestStatus;
    sourceId: string | null;
    ingestJobId: string | null;
  }>;
}

export async function runResearchImportJob(
  job: Job,
  emit: Emit,
  dependencies: ResearchImportDependencies = {},
): Promise<ResearchImportResult> {
  const params = parseResearchImportParams(job);
  const stored = researchRepo.findResearchRunById(params.runId, params.subjectId);
  if (
    !stored
    || !stored.approval
    || stored.approval.id !== params.approvalId
    || stored.approval.coordinatorJobId !== job.id
  ) {
    throw new Error('Research import params do not match the persisted approval');
  }

  const subject = subjectsRepo.getById(params.subjectId);
  if (!subject) throw new Error('Research import subject no longer exists');
  const snapshots = validateStoredResearchCandidates(
    stored.run.id,
    stored.run.candidateSetHash,
    stored.candidates,
  );
  const snapshotsById = new Map(snapshots.map((snapshot) => [snapshot.id, snapshot]));
  const selectedIds = parseSelectedCandidateIds(stored.approval.selectedCandidateIdsJson);
  const deliveriesById = new Map(stored.deliveries.map((delivery) => [delivery.candidateId, delivery]));
  if (
    selectedIds.some((candidateId) => {
      const candidate = stored.candidates.find((row) => row.id === candidateId);
      const delivery = deliveriesById.get(candidateId);
      return !candidate
        || candidate.decision !== 'approved'
        || candidate.approvalId !== params.approvalId
        || !delivery
        || delivery.approvalId !== params.approvalId
        || delivery.runId !== params.runId
        || delivery.normalizedUrl !== candidate.normalizedUrl;
    })
    || stored.deliveries.length !== selectedIds.length
  ) {
    throw new Error('Research import approval evidence is inconsistent');
  }

  const targetIds = params.candidateIds
    ? params.candidateIds.filter((candidateId) => selectedIds.includes(candidateId))
    : selectedIds;
  if (params.candidateIds && targetIds.length !== params.candidateIds.length) {
    throw new Error('Research import candidateIds are not part of the approved selection');
  }

  emit('research-import:start', '开始获取已批准的 Research 候选原文', {
    runId: params.runId,
    candidateCount: targetIds.length,
  });
  // 取文跨越多个 await。领取、回写和收口分别校验协调任务的执行权，网络请求不占写锁。
  function inCurrentAttempt<T>(write: () => T): T {
    let value!: T;
    if (!queue.writeForAttempt(job.id, job.attemptCount, () => { value = write(); })) throw new AgentCancelled();
    return value;
  }
  await mapConcurrent(targetIds, getIngestConcurrency(), async candidateId => {
    const snapshot = snapshotsById.get(candidateId);
    if (!snapshot) throw new Error('Research import candidate snapshot is missing');
    const claim = inCurrentAttempt(() => researchRepo.claimResearchDelivery({
      approvalId: params.approvalId,
      candidateId,
      leaseMs: DELIVERY_LEASE_MS,
    }));
    if (!claim) return;
    const claimToken = claim.claimToken!;
    const renew = () => researchRepo.renewResearchDeliveryClaim({
      approvalId: params.approvalId, candidateId, claimToken, leaseMs: DELIVERY_LEASE_MS,
    });
    const lost = () => emit('research-import:claim-lost', 'Research 候选租约已失效', { candidateId });

    let sourceId: string | null = claim.sourceId;
    let createdSource = false;
    try {
      emit('research-import:fetching', '正在获取 Research 候选原文', { candidateId });
      if (!sourceId) {
        const lease = acquireSubjectWriteLease(subject.id);
        const persisted = persistUrlSourceOnly({
          subject,
          lease,
          url: snapshot.normalizedUrl,
          transactionHooks: {
            beforePersist: (sqlite) => {
              if (queue.isCancelRequested(job.id, job.attemptCount)) throw new AgentCancelled();
              researchRepo.assertResearchDeliveryClaimInTransaction(sqlite, {
                approvalId: params.approvalId,
                candidateId,
                claimToken,
              });
            },
            afterPersist: (sqlite, result) => {
              researchRepo.attachResearchDeliverySourceInTransaction(sqlite, {
                approvalId: params.approvalId,
                candidateId,
                claimToken,
                sourceId: result.sourceId,
              });
            },
          },
        });
        sourceId = persisted.sourceId;
        createdSource = persisted.created;
      }

      const source = sourcesRepo.getSource(sourceId);
      if (!source || source.subjectId !== subject.id) {
        throw new Error('Research delivery source is unavailable');
      }
      const grant = params.sourceAuthGrantId
        ? readSourceAuthGrant(params.sourceAuthGrantId, { jobId: job.id, sourceId })
        : null;
      const loaded = await loadSourceForIngest(source, subject.slug, {
        ...(dependencies.fetchUrlSource ? { fetchUrlSource: dependencies.fetchUrlSource as never } : {}),
        ...(grant
          ? { credentials: { origin: grant.authOrigin, cookie: grant.cookie, authorization: grant.authorization } }
          : {}),
      });
      const digest = fetchedTextHash(loaded.cleanText);
      // 与候选续租、正文和状态写回共用短事务，不能让迟到的请求覆盖新一轮结果。
      const fetched = inCurrentAttempt(() => {
        if (!renew()) return null;
        updateSourcePresentation(source.id, { title: loaded.title, description: loaded.description });
        updateUrlSourceReaderText(source.id, loaded.cleanText);
        const recorded = researchRepo.markResearchDeliveryFetched({
          approvalId: params.approvalId, candidateId, claimToken, sourceId: source.id,
        });
        if (recorded) researchRepo.recordFetchedTextHash(job, params.approvalId, source.id, digest);
        return recorded;
      });
      if (fetched === null) return lost();
      if (fetched && grant && params.sourceAuthGrantId) {
        try {
          deleteSourceAuthGrant(params.sourceAuthGrantId);
        } catch {
          emit('research-import:warn', 'Authentication grant cleanup failed; it will expire automatically', { candidateId });
        }
      }
      emit('research-import:fetched', 'Research 候选原文已获取', {
        candidateId,
        sourceId,
        recorded: fetched,
        chars: loaded.cleanText.length,
      });
    } catch (error) {
      if (error instanceof AgentCancelled) throw error;
      if (!inCurrentAttempt(renew)) return lost();
      if (error instanceof UrlAuthenticationRequiredError && sourceId) {
        const recorded = inCurrentAttempt(() => researchRepo.markResearchDeliveryAuthRequired({
          approvalId: params.approvalId,
          candidateId,
          claimToken,
          error: {
            code: error.code,
            message: error.message,
            status: error.status,
            authOrigin: error.authOrigin,
          },
        }));
        emit('research-import:auth-required', 'Research 候选需要登录后才能获取', {
          candidateId,
          sourceId,
          status: error.status,
          authOrigin: error.authOrigin,
          recorded,
        });
        return;
      }
      // 取文失败 = 这篇根本没采到：本次新建且尚无引用的 source 行不该留下（否则 Health 报孤立来源）。
      let rolledBack = false;
      if (sourceId && createdSource) {
        const source = sourcesRepo.getSource(sourceId);
        if (source) {
          try {
            rolledBack = await rollbackUnfetchedUrlSource({
              subject, source, jobId: job.id, attempt: job.attemptCount, researchClaimToken: claimToken,
            });
          } catch (rollbackError) {
            console.error('[research-import] source rollback failed', rollbackError);
          }
        }
      }
      const failed = inCurrentAttempt(() => researchRepo.failResearchDeliveryClaim({
        approvalId: params.approvalId,
        candidateId,
        claimToken,
        error: safeImportError(error),
        clearSourceId: rolledBack || !sourceId,
      }));
      emit('research-import:candidate-failed', 'Research 候选原文获取失败', {
        candidateId,
        recorded: failed,
        sourceRolledBack: rolledBack,
      });
    }
  });

  const awaiting = inCurrentAttempt(() => researchRepo.markResearchRunAwaitingIngestAtomic(params.runId));
  const latest = researchRepo.findResearchRunById(params.runId, params.subjectId);
  if (!latest) throw new Error('Research run disappeared after fetch coordination');
  const counts = countDeliveries(latest.deliveries.map((delivery) => delivery.status));
  emit(
    'research-import:awaiting-ingest',
    awaiting
      ? `原文获取完成：${counts.fetched} 篇可采集、${counts.failed} 篇失败、${counts.authRequired} 篇需登录，等待确认`
      : 'Research 候选原文处理完成',
    { runId: params.runId, ...counts, awaitingIngest: awaiting },
  );
  return {
    deliveries: latest.deliveries.map((delivery) => ({
      candidateId: delivery.candidateId,
      status: delivery.status,
      sourceId: delivery.sourceId,
      ingestJobId: delivery.ingestJobId,
    })),
  };
}

function countDeliveries(statuses: ResearchCandidateIngestStatus[]): {
  fetched: number;
  failed: number;
  authRequired: number;
} {
  return {
    fetched: statuses.filter((status) => status === 'fetched').length,
    failed: statuses.filter((status) => status === 'failed').length,
    authRequired: statuses.filter((status) => status === 'auth-required').length,
  };
}

function parseResearchImportParams(job: Job): ResearchImportParams {
  if (job.type !== 'research-import') throw new Error('Research import handler received another job type');
  let value: unknown;
  try {
    value = JSON.parse(job.paramsJson);
  } catch {
    throw new Error('Research import params are not valid JSON');
  }
  if (!isRecord(value)) throw new Error('Research import params must be an object');
  const keys = Object.keys(value);
  if (keys.some((key) => !PARAM_KEYS.has(key)) || REQUIRED_PARAM_KEYS.some((key) => !(key in value))) {
    throw new Error('Research import params contain unknown or missing fields');
  }
  if (![value.runId, value.approvalId, value.subjectId].every(isNonEmptyString)) {
    throw new Error('Research import params require runId, approvalId and subjectId');
  }
  if (!job.subjectId || value.subjectId !== job.subjectId) {
    throw new Error('Research import params subjectId does not match job subject');
  }
  if (
    value.candidateIds !== undefined
    && (!Array.isArray(value.candidateIds) || value.candidateIds.length === 0 || !value.candidateIds.every(isNonEmptyString))
  ) {
    throw new Error('Research import params candidateIds must be a non-empty string array');
  }
  if (value.sourceAuthGrantId !== undefined && !isNonEmptyString(value.sourceAuthGrantId)) {
    throw new Error('Research import params sourceAuthGrantId must be a non-empty string');
  }
  if (value.fetchedTextHashes !== undefined && (!isRecord(value.fetchedTextHashes)
    || !Object.values(value.fetchedTextHashes).every(v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)))) {
    throw new Error('Research import params contain invalid text hashes');
  }
  return {
    runId: value.runId as string,
    approvalId: value.approvalId as string,
    subjectId: value.subjectId as string,
    ...(value.candidateIds ? { candidateIds: canonicalizeResearchSelection(value.candidateIds as string[]) } : {}),
    ...(value.sourceAuthGrantId ? { sourceAuthGrantId: value.sourceAuthGrantId as string } : {}),
  };
}

function parseSelectedCandidateIds(json: string): string[] {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error('Research approval selection is invalid');
  }
  if (!Array.isArray(value) || !value.every(isNonEmptyString)) {
    throw new Error('Research approval selection is invalid');
  }
  const canonical = canonicalizeResearchSelection(value);
  if (canonical.length !== value.length || canonical.some((id, index) => id !== value[index])) {
    throw new Error('Research approval selection is not canonical');
  }
  return canonical;
}

function safeImportError(error: unknown): { code: string; message: string } {
  const message = describeErrorMessage(error);
  return {
    code: 'RESEARCH_CANDIDATE_FETCH_FAILED',
    message: !message || SENSITIVE_ERROR_PATTERN.test(message)
      ? 'Candidate fetch failed.'
      : message.slice(0, 500),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

registerHandler('research-import', async (job, emit) => runResearchImportJob(job, emit));
