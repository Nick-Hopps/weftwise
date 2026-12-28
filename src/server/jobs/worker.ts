import * as queue from './queue';
import { deferIngestPublication, interruptedIngests, isIngestRestartCode, writeForAttempt } from '../db/repos/jobs-repo';
import * as events from './events';
import { cancelJobWithEvent, completeJobWithEvent, recordTransition } from './transition';
import type { Job } from '@/lib/contracts';
import { describeErrorMessage } from '@/lib/error-format';
import { pruneOldOperations } from '../db/repos/operations-repo';
import { pruneOldUsage, USAGE_RETENTION_MS } from '../db/repos/usage-repo';
import { maintainPendingActions } from '../services/pending-action-maintenance';
import {
  reconcileResearchProvenance,
  reconcileResearchProvenanceForJob,
} from '../services/research-provenance-reconciler';
import { getIngestConcurrency } from '../db/repos/settings-repo';

// 已在业务事务中调用 completeJobWithEvent 的 handler 无需再次提交终态。
export const COMPLETED_IN_TRANSACTION = Symbol('completed-in-transaction');

type JobHandler = (
  job: Job,
  emit: (
    type: string,
    message: string,
    data?: Record<string, unknown>
  ) => void
) => Promise<Record<string, unknown> | typeof COMPLETED_IN_TRANSACTION>;

const handlers = new Map<string, JobHandler>();

export const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 5_000;
const HEARTBEAT_INTERVAL_MS = 30_000; // 30 seconds
const MAINTENANCE_TICK_MS = 60_000; // 基础卫生操作低频 tick 间隔
const JOB_EVENT_RETENTION_MS = 7 * 24 * 60 * 60_000; // job_events 保留 7 天
const OPERATIONS_KEEP_PER_SUBJECT = 500; // operations 每 subject 保留最近 N 条终态行

/**
 * job_events 保留清扫：删除超出保留窗口的事件，止住该表无界增长。
 * 基础卫生操作，每个维护 tick 始终执行。
 */
function pruneOldJobEvents(): void {
  const cutoff = new Date(Date.now() - JOB_EVENT_RETENTION_MS).toISOString();
  const removed = queue.pruneEvents(cutoff);
  if (removed > 0) console.log(`[maintenance] pruned ${removed} expired job_events`);
}

/**
 * operations 表保留清扫：每 subject 只保留最近 500 条终态（非 pending）行，止住
 * Saga 变更集持久化表随写入无限增长。基础卫生操作，每个维护 tick 始终执行。
 * 被清理的 operation 对应的 /history 条目会随之消失（vault git 提交本身不受影响）。
 */
function pruneOldOperationsTick(): void {
  const removed = pruneOldOperations(OPERATIONS_KEEP_PER_SUBJECT);
  if (removed > 0) console.log(`[maintenance] pruned ${removed} expired operations`);
}

/**
 * llm_usage 保留清扫：删除 90 天前的用量明细，止住该表无界增长。
 * 基础卫生操作，每个维护 tick 始终执行。
 */
function pruneOldUsageTick(): void {
  const removed = pruneOldUsage(Date.now() - USAGE_RETENTION_MS);
  if (removed > 0) console.log(`[maintenance] pruned ${removed} expired llm_usage rows`);
}

/** 审批操作卫生维护：过期 pending、恢复中断执行，并清理 30 天前终态记录。 */
function maintainPendingActionsTick(): void {
  const { expired, recovered, pruned } = maintainPendingActions();
  if (expired + recovered + pruned > 0) {
    console.log(
      `[maintenance] pending_actions: expired ${expired}, recovered ${recovered}, pruned ${pruned}`,
    );
  }
}

/** 对账异常属于派生状态恢复失败，不能覆盖已经持久化的 job 终态。 */
function reconcileTerminalJob(jobId: string): void {
  try {
    reconcileResearchProvenanceForJob(jobId);
  } catch (error) {
    console.error('[research-provenance] terminal reconcile failed', error);
  }
}

function reconcileResearchTick(): void {
  try {
    reconcileResearchProvenance();
  } catch (error) {
    console.error('[research-provenance] maintenance reconcile failed', error);
  }
}

