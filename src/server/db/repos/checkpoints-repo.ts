import { eq } from 'drizzle-orm';
import { getDb, getRawDb } from '../client';
import { ingestCheckpoints } from '../schema';
import type { CheckpointProgress } from '@/lib/contracts';
import { ingestPlanPageCount } from '../../agents/runtime/ingest-plan';

export interface CheckpointRow {
  kind: string;
  key: string;
  data: unknown;
}

export function getCheckpoints(jobId: string): CheckpointRow[] {
  const db = getDb();
  const rows = db
    .select()
    .from(ingestCheckpoints)
    .where(eq(ingestCheckpoints.jobId, jobId))
    .all();
  return rows.map((r) => ({ kind: r.kind, key: r.key, data: JSON.parse(r.dataJson) }));
}

export function putCheckpoint(jobId: string, kind: string, key: string, data: unknown): void {
  const sqlite = getRawDb();
  sqlite
    .prepare(
      `INSERT INTO ingest_checkpoints (job_id, kind, key, data_json, created_at)
       SELECT ?, ?, ?, ?, ?
       WHERE NOT EXISTS (
         SELECT 1 FROM jobs WHERE id = ? AND cancel_requested = 1
       )
       ON CONFLICT(job_id, kind, key) DO UPDATE SET
         data_json = excluded.data_json,
         created_at = excluded.created_at`,
    )
    .run(jobId, kind, key, JSON.stringify(data), new Date().toISOString(), jobId);
}

export function deleteCheckpoints(jobId: string, options?: { keepPublication?: boolean }): void {
  const sqlite = getRawDb();
  if (options?.keepPublication) {
    sqlite.prepare("DELETE FROM ingest_checkpoints WHERE job_id = ? AND kind <> 'publication-links'").run(jobId);
    return;
  }
  sqlite.prepare(`DELETE FROM ingest_checkpoints WHERE job_id = ?`).run(jobId);
}

interface IngestPublication {
  sourceIds: string[];
  inserted: Array<{ pageSlug: string; sourceId: string }>;
  extraStagePaths?: string[];
}

/** 与 page_sources 同事务保存。仅作发布补偿，不能当作可续写的内容。 */
export function recordIngestPublication(jobId: string, operationId: string, publication: IngestPublication) {
  putCheckpoint(jobId, 'publication-links', operationId, publication);
}

export function getIngestPublication(jobId: string, operationId: string): IngestPublication | undefined {
  const row = getRawDb().prepare(`
    SELECT data_json FROM ingest_checkpoints WHERE job_id = ? AND kind = 'publication-links' AND key = ?
  `).get(jobId, operationId) as { data_json: string } | undefined;
  return row?.data_json ? JSON.parse(row.data_json) : undefined;
}

/** 正文已提交，来源文件尚未同步。即使任务已完成，也要等补写成功才消费这条记录。 */
export function incompleteSourcePublications() {
  return getRawDb().prepare(`
    SELECT cp.job_id AS jobId, cp.key AS id, op.subject_id AS subjectId
    FROM ingest_checkpoints cp JOIN operations op ON op.id = cp.key AND op.job_id = cp.job_id
    WHERE cp.kind = 'publication-links' AND op.status IN ('applied','reverted') AND op.subject_id IS NOT NULL
  `).all() as { jobId: string; id: string; subjectId: string }[];
}

/** 只有重叠页的当前轮次参与排队。放行过期轮次前先撤销执行权，防止其心跳恢复后两边同时写作。 */
export function activeIngestPages(subjectId: string, except: string, slugs: readonly string[]) {
  const db = getRawDb();
  const now = new Date().toISOString();
  const owners = db.prepare(`
    SELECT j.id, j.attempt_count AS attempt, cp.key AS slug, j.lease_expires_at <= ? AS expired
    FROM jobs j JOIN ingest_checkpoints cp ON cp.job_id = j.id AND cp.kind = 'page-state'
    WHERE j.subject_id = ? AND j.id <> ? AND j.type = 'ingest'
      AND (j.status = 'running' OR (j.status = 'pending' AND EXISTS (
        SELECT 1 FROM operations o WHERE o.job_id = j.id AND o.status = 'pending'
      )))
      AND j.cancel_requested = 0 AND cp.key IN (SELECT value FROM json_each(?))
      AND json_extract(cp.data_json, '$.attempt') = j.attempt_count
  `).all(now, subjectId, except, JSON.stringify(slugs)) as { id: string; attempt: number; slug: string; expired: number }[];
  if (!owners.some(owner => owner.expired)) return owners;

  // 普通轮询只读。发现已过期才抢写锁并复查，续租或接管早于本次更新时保守等待下一轮。
  return db.transaction(() => {
    const released = new Set<string>();
    const reclaim = db.prepare(`UPDATE jobs SET status = 'pending', heartbeat_at = NULL, lease_expires_at = NULL
      WHERE id = ? AND status = 'running' AND attempt_count = ? AND lease_expires_at <= ?`);
    const operation = db.prepare("SELECT status FROM operations WHERE job_id = ? AND status IN ('applied','pending','reverted') ORDER BY rowid DESC LIMIT 1");
    for (const { id, attempt, expired } of owners) {
      if (!expired || released.has(id)) continue;
      // Saga 已登记时沿用其恢复流程，已发布的任务不能再次入队。
      const op = operation.get(id) as { status: string } | undefined;
      if (op ? op.status !== 'pending' : reclaim.run(id, attempt, now).changes === 1) released.add(id);
    }
    return owners.filter(owner => !released.has(owner.id));
  }).immediate();
}

