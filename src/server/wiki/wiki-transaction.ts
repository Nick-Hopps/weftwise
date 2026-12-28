/**
 * Transactional wiki changeset execution using the Saga pattern.
 *
 * Flow:
 *   createChangeset → validateChangeset → applyChangeset
 *                                             ↓ (on error)
 *                                        rollbackChangeset
 *
 * Subject-aware: every changeset is scoped to exactly one subject. Cross-subject
 * wikilinks are validated against the target subject's pages but never written
 * to a different subject's vault.
 */

import { tryEnqueueSubjectDescription } from '../services/subject-description-enqueue';
import { randomUUID } from 'crypto';
import {
  getVaultHead,
  commitVaultChanges,
  restoreToHead,
  cleanUntrackedPaths,
} from '../git/git-service';
import { writeVaultFiles, deleteVaultFile } from './wiki-store';
import { indexTouchedPages, rebuildPageIndex } from './indexer';
import { validateFrontmatter } from './frontmatter';
import { parseFrontmatter } from './frontmatter';
import { extractWikiLinks } from './wikilinks';
import { buildTitleResolver, projectedPageDirectory } from './title-resolver';
import { getRawDb } from '../db/client';
import { deleteCheckpoint, getIngestPublication, recordIngestPublication } from '../db/repos/checkpoints-repo';
import { unlinkPageSource } from '../db/repos/sources-repo';
import { deleteProgress } from '../db/repos/reading-progress-repo';
import * as pagesRepo from '../db/repos/pages-repo';
import * as subjectsRepo from '../db/repos/subjects-repo';
import { isCanonicalPageSlug, parseWikiPath } from './page-identity';
import { acquireVaultWriteLock } from './vault-mutex';
import {
  collectPageIdentityMoves,
  migratePageIdentityCaches,
} from './page-identity-migration';
import { describeMathStats, normalizeMathDelimitersWithStats } from '@/lib/math-delimiters';
import { createLogger } from '../logging';
import type { Changeset, ChangesetEntry, Subject } from '@/lib/contracts';

const log = createLogger('wiki-transaction');

/**
 * 页面正文的数学定界符归一 —— **落库侧不变量的唯一执行点**。
 *
 * 为什么在这里：阅读页正文走 `selectionBlocks: true`，归一会让透传到 DOM 的块级 offset
 * 与服务端切片的原始正文错位，所以渲染端刻意**不**兜底（`markdown-client.ts` 的门控是
 * `math && !selectionBlocks`）。那条路封死之后，「vault 里不存在渲染管线认不出的定界符」
 * 就只能由写入侧保证，而 `createChangeset` 是 ingest / fix / curate / image-insert /
 * commit-pending / narrow-write / page-ops / history-revert / 手工编辑保存这 13 个写入
 * 调用点的唯一漏斗。绕过它的正文写入只有 Subject ZIP 导入，那条在 `subject-archive.ts`
 * 单独接。真实事故见 `docs/specs/2026-09-15-math-delimiter-write-side-normalization.md`。
 *
 * 归一发生在 `validateChangeset` 之前，故「校验过的」「diff 预览的」「写下去的」是同一份内容。
 *
 * 判据刻意复用 `validateChangeset` 对 entry 的同一套分类（`auxiliary` 标志），而不是自己
 * 正则匹配路径——否则「什么算页面」会有两份定义、各自漂移：
 * - `auxiliary` = source sidecar（JSON，`\(` 在其中是合法转义序列，归一会破坏 `JSON.parse`）
 *   或图片资产，一律不碰；
 * - `delete` 无 content；
 * - `base64` 是二进制资产，双保险。
 */
