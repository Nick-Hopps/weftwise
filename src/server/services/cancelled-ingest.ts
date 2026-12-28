import fs from 'node:fs';
import path from 'node:path';
import type { ResearchRunView, Subject } from '@/lib/contracts';
import { vaultPath } from '../config/env';
import { getRawDb } from '../db/client';
import * as jobs from '../db/repos/jobs-repo';
import * as sources from '../db/repos/sources-repo';
import { deleteCheckpoints, getProgress, previewVersions } from '../db/repos/checkpoints-repo';
import { commitRemovedSourceFiles } from '../git/git-service';
import { deleteSourceAuthGrant } from '../sources/source-auth-grant';
import { acquireSubjectWriteLease } from '../sources/source-ingest-transaction';
import { isUrlKindSource, sourceVaultPaths } from '../sources/source-rollback';
import { isSourceStale, matchesSourceHash } from '../sources/source-staleness';
import { deleteRawSourceFiles, saveUrlSource } from '../sources/source-store';
import { readUrlSourceIngestText } from '../sources/source-reader';
import { createUrlSourceIdentity, readUrlSourceReference } from '../sources/url-source';
import { stageVaultPaths, type StagedVaultPaths } from '../wiki/maintenance-files';
import { recoverPendingOperations } from '../wiki/recovery';
import { acquireVaultLock } from '../wiki/vault-mutex';
import { chunkVersion, fetchedTextHash } from '../sources/preview-version';
import { parseMultiSources, prepareIngest } from './ingest-prep';
import { parseResearchProvenance, resolveRefetchTarget } from './ingest-retry';
import { IngestPageConflictError, resumePageBases } from './ingest-page-turns';
import { retryResearchIngestJob, retryResearchMultiIngestJob } from './research-approval-service';

export class CancelledIngestError extends Error {
  constructor(readonly code: 'not-found' | 'changed' | 'source-unavailable' | 'in-flight' | 'restart-required' | 'page-changed' | 'pdf-changed' | 'source-changed') {
    super(code);
  }
}

/** 只在持有 vault 锁的 IMMEDIATE 事务中调用。锁内复查，防止提交中的旧轮次被重复采集。 */
function readStopped(subject: Subject, id: string, restartAttempt?: number) {
  const db = getRawDb();
  const job = jobs.getJob(id);
  if (!job || job.subjectId !== subject.id) throw new CancelledIngestError('not-found');
  const canResume = restartAttempt === undefined
    ? jobs.isCancelledResult(job.resultJson)
    : !jobs.isCancelledResult(job.resultJson) && job.attemptCount === restartAttempt && !!jobs.ingestRestartReason(job);
  if (job.type !== 'ingest' || job.status !== 'failed' || !canResume
    || db.prepare("SELECT 1 FROM operations WHERE job_id = ? AND status = 'pending'").get(id)) {
    throw new CancelledIngestError('changed');
  }
  const lease = acquireSubjectWriteLease(subject.id);
  const params = JSON.parse(job.paramsJson) as Record<string, unknown>;
  if (params.subjectId !== subject.id) throw new CancelledIngestError('changed');
  const multi = params.sources !== undefined;
  const refs = parseMultiSources(multi ? params.sources : [params]);
  if (!refs) throw new CancelledIngestError('changed');
  return { job, params, lease, refs, multi };
}

/** 已持锁。继续和删除不能替自己解除发布保护，其他写者的临时稿则必须先恢复。 */
async function recoverOtherPublications(subject: Subject, id: string) {
  if (jobs.getJob(id)?.subjectId !== subject.id) throw new CancelledIngestError('not-found');
  if (getRawDb().prepare("SELECT 1 FROM operations WHERE job_id = ? AND status = 'pending'").get(id)) {
    throw new CancelledIngestError('changed');
  }
  await recoverPendingOperations();
}