export function registerHandler(type: string, handler: JobHandler): void {
  handlers.set(type, handler);
}

let cleanupFn: (() => void) | null = null;
// 运行中任务表 jobId:attempt → type（并发调度依据）
const runningJobs = new Map<string, string>();
let recoveringIngests = false;

/** 供 worker-entry 优雅关停 drain 用：返回当前在飞任务数 */
export function runningJobCount(): number {
  return runningJobs.size + Number(recoveringIngests);
}

/** 不受并发名额限制。同一进程只启动一次恢复，跨进程由 vault 锁和轮次复查保护。 */
async function recoverIngests(): Promise<void> {
  if (recoveringIngests) return;
  try {
    const candidates = interruptedIngests();
    if (!candidates.length) return;
    recoveringIngests = true;
    const { recoverInterruptedIngests } = await import('./ingest-recovery');
    const terminal = await recoverInterruptedIngests(candidates);
    for (const id of terminal) reconcileTerminalJob(id);
  } catch (error) {
    console.error('[worker] ingest recovery failed', error);
  } finally {
    recoveringIngests = false;
  }
}

/**
 * Returns true if the error is likely transient and retryable
 * (network timeouts, aborted requests, rate limits).
 */
/** 业务性失败：重试只会重复消耗 token / 重复冲突，永不重试。 */
const NON_RETRYABLE_ERROR_NAMES = new Set([
  'BudgetExceededError',
  'WriterConflictError',
  'IngestPageConflictError',
  'InvalidIngestPlanError',
  'SourceInputError',
  'AgentCancelled',
  'SubjectError',
]);

/**
 * 剥掉 `annotateLlmError` 打的 `[Task: x][Model: y]` 标注再做关键字匹配。
 *
 * 模型名里的数字会撞关键字——`gpt-4-turbo-0429` 的 `0429` 命中 `429`，把 401 这类
 * 永久性错误变成重试 3 次。**不能锚定行首**：外层还会再包一层
 *（`lint-service:186` 拼成 `Semantic lint failed for N subject(s): <slug>: <标注后的 msg>`），
 * 标注因此落在句中；也可能出现多次，故用全局替换。
 * 该模式只可能由 annotateLlmError 产生，无误伤面。
 */
function stripLlmAnnotations(text: string): string {
  return text.replace(/\[Task: [^\]]*\]\[Model: [^\]]*\]\s*/g, '');
}

function isRetryableError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (NON_RETRYABLE_ERROR_NAMES.has(error.name)) return false;
  // AI SDK 的 RetryError：reason='maxRetriesExceeded' 说明 SDK 自己判定每次尝试都是
  // 瞬时可重试错误（超时/网络/5xx），只是次数用完；job 级再给一次机会（更长退避）
  // 经常能跨过去。reason='errorNotRetryable' 是遇到了明确的非瞬时错误，重试没有意义。
  if (error.name === 'AI_RetryError') {
    return (error as { reason?: string }).reason === 'maxRetriesExceeded';
  }
  // 部分瞬时网络错误的真实原因在 cause 里而不是 message（如 undici 的 "terminated"），
  // 两处都搜一遍关键字。
  const cause = (error as { cause?: unknown }).cause;
  const causeText = typeof cause === 'string' ? cause : cause instanceof Error ? cause.message : '';
  const msg = stripLlmAnnotations(`${error.message} ${causeText}`).toLowerCase();
  return (
    msg.includes('aborted') ||
    msg.includes('timeout') ||
    msg.includes('econnreset') ||
    msg.includes('econnrefused') ||
    msg.includes('fetch failed') ||
    msg.includes('terminated') ||
    msg.includes('other side closed') ||
    msg.includes('failed to process successful response') ||
    msg.includes('rate limit') ||
    msg.includes('429') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('524')
  );
}

export type JobFailureAction = 'cancelled' | 'retry' | 'fail';

/**
 * 处理器抛错后的归类（纯函数，便于测试）：
 *  - 用户取消（AgentCancelled）优先：即便仍有重试额度也不重试；
 *  - 可识别的临时错误且未超次数 → retry；
 *  - 其余（业务错误 / 不可识别 / 已达上限）→ fail。
 */
