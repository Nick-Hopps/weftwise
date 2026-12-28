import { and, eq, isNull } from 'drizzle-orm';
import { getDb, getRawDb } from '../client';
import { sources, pageSources, pages } from '../schema';
import type { Source, SubjectId } from '@/lib/contracts';

export function upsertSource(source: Source): Source {
  const db = getDb();
  db
    .insert(sources)
    .values({
      id: source.id,
      subjectId: source.subjectId,
      filename: source.filename,
      contentHash: source.contentHash,
      parsedAt: source.parsedAt,
      metadataJson: source.metadataJson,
    })
    .onConflictDoUpdate({
      target: sources.id,
      set: {
        subjectId: source.subjectId,
        filename: source.filename,
        contentHash: source.contentHash,
        parsedAt: source.parsedAt,
        metadataJson: source.metadataJson,
      },
    })
    .run();
  return source;
}

export function getSource(id: string): Source | null {
  const db = getDb();
  const row = db.select().from(sources).where(eq(sources.id, id)).get();
  return row ? rowToSource(row) : null;
}

/**
 * 有悬空关系也不能把来源当作可删除。只返回当前主题确实存在的页面。
 */
export function sourceReferences(subjectId: SubjectId, sourceId: string) {
  const links = getDb()
    .select({ slug: pages.slug, title: pages.title })
    .from(pageSources)
    .leftJoin(
      pages,
      and(
        eq(pageSources.pageSlug, pages.slug),
        eq(pageSources.subjectId, pages.subjectId),
        eq(pages.subjectId, subjectId),
      ),
    )
    .where(eq(pageSources.sourceId, sourceId))
    .orderBy(pages.title)
    .all();
  return {
    unreferenced: links.length === 0,
    pages: links.flatMap(({ slug, title }) => (slug ? [{ slug, title: title || slug }] : [])),
  };
}

/** All ingested source documents for a subject, newest first. */
export function listSourcesForSubject(subjectId: SubjectId): Source[] {
  const db = getDb();
  const rows = db
    .select()
    .from(sources)
    .where(eq(sources.subjectId, subjectId))
    .all();
  return rows
    .map(rowToSource)
    .sort((a, b) => (b.parsedAt ?? '').localeCompare(a.parsedAt ?? ''));
}

export function getSourceByFilename(
  subjectId: SubjectId,
  filename: string
): Source | null {
  const db = getDb();
  const row = db
    .select()
    .from(sources)
    .where(and(eq(sources.subjectId, subjectId), eq(sources.filename, filename)))
    .get();
  return row ? rowToSource(row) : null;
}

/** 同一内容可能以不同原名上传，也可能保存为带版本号的文件。 */
export function listSourcesByHash(subjectId: SubjectId, hash: string): Source[] {
  return getDb().select().from(sources)
    .where(and(eq(sources.subjectId, subjectId), eq(sources.contentHash, hash)))
    .all().map(rowToSource);
}

export function hasKnowledgePage(subjectId: SubjectId, sourceId: string): boolean {
  return !!getRawDb().prepare(`
    SELECT 1 FROM page_sources ps JOIN pages p
      ON p.subject_id = ps.subject_id AND p.slug = ps.page_slug
    WHERE ps.subject_id = ? AND ps.source_id = ? AND p.slug NOT IN ('index', 'log')
      AND NOT EXISTS (SELECT 1 FROM json_each(p.tags) WHERE value = 'meta')
    LIMIT 1
  `).get(subjectId, sourceId);
}

export function getSourceByHash(
  subjectId: SubjectId,
  hash: string
): Source | null {
  const db = getDb();
  const row = db
    .select()
    .from(sources)
    .where(and(eq(sources.subjectId, subjectId), eq(sources.contentHash, hash)))
    .get();
  return row ? rowToSource(row) : null;
}

/** source 组合唯一身份的精确查询；写入去重不得只按 hash 猜测 filename。 */
export function getSourceByIdentity(
  subjectId: SubjectId,
  contentHash: string,
  filename: string,
): Source | null {
  const db = getDb();
  const row = db
    .select()
    .from(sources)
    .where(and(
      eq(sources.subjectId, subjectId),
      eq(sources.contentHash, contentHash),
      eq(sources.filename, filename),
    ))
    .get();
  return row ? rowToSource(row) : null;
}