export async function resumeStoppedIngest(
  subject: Subject, id: string, { allowRestart, acceptSourceChange, restartAttempt }: {
    allowRestart: boolean; acceptSourceChange?: boolean; restartAttempt?: number;
  },
) {
  const release = await acquireVaultLock();
  let created: string | undefined;
  try {
    await recoverOtherPublications(subject, id);
    const db = getRawDb();
    return db.transaction(() => {
      const { job, params, refs, multi } = readStopped(subject, id, restartAttempt);
      if (db.prepare("SELECT 1 FROM operations WHERE job_id = ? AND status = 'applied'").get(id)) {
        throw new CancelledIngestError('changed');
      }
      const provenance = parseResearchProvenance(params.researchProvenance);
      if (params.researchProvenance !== undefined && !provenance) throw new CancelledIngestError('changed');
      // 失败后再取消仍保留原始错误。有些冲突发生在写入页面基准之前，不能只看断点。
      let reason: ReturnType<typeof jobs.ingestRestartReason> = jobs.ingestRestartReason(job);
      const progress = getProgress(id);
      let restart = restartAttempt !== undefined || !!reason || !jobs.isCancelRequested(id) || !progress;
      // 即使已经需要重跑，也须单独核对是否会换用另一轮研究取回的正文。
      const previous = params.resumeSourceVersions;
      const original = multi
        ? previous && typeof previous === 'object'
          ? new Map(Object.entries(previous))
          : progress ? previewVersions(id, true, 'resume') : undefined
        : undefined;
      const fetched = params.fetchedTextHashes as Record<string, unknown> | undefined;
      const versions: Record<string, string> = {};
      let refetchUrl: string | undefined;
      for (const ref of refs) {
        const source = sources.getSource(ref.sourceId);
        if (!source) {
          const target = !multi && resolveRefetchTarget(job, params);
          if (!target) throw new CancelledIngestError('source-unavailable');
          const identity = createUrlSourceIdentity(target.originUrl);
          if (sources.getSourceByIdentity(subject.id, identity.contentHash, identity.filename)) {
            throw new CancelledIngestError('changed');
          }
          refetchUrl = target.originUrl;
          restart = true;
          continue;
        }
        if (source.subjectId !== subject.id || source.filename !== ref.filename || isSourceStale(subject.slug, source)) {
          throw new CancelledIngestError('source-unavailable');
        }
        if (sources.hasOtherSourceJob(source.id, id, true)) throw new CancelledIngestError('in-flight');
        // 单网页每次都会重新抓取，Worker 会清除旧进度。多源研究沿用已取回的正文。
        if (!multi) {
          if (readUrlSourceReference(source)) restart = true;
          else params.resumeContentHash = source.contentHash;
        }
        if (multi) {
          // URL ID 不随网页正文变化。用和 Worker 相同的分块方式核对本次实际输入。
          const text = readUrlSourceIngestText(source.id);
          if (!text) throw new CancelledIngestError('source-unavailable');
          const chunks = prepareIngest([{ ...ref, cleanText: text }]).chunksBySource[source.id];
          versions[source.id] = chunkVersion(chunks);
          const matches = original ? original.get(source.id) === versions[source.id]
            : fetched?.[source.id] === fetchedTextHash(text);
          if (!matches) {
            restart = true;
            reason = 'source-changed';
          }
        }
      }
      if (!restart) {
        try {
          resumePageBases(subject, job);
        } catch (error) {
          if (!(error instanceof IngestPageConflictError)) throw error;
          if (!allowRestart) throw new CancelledIngestError('page-changed');
          restart = true;
        }
      }
      if (restart && (!allowRestart || (multi && reason === 'source-changed' && !acceptSourceChange))) {
        throw new CancelledIngestError(reason ?? 'restart-required');
      }
      if (restart) deleteCheckpoints(id);
      if (multi) {
        params.resumeSourceVersions = versions;
        params.pendingSourceCheck = true;
      } else if (restart) delete params.resumeSourceVersions;
      if (refetchUrl) {
        const saved = saveUrlSource(subject, refetchUrl);
        if (!saved.created) throw new CancelledIngestError('changed');
        created = saved.id;
        params.sourceId = saved.id;
        params.filename = saved.filename;
        delete params.sourceAuthGrantId;
        delete params.rolledBackSourceId;
      }
      // 解除取消与原有 Research 审批、交付恢复共用同一事务。拒绝恢复时仍保持取消。
      db.prepare(`UPDATE jobs SET cancel_requested = 0, result_json = NULL, started_at = NULL,
        completed_at = NULL, heartbeat_at = NULL, lease_expires_at = NULL, params_json = ?
        WHERE id = ?`).run(JSON.stringify(params), id);
      let researchRun: ResearchRunView | undefined;
      if (provenance) {
        const input = { ...provenance, subjectId: subject.id, ingestJobId: id };
        researchRun = ('candidateId' in input
          ? retryResearchIngestJob(input)
          : retryResearchMultiIngestJob(input)).run;
      } else if (!jobs.requeueJob(id)) {
        throw new CancelledIngestError('changed');
      }
      jobs.appendJobEvent(id, 'job:retrying', restart ? 'Restarting ingest' : 'Resuming ingest from checkpoint',
        { manual: true, restart });
      return { jobId: id, researchRun };
    }).immediate();
  } catch (error) {
    if (created) deleteRawSourceFiles(subject.slug, null, created);
    throw error;
  } finally {
    release();
  }
}

