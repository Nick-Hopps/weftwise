import { eq, and, asc, desc, isNull } from 'drizzle-orm';
import { getDb, getRawDb } from '../client';
import { jobs, jobEvents } from '../schema';
import type { Job, JobEvent, SubjectId } from '@/lib/contracts';
import { describeErrorMessage } from '@/lib/error-format';

export function enqueueJob(
  type: Job['type'],
  params: Record<string, unknown> = {},
  subjectId: SubjectId | null = null
): Job {
  const db = getDb();
  const job = makePendingJob(type, params, subjectId);
  db
    .insert(jobs)
    .values({
      id: job.id,
      type: job.type,
      status: job.status,
      subjectId: job.subjectId,
      paramsJson: job.paramsJson,
      resultJson: job.resultJson,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
      leaseExpiresAt: job.leaseExpiresAt,
      heartbeatAt: job.heartbeatAt,
      attemptCount: job.attemptCount,
    })
    .run();
  return job;
}

export interface AtomicJobCreateInput {
  type: Job['type'];
  params: Record<string, unknown>;
  subjectId: SubjectId;
  lintRanAt: string | null;
  matcher: (jobs: Job[]) => Job | null;
  beforeCreate?: () => void;
}

export interface AtomicJobCreateResult {
  job: Job;
  deduplicated: boolean;
}

/**
 * 在 subject 写锁内重新读取任务并执行同步幂等 matcher；只有确认无重复后才插入。
 */
export function getOrCreateJobAtomic(
  input: AtomicJobCreateInput,
): AtomicJobCreateResult {
  const sqlite = getRawDb();
  const tx = sqlite.transaction((): AtomicJobCreateResult => {
    const duplicate = input.matcher(listAtomicJobCandidatesRaw(sqlite, input));
    if (duplicate) return { job: duplicate, deduplicated: true };

    input.beforeCreate?.();
    const job = makePendingJob(input.type, input.params, input.subjectId);
    insertJob(sqlite, job);
    return { job, deduplicated: false };
  });
  return tx.immediate();
}

export type AtomicSourceReingestResult =
  | { kind: 'in-flight'; job: Job; deduplicated: boolean }
  | { kind: 'requeued'; job: Job }
  | { kind: 'created'; job: Job }
  | { kind: 'conflict' };

export interface AtomicSourceReingestInput {
  subjectId: SubjectId;
  sourceId: string;
  createParams: Record<string, unknown>;
  paramsPatch: Record<string, unknown>;
  isDuplicateInFlight?: (job: Job) => boolean;
}

/**
 * 在同一 IMMEDIATE 事务内完成同源 ingest 判定、续传/新建与 retrying 事件写入。
 */
export function reingestSourceAtomic(
  input: AtomicSourceReingestInput,
): AtomicSourceReingestResult {
  const sqlite = getRawDb();
  const tx = sqlite.transaction((): AtomicSourceReingestResult => {
    const activeJobs = findActiveSourceJobsRaw(
      sqlite,
      input.subjectId,
      input.sourceId,
    );
    if (activeJobs.length > 0) {
      const duplicate = input.isDuplicateInFlight
        ? activeJobs.find(input.isDuplicateInFlight)
        : undefined;
      return {
        kind: 'in-flight',
        job: duplicate ?? activeJobs[0]!,
        deduplicated: duplicate !== undefined,
      };
    }

    const previous = findLatestSourceJobRaw(
      sqlite,
      input.subjectId,
      input.sourceId,
    );
    if (previous?.status === 'failed' && !isCancelledResult(previous.resultJson)) {
      const params = parseRecord(previous.paramsJson);
      if (!params) return { kind: 'conflict' };

      const update = sqlite.prepare(`
        UPDATE jobs
        SET params_json = ?, status = 'pending', lease_expires_at = NULL,
            heartbeat_at = NULL, cancel_requested = 0
        WHERE id = ? AND status = 'failed' AND cancel_requested = 0
      `).run(JSON.stringify({ ...params, ...input.paramsPatch }), previous.id);
      if (update.changes !== 1) return { kind: 'conflict' };

      insertRetryingEvent(sqlite, previous.id);
      const requeued = getJobRaw(sqlite, previous.id);
      return requeued
        ? { kind: 'requeued', job: requeued }
        : { kind: 'conflict' };
    }

    const created = makePendingJob(
      'ingest',
      input.createParams,
      input.subjectId,
    );
    insertJob(sqlite, created);
    return { kind: 'created', job: created };
  });
  return tx.immediate();
}