export function normalizeWikiMarkdownEntries(entries: ChangesetEntry[]): ChangesetEntry[] {
  let changed = false;
  const next = entries.map((entry) => {
    if (
      entry.auxiliary
      || entry.action === 'delete'
      || typeof entry.content !== 'string'
      || entry.contentEncoding === 'base64'
    ) {
      return entry;
    }
    const stats = normalizeMathDelimitersWithStats(entry.content);
    if (stats.text === entry.content) return entry;
    changed = true;
    // 可观测性：这一行是 prompt 加固效果的唯一反馈——模型又吐 `\(…\)` 或又把 `$$` 贴在内容上时
    // 能在 job 日志里看见。两种抖动分开计，各自的 prompt 加固效果才可观察。
    log.warn(`normalized math delimiters on write: ${entry.path} (${describeMathStats(stats)})`);
    return { ...entry, content: stats.text };
  });
  return changed ? next : entries;
}

/**
 * Build an in-memory Changeset object from a list of entries.
 * Does not touch the filesystem or database — use `applyChangeset` for that.
 *
 * 唯一的例外是 `normalizeWikiMarkdownEntries`：entry 内容在这里被归一成 canonical 形态，
 * 之后 validate / diff / apply 看到的都是同一份最终内容。调用方传入的数组与对象不被改写。
 */
export function createChangeset(
  jobId: string,
  subject: Pick<Subject, 'id' | 'slug'>,
  entries: ChangesetEntry[],
  mutationEpoch: number | null = null,
): Changeset {
  return {
    id: randomUUID(),
    jobId,
    subjectId: subject.id,
    subjectSlug: subject.slug,
    mutationEpoch,
    entries: normalizeWikiMarkdownEntries(entries),
    preHead: '',
    postHead: null,
    status: 'pending',
  };
}

/**
 * 同步页面写在读取现状前领取 epoch；reset/delete 即使排在其后，也会在真正
 * apply 时因 epoch 不匹配而拒绝这份旧计划。
 */
export function captureSubjectMutationEpoch(subjectId: string): number {
  const state = getRawDb().prepare(`
    SELECT maintenance_state, mutation_epoch FROM subjects WHERE id = ?
  `).get(subjectId) as {
    maintenance_state: string;
    mutation_epoch: number;
  } | undefined;
  if (!state || state.maintenance_state !== 'active') {
    throw new SubjectMutationUnavailableError(subjectId);
  }
  return state.mutation_epoch;
}

/**
 * Validate a changeset.  Errors block the apply; warnings are surfaced to the
 * caller so they can decide whether to proceed.
 *
 * Cross-subject wikilinks (`[[other-subject:Page]]`) are checked against the
 * referenced subject's page set; missing target subjects yield warnings.
 */