/**
 * 依赖 `(subject_id, content_hash, filename)` 唯一索引收敛并发写入。
 * loser 返回 winner，调用方据此删除自己已创建的 sidecar。
 */
export function insertSourceOrGetWinner(source: Source): {
  source: Source;
  inserted: boolean;
} {
  const sqlite = getRawDb();
  const result = sqlite.prepare(`
    INSERT OR IGNORE INTO sources (
      id, subject_id, filename, content_hash, parsed_at, metadata_json
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    source.id,
    source.subjectId,
    source.filename,
    source.contentHash,
    source.parsedAt,
    source.metadataJson,
  );

  if (result.changes === 1) return { source, inserted: true };
  const winner = getSourceByIdentity(
    source.subjectId,
    source.contentHash,
    source.filename,
  );
  if (!winner) {
    throw new Error('Source 唯一冲突后未找到 canonical winner');
  }
  return { source: winner, inserted: false };
}

/** 并发 loser sidecar 删除失败时持久化精确补偿记录，由 DB 启动维护重试。 */
export function recordSourceSidecarCleanup(input: {
  loserId: string;
  winnerId: string;
  subjectSlug: string;
  filename: string;
}): void {
  const sqlite = getRawDb();
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS source_dedup_cleanup (
      loser_id TEXT PRIMARY KEY NOT NULL,
      winner_id TEXT NOT NULL,
      subject_slug TEXT NOT NULL,
      filename TEXT NOT NULL
    )
  `);
  sqlite.prepare(`
    INSERT INTO source_dedup_cleanup (
      loser_id, winner_id, subject_slug, filename
    ) VALUES (?, ?, ?, ?)
    ON CONFLICT(loser_id) DO UPDATE SET
      winner_id = excluded.winner_id,
      subject_slug = excluded.subject_slug,
      filename = excluded.filename
  `).run(input.loserId, input.winnerId, input.subjectSlug, input.filename);
}

export function getSourcesForPage(
  subjectId: SubjectId,
  pageSlug: string
): Source[] {
  const db = getDb();
  // 单条 JOIN 取本页关联的所有源（替代逐条 getSource 的 N+1）；
  // 悬空链接（source 已删）经 innerJoin 自然剔除，与旧实现的 if (source) 跳过一致。
  const rows = db
    .select({
      id: sources.id,
      subjectId: sources.subjectId,
      filename: sources.filename,
      contentHash: sources.contentHash,
      parsedAt: sources.parsedAt,
      metadataJson: sources.metadataJson,
    })
    .from(pageSources)
    .innerJoin(sources, and(eq(sources.id, pageSources.sourceId), eq(sources.subjectId, pageSources.subjectId)))
    .where(
      and(eq(pageSources.subjectId, subjectId), eq(pageSources.pageSlug, pageSlug))
    )
    .all();

  return rows.map(rowToSource);
}

export interface PageSourceIntegrityRow {
  subjectId: SubjectId;
  pageSlug: string;
  sourceId: string;
  pageExists: boolean;
  sourceSubjectId: SubjectId | null;
}

/** 定向返回 page_sources 的两端存在性；保留悬空行供写后校验报告。 */
export function listPageSourceIntegrityRows(
  subjectId: SubjectId,
  pageSlugs: string[],
): PageSourceIntegrityRow[] {
  const uniqueSlugs = [...new Set(pageSlugs)];
  if (uniqueSlugs.length === 0) return [];

  const placeholders = uniqueSlugs.map(() => '?').join(', ');
  const rows = getRawDb()
    .prepare(
      `SELECT ps.subject_id, ps.page_slug, ps.source_id,
              CASE WHEN p.slug IS NULL THEN 0 ELSE 1 END AS page_exists,
              s.subject_id AS source_subject_id
       FROM page_sources ps
       LEFT JOIN pages p
         ON p.subject_id = ps.subject_id AND p.slug = ps.page_slug
       LEFT JOIN sources s ON s.id = ps.source_id
       WHERE ps.subject_id = ? AND ps.page_slug IN (${placeholders})
       ORDER BY ps.page_slug ASC, ps.source_id ASC`,
    )
    .all(subjectId, ...uniqueSlugs) as Array<{
      subject_id: string;
      page_slug: string;
      source_id: string;
      page_exists: number;
      source_subject_id: string | null;
    }>;

  return rows.map((row) => ({
    subjectId: row.subject_id,
    pageSlug: row.page_slug,
    sourceId: row.source_id,
    pageExists: row.page_exists === 1,
    sourceSubjectId: row.source_subject_id,
  }));
}

