import { randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { getDb } from '../client';
import { pageHighlights } from '../schema';
import {
  PersistedTextRangeAnchorSchema,
  type HighlightColor,
  type PageHighlight,
  type PersistedTextRangeAnchor,
} from '@/lib/contracts';

/**
 * 选中文本高亮 repo。定位是「用户标记」：DB 主存、不进 vault、不过 Saga、
 * 不写 page_evidence（spec C1/C2）。生命周期与 explain_cards 同挂点——删页走
 * indexer、move 走 page-identity-migration、删 subject 走 FK CASCADE +
 * deleteWithContents 显式清单双保险。
 */
export interface CreateHighlightInput {
  subjectId: string;
  pageSlug: string;
  anchor: PersistedTextRangeAnchor;
  color: HighlightColor;
}

function toHighlight(r: typeof pageHighlights.$inferSelect): PageHighlight {
  return {
    id: r.id,
    subjectId: r.subjectId,
    pageSlug: r.pageSlug,
    color: r.color as HighlightColor,
    anchor: PersistedTextRangeAnchorSchema.parse(JSON.parse(r.anchorJson)),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export function create(input: CreateHighlightInput): PageHighlight {
  const db = getDb();
  const now = new Date().toISOString();
  const row = {
    id: randomUUID(),
    subjectId: input.subjectId,
    pageSlug: input.pageSlug,
    anchorJson: JSON.stringify(PersistedTextRangeAnchorSchema.parse(input.anchor)),
    color: input.color,
    createdAt: now,
    updatedAt: now,
  };
  db.insert(pageHighlights).values(row).run();
  return toHighlight(row as typeof pageHighlights.$inferSelect);
}

export function get(id: string): PageHighlight | null {
  const db = getDb();
  const row = db.select().from(pageHighlights).where(eq(pageHighlights.id, id)).get();
  return row ? toHighlight(row) : null;
}

export function listForPage(subjectId: string, pageSlug: string): PageHighlight[] {
  const db = getDb();
  return db
    .select()
    .from(pageHighlights)
    .where(and(eq(pageHighlights.subjectId, subjectId), eq(pageHighlights.pageSlug, pageSlug)))
    .orderBy(asc(pageHighlights.createdAt))
    .all()
    .map(toHighlight);
}

export function setColor(id: string, color: HighlightColor): void {
  const db = getDb();
  db.update(pageHighlights)
    .set({ color, updatedAt: new Date().toISOString() })
    .where(eq(pageHighlights.id, id))
    .run();
}

export function remove(id: string): void {
  const db = getDb();
  db.delete(pageHighlights).where(eq(pageHighlights.id, id)).run();
}

/** 删页生命周期（indexer 删除分支）。 */
export function deleteByPage(subjectId: string, pageSlug: string): void {
  const db = getDb();
  db.delete(pageHighlights)
    .where(and(eq(pageHighlights.subjectId, subjectId), eq(pageHighlights.pageSlug, pageSlug)))
    .run();
}

/** move 生命周期（page-identity-migration，须在 indexTouchedPages 之前跑）。 */
export function movePage(subjectId: string, fromSlug: string, toSlug: string): void {
  const db = getDb();
  db.update(pageHighlights)
    .set({ pageSlug: toSlug, updatedAt: new Date().toISOString() })
    .where(and(eq(pageHighlights.subjectId, subjectId), eq(pageHighlights.pageSlug, fromSlug)))
    .run();
}