const LEASE_DURATION_MS = 2 * 60 * 1000; // 2 minutes；到期时刻本身即失效（<= now）

export function claimNextJob(type?: Job['type']): Job | null {
  const sqlite = getRawDb();
  const now = new Date();
  const startedAt = now.toISOString();
  const leaseExpiresAt = new Date(now.getTime() + LEASE_DURATION_MS).toISOString();

  const stmt = type
    ? sqlite.prepare(`
        UPDATE jobs SET status = 'running', started_at = ?, heartbeat_at = ?,
          lease_expires_at = ?, attempt_count = COALESCE(attempt_count, 0) + 1,
          cancel_requested = 0
        WHERE id = (
          SELECT id FROM jobs
          WHERE (status = 'pending' AND type = ?)
             OR (status = 'running' AND type = ? AND lease_expires_at <= ?)
          ORDER BY created_at ASC LIMIT 1
        )
        RETURNING *
      `)
    : sqlite.prepare(`
        UPDATE jobs SET status = 'running', started_at = ?, heartbeat_at = ?,
          lease_expires_at = ?, attempt_count = COALESCE(attempt_count, 0) + 1,
          cancel_requested = 0
        WHERE id = (
          SELECT id FROM jobs
          WHERE status = 'pending'
             OR (status = 'running' AND lease_expires_at <= ?)
          ORDER BY created_at ASC LIMIT 1
        )
        RETURNING *
      `);

  const row = (type
    ? stmt.get(startedAt, startedAt, leaseExpiresAt, type, type, startedAt)
    : stmt.get(startedAt, startedAt, leaseExpiresAt, startedAt)
  ) as JobRow | undefined;

  if (!row) return null;
  return rowToJobFromRaw(row);
}

export function requeueJob(jobId: string, expectedAttempt?: number): boolean {
  const sqlite = getRawDb();
  const result = expectedAttempt === undefined
    ? sqlite.prepare(`
        UPDATE jobs SET status = 'pending', lease_expires_at = NULL, heartbeat_at = NULL,
          cancel_requested = 0
        WHERE id = ?
      `).run(jobId)
    : sqlite.prepare(`
        UPDATE jobs SET status = 'pending', lease_expires_at = NULL, heartbeat_at = NULL,
          cancel_requested = 0
        WHERE id = ? AND status = 'running' AND attempt_count = ?
      `).run(jobId, expectedAttempt);
  return result.changes === 1;
}

export function requeueJobWithParams(
  jobId: string,
  patch: Record<string, unknown>
): Job | null {
  const sqlite = getRawDb();
  const tx = sqlite.transaction((): Job | null => {
    const existing = sqlite
      .prepare(`
        SELECT params_json, result_json FROM jobs
        WHERE id = ? AND status = 'failed' AND cancel_requested = 0
      `)
      .get(jobId) as
      | { params_json: string; result_json: string | null }
      | undefined;
    if (!existing) return null;

    if (existing.result_json) {
      try {
        const result: unknown = JSON.parse(existing.result_json);
        if (
          typeof result === 'object' &&
          result !== null &&
          !Array.isArray(result) &&
          (result as Record<string, unknown>).cancelled === true
        ) {
          return null;
        }
      } catch {
        // 旧 result 无法解析时不阻断普通失败任务重排。
      }
    }

    let params: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(existing.params_json);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return null;
      }
      params = parsed as Record<string, unknown>;
    } catch {
      return null;
    }

    const result = sqlite
      .prepare(`
        UPDATE jobs
        SET params_json = ?, status = 'pending', lease_expires_at = NULL,
            heartbeat_at = NULL, cancel_requested = 0
        WHERE id = ? AND status = 'failed' AND cancel_requested = 0
      `)
      .run(JSON.stringify({ ...params, ...patch }), jobId);
    if (result.changes !== 1) return null;

    const row = sqlite.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId) as
      | JobRow
      | undefined;
    return row ? rowToJobFromRaw(row) : null;
  });

  return tx.immediate();
}