export async function deleteCancelledIngest(subject: Subject, id: string) {
  const release = await acquireVaultLock();
  let staged: StagedVaultPaths | undefined;
  try {
    const db = getRawDb();
    await recoverOtherPublications(subject, id);
    const result = db.transaction(() => {
      const { params, refs, lease } = readStopped(subject, id);
      // 已落盘但还未随 Wiki 提交的核查快照也属于本任务。值为 null 的外部原件仅被引用。
      if (params.webSnapshots && typeof params.webSnapshots === 'object') {
        for (const [sourceId, filename] of Object.entries(params.webSnapshots)) {
          if (typeof filename === 'string') refs.push({ sourceId, filename });
        }
      }
      const files: string[] = [];
      const removed: string[] = [];
      for (const ref of refs) {
        const source = sources.getSource(ref.sourceId);
        if (!source || source.subjectId !== subject.id || source.filename !== ref.filename
          || !sources.isExclusiveIngestSource(source, id)) continue;
        // 旧平铺 raw 可能被其他主题共用。路径异常、被替换或手工修改过的原件保留。
        if ([source.id, source.filename].some(name => path.basename(name) !== name || name === '..' || name === '.')) {
          continue;
        }
        const paths = sourceVaultPaths(subject.slug, source);
        if (paths.some(file => {
          const target = vaultPath(file);
          const stat = fs.lstatSync(target, { throwIfNoEntry: false });
          return stat && (!stat.isFile() || fs.realpathSync(target) !== path.join(fs.realpathSync(vaultPath()), file));
        })) continue;
        // 历史快照即使有 originUrl 也可能实际持有 raw，直接核查拟删除的文件。
        if (!isUrlKindSource(source)) {
          const raw = vaultPath(paths[0]);
          if (fs.existsSync(raw) && !matchesSourceHash(fs.readFileSync(raw), source.contentHash)) continue;
        }
        files.push(...paths);
        removed.push(source.id);
        sources.deleteSource(source.id);
      }
      deleteCheckpoints(id);
      db.prepare('DELETE FROM job_events WHERE job_id = ?').run(id);
      db.prepare("UPDATE research_candidate_ingests SET ingest_job_id = NULL WHERE ingest_job_id = ? AND status = 'failed'").run(id);
      db.prepare('DELETE FROM jobs WHERE id = ?').run(id);
      if (files.length) {
        staged = stageVaultPaths(files.map(file => vaultPath(file)), {
          markerSubjectId: subject.id, expectedEpoch: lease.mutationEpoch, subjectIds: [subject.id], deletedJobId: id,
        });
        commitRemovedSourceFiles(files, `[subject:${subject.slug}] Remove cancelled ingest sources`);
      }
      return { removed, grantId: params.sourceAuthGrantId };
    }).immediate();
    staged?.discard();
    if (typeof result.grantId === 'string') {
      try { deleteSourceAuthGrant(result.grantId); } catch { /* 到期清理兜底。 */ }
    }
    return { deleted: true, removedSourceIds: result.removed };
  } catch (error) {
    staged?.restore();
    throw error;
  } finally {
    release();
  }
}