/**
 * Link a page to a source. Returns `true` when a new row was actually
 * inserted, `false` when the (subject, page, source) triple already existed
 * (composite PK conflict, silently ignored) — callers use this to know
 * whether the link needs compensating on rollback.
 */
export function linkPageSource(
  subjectId: SubjectId,
  pageSlug: string,
  sourceId: string
): boolean {
  const db = getDb();
  const result = db
    .insert(pageSources)
    .values({ subjectId, pageSlug, sourceId })
    .onConflictDoNothing()
    .run();
  return result.changes > 0;
}

/** Remove a single (subject, page, source) link — used to compensate a rolled-back changeset. */
export function unlinkPageSource(
  subjectId: SubjectId,
  pageSlug: string,
  sourceId: string
): void {
  const db = getDb();
  db
    .delete(pageSources)
    .where(
      and(
        eq(pageSources.subjectId, subjectId),
        eq(pageSources.pageSlug, pageSlug),
        eq(pageSources.sourceId, sourceId)
      )
    )
    .run();
}

export function unlinkPageSources(subjectId: SubjectId, pageSlug: string): void {
  const db = getDb();
  db
    .delete(pageSources)
    .where(
      and(eq(pageSources.subjectId, subjectId), eq(pageSources.pageSlug, pageSlug))
    )
    .run();
}

/** 本 subject 内没有任何 page_sources 关联的 source（孤儿候选，orphan-source 体检用）。 */
export function listUnreferencedSources(subjectId: SubjectId): Source[] {
  const db = getDb();
  const rows = db
    .select({
      id: sources.id,
      subjectId: sources.subjectId,
      filename: sources.filename,
      contentHash: sources.contentHash,
      parsedAt: sources.parsedAt,
      metadataJson: sources.metadataJson,
    })
    .from(sources)
    .leftJoin(pageSources, eq(pageSources.sourceId, sources.id))
    .where(and(eq(sources.subjectId, subjectId), isNull(pageSources.sourceId)))
    .all();
  return rows.map(rowToSource);
}

// 统一识别单源和多源任务。清理网页、恢复和删除采集必须保护同一批来源。
const referencesSourceSql = `CASE WHEN json_valid(params_json) THEN (
  json_extract(params_json, '$.sourceId') = @sourceId
  OR EXISTS (SELECT 1 FROM json_each(params_json, '$.webSnapshots') WHERE key = @sourceId)
  OR EXISTS (
    SELECT 1 FROM json_each(params_json, '$.sources') item
    WHERE CASE WHEN item.type = 'object' THEN json_extract(item.value, '$.sourceId') END = @sourceId
  )
) END`;

/**
 * 原子删除「零 page_sources 关联」且「没有其他在途或已取消的采集依赖」的 source，返回是否真的删了。
 *
 * 供采集失败回滚使用。两道条件必须与删除同属一条语句：
 *  - 零关联先查后删会留竞态窗口——同一 URL 提交两次时 `saveUrlSource` 复用同一行，
 *    A 抓取成功正要写 `page_sources`、B 抓取失败正好判「零关联」，就会删出悬挂关联行
 *    （`page_sources.source_id` 没有外键，插入不会被拒）；
 *  - 带轮次的普通采集不得清理 Research 已取得的资料。研究导入自身取文失败时仍可回滚自己新建的来源。
 *  - `exceptJobId` 是发起回滚的 job 自己（它此刻当然是 running），同时保护其他在途、已取消待处理的采集。
 */