/** Web 继续采集也要核对断点，只读小型版本记录。兼容旧任务时只取稿件的动作。 */
export function ingestPageStates(jobId: string) {
  const db = getRawDb();
  const states = db.prepare(`
    SELECT key AS slug, data_json AS data FROM ingest_checkpoints WHERE job_id = ? AND kind = 'page-state'
  `).all(jobId) as { slug: string; data: string }[];
  // 整份计划同时登记。只有首次继续旧版任务才需要兼容无版本的稿件，分节键为 idx::slug。
  const legacy = states.length ? [] : db.prepare(`
    SELECT DISTINCT
      CASE WHEN kind = 'writer-section' THEN substr(key, instr(key, '::') + 2) ELSE key END AS slug,
      CASE WHEN kind IN ('writer-page','enricher-page','verifier-page') THEN json_extract(data_json, '$.action') END AS action,
      kind = 'writer-page' AS is_writer
    FROM ingest_checkpoints
    WHERE job_id = ? AND kind IN ('writer-page','writer-outline','writer-section','enricher-page','verifier-page')
    ORDER BY is_writer DESC
  `).all(jobId) as { slug: string; action: string | null }[];
  return { states, legacy };
}

/** T1.6：丢弃单条检查点条目（用于 WriterConflict 场景撤销已落盘的冲突页）。 */
export function deleteCheckpoint(jobId: string, kind: string, key: string): void {
  const sqlite = getRawDb();
  sqlite.prepare(`DELETE FROM ingest_checkpoints WHERE job_id = ? AND kind = ? AND key = ?`).run(jobId, kind, key);
}

function savedPlanPageCount(json: string) {
  try {
    return ingestPlanPageCount(JSON.parse(json));
  } catch {
    return null;
  }
}

/** 旧版本可能已在写作拒绝该计划前存了断点，普通重试不能再用它入队。 */
export function hasInvalidIngestPlan(jobId: string) {
  const row = getRawDb().prepare("SELECT data_json FROM ingest_checkpoints WHERE job_id = ? AND kind = 'plan' AND key = ''")
    .get(jobId) as { data_json: string } | undefined;
  return !!row && savedPlanPageCount(row.data_json) === null;
}

export function getProgress(jobId: string): CheckpointProgress | null {
  const sqlite = getRawDb();
  const progress = sqlite
    .prepare(`
      SELECT
        COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN kind = 'plan' THEN 1 ELSE 0 END), 0) AS plans,
        COALESCE(SUM(CASE WHEN kind = 'chunk-summary' THEN 1 ELSE 0 END), 0) AS chunk_summaries,
        COALESCE(SUM(CASE WHEN kind = 'writer-page' THEN 1 ELSE 0 END), 0) AS writer_pages,
        MAX(CASE WHEN kind = 'plan' AND key = '' THEN data_json END) AS plan_json
      FROM ingest_checkpoints
      WHERE job_id = ? AND kind NOT IN ('path-summary','page-state','publication-links')
        AND NOT EXISTS (
          SELECT 1 FROM jobs WHERE id = ? AND cancel_requested = 1
            AND CASE WHEN json_valid(result_json)
              THEN json_type(result_json, '$.checkpointsRetained') IS NOT 'true' ELSE 1 END
        )
    `)
    .get(jobId, jobId) as {
      total: number;
      plans: number;
      chunk_summaries: number;
      writer_pages: number;
      plan_json: string | null;
    };
  if (progress.total === 0) return null;

  const plan = progress.plans > 0;
  const chunkSummaries = progress.chunk_summaries;
  const writerPages = progress.writer_pages;

  const totalPages = progress.plan_json ? savedPlanPageCount(progress.plan_json) : null;
  if (plan && totalPages === null) return null;

  return { plan, chunkSummaries, writerPages, totalPages };
}