export type CancelResult = 'cancelled' | 'already-terminal' | 'not-found';

/**
 * 取消 / 终结任务（用户主动终止）。原子事务内：
 *  - 不存在 → 'not-found'；已 completed → 'already-terminal'（成功结果不动）；
 *  - 已 failed 且未取消 → **终结**：保留原 result_json.error + 标 cancelled=true + 置 cancel_requested=1
 *    + 删该 job 全部 ingest 检查点（status 仍 failed，但检查点已清 → 不再可 resume；
 *    配合 retry 路由对 cancelled 的拦截，彻底放弃这次报错的摄取）；
 *  - 已 failed 且已取消 → 'already-terminal'，避免重复发布取消事件；
 *  - pending / running → 落终态 failed + 置 cancel_requested=1 + 清租约/心跳
 *    + 写 cancelled 标记结果 + 删检查点（防断点续传"死而复生"）。
 * 终态复用 'failed'（避免新增 status 字面量引发 SSE/前端终态判定的静默遗漏），
 * 由 result_json.cancelled / job:cancelled 事件区分"取消"与"失败"。
 * running 任务的在途 LLM 调用由 worker 侧 ctx.cancelled() 轮询 cancel_requested 后中止。
 */
export function requestCancel(jobId: string, expectedAttempt?: number): CancelResult {
  const sqlite = getRawDb();
  const tx = sqlite.transaction((): CancelResult => {
    const row = sqlite
      .prepare(`SELECT status, result_json, attempt_count FROM jobs WHERE id = ?`)
      .get(jobId) as { status: string; result_json: string | null; attempt_count: number } | undefined;
    if (!row) return 'not-found';
    if (expectedAttempt !== undefined && (row.status !== 'running' || row.attempt_count !== expectedAttempt)) {
      return 'already-terminal';
    }
    if (row.status === 'completed') return 'already-terminal';

    if (row.status === 'failed') {
      if (isCancelledResult(row.result_json)) return 'already-terminal';
      // 终结一个已失败/报错的 ingest：清检查点使其不再可 resume，标 cancelled（保留原错误供查阅）。
      let merged: Record<string, unknown> = { cancelled: true };
      try {
        const prev = row.result_json ? (JSON.parse(row.result_json) as Record<string, unknown>) : {};
        merged = { ...prev, cancelled: true };
      } catch {
        // 原结果不可解析时仅写 cancelled 标记
      }
      sqlite
        .prepare(`UPDATE jobs SET cancel_requested = 1, result_json = ? WHERE id = ?`)
        .run(JSON.stringify(merged), jobId);
      sqlite.prepare(`DELETE FROM ingest_checkpoints WHERE job_id = ?`).run(jobId);
      return 'cancelled';
    }

    const resultJson = JSON.stringify({
      error: { message: 'Cancelled by user' },
      cancelled: true,
    });
    sqlite
      .prepare(`
        UPDATE jobs SET status = 'failed', cancel_requested = 1,
          lease_expires_at = NULL, heartbeat_at = NULL,
          completed_at = ?, result_json = ?
        WHERE id = ?
      `)
      .run(new Date().toISOString(), resultJson, jobId);
    sqlite.prepare(`DELETE FROM ingest_checkpoints WHERE job_id = ?`).run(jobId);
    return 'cancelled';
  });
  return tx();
}

