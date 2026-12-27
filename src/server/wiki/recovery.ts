/**
 * 崩溃恢复：处理 worker 启动时发现的 `status='pending'` operations。
 *
 * 背景：`applyChangeset` 在 git commit 成功之后才把 operation 置为 `applied`
 * （见 wiki-transaction.ts）。若进程在 commit 与状态落库之间崩溃，operation
 * 会停留在 `pending`，但 vault 里的变更其实已经成功提交。这种情况下不能像
 * 常规失败那样 `rollbackChangeset(preHead)`——那会把已经落地的变更连同之后
 * 别的提交一起 reset --hard 掉，静默丢数据。
 *
 * 判定依据：`commitVaultChanges` 会在 commit message 末尾追加确定性标记
 * `[cs:<changesetId>]`。恢复时在 `preHead..HEAD` 提交范围内查找该标记
 * （并发调度下崩溃后可能已有其他任务正常提交，本 changeset 的提交未必是
 * HEAD，只看 HEAD 会误判成分支 3）：
 *
 *   1. 范围内找到标记提交 → 已经提交成功，只是状态没落库
 *      → **前滚**：postHead=该提交哈希、置 applied、幂等重跑 indexTouchedPages。
 *   2. 没找到，且 HEAD === preHead（vault 没有变化，commit 从未发生）
 *      → 按现状**回滚**（rollbackChangeset）。
 *   3. 没找到，且 HEAD !== preHead（本 changeset 的 commit 未落地，但之后
 *      已有其他提交落在它前面）→ 不能再 `restoreToHead`，
 *      否则会把后续提交一起冲掉。只把该 operation 标成终态并记录告警，
 *      交由人工/lint 事后核查。
 */

import { getVaultHead, findCommitWithMarker } from '../git/git-service';
import { getRawDb } from '../db/client';
import { getJob } from '../db/repos/jobs-repo';
import {
  deleteCheckpoint, getIngestPublication, incompleteSourcePublications, recordIngestPublication,
} from '../db/repos/checkpoints-repo';
import { refreshSourcePageLinks } from '../sources/source-store';
import * as operationsRepo from '../db/repos/operations-repo';
import * as subjectsRepo from '../db/repos/subjects-repo';
import { indexTouchedPages, rebuildPageIndex } from './indexer';
import { rollbackChangeset, collectTouchedSlugs } from './wiki-transaction';
import { createLogger } from '../logging';
import type { Changeset } from '@/lib/contracts';
import {
  collectPageIdentityMoves,
  migratePageIdentityCaches,
} from './page-identity-migration';

const log = createLogger('wiki-recovery');

export type RecoveryOutcome = 'rolled-forward' | 'rolled-back' | 'orphaned';

/** 调用方已持有 vault 锁。普通写者可能早于 Worker 心跳过期取得锁，不能让它越过未决发布。 */
export async function recoverPendingOperations() {
  const db = getRawDb();
  const pending = db.prepare("SELECT id FROM operations WHERE status = 'pending'").all() as { id: string }[];
  for (const { id } of pending) {
    const outcome = await recoverLockedOperation(id);
    log.info(`Recovered pending operation ${id}: ${outcome}`);
  }
  if (pending.length && db.prepare("SELECT 1 FROM operations WHERE status = 'pending' LIMIT 1").get()) {
    throw new Error('Pending operation 恢复未完成，无法继续写入');
  }
  // 先撤销未提交的来源关联，才可用当前索引补写其他任务的来源文件。
  for (const op of incompleteSourcePublications()) restorePublicationLinks(op);
}

export function restorePublicationLinks(
  op: Pick<Changeset, 'jobId' | 'id' | 'subjectId'>,
  legacyIds: string[] = [],
) {
  const publication = getIngestPublication(op.jobId, op.id);
  const sourceIds = publication?.sourceIds ?? [...new Set(legacyIds)];
  if (!publication && !sourceIds.length) return;
  try {
    for (const sourceId of sourceIds) refreshSourcePageLinks(op.subjectId, sourceId);
    if (publication) deleteCheckpoint(op.jobId, 'publication-links', op.id);
  } catch (error) {
    // 不可写的单个来源不能阻塞其他提交，未消费的清单仍阻止从旧文件重建。
    if (!publication) recordIngestPublication(op.jobId, op.id, { sourceIds, inserted: [] });
    log.warn(`Could not restore source links for operation ${op.id}`, error);
  }
}

/** 启动恢复与轮询恢复共用。调用方先拿 vault 锁，再读取仍在 pending 的操作。 */
export async function recoverLockedOperation(id: string): Promise<RecoveryOutcome> {
  const op = operationsRepo.getById(id);
  if (!op || op.status !== 'pending') throw new Error(`Operation ${id} is no longer pending`);
  if (!op.preHead) {
    getRawDb().prepare("UPDATE operations SET status = 'rolled-back' WHERE id = ?").run(id);
    log.warn(`Marked pre-write operation ${id} as rolled-back (missing pre_head)`);
    return 'rolled-back';
  }
  const subject = op.subjectId ? subjectsRepo.getById(op.subjectId) : null;
  if (!subject) throw new Error(`Cannot recover operation ${id}: subject ${op.subjectId} no longer exists`);
  return recoverPendingOperation({
    id, jobId: op.jobId, subjectId: subject.id, subjectSlug: subject.slug,
    entries: JSON.parse(op.changesetJson), preHead: op.preHead, postHead: op.postHead, status: 'pending',
  });
}

