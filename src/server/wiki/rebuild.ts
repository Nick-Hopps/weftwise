/**
 * Full database rebuild from the vault on disk.
 *
 * Use this when the SQLite database is missing, corrupt, or out of sync
 * with the vault contents.
 */

import fs from 'fs';
import path from 'path';
import { rebuildPageIndex } from './indexer';
import { vaultPath } from '../config/env';
import { pruneMissingProgress } from '../db/repos/reading-progress-repo';
import { getRawDb } from '../db/client';
import { incompleteSourcePublications } from '../db/repos/checkpoints-repo';
import * as sourcesRepo from '../db/repos/sources-repo';
import { sourceMetadataForIndex } from '../sources/source-presentation';
import * as subjectsRepo from '../db/repos/subjects-repo';
import { assertCanonicalPageSlug, GENERAL_SUBJECT_SLUG } from './page-identity';
import type { Source, SubjectId } from '@/lib/contracts';

export interface RebuildStats {
  pagesIndexed: number;
  linksFound: number;
  sourcesFound: number;
  pageSourceLinksRestored: number;
}

/**
 * Restore source records and page_sources linkages from the JSON sidecars in
 * `vault/.llm-wiki/sources/<subject-slug>/*.json`. Falls back to the legacy
 * flat layout `vault/.llm-wiki/sources/*.json`, attributing sources to the
 * `general` subject.
 */
function restoreSourcesFromSidecars(): {
  sourcesFound: number;
  pageSourceLinksRestored: number;
} {
  let sourcesFound = 0;
  let pageSourceLinksRestored = 0;
  const sourcesRoot = vaultPath('.llm-wiki', 'sources');
  if (!fs.existsSync(sourcesRoot)) {
    return { sourcesFound, pageSourceLinksRestored };
  }

  const generalSubject = subjectsRepo.getBySlug(GENERAL_SUBJECT_SLUG);

  function restoreFile(filePath: string, subjectId: SubjectId): void {
    try {
      const raw = fs.readFileSync(filePath, 'utf-8');
      const data = JSON.parse(raw) as Source & { linkedPages?: string[] };
      sourcesRepo.upsertSource({
        id: data.id,
        subjectId,
        filename: data.filename,
        contentHash: data.contentHash,
        parsedAt: data.parsedAt ?? null,
        metadataJson: data.metadataJson ?? sourceMetadataForIndex(data),
      });
      sourcesFound++;

      if (Array.isArray(data.linkedPages)) {
        for (const pageSlug of data.linkedPages) {
          sourcesRepo.linkPageSource(subjectId, pageSlug, data.id);
          pageSourceLinksRestored++;
        }
      }
    } catch {
      // skip malformed sidecar
    }
  }

  // Subject-scoped subdirectories
  for (const entry of fs.readdirSync(sourcesRoot, { withFileTypes: true })) {
    const fullPath = path.join(sourcesRoot, entry.name);
    if (entry.isDirectory()) {
      const subject = subjectsRepo.getBySlug(entry.name);
      if (!subject) continue;
      const files = fs.readdirSync(fullPath).filter((f) => f.endsWith('.json'));
      for (const file of files) {
        restoreFile(path.join(fullPath, file), subject.id);
      }
    } else if (entry.isFile() && entry.name.endsWith('.json') && generalSubject) {
      // legacy flat layout — attribute to general
      restoreFile(fullPath, generalSubject.id);
    }
  }

  return { sourcesFound, pageSourceLinksRestored };
}

/** 扫描器把目录缺失当作空结果。已有阅读记录时必须能区分挂载丢失和单篇文章删除。 */
function checkReadingRoots(subjects: string[]): void {
  if (!subjects.length) return;
  const entries = fs.readdirSync(vaultPath('wiki'), { withFileTypes: true });
  const folders = new Set(entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name));
  // 只有新式主题目录能产生阅读记录。旧库扁平文件仍可导入，不能证明 general 目录已挂载。
  for (const slug of subjects) {
    if (folders.has(slug)) continue;
    throw new Error(`Missing wiki/${slug}. Verify VAULT_PATH and the vault mount before rebuilding.`);
  }
}

/** 目录短暂不可见会造成空扫描。对拟删除的阅读记录反查实际文件，不能只看前后目录。 */
function verifyMissingPages(): void {
  const candidates = getRawDb().prepare(`
    SELECT s.slug AS subject, r.slug FROM page_reading_progress r
    JOIN subjects s ON s.id = r.subject_id
    WHERE NOT EXISTS (SELECT 1 FROM pages p WHERE p.subject_id = r.subject_id AND p.slug = r.slug)
  `).all() as { subject: string; slug: string }[];
  for (const { subject, slug } of candidates) {
    assertCanonicalPageSlug(slug);
    const file = vaultPath('wiki', subject, slug + '.md');
    if (fs.lstatSync(file, { throwIfNoEntry: false })) {
      throw new Error('The wiki scan missed a recorded page. Verify the mount and rebuild again.');
    }
  }
}

export function rebuildDatabaseFromVault(): RebuildStats {
  const sqlite = getRawDb();
  return sqlite
    .transaction(() => {
      if (
        sqlite.prepare("SELECT 1 FROM subjects WHERE maintenance_state <> 'active' LIMIT 1").get() ||
        sqlite.prepare("SELECT 1 FROM operations WHERE status = 'pending' LIMIT 1").get() ||
        incompleteSourcePublications().length ||
        // 旧版没有补写清单，须等已提交的任务先完成恢复，才能从来源文件重建索引。
        sqlite.prepare(`SELECT 1 FROM jobs j JOIN operations o ON o.job_id = j.id
          WHERE j.type = 'ingest' AND j.status IN ('running','pending') AND o.status IN ('applied','reverted')
          LIMIT 1`).get()
      ) {
        throw new Error('Vault recovery is pending. Complete recovery before rebuilding the database.');
      }
      const existing = sqlite
        .prepare(
          `
      SELECT slug FROM subjects s WHERE EXISTS (
        SELECT 1 FROM page_reading_progress p WHERE p.subject_id = s.id
      )`,
        )
        .all() as { slug: string }[];
      const roots = existing.map((row) => row.slug);
      checkReadingRoots(roots);

      sqlite.exec('DELETE FROM page_sources');
      sqlite.exec('DELETE FROM sources');
      // rebuildPageIndex 已在其内部清理 pages、别名、链接与 FTS。嵌套事务是保存点。
      rebuildPageIndex({ ftsBodyOnly: true });
      const { sourcesFound, pageSourceLinksRestored } = restoreSourcesFromSidecars();
      checkReadingRoots(roots);
      verifyMissingPages();
      pruneMissingProgress();

      const pagesIndexed = (sqlite.prepare('SELECT COUNT(*) AS n FROM pages').get() as { n: number }).n;
      const linksFound = (sqlite.prepare('SELECT COUNT(*) AS n FROM wiki_links').get() as { n: number }).n;
      return { pagesIndexed, linksFound, sourcesFound, pageSourceLinksRestored };
    })
    .immediate();
}