/** worker 侧轮询：该 job 是否被请求取消（ctx.cancelled() 的真实来源）。 */
export function isCancelRequested(jobId: string, expectedAttempt?: number): boolean {
  const sqlite = getRawDb();
  if (expectedAttempt !== undefined) {
    return !sqlite.prepare(`SELECT 1 FROM jobs
      WHERE id = ? AND status = 'running' AND attempt_count = ? AND cancel_requested = 0`)
      .get(jobId, expectedAttempt);
  }
  const row = sqlite
    .prepare(`SELECT cancel_requested FROM jobs WHERE id = ?`)
    .get(jobId) as { cancel_requested: number | null } | undefined;
  return !!row && row.cancel_requested === 1;
}

// 同步写入必须在校验执行权的同一写事务内完成，避免两个 worker 在读写间交接。
export function writeForAttempt(jobId: string, attempt: number, write: () => void): boolean {
  return getRawDb().transaction(() => {
    if (isCancelRequested(jobId, attempt)) return false;
    write();
    return true;
  }).immediate();
}

export function reclaimExpiredJobs(): number {
  const sqlite = getRawDb();
  const now = new Date().toISOString();
  const result = sqlite.prepare(`
    UPDATE jobs SET status = 'pending', lease_expires_at = NULL, heartbeat_at = NULL
    WHERE status = 'running' AND lease_expires_at <= ?
  `).run(now);
  return result.changes;
}

export function updateHeartbeat(jobId: string, expectedAttempt: number): boolean {
  const sqlite = getRawDb();
  const now = new Date();
  const heartbeatAt = now.toISOString();
  const leaseExpiresAt = new Date(now.getTime() + LEASE_DURATION_MS).toISOString();
  const result = sqlite.prepare(`
    UPDATE jobs SET heartbeat_at = ?, lease_expires_at = ?
    WHERE id = ? AND status = 'running' AND attempt_count = ?
  `).run(heartbeatAt, leaseExpiresAt, jobId, expectedAttempt);
  return result.changes === 1;
}

export function getJob(id: string): Job | null {
  const db = getDb();
  const row = db.select().from(jobs).where(eq(jobs.id, id)).get();
  return row ? rowToJob(row) : null;
}

export interface JobFilter {
  status?: Job['status'];
  type?: Job['type'];
  subjectId?: SubjectId | null;
}

export function listJobs(filter?: JobFilter): Job[] {
  const db = getDb();
  let query = db.select().from(jobs).$dynamic();

  const clauses = [];
  if (filter?.status) clauses.push(eq(jobs.status, filter.status));
  if (filter?.type) clauses.push(eq(jobs.type, filter.type));
  if (filter?.subjectId === null) clauses.push(isNull(jobs.subjectId));
  else if (filter?.subjectId) clauses.push(eq(jobs.subjectId, filter.subjectId));

  if (clauses.length === 1) {
    query = query.where(clauses[0]);
  } else if (clauses.length > 1) {
    query = query.where(and(...clauses));
  }

  const rows = query.orderBy(asc(jobs.createdAt)).all();
  return rows.map(rowToJob);
}

/**
 * 按创建时间与 ID 稳定倒序读取有界近期任务，避免状态快照扫描全部历史任务。
 */
