import { randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { ReadingLocationSchema, type ReadingRecord, type ReadingSummary } from '@/lib/contracts';
import { normalizeReadingBody, readingVersion } from '../../reading-path/body-version';
import { getDb, getRawDb } from '../client';
import { pageReadingProgress as progress, pages } from '../schema';

const fields = {
  slug: progress.slug,
  furthest: progress.furthest,
  updatedAt: progress.updatedAt,
  hasUpdate: sql<boolean>`coalesce(${progress.seenVersion} <> ${progress.currentVersion},0)`.mapWith(Boolean),
};
const identity = (subjectId: string, slug: string) =>
  and(eq(progress.subjectId, subjectId), eq(progress.slug, slug));

/** 侧栏和继续阅读共用轻量清单，按服务器记录时间倒序，不读取正文基准。 */
export function listProgress(subjectId: string): ReadingSummary[] {
  return getDb()
    .select(fields)
    .from(progress)
    .innerJoin(pages, and(eq(progress.subjectId, pages.subjectId), eq(progress.slug, pages.slug)))
    .where(
      and(
        eq(progress.subjectId, subjectId),
        sql`NOT EXISTS (
        SELECT 1 FROM json_each(CASE WHEN json_valid(${pages.tags}) THEN ${pages.tags} ELSE '[]' END)
        WHERE value = 'meta'
      )`,
      ),
    )
    .orderBy(desc(progress.updatedAt), asc(progress.slug))
    .all();
}

export function getProgress(subjectId: string, slug: string, bodyVersion: string): ReadingRecord | null {
  const row = getDb()
    .select({
      ...fields,
      revision: progress.revision,
      locationVersion: progress.locationVersion,
      locationJson: progress.locationJson,
      seenVersion: progress.seenVersion,
    })
    .from(progress)
    .where(identity(subjectId, slug))
    .get();
  if (!row) return null;
  const { locationJson, seenVersion, ...record } = row;
  return {
    ...record,
    hasUpdate: seenVersion !== null && seenVersion !== bodyVersion,
    location: ReadingLocationSchema.parse(JSON.parse(locationJson)),
  };
}

export function getSeenBody(subjectId: string, slug: string): string | null {
  const row = getDb().select({ body: progress.seenBody }).from(progress).where(identity(subjectId, slug)).get();
  return row?.body ? gunzipSync(row.body).toString('utf8') : null;
}

/** 调用方在 IMMEDIATE 事务中已验证记录版本。只在首次读完、确认或读完新版时换基准。 */
export function storeProgress(
  subjectId: string,
  record: Omit<ReadingRecord, 'revision' | 'hasUpdate'>,
  currentVersion: string,
  seenBody?: string,
): ReadingRecord {
  const fields = {
    revision: randomUUID(),
    locationJson: JSON.stringify(record.location),
    locationVersion: record.locationVersion,
    furthest: record.furthest,
    currentVersion,
    updatedAt: record.updatedAt,
    ...(seenBody === undefined
      ? {}
      : { seenVersion: currentVersion, seenBody: gzipSync(normalizeReadingBody(seenBody), { level: 1 }) }),
  };
  getDb()
    .insert(progress)
    .values({ subjectId, slug: record.slug, ...fields })
    .onConflictDoUpdate({ target: [progress.subjectId, progress.slug], set: fields })
    .run();
  return getProgress(subjectId, record.slug, currentVersion)!;
}

/** 只更新已存在记录的正文版本，索引重建不创建阅读行为、也不改排序。 */
export function indexReadingVersion(
  subjectId: string,
  slug: string,
  body: string,
  canonical = true,
): void {
  const db = getRawDb();
  const found = db
    .prepare('SELECT current_version FROM page_reading_progress WHERE subject_id = ? AND slug = ?')
    .get(subjectId, slug) as { current_version: string } | undefined;
  if (!found) return;
  // 旧式扁平文件不可能产生本版阅读记录。不可用它顶替原页并修改唯一的阅读基准。
  if (!canonical) throw new Error('Only a legacy copy remains for a recorded page. Check the vault and migrate it first.');
  const version = readingVersion(body);
  if (found.current_version !== version) {
    db.prepare('UPDATE page_reading_progress SET current_version = ? WHERE subject_id = ? AND slug = ?').run(
      version,
      subjectId,
      slug,
    );
  }
}

export function deleteProgress(subjectId: string, slug: string): void {
  getRawDb()
    .prepare('DELETE FROM page_reading_progress WHERE subject_id = ? AND slug = ?')
    .run(subjectId, slug);
}

/** 只在显式全库重建完成后清理缺页，不能在移动过程中的临时重建里丢数据。 */
export function pruneMissingProgress(): void {
  getRawDb().exec(`DELETE FROM page_reading_progress
    WHERE NOT EXISTS (SELECT 1 FROM pages WHERE pages.subject_id = page_reading_progress.subject_id
      AND pages.slug = page_reading_progress.slug)`);
}
