import { randomUUID } from 'node:crypto';
import type { Job, Subject } from '@/lib/contracts';
import { findLatestIngestJobForSource, writeForAttempt } from '../db/repos/jobs-repo';
import { hasKnowledgePage, recordIngestSnapshots } from '../db/repos/sources-repo';
import { getRawDb } from '../db/client';
import { deleteRawSourceFiles, saveRawSource, saveUrlSource, type SavedSourceResult } from './source-store';
import type { SourcePresentation } from './source-presentation';
import { createUrlSourceIdentity } from './url-source';
import { promptSourceFilename } from './prompt-source';

export interface SubjectWriteLease {
  subjectId: string;
  mutationEpoch: number;
}

export class SubjectWriteLeaseError extends Error {
  constructor(
    public readonly code: 'subject-not-found' | 'subject-maintenance' | 'subject-stale',
    message: string,
  ) {
    super(message);
    this.name = 'SubjectWriteLeaseError';
  }
}

interface PersistSourceAndEnqueueCommon {
  subject: Pick<Subject, 'id' | 'slug'>;
  lease: SubjectWriteLease;
  /** 仅供受信任的服务端协调器补充 lineage；受控字段始终由本函数覆盖。 */
  jobParams?: Record<string, unknown>;
  /** 仅供服务端协调器维持跨表事务边界；Route 不得透传。 */
  transactionHooks?: {
    beforePersist?: (sqlite: ReturnType<typeof getRawDb>) => void;
    afterEnqueue?: (
      sqlite: ReturnType<typeof getRawDb>,
      result: PersistSourceAndEnqueueResult,
    ) => void;
  };
}

export type PersistSourceAndEnqueueInput = PersistSourceAndEnqueueCommon & (
  | {
      kind?: 'raw';
      force?: boolean;
      filename: string;
      content: Buffer | string;
      textEncoding?: string;
      originUrl?: string;
    }
  | {
      kind: 'url';
      url: string;
    }
  | {
      /** 提示词来源：简报文本即 raw 文件，文件名由 topic + 时间戳派生。 */
      kind: 'prompt';
      prompt: string;
      topic: string;
    }
);

export interface PersistSourceAndEnqueueResult {
  sourceId: string;
  job: Job;
  reused?: 'active' | 'completed';
}

/** 在长 I/O 前读取 Subject 代次；真正写入时仍会在 IMMEDIATE transaction 中复验。 */
export function acquireSubjectWriteLease(subjectId: string): SubjectWriteLease {
  const row = getRawDb().prepare(`
    SELECT maintenance_state, mutation_epoch
    FROM subjects
    WHERE id = ?
  `).get(subjectId) as {
    maintenance_state: string;
    mutation_epoch: number;
  } | undefined;
  if (!row) {
    throw new SubjectWriteLeaseError('subject-not-found', 'Subject 已不存在');
  }
  if (row.maintenance_state !== 'active') {
    throw new SubjectWriteLeaseError('subject-maintenance', 'Subject 正在维护，请稍后重试');
  }
  return { subjectId, mutationEpoch: row.mutation_epoch };
}

/**
 * 在同一 IMMEDIATE transaction 内复验 Subject lease、保存 source 并插入 ingest job。
 * SQLite 回滚不能覆盖文件系统，因此异常路径会只删除新 sidecar 与本次独占创建的 raw 文件。
 */
export function persistSourceAndEnqueueIngest(
  input: PersistSourceAndEnqueueInput,
): PersistSourceAndEnqueueResult {
  if (input.lease.subjectId !== input.subject.id) {
    throw new SubjectWriteLeaseError('subject-stale', 'Subject 写 lease 与目标不匹配');
  }

  const sqlite = getRawDb();
  const urlIdentity = input.kind === 'url' ? createUrlSourceIdentity(input.url) : null;
  const compensation: { created?: { id: string; filename: string } } = {};

  const transaction = sqlite.transaction((): PersistSourceAndEnqueueResult => {
    const row = sqlite.prepare(`
      SELECT slug, maintenance_state, mutation_epoch
      FROM subjects
      WHERE id = ?
    `).get(input.subject.id) as {
      slug: string;
      maintenance_state: string;
      mutation_epoch: number;
    } | undefined;
    if (!row) {
      throw new SubjectWriteLeaseError('subject-not-found', 'Subject 已不存在');
    }
    if (row.slug !== input.subject.slug || row.mutation_epoch !== input.lease.mutationEpoch) {
      throw new SubjectWriteLeaseError('subject-stale', 'Subject 已在抓取期间变更');
    }
    if (row.maintenance_state !== 'active') {
      throw new SubjectWriteLeaseError('subject-maintenance', 'Subject 正在维护，请稍后重试');
    }

    input.transactionHooks?.beforePersist?.(sqlite);

    const saved = input.kind === 'url'
      ? saveUrlSource(input.subject, input.url)
      : input.kind === 'prompt'
        ? saveRawSource(input.subject, promptSourceFilename(input.topic), input.prompt, {
            prompt: { topic: input.topic },
            presentation: { title: input.topic },
          })
        : saveRawSource(
            input.subject,
            input.filename,
            input.content,
            { originUrl: input.originUrl, textEncoding: input.textEncoding },
          );
    if (saved.created) compensation.created = saved;
    if (!saved.created && input.kind !== 'url' && input.kind !== 'prompt'
      && !input.jobParams && !input.transactionHooks) {
      const latest = findLatestIngestJobForSource(input.subject.id, saved.id);
      if (latest?.status === 'pending' || latest?.status === 'running') {
        return { sourceId: saved.id, job: latest, reused: 'active' };
      }
      if (!input.force && latest?.status === 'completed' && hasKnowledgePage(input.subject.id, saved.id)) {
        return { sourceId: saved.id, job: latest, reused: 'completed' };
      }
    }

    const now = new Date().toISOString();
    const job: Job = {
      id: randomUUID(),
      type: 'ingest',
      status: 'pending',
      subjectId: input.subject.id,
      paramsJson: JSON.stringify({
        ...input.jobParams,
        sourceId: saved.id,
        filename: saved.filename,
        subjectId: input.subject.id,
        // 链接型 source 的地址也进 params：取原文失败会回滚 source 行，
        // 重试要靠它重建 source 再重抓（见 POST /api/jobs/[id]/retry）。
        ...(urlIdentity ? { originUrl: urlIdentity.originUrl } : {}),
      }),
      resultJson: null,
      createdAt: now,
      startedAt: null,
      completedAt: null,
      leaseExpiresAt: null,
      heartbeatAt: null,
      attemptCount: 0,
    };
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
    const result = { sourceId: saved.id, job };
    input.transactionHooks?.afterEnqueue?.(sqlite, result);
    return result;
  });

  try {
    return transaction.immediate();
  } catch (error) {
    if (compensation.created) {
      deleteRawSourceFiles(input.subject.slug, urlIdentity ? null : compensation.created.filename, compensation.created.id);
    }
    throw error;
  }
}