export function listRecentJobs(filter: JobFilter | undefined, limit: number): Job[] {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError('listRecentJobs limit 必须是正安全整数');
  }

  const db = getDb();
  let query = db.select().from(jobs).$dynamic();
  const clauses = [];
  if (filter?.status) clauses.push(eq(jobs.status, filter.status));
  if (filter?.type) clauses.push(eq(jobs.type, filter.type));
  if (filter?.subjectId === null) clauses.push(isNull(jobs.subjectId));
  else if (filter?.subjectId) clauses.push(eq(jobs.subjectId, filter.subjectId));

  if (clauses.length === 1) {
    query = query.where(clauses[0]);
  } else if (clauses.length > 1) {
    query = query.where(and(...clauses));
  }

  const rows = query
    .orderBy(desc(jobs.createdAt), desc(jobs.id))
    .limit(limit)
    .all();
  return rows.map(rowToJob);
}

/** 近期采集与仍需处理的旧任务取并集，避免把所有失败记录拉进 Node 逐条读取断点。 */
export function listIngestOverview(subjectId: SubjectId): Job[] {
  const rows = getRawDb()
    .prepare(
      `
    WITH recent AS (
      SELECT id FROM jobs WHERE subject_id = @subjectId AND type = 'ingest'
      ORDER BY created_at DESC, id DESC LIMIT 6
    )
    SELECT j.* FROM jobs j
    WHERE j.subject_id = @subjectId AND j.type = 'ingest' AND (
      j.id IN (SELECT id FROM recent)
      OR j.status IN ('pending', 'running')
      OR (j.status = 'failed' AND j.cancel_requested = 0 AND (
        EXISTS (SELECT 1 FROM ingest_checkpoints cp WHERE cp.job_id = j.id)
        OR CASE WHEN json_valid(j.result_json) THEN
          json_extract(j.result_json, '$.error.code') = 'url-auth-required'
          AND json_type(j.result_json, '$.cancelled') IS NOT 'true'
        ELSE 0 END
      ))
    )
    ORDER BY j.created_at DESC, j.id DESC
  `,
    )
    .all({ subjectId }) as JobRow[];
  return rows.map(rowToJobFromRaw);
}

/**
 * 按完成时间稳定选择指定 scope 最近完成的一次 lint；创建时间不参与快照新旧判断。
 */
export function listLatestCompletedLint(subjectId: SubjectId | null): Job | null {
  const db = getDb();
  const subjectClause = subjectId === null
    ? isNull(jobs.subjectId)
    : eq(jobs.subjectId, subjectId);
  const rows = db
    .select()
    .from(jobs)
    .where(and(
      subjectClause,
      eq(jobs.type, 'lint'),
      eq(jobs.status, 'completed'),
    ))
    .orderBy(desc(jobs.completedAt), desc(jobs.id))
    .limit(1)
    .all();
  return rows[0] ? rowToJob(rows[0]) : null;
}

/**
 * 按 params.sourceId 反查本 subject ingest job（orphan-source 体检/reingest 用）。
 * 任意 pending/running 优先；仅在没有 active 时返回最新 terminal。
 * jobs 表无独立 source_id 列，通过受 json_valid 保护的 JSON 表达式索引精确匹配。
 */
export function findLatestIngestJobForSource(
  subjectId: SubjectId,
  sourceId: string
): Job | null {
  return findPreferredSourceJobRaw(getRawDb(), subjectId, sourceId);
}

export function completeJob(
  id: string,
  result: Record<string, unknown>,
  expectedAttempt?: number,
): boolean {
  // WHERE cancel_requested = 0：requestCancel 已把 job 落终态（failed+cancelled）
  // 时，worker 迟到的 complete 不得把它复活成 completed；同时清租约/心跳，
  // 避免终态行仍带活跃租约被 reclaim 逻辑误判。
  const sqlite = getRawDb();
  const update = expectedAttempt === undefined
    ? sqlite.prepare(
        `UPDATE jobs
         SET status = 'completed', result_json = ?, completed_at = ?,
             lease_expires_at = NULL, heartbeat_at = NULL
         WHERE id = ? AND cancel_requested = 0`,
      ).run(JSON.stringify(result), new Date().toISOString(), id)
    : sqlite.prepare(
        `UPDATE jobs
         SET status = 'completed', result_json = ?, completed_at = ?,
             lease_expires_at = NULL, heartbeat_at = NULL
         WHERE id = ? AND status = 'running' AND cancel_requested = 0
           AND attempt_count = ?`,
      ).run(JSON.stringify(result), new Date().toISOString(), id, expectedAttempt);
  return update.changes === 1;
}