export function deleteUnusedSourceAtomic(input: {
  sourceId: string;
  subjectId: SubjectId;
  exceptJobId: string;
  attempt?: number;
  researchClaimToken?: string;
}): boolean {
  const db = getRawDb();
  const remove = db.prepare(`
    DELETE FROM sources
    WHERE id = @sourceId AND subject_id = @subjectId
      AND (@attempt IS NULL OR EXISTS (
        SELECT 1 FROM jobs WHERE id = @exceptJobId AND subject_id = @subjectId
          AND status = 'running' AND attempt_count = @attempt AND cancel_requested = 0
      ))
      AND NOT EXISTS (SELECT 1 FROM page_sources WHERE source_id = @sourceId)
      AND (@researchClaimToken IS NULL OR (@attempt IS NOT NULL AND EXISTS (
        SELECT 1 FROM research_candidate_ingests d
        JOIN research_approvals a ON a.id = d.approval_id
        WHERE d.source_id = @sourceId AND d.status = 'fetching' AND d.lease_expires_at > @now
          AND d.claim_token = @researchClaimToken AND a.coordinator_job_id = @exceptJobId
      )))
      AND (@attempt IS NULL OR NOT EXISTS (
        SELECT 1 FROM research_candidate_ingests WHERE source_id = @sourceId
          AND (@researchClaimToken IS NULL OR claim_token IS NOT @researchClaimToken)
      ))
      AND NOT EXISTS (
        SELECT 1 FROM jobs
        WHERE type = 'ingest' AND (status IN ('pending', 'running') OR cancel_requested = 1) AND id <> @exceptJobId
          AND ${referencesSourceSql}
      )
    RETURNING metadata_json
  `);
  return db.transaction(() => {
    const now = new Date().toISOString();
    const deleted = remove.get({
      ...input, attempt: input.attempt ?? null,
      researchClaimToken: input.researchClaimToken ?? null, now,
    }) as { metadata_json: string } | undefined;
    if (!deleted) return false;
    // 文件清理期间可能取消或被接管。删除来源与解除当前候选的引用必须一起提交。
    if (input.researchClaimToken) {
      const detached = db.prepare(`UPDATE research_candidate_ingests SET source_id = NULL, updated_at = ?
        WHERE source_id = ? AND status = 'fetching' AND claim_token = ?`)
        .run(now, input.sourceId, input.researchClaimToken);
      if (detached.changes !== 1) throw new Error('Unexpected Research source owner during rollback');
    } else if (input.attempt !== undefined) {
      // Health 重新采集的旧任务可能未携带 originUrl，优先保留本次删除的 URL 来源地址。
      db.prepare(`UPDATE jobs SET params_json = json_set(params_json, '$.rolledBackSourceId', ?,
          '$.originUrl', COALESCE(json_extract(?, '$.originUrl'), json_extract(params_json, '$.originUrl')))
        WHERE id = ? AND type = 'ingest' AND json_extract(params_json, '$.sourceId') = ?`)
        .run(input.sourceId, deleted.metadata_json, input.exceptJobId, input.sourceId);
    }
    return true;
  }).immediate();
}

/** 删除单个 source 行（调用方负责先确认零关联并清理 raw 文件/sidecar）。 */
export function deleteSource(id: string): void {
  const db = getDb();
  db.delete(sources).where(eq(sources.id, id)).run();
}

function rowToSource(row: typeof sources.$inferSelect): Source {
  return {
    id: row.id,
    subjectId: row.subjectId,
    filename: row.filename,
    contentHash: row.contentHash,
    parsedAt: row.parsedAt ?? null,
    metadataJson: row.metadataJson ?? '{}',
  };
}