export function decideJobFailureAction(
  error: unknown,
  attempt: number,
  maxRetries: number,
): JobFailureAction {
  if (error instanceof Error && error.name === 'AgentCancelled') return 'cancelled';
  if (attempt <= maxRetries && isRetryableError(error)) return 'retry';
  return 'fail';
}

export type ClaimDecision = 'any' | 'ingest-only' | 'none';

/**
 * 并发调度决策（纯函数，便于测试）：
 *  - 完全空闲 → 可 claim 任意类型（claim 到非 ingest 则该 job 独占直到结束）；
 *  - 当前全是 ingest 且数量 < ingestLimit → 只允许再 claim 一个 ingest；
 *  - 其余（有非 ingest 在跑 / ingest 已满额）→ 本轮不 claim。
 * 仅 ingest 之间可并发；写入安全由 vault-mutex（进程内队列 + 跨进程文件锁）保证。
 */
export function decideClaim(
  runningTypes: readonly string[],
  ingestLimit: number,
): ClaimDecision {
  if (runningTypes.length === 0) return 'any';
  if (runningTypes.every((t) => t === 'ingest') && runningTypes.length < ingestLimit) {
    return 'ingest-only';
  }
  return 'none';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runJob(job: Job): Promise<void> {
  const handler = handlers.get(job.type);
  if (!handler) {
    const message = `No handler registered for job type: ${job.type}`;
    const failed = recordTransition(
      () => queue.fail(job.id, new Error(message), job.attemptCount),
      job.id, 'job:failed', message,
    );
    if (failed) reconcileTerminalJob(job.id);
    return;
  }

  const guardAttempt = job.type === 'ingest' || job.type === 'research-import' || job.type === 'subject-description';
  const emit = (
    type: string,
    message: string,
    data?: Record<string, unknown>
  ): void => {
    const publish = () => events.emit(job.id, type, message, data);
    if (guardAttempt) writeForAttempt(job.id, job.attemptCount, publish);
    else publish();
  };

  // Start heartbeat to extend lease during long-running jobs
  const heartbeatId = setInterval(() => {
    try {
      queue.updateHeartbeat(job.id, job.attemptCount);
    } catch {
      // If heartbeat fails, the lease will expire and another worker can reclaim
    }
  }, HEARTBEAT_INTERVAL_MS);

  const attempt = job.attemptCount;

  try {
    const result = await handler(job, emit);
    if (result !== COMPLETED_IN_TRANSACTION && !completeJobWithEvent(job, result)) return;
    reconcileTerminalJob(job.id);
  } catch (error) {
    const action = decideJobFailureAction(error, attempt, MAX_RETRIES);
    const errorMessage = describeErrorMessage(error);
    if (job.type === 'ingest') {
      try {
        // 同步补偿也可能失败。由持锁恢复先判定发布结果，未提交时才执行原失败处置。
        if (deferIngestPublication(job.id, attempt, {
          message: errorMessage, action, retryDelay: action === 'retry' ? RETRY_DELAY_MS * attempt : 0,
        })) {
          console.error('[worker] ingest completion deferred', job.id, error instanceof Error ? error.name : 'UnknownError');
          return;
        }
      } catch (lookupError) {
        // 数据库仍不可用，留给租约自然到期后的发布检查。
        console.error('[worker] could not check ingest publication', job.id, lookupError);
        return;
      }
    }
    const errorData: Record<string, unknown> = { error: errorMessage };
    if (error && typeof error === 'object') {
      const e = error as Record<string, unknown>;
      if (isIngestRestartCode(e.code)) errorData.code = e.code;
      if (e.finishReason) errorData.finishReason = e.finishReason;
      if (e.usage) errorData.usage = e.usage;
    }

    if (action === 'cancelled') {
      // 用户取消：cancel 路由通常已把 job 落终态(failed)并保留采集断点；这里幂等兜底
      // （若仍为 running 则 requestCancel 会落终态），并补发 job:cancelled 区别于失败。
      if (cancelJobWithEvent(job.id, guardAttempt ? attempt : undefined) !== 'cancelled') return;
      reconcileTerminalJob(job.id);
    } else if (action === 'retry') {
      try {
        if (!queue.updateHeartbeat(job.id, attempt)) return;
      } catch {
        return;
      }
      // Retry: requeue the SAME job (preserves job ID for SSE tracking)
      const delay = RETRY_DELAY_MS * attempt;
      await sleep(delay);
      recordTransition(
        () => queue.requeue(job.id, attempt),
        job.id,
        'job:retrying',
        `Retrying (attempt ${attempt + 1}/${MAX_RETRIES + 1}) after ${delay}ms...`,
        { attempt, maxRetries: MAX_RETRIES },
      );
    } else {
      if (!recordTransition(
        () => queue.fail(job.id, error, attempt),
        job.id, 'job:failed', errorMessage, errorData,
      )) return;
      reconcileTerminalJob(job.id);
    }
  } finally {
    clearInterval(heartbeatId);
  }
}

export function startWorker(pollIntervalMs = 2000): () => void {
  // 启动即清一次积压（存量库可能已累积大量旧事件/操作记录）。
  try {
    pruneOldJobEvents();
  } catch (err) {
    console.error('[maintenance] job_events prune failed', err);
  }
  reconcileResearchTick();
  try {
    pruneOldOperationsTick();
  } catch (err) {
    console.error('[maintenance] operations prune failed', err);
  }
  try {
    pruneOldUsageTick();
  } catch (err) {
    console.error('[maintenance] llm_usage prune failed', err);
  }
  try {
    maintainPendingActionsTick();
  } catch (err) {
    console.error('[maintenance] pending_actions maintenance failed', err);
  }

  let stopped = false;
  let refill: ReturnType<typeof setTimeout> | undefined;
  function fillSlots(): void {
    const limit = getIngestConcurrency();
    while (!stopped) {
      // 每次领取都重新判定。空闲时先领队首，领到非采集任务后独占。
      const decision = decideClaim([...runningJobs.values()], limit);
      if (decision === 'none') return;
      const job = decision === 'ingest-only' ? queue.claim('ingest') : queue.claim();
      if (!job) return;

      // 同一任务可在旧轮次退出前继续，不能让旧 finally 移除新轮次的并发计数。
      const execution = job.id + ':' + job.attemptCount;
      runningJobs.set(execution, job.type);
      void runJob(job).finally(() => {
        runningJobs.delete(execution);
        if (stopped || job.type !== 'ingest' || refill !== undefined) return;
        // 同一轮释放的空位合并补齐，让出事件循环，避免短任务连续完成时阻塞心跳。
        refill = setTimeout(() => {
          refill = undefined;
          fillSlots();
        }, 0);
      });
    }
  }
  const intervalId = setInterval(() => {
    void recoverIngests();
    fillSlots();
  }, pollIntervalMs);

  // 基础卫生低频 tick：清扫过期 job_events/operations/llm_usage + 审批操作维护 + Research 对账。
  const maintenanceId = setInterval(() => {
    try {
      pruneOldJobEvents();
    } catch (err) {
      console.error('[maintenance] job_events prune failed', err);
    }
    reconcileResearchTick();
    try {
      pruneOldOperationsTick();
    } catch (err) {
      console.error('[maintenance] operations prune failed', err);
    }
    try {
      pruneOldUsageTick();
    } catch (err) {
      console.error('[maintenance] llm_usage prune failed', err);
    }
    try {
      maintainPendingActionsTick();
    } catch (err) {
      console.error('[maintenance] pending_actions maintenance failed', err);
    }
  }, MAINTENANCE_TICK_MS);

  const cleanup = () => {
    stopped = true;
    if (refill !== undefined) clearTimeout(refill);
    clearInterval(intervalId);
    clearInterval(maintenanceId);
    cleanupFn = null;
  };

  cleanupFn = cleanup;
  return cleanup;
}

export function stopWorker(): void {
  if (cleanupFn) {
    cleanupFn();
  }
}