export function failJob(id: string, error: unknown, expectedAttempt?: number): boolean {
  const errorObj: Record<string, unknown> =
    error instanceof Error
      ? { message: describeErrorMessage(error), stack: error.stack }
      : { message: String(error) };

  if (error && typeof error === 'object') {
    const e = error as Record<string, unknown>;
    if (
      e.code === 'url-auth-required'
      && (e.status === 401 || e.status === 403)
      && typeof e.authOrigin === 'string'
    ) {
      errorObj.code = e.code;
      errorObj.status = e.status;
      errorObj.authOrigin = e.authOrigin;
    }
    // 采集失败已回滚 source：重试入口据此重建 source 行再重抓，而非一律 409。
    if (e.sourceRolledBack === true) errorObj.sourceRolledBack = true;
    if (e.usage) errorObj.usage = e.usage;
    if (e.finishReason) errorObj.finishReason = e.finishReason;
    if (e.text) errorObj.responseText = String(e.text).slice(0, 2000);
    if (e.cause) {
      errorObj.cause = e.cause instanceof Error
        ? e.cause.message
        : String(e.cause);
    }
  }

  // 同 completeJob：已取消的 job 保留 cancelled 结果，不被迟到的失败覆盖。
  const sqlite = getRawDb();
  const resultJson = JSON.stringify({ error: errorObj });
  const completedAt = new Date().toISOString();
  const update = expectedAttempt === undefined
    ? sqlite.prepare(
        `UPDATE jobs
         SET status = 'failed', result_json = ?, completed_at = ?,
             lease_expires_at = NULL, heartbeat_at = NULL
         WHERE id = ? AND cancel_requested = 0`,
      ).run(resultJson, completedAt, id)
    : sqlite.prepare(
        `UPDATE jobs
         SET status = 'failed', result_json = ?, completed_at = ?,
             lease_expires_at = NULL, heartbeat_at = NULL
         WHERE id = ? AND status = 'running' AND cancel_requested = 0
           AND attempt_count = ?`,
      ).run(resultJson, completedAt, id, expectedAttempt);
  return update.changes === 1;
}

export function appendJobEvent(
  jobId: string,
  type: string,
  message: string,
  data?: Record<string, unknown>
): JobEvent {
  const db = getDb();
  const event: JobEvent = {
    id: crypto.randomUUID(),
    jobId,
    type,
    message,
    dataJson: data !== undefined ? JSON.stringify(data) : null,
    createdAt: new Date().toISOString(),
  };

  db
    .insert(jobEvents)
    .values({
      id: event.id,
      jobId: event.jobId,
      type: event.type,
      message: event.message,
      dataJson: event.dataJson,
      createdAt: event.createdAt,
    })
    .run();

  return event;
}

/**
 * 删除 created_at 早于 cutoff 的 job_events，止住 job_events 表无界增长。
 * 返回删除行数。保留近期事件供 SSE 续播（保留窗口远大于单条流的最大寿命）。
 * 注：DELETE 按 created_at 过滤为全表扫描——不为此单列建索引（避免拖累热路径
 * appendJobEvent 的写入成本），靠保留窗口把表维持在小规模即可。
 */
export function pruneJobEvents(cutoffIso: string): number {
  const sqlite = getRawDb();
  const result = sqlite
    .prepare(`DELETE FROM job_events WHERE created_at < ?`)
    .run(cutoffIso);
  return result.changes;
}

