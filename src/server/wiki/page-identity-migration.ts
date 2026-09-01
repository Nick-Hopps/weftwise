import { getRawDb } from '../db/client';
import { parseWikiPath } from './page-identity';
import type { ChangesetEntry } from '@/lib/contracts';

export interface PageIdentityMove {
  fromSlug: string;
  toSlug: string;
}

/** 从 changeset create marker 提取同 Subject 页面身份迁移。 */
export function collectPageIdentityMoves(
  subjectSlug: string,
  entries: readonly ChangesetEntry[],
): PageIdentityMove[] {
  const moves: PageIdentityMove[] = [];
  for (const entry of entries) {
    if (entry.auxiliary || entry.action !== 'create' || !entry.movedFromPath) continue;
    const from = parseWikiPath(entry.movedFromPath);
    const to = parseWikiPath(entry.path);
    if (!from || !to || from.subjectSlug !== subjectSlug || to.subjectSlug !== subjectSlug) {
      throw new Error('Page identity move must stay inside the changeset subject.');
    }
    moves.push({ fromSlug: from.slug, toSlug: to.slug });
  }
  return moves;
}

/**
 * 幂等迁移可保留的 slug-keyed 派生状态。INSERT…SELECT 在来源已迁走时零行，
 * 因而 recovery 重跑不会覆盖/删除目标状态。
 */
export function migratePageIdentityCaches(
  subjectId: string,
  move: PageIdentityMove,
): void {
  if (move.fromSlug === move.toSlug) return;
  const sqlite = getRawDb();
  const { fromSlug, toSlug } = move;

  sqlite.prepare(`
    INSERT OR IGNORE INTO page_sources (subject_id, page_slug, source_id)
    SELECT subject_id, ?, source_id FROM page_sources
    WHERE subject_id = ? AND page_slug = ?
  `).run(toSlug, subjectId, fromSlug);
  sqlite.prepare(
    `DELETE FROM page_sources WHERE subject_id = ? AND page_slug = ?`,
  ).run(subjectId, fromSlug);

  sqlite.prepare(`
    INSERT OR REPLACE INTO page_embeddings
      (subject_id, slug, model, content_hash, dim, vector, updated_at)
    SELECT subject_id, ?, model, content_hash, dim, vector, updated_at
    FROM page_embeddings WHERE subject_id = ? AND slug = ?
  `).run(toSlug, subjectId, fromSlug);
  sqlite.prepare(
    `DELETE FROM page_embeddings WHERE subject_id = ? AND slug = ?`,
  ).run(subjectId, fromSlug);

  sqlite.prepare(`
    INSERT OR REPLACE INTO page_maturity
      (subject_id, slug, passes, last_enriched_at, interval_days, next_due_at, state, priority, updated_at)
    SELECT subject_id, ?, passes, last_enriched_at, interval_days, next_due_at, state, priority, updated_at
    FROM page_maturity WHERE subject_id = ? AND slug = ?
  `).run(toSlug, subjectId, fromSlug);
  sqlite.prepare(
    `DELETE FROM page_maturity WHERE subject_id = ? AND slug = ?`,
  ).run(subjectId, fromSlug);

  sqlite.prepare(`
    INSERT OR REPLACE INTO page_renditions
      (subject_id, slug, canonical_hash, profile_version, rendered_md, model, updated_at,
       known_concepts_json)
    SELECT subject_id, ?, canonical_hash, profile_version, rendered_md, model, updated_at,
           known_concepts_json
    FROM page_renditions WHERE subject_id = ? AND slug = ?
  `).run(toSlug, subjectId, fromSlug);
  sqlite.prepare(
    `DELETE FROM page_renditions WHERE subject_id = ? AND slug = ?`,
  ).run(subjectId, fromSlug);

  sqlite.prepare(`
    UPDATE page_rendition_assets SET slug = ?
    WHERE subject_id = ? AND slug = ?
  `).run(toSlug, subjectId, fromSlug);

  // 掌握度证据（append-only，slug 非主键的一部分，直接改列即可）。必须在
  // indexTouchedPages 之前跑——否则旧 slug 的文件已消失，索引器会先把证据当删页清掉。
  // 调用方（wiki-transaction）已保证这个顺序。
  sqlite.prepare(`
    UPDATE page_evidence SET slug = ?
    WHERE subject_id = ? AND slug = ?
  `).run(toSlug, subjectId, fromSlug);

  // 深入解释卡片（P2）：同 page_evidence——slug 非主键，直接改列；同样必须先于
  // indexTouchedPages，否则索引器会把卡片当删页清掉。
  sqlite.prepare(`
    UPDATE explain_cards SET page_slug = ?
    WHERE subject_id = ? AND page_slug = ?
  `).run(toSlug, subjectId, fromSlug);
}