/** 旧版只把核查快照记在任务参数里。复用的快照也会暂存，null 表示没有删除权。 */
function legacySnapshotPaths({ jobId, subjectId, subjectSlug }: Changeset): string[] {
  const snapshots = getRawDb().prepare(`
    SELECT s.id, s.filename FROM jobs j
    JOIN json_each(CASE WHEN json_valid(j.params_json) THEN j.params_json END, '$.webSnapshots') ref
    JOIN sources s ON s.id = ref.key AND s.subject_id = j.subject_id
    WHERE j.id = ? AND j.subject_id = ? AND j.type = 'ingest'
      AND (ref.type = 'null' OR ref.value = s.filename)
  `).all(jobId, subjectId) as { id: string; filename: string }[];
  return snapshots.flatMap(({ id, filename }) => {
    if ([id, filename].some(name => !name || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || name.includes('\0'))) return [];
    return [`raw/${subjectSlug}/${filename}`, `.llm-wiki/sources/${subjectSlug}/${id}.json`];
  });
}

function changesetMarker(changesetId: string): string {
  return `[cs:${changesetId}]`;
}

/**
 * 恢复单个 pending operation。幂等——重复调用安全。
 */
export async function recoverPendingOperation(
  changeset: Changeset
): Promise<RecoveryOutcome> {
  const marker = changesetMarker(changeset.id);
  // 在 preHead..HEAD 范围内找标记提交（preHead 为空则查全部 log）——并发
  // 调度下本 changeset 的提交可能已被后续提交盖过，不能只看 HEAD。
  const markedSha = await findCommitWithMarker(
    marker,
    changeset.preHead || undefined
  );

  if (markedSha) {
    // 分支 1：commit 已成功，只是 applied 状态没来得及落库 → 前滚。
    const db = getRawDb();

    try {
      const touchedSlugs = collectTouchedSlugs(changeset.subjectSlug, changeset.entries);
      const identityMoves = collectPageIdentityMoves(changeset.subjectSlug, changeset.entries);
      const reindex = db.transaction(() => {
        for (const move of identityMoves) {
          migratePageIdentityCaches(changeset.subjectId, move);
        }
        if (identityMoves.length > 0) {
          rebuildPageIndex();
          indexTouchedPages(changeset.subjectId, touchedSlugs);
        } else indexTouchedPages(changeset.subjectId, touchedSlugs);
      });
      reindex();
    } catch (err) {
      log.warn(
        `Roll-forward reindex failed for operation ${changeset.id}, DB/vault may be temporarily inconsistent`,
        err
      );
    }

    // 旧版本可能残留多个未决操作。等其他操作撤销临时关联后，在恢复末尾统一补写。
    if (!db.prepare("SELECT 1 FROM operations WHERE status = 'pending' AND id <> ? LIMIT 1").get(changeset.id)) {
      restorePublicationLinks(changeset);
    }
    db
      .prepare(`UPDATE operations SET post_head = ?, status = 'applied' WHERE id = ?`)
      .run(markedSha, changeset.id);

    log.info(`Rolled forward operation ${changeset.id} (commit already applied at ${markedSha})`);
    return 'rolled-forward';
  }

  const headSha = await getVaultHead();
  if (headSha === changeset.preHead) {
    // 分支 2：commit 从未真正发生（或没有留下痕迹），vault 仍在 preHead → 常规回滚。
    const job = getJob(changeset.jobId);
    if (job?.type === 'ingest' && job.subjectId === changeset.subjectId
      && !getIngestPublication(changeset.jobId, changeset.id)) {
      const params = JSON.parse(job.paramsJson);
      const refs = Array.isArray(params.sources) ? params.sources : [params];
      await rollbackChangeset(changeset, {
        ingest: true,
        extraStagePaths: legacySnapshotPaths(changeset),
        legacySourceIds: [
          ...refs.flatMap((ref: { sourceId?: string }) => typeof ref?.sourceId === 'string' ? [ref.sourceId] : []),
          ...Object.keys(params.webSnapshots ?? {}),
        ],
      });
    } else {
      await rollbackChangeset(changeset);
    }
    return 'rolled-back';
  }

  // 分支 3：范围内没有本 changeset 的标记，且 HEAD 已不等于 preHead ——
  // 说明本 commit 未落地但之后已有别的提交落在它前面。restoreToHead
  // 会把那些提交一并冲掉，绝不能做。只标终态+告警。
  try {
    getRawDb()
      .prepare(`UPDATE operations SET status = 'rolled-back' WHERE id = ?`)
      .run(changeset.id);
  } catch (err) {
    log.error(`Failed to mark orphaned operation ${changeset.id} as terminal`, err);
  }

  log.warn(
    `Operation ${changeset.id} left in an indeterminate state: no commit tagged ${marker} ` +
      `found in ${changeset.preHead || '(root)'}..HEAD, and HEAD (${headSha}) has moved past ` +
      `preHead (${changeset.preHead}) — skipping restoreToHead to avoid discarding later commits. ` +
      `Marked as rolled-back without touching the vault; please audit manually.`
  );
  return 'orphaned';
}