/** Worker 可在两次查询之间提交终态。SSE 只能在同一读快照内判断事件已发完。 */
export function getJobStreamSnapshot(jobId: string, afterId?: string) {
  return getRawDb().transaction(() => ({
    events: getJobEvents(jobId, afterId),
    job: getJob(jobId),
  }))();
}

/**
 * 按 SQLite rowid（实际插入顺序）读取事件。
 * created_at 只有毫秒精度，随机 UUID 不能作为同毫秒事件的可靠次序或游标。
 */
export function getJobEvents(jobId: string, afterId?: string): JobEvent[] {
  const sqlite = getRawDb();
  type JobEventRow = {
    id: string; job_id: string; type: string; message: string;
    data_json: string | null; created_at: string;
  };
  const mapRow = (row: JobEventRow): JobEvent => ({
    id: row.id,
    jobId: row.job_id,
    type: row.type,
    message: row.message,
    dataJson: row.data_json ?? null,
    createdAt: row.created_at,
  });

  if (afterId) {
    const cursor = sqlite.prepare(`
      SELECT rowid AS row_id FROM job_events WHERE id = ? AND job_id = ?
    `).get(afterId, jobId) as { row_id: number } | undefined;
    if (cursor) {
      const rows = sqlite.prepare(`
        SELECT id, job_id, type, message, data_json, created_at
        FROM job_events
        WHERE job_id = ? AND rowid > ?
        ORDER BY rowid ASC
      `).all(jobId, cursor.row_id) as JobEventRow[];
      return rows.map(mapRow);
    }
  }

  const rows = sqlite.prepare(`
    SELECT id, job_id, type, message, data_json, created_at
    FROM job_events
    WHERE job_id = ?
    ORDER BY rowid ASC
  `).all(jobId) as JobEventRow[];
  return rows.map(mapRow);
}

type RawDb = ReturnType<typeof getRawDb>;

function makePendingJob(
  type: Job['type'],
  params: Record<string, unknown>,
  subjectId: SubjectId | null,
): Job {
  return {
    id: crypto.randomUUID(),
    type,
    status: 'pending',
    subjectId,
    paramsJson: JSON.stringify(params),
    resultJson: null,
    createdAt: new Date().toISOString(),
    startedAt: null,
    completedAt: null,
    leaseExpiresAt: null,
    heartbeatAt: null,
    attemptCount: 0,
  };
}