// 快照只查目录和选中文章。禁止把其他文章的正文和 base64 附件全量载入 Web 进程。
export function previewCheckpoints(jobId: string) {
  const db = getRawDb();
  const keys = db
    .prepare(
      "SELECT kind, key FROM ingest_checkpoints WHERE job_id=? AND kind NOT IN ('chunk-summary','cited-sources','path-summary','page-state','publication-links')",
    )
    .all(jobId) as { kind: string; key: string }[];
  const byKey = db.prepare('SELECT data_json FROM ingest_checkpoints WHERE job_id=? AND kind=? AND key=?');
  return {
    keys,
    read<T>(kind: string, key: string): T | undefined {
      const row = byKey.get(jobId, kind, key) as { data_json: string } | undefined;
      if (!row) return;
      try {
        return JSON.parse(row.data_json) as T;
      } catch {
        return;
      }
    },
  };
}

/** 详情与顶栏从同一批事件判断本轮可用阶段。没有本轮证据时不放出旧检查点。 */
export function previewPolicies(jobIds: string[]) {
  const rows = getRawDb()
    .prepare(
      `
    SELECT e.job_id AS id, e.type, e.data_json AS data, j.attempt_count AS attempt
    FROM job_events e JOIN jobs j ON j.id = e.job_id
    JOIN (
      SELECT MAX(rowid) AS boundary FROM job_events
      WHERE job_id IN (SELECT value FROM json_each(?))
        AND type IN ('ingest:planning','ingest:chunking','ingest:start','job:retrying','ingest:url-refreshed')
      GROUP BY job_id
    ) latest ON e.rowid = latest.boundary
  `,
    )
    .all(JSON.stringify(jobIds)) as { id: string; type: string; data: string | null; attempt: number }[];
  const policies = new Map<string, { augment: boolean }>();
  for (const row of rows) {
    if (row.type !== 'ingest:planning' && row.type !== 'ingest:chunking') continue;
    // claim 自增先于 ingest:start。旧事件没有轮次时，仅首次领取可确定没有上轮。
    try {
      const data = JSON.parse(row.data ?? '{}');
      if ((data?.attempt ?? 1) !== row.attempt) continue;
      policies.set(row.id, { augment: row.type === 'ingest:planning' && data?.augment === true });
    } catch {
      // 损坏的事件不能作为本轮已开始的证据。
    }
  }
  return policies;
}

/** 多源续跑可复用更早的文章，只有从原始输入到本轮都相同的分块才能对照。 */
export function previewVersions(jobId: string, multi: boolean, purpose: 'preview' | 'resume' = 'preview'): Map<string, string> {
  const rows = getRawDb()
    .prepare(
      `
    SELECT type, data_json AS data FROM job_events
    WHERE job_id=? AND type IN ('ingest:chunking','ingest:start','job:retrying','ingest:url-refreshed')
    ORDER BY rowid DESC
  `,
    )
    .iterate(jobId) as Iterable<{ type: string; data: string | null }>;
  const versions = new Map<string, string>();
  let continuing = false;
  for (const row of rows) {
    // 手动和自动重试可在 Worker 取文前写入排队事件。只在核对旧多源断点时越过它，
    // 仍不能跨过不完整的取文、重抓或缺失的分块证据。页面预览始终使用本轮边界。
    if (multi && purpose === 'resume' && row.type === 'job:retrying') continue;
    if (row.type !== 'ingest:chunking') {
      if (!continuing || row.type === 'ingest:url-refreshed') break;
      continue;
    }
    let event: { sourceVersions?: Record<string, unknown>; reuseSources?: boolean };
    try {
      event = JSON.parse(row.data ?? '{}') ?? {};
    } catch {
      break;
    }
    const input = event.sourceVersions;
    if (!input || (multi && typeof event.reuseSources !== 'boolean')) break;
    if (!continuing) {
      for (const [id, value] of Object.entries(input)) {
        if (typeof value === 'string') versions.set(id, value);
      }
    } else {
      for (const [id, value] of versions) {
        if (input[id] !== value) versions.delete(id);
      }
    }
    if (!event.reuseSources) return versions;
    continuing = true;
  }
  // 复用链缺头（例如旧事件过期），不能以最新一次抓取的版本为准。
  return new Map();
}
