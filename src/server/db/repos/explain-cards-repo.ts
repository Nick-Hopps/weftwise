import { randomUUID } from 'node:crypto';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { getDb } from '../client';
import { explainCards, explainCardAssets } from '../schema';
import {
  PersistedMarkdownBlockAnchorSchema,
  type ExplainCard,
  type ExplainCardStatus,
  type ExplainCardPatch,
  type PersistedMarkdownBlockAnchor,
} from '@/lib/contracts';

/**
 * 深入解释卡片 repo（P2）。卡片是「即时深挖的暂存区」（spec D2/O3）：
 * DB 主存、编辑不过 Saga；并入正文后内容进 vault 真源、卡片随即删除。
 * 生命周期：删页/move 挂 indexer 与 page-identity-migration，删 subject 走
 * FK CASCADE + deleteWithContents 显式清单双保险。
 */
export interface CreateCardInput {
  subjectId: string;
  pageSlug: string;
  anchor: PersistedMarkdownBlockAnchor;
  quote: string;
  section: string | null;
}

const GENERATION_WAIT_MS = 10 * 60_000;
function canRelease(startedAt: string) {
  return Date.now() - Date.parse(startedAt) >= GENERATION_WAIT_MS;
}

function toCard(r: typeof explainCards.$inferSelect): ExplainCard {
  return {
    id: r.id,
    subjectId: r.subjectId,
    pageSlug: r.pageSlug,
    anchor: PersistedMarkdownBlockAnchorSchema.parse(JSON.parse(r.anchorJson)),
    quote: r.quote,
    section: r.section,
    contentMd: r.contentMd,
    status: r.status as ExplainCardStatus,
    ...(r.status === 'generating' && canRelease(r.updatedAt) ? { recoverable: true } : {}),
    collapsed: r.collapsed !== 0,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export function createCard(input: CreateCardInput): ExplainCard {
  const db = getDb();
  const now = new Date().toISOString();
  const row = {
    id: randomUUID(),
    subjectId: input.subjectId,
    pageSlug: input.pageSlug,
    anchorJson: JSON.stringify(PersistedMarkdownBlockAnchorSchema.parse(input.anchor)),
    quote: input.quote,
    section: input.section,
    contentMd: '',
    status: 'generating',
    collapsed: 0,
    createdAt: now,
    updatedAt: now,
  };
  db.insert(explainCards).values(row).run();
  return toCard(row as typeof explainCards.$inferSelect);
}

export function getCard(id: string): ExplainCard | null {
  const db = getDb();
  const row = db.select().from(explainCards).where(eq(explainCards.id, id)).get();
  return row ? toCard(row) : null;
}

export function listForPage(subjectId: string, pageSlug: string): ExplainCard[] {
  const db = getDb();
  return db
    .select()
    .from(explainCards)
    .where(and(eq(explainCards.subjectId, subjectId), eq(explainCards.pageSlug, pageSlug)))
    .orderBy(asc(explainCards.createdAt))
    .all()
    .map(toCard);
}

export function updateContent(id: string, contentMd: string, status?: ExplainCardStatus): void {
  const db = getDb();
  db.update(explainCards)
    .set({ contentMd, ...(status ? { status } : {}), updatedAt: new Date().toISOString() })
    .where(eq(explainCards.id, id))
    .run();
}

export function setStatus(id: string, status: ExplainCardStatus): void {
  const db = getDb();
  db.update(explainCards)
    .set({ status, updatedAt: new Date().toISOString() })
    .where(eq(explainCards.id, id))
    .run();
}

/** 只允许一个重试把原卡从失败切回生成中。并发的编辑或重试先完成就不覆盖。 */
export function retryFailedCard(id: string, subjectId: string, pageSlug: string): ExplainCard | null {
  const row = getDb().update(explainCards)
    .set({ status: 'generating', collapsed: 0, updatedAt: new Date().toISOString() })
    .where(and(
      eq(explainCards.id, id), eq(explainCards.subjectId, subjectId),
      eq(explainCards.pageSlug, pageSlug), eq(explainCards.status, 'failed'),
    )).returning().get();
  return row ? toCard(row) : null;
}

/** 生成期间 updatedAt 是本轮开始时间，移动页面不改变它。旧流的停止和完成都不能改写后续重试。 */
export function settleGeneration(id: string, startedAt: string, contentMd?: string): ExplainCard | null {
  const row = getDb().update(explainCards)
    .set({
      ...(contentMd === undefined ? { status: 'failed' } : { status: 'ready', contentMd }),
      updatedAt: new Date().toISOString(),
    })
    .where(and(
      eq(explainCards.id, id), eq(explainCards.status, 'generating'), eq(explainCards.updatedAt, startedAt),
    )).returning().get();
  return row ? toCard(row) : null;
}

/** 在同一条 UPDATE 中判定是否仍可编辑。重试领取、完成或另一次编辑都不能被旧稿覆盖。 */
export function patchCard(id: string, patch: ExplainCardPatch): ExplainCard | null {
  const { contentMd, collapsed, base, releaseGeneration } = patch;
  if (releaseGeneration !== undefined)
    return canRelease(releaseGeneration) ? settleGeneration(id, releaseGeneration) : null;
  // 旧标签页没有传入所见基准。即使此时已重新变为 ready，也不能用旧内容盲写。
  if (contentMd !== undefined && !base) return null;
  const row = getDb().update(explainCards)
    .set({
      ...(contentMd !== undefined ? { contentMd, status: 'ready' } : {}),
      ...(collapsed !== undefined ? { collapsed: collapsed ? 1 : 0 } : {}),
      updatedAt: new Date().toISOString(),
    })
    .where(and(
      eq(explainCards.id, id),
      ne(explainCards.status, 'generating'),
      base && eq(explainCards.pageSlug, base.pageSlug),
      base && eq(explainCards.status, base.status),
      base && eq(explainCards.contentMd, base.contentMd),
    )).returning().get();
  return row ? toCard(row) : null;
}

export function setPageCollapsed(subjectId: string, pageSlug: string, collapsed: boolean): void {
  getDb().update(explainCards)
    .set({ collapsed: collapsed ? 1 : 0, updatedAt: new Date().toISOString() })
    .where(and(eq(explainCards.subjectId, subjectId), eq(explainCards.pageSlug, pageSlug),
      ne(explainCards.status, 'generating'), ne(explainCards.collapsed, collapsed ? 1 : 0)))
    .run();
}

export function setCollapsed(id: string, collapsed: boolean): void {
  const db = getDb();
  db.update(explainCards)
    .set({ collapsed: collapsed ? 1 : 0, updatedAt: new Date().toISOString() })
    .where(eq(explainCards.id, id))
    .run();
}

export function appendImage(cardId: string, asset: { mediaType: string; dataBase64: string }): string {
  const db = getDb();
  const id = randomUUID();
  db.insert(explainCardAssets)
    .values({ id, cardId, mediaType: asset.mediaType, dataBase64: asset.dataBase64, createdAt: new Date().toISOString() })
    .run();
  return id;
}

/** 并入正文时按卡片列出全部例图资产（转存 vault 用），顺序稳定按创建时间。 */
export function listAssets(cardId: string): Array<{ id: string; mediaType: string; dataBase64: string }> {
  const db = getDb();
  return db
    .select({
      id: explainCardAssets.id,
      mediaType: explainCardAssets.mediaType,
      dataBase64: explainCardAssets.dataBase64,
    })
    .from(explainCardAssets)
    .where(eq(explainCardAssets.cardId, cardId))
    .orderBy(asc(explainCardAssets.createdAt))
    .all();
}

export function getAsset(id: string): { id: string; cardId: string; mediaType: string; dataBase64: string } | null {
  const db = getDb();
  const row = db.select().from(explainCardAssets).where(eq(explainCardAssets.id, id)).get();
  return row ?? null;
}

/** Saga 只并入了读取时的快照。仅匹配原卡时删除，图片由 FK 在同一语句中级联清理。 */
export function deleteMergedCard(card: ExplainCard): boolean {
  const removed = getDb().delete(explainCards).where(and(
    eq(explainCards.id, card.id), eq(explainCards.subjectId, card.subjectId),
    eq(explainCards.pageSlug, card.pageSlug), eq(explainCards.status, 'ready'),
    eq(explainCards.contentMd, card.contentMd),
  )).run();
  return removed.changes === 1 || !getCard(card.id);
}

export function deleteCard(id: string): void {
  const db = getDb();
  // FK CASCADE 已删 asset；显式先删一遍作双保险（与 deleteWithContents 同风格）。
  db.delete(explainCardAssets).where(eq(explainCardAssets.cardId, id)).run();
  db.delete(explainCards).where(eq(explainCards.id, id)).run();
}

/** 删页生命周期（indexer 删除分支 / merge / split / rebuild 共用）。 */
export function deleteByPage(subjectId: string, pageSlug: string): void {
  const db = getDb();
  for (const row of db
    .select({ id: explainCards.id })
    .from(explainCards)
    .where(and(eq(explainCards.subjectId, subjectId), eq(explainCards.pageSlug, pageSlug)))
    .all()) {
    deleteCard(row.id);
  }
}

/** move 生命周期（page-identity-migration，须在 indexTouchedPages 之前跑）。 */
export function movePage(subjectId: string, fromSlug: string, toSlug: string): void {
  const db = getDb();
  db.update(explainCards)
    .set({
      pageSlug: toSlug,
      updatedAt: sql`CASE WHEN ${explainCards.status} = 'generating'
        THEN ${explainCards.updatedAt} ELSE ${new Date().toISOString()} END`,
    })
    .where(and(eq(explainCards.subjectId, subjectId), eq(explainCards.pageSlug, fromSlug)))
    .run();
}