function insertJob(sqlite: RawDb, job: Job): void {
  sqlite.prepare(`
    INSERT INTO jobs (
      id, type, status, subject_id, params_json, result_json, created_at,
      started_at, completed_at, lease_expires_at, heartbeat_at, attempt_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    job.id,
    job.type,
    job.status,
    job.subjectId,
    job.paramsJson,
    job.resultJson,
    job.createdAt,
    job.startedAt,
    job.completedAt,
    job.leaseExpiresAt,
    job.heartbeatAt,
    job.attemptCount,
  );
}

function listAtomicJobCandidatesRaw(
  sqlite: RawDb,
  input: Pick<AtomicJobCreateInput, 'subjectId' | 'type' | 'lintRanAt'>,
): Job[] {
  const rows = sqlite.prepare(`
    SELECT * FROM jobs
    WHERE subject_id = ? AND type = ?
      AND (
        status IN ('pending', 'running')
        OR (
          status = 'completed'
          AND (? IS NULL OR completed_at IS NULL OR completed_at > ?)
        )
      )
  `).all(
    input.subjectId,
    input.type,
    input.lintRanAt,
    input.lintRanAt,
  ) as JobRow[];
  return rows.map(rowToJobFromRaw);
}

function getJobRaw(sqlite: RawDb, jobId: string): Job | null {
  const row = sqlite.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId) as
    | JobRow
    | undefined;
  return row ? rowToJobFromRaw(row) : null;
}

function findLatestSourceJobRaw(
  sqlite: RawDb,
  subjectId: SubjectId,
  sourceId: string,
): Job | null {
  const row = sqlite.prepare(`
    SELECT * FROM jobs
    WHERE subject_id = ? AND type = 'ingest'
      AND CASE WHEN json_valid(params_json)
        THEN json_extract(params_json, '$.sourceId') END = ?
    ORDER BY created_at DESC, rowid DESC
    LIMIT 1
  `).get(subjectId, sourceId) as JobRow | undefined;
  return row ? rowToJobFromRaw(row) : null;
}

function findActiveSourceJobRaw(
  sqlite: RawDb,
  subjectId: SubjectId,
  sourceId: string,
): Job | null {
  const row = sqlite.prepare(`
    SELECT * FROM jobs
    WHERE subject_id = ? AND type = 'ingest'
      AND CASE WHEN json_valid(params_json)
        THEN json_extract(params_json, '$.sourceId') END = ?
      AND status IN ('pending', 'running')
    LIMIT 1
  `).get(subjectId, sourceId) as JobRow | undefined;
  return row ? rowToJobFromRaw(row) : null;
}

function findActiveSourceJobsRaw(
  sqlite: RawDb,
  subjectId: SubjectId,
  sourceId: string,
): Job[] {
  const rows = sqlite.prepare(`
    SELECT * FROM jobs
    WHERE subject_id = ? AND type = 'ingest'
      AND CASE WHEN json_valid(params_json)
        THEN json_extract(params_json, '$.sourceId') END = ?
      AND status IN ('pending', 'running')
  `).all(subjectId, sourceId) as JobRow[];
  return rows.map(rowToJobFromRaw);
}

function findPreferredSourceJobRaw(
  sqlite: RawDb,
  subjectId: SubjectId,
  sourceId: string,
): Job | null {
  return findActiveSourceJobRaw(sqlite, subjectId, sourceId)
    ?? findLatestSourceJobRaw(sqlite, subjectId, sourceId);
}

function insertRetryingEvent(sqlite: RawDb, jobId: string): void {
  sqlite.prepare(`
    INSERT INTO job_events (id, job_id, type, message, data_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    jobId,
    'job:retrying',
    'Manual re-ingest — resuming from checkpoint',
    JSON.stringify({ manual: true }),
    new Date().toISOString(),
  );
}

function parseRecord(json: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(json);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

export function isCancelledResult(resultJson: string | null): boolean {
  if (!resultJson) return false;
  return parseRecord(resultJson)?.cancelled === true;
}

interface JobRow {
  id: string;
  type: string;
  status: string;
  subject_id: string | null;
  params_json: string;
  result_json: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  lease_expires_at: string | null;
  heartbeat_at: string | null;
  attempt_count: number | null;
}

function rowToJobFromRaw(row: JobRow): Job {
  return {
    id: row.id,
    type: row.type as Job['type'],
    status: row.status as Job['status'],
    subjectId: row.subject_id ?? null,
    paramsJson: row.params_json ?? '{}',
    resultJson: row.result_json ?? null,
    createdAt: row.created_at,
    startedAt: row.started_at ?? null,
    completedAt: row.completed_at ?? null,
    leaseExpiresAt: row.lease_expires_at ?? null,
    heartbeatAt: row.heartbeat_at ?? null,
    attemptCount: row.attempt_count ?? 0,
  };
}

function rowToJob(row: typeof jobs.$inferSelect): Job {
  return {
    id: row.id,
    type: row.type as Job['type'],
    status: row.status as Job['status'],
    subjectId: row.subjectId ?? null,
    paramsJson: row.paramsJson ?? '{}',
    resultJson: row.resultJson ?? null,
    createdAt: row.createdAt,
    startedAt: row.startedAt ?? null,
    completedAt: row.completedAt ?? null,
    leaseExpiresAt: row.leaseExpiresAt ?? null,
    heartbeatAt: row.heartbeatAt ?? null,
    attemptCount: row.attemptCount ?? 0,
  };
}