/** 重建索引或导入主题后 metadata_json 可能含整本书。SQLite 在取出字段前检查字节数。 */
export function previewSources(
  subjectId: SubjectId,
  scope: { page: string } | { ids: string[] },
  maxBytes: number,
) {
  const page = 'page' in scope;
  const from = page
    ? 'page_sources p JOIN sources s ON p.source_id=s.id AND p.subject_id=s.subject_id'
    : 'json_each(@ids) p JOIN sources s ON s.id=p.value';
  const rows = getRawDb()
    .prepare(
      `
    SELECT s.id, s.filename,
      CASE WHEN octet_length(s.metadata_json) <= @limit THEN s.metadata_json END AS metadataJson
    FROM ${from}
    WHERE s.subject_id=@subjectId ${page ? 'AND p.page_slug=@page' : ''}
    LIMIT 12
  `,
    )
    .all({
      subjectId,
      limit: maxBytes,
      ...(page ? { page: scope.page } : { ids: JSON.stringify(scope.ids.slice(0, 12)) }),
    });
  return rows as { id: string; filename: string; metadataJson: string | null }[];
}

/** 与来源分块共用 writeForAttempt 事务。按任务保存摘要，共享的来源文件可能被再次采集。 */
export function recordIngestChunkVersions(jobId: string, versions: Record<string, string>): void {
  getRawDb().prepare(`
    UPDATE jobs SET params_json = json_remove(
      json_set(params_json, '$.resumeSourceVersions', json(?)), '$.pendingSourceCheck', '$.fetchedTextHashes'
    ) WHERE id = ?
  `)
    .run(JSON.stringify(versions), jobId);
}

/**
 * 与保存核查快照共用 writeForAttempt 事务。在等待 Wiki 提交时仍可取消，
 * 任务必须记住所有引用。采集新建的快照记文件名，复用外部原件只记引用（null）。
 */
export function recordIngestSnapshots(
  jobId: string,
  saved: Array<{ id: string; filename: string; created: boolean }>,
): void {
  const db = getRawDb();
  const previous = db.prepare("SELECT json_extract(params_json, '$.webSnapshots') AS refs FROM jobs WHERE id = ?")
    .get(jobId) as { refs: string | null };
  const refs: Record<string, string | null> = JSON.parse(previous.refs ?? '{}');
  // 若创建者先被删除，最后一个仍在使用它的任务也能正确清理。
  const reused = saved.filter(item => !item.created).map(item => item.id);
  const owned = reused.length === 0 ? [] : db.prepare(`
    SELECT DISTINCT s.key AS id FROM jobs j, json_each(
      CASE WHEN json_valid(j.params_json) THEN j.params_json END, '$.webSnapshots'
    ) s WHERE s.type = 'text' AND s.key IN (SELECT value FROM json_each(?))
  `).all(JSON.stringify(reused)) as { id: string }[];
  const managed = new Set(owned.map(row => row.id));
  for (const item of saved) {
    refs[item.id] ??= item.created || managed.has(item.id) ? item.filename : null;
  }
  db.prepare("UPDATE jobs SET params_json = json_set(params_json, '$.webSnapshots', json(?)) WHERE id = ?")
    .run(JSON.stringify(refs), jobId);
}

/** 必须与继续或删除同在写事务中核对。多来源研究任务把引用保存在 sources[]。 */
export function hasOtherSourceJob(sourceId: string, jobId: string, activeOnly: boolean): boolean {
  return !!getRawDb().prepare(`
    SELECT 1 FROM jobs WHERE id <> @jobId
      AND (@activeOnly = 0 OR status IN ('pending', 'running'))
      AND ${referencesSourceSql}
    LIMIT 1
  `).get({ sourceId, jobId, activeOnly: Number(activeOnly) });
}

/** 任一引用、历史共用 raw 路径或研究交付记录都阻止连带删除。 */
export function isExclusiveIngestSource(source: Source, jobId: string): boolean {
  return !getRawDb().prepare(`
    SELECT 1 WHERE EXISTS (SELECT 1 FROM page_sources WHERE source_id = @id)
      OR EXISTS (SELECT 1 FROM research_candidate_ingests WHERE source_id = @id)
      OR EXISTS (SELECT 1 FROM sources WHERE id <> @id AND subject_id = @subjectId
        AND filename = @filename COLLATE NOCASE)
  `).get({ id: source.id, subjectId: source.subjectId, filename: source.filename })
    && !hasOtherSourceJob(source.id, jobId, false);
}