export function validateChangeset(
  changeset: Changeset
): { valid: boolean; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];

  // Verify the subject still exists.
  const subject = subjectsRepo.getById(changeset.subjectId);
  if (!subject) {
    errors.push(`Subject ${changeset.subjectId} no longer exists`);
    return { valid: false, errors, warnings };
  }

  // Verify every changeset path belongs to the changeset's subject.
  for (const entry of changeset.entries) {
    if (!entry.path || entry.path.trim() === '') {
      errors.push(`${entry.action} entry has an empty path`);
      continue;
    }

    if (entry.auxiliary) {
      const escapedSubject = subject.slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (entry.auxiliaryKind === 'asset') {
        const assetPattern = new RegExp(
          `^assets/${escapedSubject}/[A-Za-z0-9][A-Za-z0-9._-]*\\.(?:png|jpe?g|webp)$`,
          'i',
        );
        if (!assetPattern.test(entry.path)) {
          errors.push(`[${entry.path}] Auxiliary asset path is invalid`);
        }
        if (!entry.assetFor || !isCanonicalPageSlug(entry.assetFor)) {
          errors.push(`[${entry.path}] Auxiliary asset must identify a page slug`);
        }
        if (entry.movedFromPath) errors.push(`[${entry.path}] Auxiliary entry cannot carry movedFromPath`);
        if (entry.action !== 'delete' && entry.content !== null) {
          if (entry.contentEncoding !== 'base64' || !/^[A-Za-z0-9+/]*={0,2}$/.test(entry.content)) {
            errors.push(`[${entry.path}] Auxiliary asset must contain base64 content`);
          } else if (Buffer.byteLength(entry.content, 'base64') > 8 * 1024 * 1024) {
            errors.push(`[${entry.path}] Auxiliary asset exceeds 8 MiB`);
          }
        }
        continue;
      }
      if (entry.auxiliaryKind === 'reading-path') {
        if (entry.path !== `.llm-wiki/reading-path/${subject.slug}/order.json`) {
          errors.push(`[${entry.path}] Auxiliary reading-path path is invalid`);
        }
        if (entry.movedFromPath) {
          errors.push(`[${entry.path}] Auxiliary entry cannot carry movedFromPath`);
        }
        continue;
      }
      const sidecarPattern = new RegExp(
        `^\\.llm-wiki/sources/${escapedSubject}/[A-Za-z0-9_-]+\\.json$`,
      );
      if (!sidecarPattern.test(entry.path)) {
        errors.push(`[${entry.path}] Auxiliary path is not an allowed source sidecar`);
      }
      if (entry.movedFromPath) {
        errors.push(`[${entry.path}] Auxiliary entry cannot carry movedFromPath`);
      }
      continue;
    }

    const parts = parseWikiPath(entry.path);
    if (!parts) {
      errors.push(`[${entry.path}] Path is not a valid wiki path`);
      continue;
    }
    if (parts.subjectSlug !== subject.slug) {
      errors.push(
        `[${entry.path}] Path subject "${parts.subjectSlug}" does not match changeset subject "${subject.slug}"`
      );
    }
    if (entry.movedFromPath) {
      if (entry.action !== 'create') {
        errors.push(`[${entry.path}] movedFromPath is only valid on create entries`);
      }
      const from = parseWikiPath(entry.movedFromPath);
      if (!from || from.subjectSlug !== subject.slug || from.slug === parts.slug) {
        errors.push(`[${entry.path}] movedFromPath must be a different page in this subject`);
      } else if (!changeset.entries.some((candidate) => (
        !candidate.auxiliary
        && candidate.action === 'delete'
        && candidate.path === entry.movedFromPath
      ))) {
        errors.push(`[${entry.path}] movedFromPath requires a matching delete entry`);
      }
    }
  }

  // 同一份解析结果用于校验标题和解析正文，避免变更前的旧标题参与链接判断。
  const parsedPages = new Map<ChangesetEntry, ReturnType<typeof parseFrontmatter>>();
  const changes = new Map<string, ReturnType<typeof parseFrontmatter>['data'] | null>();
  for (const entry of changeset.entries) {
    if (entry.auxiliary) {
      if (entry.auxiliaryKind === 'asset') continue;
      if (entry.action !== 'delete' && entry.content !== null) {
        try {
          JSON.parse(entry.content);
        } catch {
          errors.push(`[${entry.path}] Auxiliary ${entry.auxiliaryKind === 'reading-path' ? 'reading-path file' : 'source sidecar'} must contain valid JSON`);
        }
      }
      continue;
    }
    if (!entry.path) continue;
    const path = parseWikiPath(entry.path);
    const local = path?.subjectSlug === subject.slug;
    if (entry.action === 'delete') {
      if (local) changes.set(path.slug, null);
      continue;
    }
    if (entry.content === null || entry.content === undefined) {
      errors.push(`Entry "${entry.path}" has no content for action "${entry.action}"`);
      continue;
    }
    try {
      const parsed = parseFrontmatter(entry.content);
      parsedPages.set(entry, parsed);
      if (local) changes.set(path.slug, parsed.data);
      const result = validateFrontmatter(parsed.data as unknown as Record<string, unknown>);
      if (!result.valid) {
        for (const err of result.errors) {
          errors.push(`[${entry.path}] Frontmatter: ${err}`);
        }
      }
    } catch (err) {
      errors.push(`[${entry.path}] Could not parse frontmatter: ${String(err)}`);
    }
  }

  const { knownSlugs, titleMap } = projectedPageDirectory(subject.id, changes);
  const targetSubjectCache = new Map<string, Subject | null>();
  const resolveSubject = (slug: string): Subject | null => {
    if (targetSubjectCache.has(slug)) return targetSubjectCache.get(slug) ?? null;
    const found = subjectsRepo.getBySlug(slug);
    targetSubjectCache.set(slug, found);
    return found;
  };
  const titleResolver = buildTitleResolver(subject, titleMap, resolveSubject);

  for (const [entry, { body }] of parsedPages) {
    let links;
    try {
      links = extractWikiLinks(body, { currentSubjectSlug: subject.slug, titleResolver });
    } catch (error) {
      errors.push(`[${entry.path}] Could not parse wikilinks: ${String(error)}`);
      continue;
    }
    for (const link of links) {
      const targetSubjectSlug = link.targetSubjectSlug || subject.slug;

      if (targetSubjectSlug === subject.slug) {
        if (!knownSlugs.has(link.target)) {
          warnings.push(`[${entry.path}] Unresolved wikilink: ${link.raw}`);
        }
        continue;
      }

      const targetSubject = resolveSubject(targetSubjectSlug);
      if (!targetSubject) {
        warnings.push(`[${entry.path}] Unknown subject in wikilink: ${link.raw}`);
        continue;
      }
      const exists = pagesRepo.getPageBySlug(targetSubject.id, link.target);
      if (!exists) {
        warnings.push(`[${entry.path}] Unresolved cross-subject wikilink: ${link.raw}`);
      }
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

export interface SourceLinkOps {
  /** 采集的来源关联要跨进程恢复，随索引事务记录实际新增项。 */
  ingest?: boolean;
  /** 每个 source → 其关联的页 slug 列表（多源：ingest 原始源 + 本次核查引用的网页源）。 */
  links: Array<{ sourceId: string; pageSlugs: string[] }>;
  /** 提交前已写入 vault 工作树的额外文件路径（raw 源文件 + sidecar 初始内容）。linkedPages 在提交后补写，供 rebuild 还原来源关联。 */
  extraStagePaths?: string[];
  /** 返回 true 表示本次真正新插入了一行（用于回滚补偿判定，重复 ingest 命中已存在的行时返回 false）。 */
  linkPageSource: (subjectId: string, pageSlug: string, sourceId: string) => boolean;
  updateSourcePageLinks: (sourceId: string, pageSlugs: string[]) => void;
  /** 回滚补偿：删除单条 (subject, page, source) 链接；缺省时回滚不清理 page_sources（兼容旧调用方）。 */
  unlinkPageSource?: (subjectId: string, pageSlug: string, sourceId: string) => void;
  /** sidecar 更新失败时的告警出口；缺省时静默（不影响 changeset 提交）。 */
  onWarning?: (message: string) => void;
}

export interface ApplyChangesetOptions {
  expectedPreHead?: string;
  /** 锁内只在创建 operation 前执行一次。写入后文件版本已经改变，不能像权限检查那样重复断言。 */
  assertBaseVersion?: () => void;
  /** 在持有 vault 锁、创建 operation 和写入文件前做一次取消/权限复核。 */
  assertCanApply?: () => void;
}

export class ActionStalePreviewError extends Error {
  readonly code = 'ACTION_STALE_PREVIEW' as const;

  constructor(
    readonly expectedHead: string,
    readonly actualHead: string,
  ) {
    super('Vault HEAD changed after preview; refresh and approve the new preview.');
    this.name = 'ActionStalePreviewError';
  }
}

export class SubjectMutationUnavailableError extends Error {
  readonly code = 'SUBJECT_MUTATION_UNAVAILABLE' as const;

  constructor(readonly subjectId: string) {
    super('Subject no longer exists or is under maintenance. Refresh before writing.');
    this.name = 'SubjectMutationUnavailableError';
  }
}

export async function applyChangeset(
  changeset: Changeset,
  sourceOps?: SourceLinkOps,
  options: ApplyChangesetOptions = {},
): Promise<Changeset> {
  const release = await acquireVaultWriteLock();

  try {
    options.assertCanApply?.();
    const preHead = await getVaultHead();
    if (options.expectedPreHead !== undefined && options.expectedPreHead !== preHead) {
      throw new ActionStalePreviewError(options.expectedPreHead, preHead);
    }

    const db = getRawDb();
    const subjectState = db.prepare(`
      SELECT maintenance_state, mutation_epoch FROM subjects WHERE id = ?
    `).get(changeset.subjectId) as {
      maintenance_state: string;
      mutation_epoch: number;
    } | undefined;
    if (
      !subjectState
      || subjectState.maintenance_state !== 'active'
      || (
        changeset.mutationEpoch != null
        && subjectState.mutation_epoch !== changeset.mutationEpoch
      )
    ) {
      throw new SubjectMutationUnavailableError(changeset.subjectId);
    }
    const operationId = changeset.id;
    const entriesJson = JSON.stringify(changeset.entries);
    // 执行权复查和写 pending 不得被 requestCancel 插入。只持锁到登记完成，不跨文件或 Git 写入。
    db.transaction(() => {
      options.assertBaseVersion?.();
      db.prepare(`INSERT OR REPLACE INTO operations
        (id, job_id, subject_id, pre_head, post_head, changeset_json, status)
        VALUES (?, ?, ?, ?, NULL, ?, 'pending')`)
        .run(operationId, changeset.jobId, changeset.subjectId, preHead, entriesJson);
    }).immediate();

    const working = { ...changeset, preHead };

    // 本次 apply 期间真正新插入的 (page, source) 对——只有这些才是回滚需要
    // 补偿的行；重复 ingest 命中已存在的行 linkPageSource 会返回 false，
    // 不计入，避免误删预先存在的溯源数据。声明在 try 外层，确保 catch 里
    // 也能拿到（即便在写入这一步之前就失败也传空数组，无副作用）。
    const insertedSourceLinks: Array<{ pageSlug: string; sourceId: string }> = [];

    try {
      const writeEntries: { path: string; content: string; contentEncoding?: 'utf8' | 'base64' }[] = [];
      const deleteEntries: string[] = [];
      for (const entry of working.entries) {
        if (entry.action === 'create' || entry.action === 'update') {
          if (entry.content !== null && entry.content !== undefined) {
            writeEntries.push({ path: entry.path, content: entry.content, contentEncoding: entry.contentEncoding });
          }
        } else if (entry.action === 'delete') {
          deleteEntries.push(entry.path);
        }
      }

      options.assertCanApply?.();
      writeVaultFiles(writeEntries);
      for (const p of deleteEntries) {
        deleteVaultFile(p);
      }

      const touchedSlugs = collectTouchedSlugs(working.subjectSlug, working.entries);
      const identityMoves = collectPageIdentityMoves(working.subjectSlug, working.entries);

      // 移动在旧页失效前已迁走记录。真实删除必须等提交成功，补偿重建无法从 vault 恢复阅读数据。
      const moved = new Set(identityMoves.map(move => move.fromSlug));
      const deleted = collectTouchedSlugs(
        working.subjectSlug,
        working.entries.filter(entry => entry.action === 'delete'),
      ).filter(slug => !moved.has(slug));
      const updateIndex = db.transaction(() => {
        for (const move of identityMoves) {
          migratePageIdentityCaches(working.subjectId, move);
        }
        if (identityMoves.length > 0) rebuildPageIndex();
        if (deleted.length) indexTouchedPages(working.subjectId, touchedSlugs, { deferReadingDeletes: true });
        else indexTouchedPages(working.subjectId, touchedSlugs);

        if (sourceOps) {
          for (const link of sourceOps.links) {
            for (const slug of link.pageSlugs) {
              const inserted = sourceOps.linkPageSource(working.subjectId, slug, link.sourceId);
              if (inserted) {
                insertedSourceLinks.push({ pageSlug: slug, sourceId: link.sourceId });
              }
            }
          }
          if (sourceOps.ingest) {
            recordIngestPublication(working.jobId, working.id, {
              sourceIds: [...new Set(sourceOps.links.map(link => link.sourceId))],
              inserted: insertedSourceLinks,
              extraStagePaths: sourceOps.extraStagePaths,
            });
          }
        }
      });

      // indexTouchedPages 先读主题再写页面。先取得写锁，避免 Web 入队使 WAL 读快照在升级时失效。
      updateIndex.immediate();

      const affectedPaths = working.entries.map((e) => e.path);
      const stagePaths =
        sourceOps?.extraStagePaths && sourceOps.extraStagePaths.length > 0
          ? [...affectedPaths, ...sourceOps.extraStagePaths]
          : affectedPaths;
      options.assertCanApply?.();
      const postHead = await commitVaultChanges(
        `[subject:${working.subjectSlug}] Apply changeset ${working.id} (job: ${working.jobId}) [cs:${working.id}]`,
        stagePaths
      );

      db.transaction(() => {
        for (const slug of deleted) deleteProgress(working.subjectId, slug);
        db.prepare(`UPDATE operations SET post_head = ?, status = 'applied' WHERE id = ?`)
          .run(postHead, operationId);
      })();

      // 提交后才刷新来源文件。任何一个写入失败都留下整份清单，按最新索引幂等补写。
      if (sourceOps) {
        let synced = true;
        for (const link of sourceOps.links) {
          try {
            sourceOps.updateSourcePageLinks(link.sourceId, link.pageSlugs);
          } catch (err) {
            synced = false;
            try {
              sourceOps.onWarning?.(
                `Failed to update source page links for source ${link.sourceId}: ${
                  err instanceof Error ? err.message : String(err)
                }`
              );
            } catch (warningError) {
              log.warn('Could not report a source metadata warning', warningError);
            }
          }
        }
        if (sourceOps.ingest && synced) {
          try {
            deleteCheckpoint(working.jobId, 'publication-links', operationId);
          } catch (error) {
            log.warn('Could not clear a synced source publication', error);
          }
        }
      }

      if (touchedSlugs.length) tryEnqueueSubjectDescription(working.subjectId);
      return { ...working, postHead, status: 'applied' };
    } catch (err) {
      await rollbackChangeset(
        { ...working, preHead },
        {
          ingest: sourceOps?.ingest, insertedSourceLinks,
          unlinkPageSource: sourceOps?.unlinkPageSource, extraStagePaths: sourceOps?.extraStagePaths,
        }
      );
      throw err;
    }
  } finally {
    release();
  }
}

export interface SourceLinkCompensation {
  ingest?: boolean;
  /** 旧版没有逐条新增清单，只能确认已回滚新页的来源。 */
  legacySourceIds?: string[];
  extraStagePaths?: string[];
  /** 本次 apply 期间真正新插入、需要回滚删除的 (page, source) 对。 */
  insertedSourceLinks?: Array<{ pageSlug: string; sourceId: string }>;
  /** 删除单条 (subject, page, source) 链接；缺省时不清理 page_sources（兼容旧调用方/无 sourceOps 场景）。 */
  unlinkPageSource?: (subjectId: string, pageSlug: string, sourceId: string) => void;
}

/**
 * Revert the vault to the changeset's preHead and reindex slugs in the
 * affected subject. Idempotent — calling it multiple times is safe.
 *
 * `compensation` (optional) additionally deletes `page_sources` rows that
 * were newly inserted during the failed apply — pre-existing rows (e.g. a
 * repeat ingest hitting the same page/source pair) are never touched, since
 * only rows `linkPageSource` reported as newly-inserted are tracked here.
 */
export async function rollbackChangeset(
  changeset: Changeset,
  compensation?: SourceLinkCompensation
): Promise<void> {
  const publication = getIngestPublication(changeset.jobId, changeset.id);
  const ingest = !!publication || compensation?.ingest;
  const paths = changeset.entries.map(entry => entry.path);
  if (changeset.preHead) {
    await restoreToHead(changeset.preHead, paths, publication?.extraStagePaths ?? compensation?.extraStagePaths ?? []);
  }

  // 重置索引不删未跟踪文件：本次 create 的新页在首次 commit 前正是
  // 未跟踪状态，必须显式清理，否则文件残留磁盘，且下方重索引会把它写回 DB
  //（等于回滚失效）。preHead 为空（vault 尚无 commit）时同理，所有写入
  // 均为未跟踪文件，清理后即完成回滚。
  try {
    await cleanUntrackedPaths(paths);
  } catch (error) {
    if (ingest) throw error;
    // best effort — 残留文件会在下次 rebuild/lint 中暴露
  }

  try {
    const sqlite = getRawDb();
    const touchedSlugs = collectTouchedSlugs(changeset.subjectSlug, changeset.entries);
    const identityMoves = collectPageIdentityMoves(changeset.subjectSlug, changeset.entries);
    const reindex = sqlite.transaction(() => {
      for (const move of identityMoves.slice().reverse()) {
        migratePageIdentityCaches(changeset.subjectId, {
          fromSlug: move.toSlug,
          toSlug: move.fromSlug,
        });
      }
      if (identityMoves.length > 0) {
        rebuildPageIndex();
        indexTouchedPages(changeset.subjectId, touchedSlugs);
      } else indexTouchedPages(changeset.subjectId, touchedSlugs);
    });
    reindex();
  } catch (error) {
    if (ingest) throw error;
    // best effort
  }

  // 正常失败与重启后的回滚共用同一份新增清单。任一步失败都保留 pending，允许下次恢复。
  if (ingest) {
    const db = getRawDb();
    db.transaction(() => {
      for (const { pageSlug, sourceId } of publication?.inserted ?? compensation?.insertedSourceLinks ?? []) {
        unlinkPageSource(changeset.subjectId, pageSlug, sourceId);
      }
      if (compensation?.legacySourceIds?.length) {
        // 只移除本任务引用且回滚后确实不存在的新页关联。更新页没有旧清单，不能猜测哪些是新增的。
        const created = changeset.entries.filter(entry => entry.action === 'create' && !entry.movedFromPath);
        for (const slug of collectTouchedSlugs(changeset.subjectSlug, created)) {
          if (pagesRepo.getPageBySlug(changeset.subjectId, slug)) continue;
          for (const id of compensation.legacySourceIds) unlinkPageSource(changeset.subjectId, slug, id);
        }
      }
      if (publication) deleteCheckpoint(changeset.jobId, 'publication-links', changeset.id);
      db.prepare("UPDATE operations SET status = 'rolled-back' WHERE id = ?").run(changeset.id);
    }).immediate();
    return;
  }

  if (compensation?.insertedSourceLinks?.length && compensation.unlinkPageSource) {
    for (const { pageSlug, sourceId } of compensation.insertedSourceLinks) {
      try {
        compensation.unlinkPageSource(changeset.subjectId, pageSlug, sourceId);
      } catch {
        // best effort — 残留行会在下次 rebuild/lint 中暴露
      }
    }
  }

  try {
    const sqlite = getRawDb();
    sqlite
      .prepare(`UPDATE operations SET status = ? WHERE id = ?`)
      .run('rolled-back', changeset.id);
  } catch {
    // ignore — operation row may not exist yet
  }
}

export function collectTouchedSlugs(subjectSlug: string, entries: ChangesetEntry[]): string[] {
  const slugs = new Set<string>();
  for (const entry of entries) {
    if (entry.auxiliary) continue;
    const parts = parseWikiPath(entry.path);
    if (!parts) continue;
    if (parts.subjectSlug !== subjectSlug) continue;
    slugs.add(parts.slug);
  }
  return [...slugs];
}