export interface PersistUrlSourceOnlyInput {
  subject: Pick<Subject, 'id' | 'slug'>;
  lease: SubjectWriteLease;
  url: string;
  /** 仅供服务端协调器维持跨表事务边界。 */
  transactionHooks?: {
    beforePersist?: (sqlite: ReturnType<typeof getRawDb>) => void;
    afterPersist?: (
      sqlite: ReturnType<typeof getRawDb>,
      result: PersistUrlSourceOnlyResult,
    ) => void;
  };
}

export interface PersistUrlSourceOnlyResult {
  sourceId: string;
  /** 本次是否新建了 source 行（同 URL 复用既有行时为 false）。 */
  created: boolean;
}

/**
 * 只落 URL source 行、不入队 ingest：research-import 取文阶段用。与
 * `persistSourceAndEnqueueIngest` 同样在 IMMEDIATE transaction 内复验 Subject lease，
 * 事务失败时删除本次新建的 sidecar。
 */
export function persistUrlSourceOnly(input: PersistUrlSourceOnlyInput): PersistUrlSourceOnlyResult {
  if (input.lease.subjectId !== input.subject.id) {
    throw new SubjectWriteLeaseError('subject-stale', 'Subject 写 lease 与目标不匹配');
  }
  const sqlite = getRawDb();
  const compensation: { createdSourceId: string | null } = { createdSourceId: null };

  const transaction = sqlite.transaction((): PersistUrlSourceOnlyResult => {
    const row = sqlite.prepare(`
      SELECT slug, maintenance_state, mutation_epoch
      FROM subjects
      WHERE id = ?
    `).get(input.subject.id) as {
      slug: string;
      maintenance_state: string;
      mutation_epoch: number;
    } | undefined;
    if (!row) {
      throw new SubjectWriteLeaseError('subject-not-found', 'Subject 已不存在');
    }
    if (row.slug !== input.subject.slug || row.mutation_epoch !== input.lease.mutationEpoch) {
      throw new SubjectWriteLeaseError('subject-stale', 'Subject 已在抓取期间变更');
    }
    if (row.maintenance_state !== 'active') {
      throw new SubjectWriteLeaseError('subject-maintenance', 'Subject 正在维护，请稍后重试');
    }

    input.transactionHooks?.beforePersist?.(sqlite);
    const saved = saveUrlSource(input.subject, input.url);
    if (saved.created) compensation.createdSourceId = saved.id;
    const result = { sourceId: saved.id, created: saved.created };
    input.transactionHooks?.afterPersist?.(sqlite, result);
    return result;
  });

  try {
    return transaction.immediate();
  } catch (error) {
    if (compensation.createdSourceId) {
      deleteRawSourceFiles(input.subject.slug, null, compensation.createdSourceId);
    }
    throw error;
  }
}

/** 在同一个执行轮次内保存核查快照并登记归属。登记或提交失败时仅清理本次新建的文件。 */
export function persistIngestSnapshots<T>(
  job: Pick<Job, 'id' | 'attemptCount'>,
  subject: Pick<Subject, 'id' | 'slug'>,
  build: (save: (filename: string, content: string, presentation?: SourcePresentation, snapshotUrl?: string) => SavedSourceResult) => T,
): T | undefined {
  const snapshots: SavedSourceResult[] = [];
  let plan: T | undefined;
  try {
    writeForAttempt(job.id, job.attemptCount, () => {
      plan = build((filename, content, presentation, snapshotUrl) => {
        const saved = saveRawSource(subject, filename, content, { presentation, snapshotUrl });
        snapshots.push(saved);
        return saved;
      });
      if (snapshots.length) recordIngestSnapshots(job.id, snapshots);
    });
    return plan;
  } catch (error) {
    for (const saved of snapshots) {
      if (saved.created) deleteRawSourceFiles(subject.slug, saved.filename, saved.id);
    }
    throw error;
  }
}
