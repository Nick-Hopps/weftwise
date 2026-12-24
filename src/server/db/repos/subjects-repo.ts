import { randomUUID } from 'crypto';
import { eq, asc, sql, and, notInArray } from 'drizzle-orm';
import { getDb, getRawDb } from '../client';
import { subjects, subjectAppearance, subjectGeneratedDescriptions, pages, sources } from '../schema';
import {
  DEFAULT_SUBJECT_APPEARANCE,
  SubjectAppearanceSchema,
  type Subject,
  type SubjectAppearance,
} from '@/lib/contracts';
import { MAX_SUBJECT_SLUG_LENGTH, SUBJECT_SLUG_RE } from '@/lib/slug';
import { GENERAL_SUBJECT_SLUG, META_PAGE_SLUGS } from '@/server/wiki/page-identity';

/** 自动生成兜底 project 时用的显示名（slug 固定为 GENERAL_SUBJECT_SLUG）。 */
const DEFAULT_SUBJECT_NAME = 'General';

export class SubjectError extends Error {
  constructor(
    public code:
      | 'invalid-slug'
      | 'slug-conflict'
      | 'not-found'
      | 'protected'
      | 'has-inbound-refs'
      | 'active-jobs'
      | 'maintenance',
    message: string,
  ) {
    super(message);
    this.name = 'SubjectError';
  }
}

// 老主题没有外观行，读取时补默认值，避免启动时为全部历史主题写入。
function subjectQuery() {
  return getDb()
    .select({ subject: subjects, appearance: subjectAppearance, generatedId: subjectGeneratedDescriptions.subjectId })
    .from(subjects)
    .leftJoin(subjectAppearance, eq(subjectAppearance.subjectId, subjects.id))
    .leftJoin(subjectGeneratedDescriptions, eq(subjectGeneratedDescriptions.subjectId, subjects.id));
}

export function listSubjects(): Subject[] {
  return subjectQuery().orderBy(asc(subjects.name)).all().map(rowToSubject);
}

export function getById(id: string): Subject | null {
  const row = subjectQuery().where(eq(subjects.id, id)).get();
  return row ? rowToSubject(row) : null;
}

export function getBySlug(slug: string): Subject | null {
  const row = subjectQuery().where(eq(subjects.slug, slug)).get();
  return row ? rowToSubject(row) : null;
}

export function getBySlugOrThrow(slug: string): Subject {
  const subject = getBySlug(slug);
  if (!subject) {
    throw new SubjectError('not-found', `Subject "${slug}" not found`);
  }
  return subject;
}

export interface CreateSubjectInput extends Partial<SubjectAppearance> {
  augmentationLevel?: Subject['augmentationLevel'];
  slug: string;
  name: string;
  description?: string;
  /** 仅 ZIP 导入可恢复来源，公开创建接口不接收此字段。 */
  descriptionGenerated?: boolean;
}

/** 模型返回之后才加写锁，名称相同的并发请求也能各自取得唯一 slug。 */
export function createWithGeneratedSlug(input: CreateSubjectInput): Subject {
  return getRawDb().transaction(() => {
    const taken = getRawDb().prepare('SELECT 1 FROM subjects WHERE slug = ?');
    let slug = input.slug;
    for (let i = 2; taken.get(slug); i++) {
      const suffix = '-' + i;
      slug = input.slug.slice(0, MAX_SUBJECT_SLUG_LENGTH - suffix.length).replace(/-+$/, '') + suffix;
    }
    return create({ ...input, slug });
  }).immediate();
}

export function create(input: CreateSubjectInput): Subject {
  const slug = input.slug.trim().toLowerCase();
  if (!SUBJECT_SLUG_RE.test(slug)) {
    throw new SubjectError(
      'invalid-slug',
      `Subject slug must be lowercase kebab-case (got "${input.slug}")`
    );
  }
  if (getBySlug(slug)) {
    throw new SubjectError('slug-conflict', `Subject "${slug}" already exists`);
  }

  const now = new Date().toISOString();
  const subject: Subject = {
    id: randomUUID(),
    slug,
    name: input.name.trim(),
    description: input.description?.trim() ?? '',
    icon: input.icon ?? DEFAULT_SUBJECT_APPEARANCE.icon,
    color: input.color ?? DEFAULT_SUBJECT_APPEARANCE.color,
    augmentationLevel: input.augmentationLevel ?? 'standard',
    createdAt: now,
    updatedAt: now,
  };

  getDb().transaction((tx) => {
    const { icon, color, ...row } = subject;
    tx.insert(subjects).values(row).run();
    if (input.descriptionGenerated && subject.description) {
      tx.insert(subjectGeneratedDescriptions).values({ subjectId: subject.id }).run();
      subject.descriptionGenerated = true;
    }
    if (input.icon || input.color) {
      tx.insert(subjectAppearance).values({ subjectId: subject.id, icon, color }).run();
    }
  });
  return subject;
}

/**
 * 「没有明确指定 subject 时用哪一个」的唯一真实源：优先 `general`，它已被删除时
 * 退到列表第一个（按 name 排序）。零 project 时返回 null，由调用方决定如何呈现。
 * **只读，不补建** —— 不变量由 `ensureDefaultSubject` 在删除路径与启动期维护。
 */
export function getFallbackSubject(): Subject | null {
  return getBySlug(GENERAL_SUBJECT_SLUG) ?? listSubjects()[0] ?? null;
}

export interface EnsureDefaultSubjectResult {
  subject: Subject;
  /** 本次调用是否真的插了一行（调用方据此决定要不要通知前端切换）。 */
  created: boolean;
}

/** 在已开启的事务内插一行空 general（不建 vault 目录、不生成 stub 页）。 */
function insertGeneralSubject(sqlite: ReturnType<typeof getRawDb>): Subject {
  const now = new Date().toISOString();
  const subject: Subject = {
    id: randomUUID(),
    ...DEFAULT_SUBJECT_APPEARANCE,
    slug: GENERAL_SUBJECT_SLUG,
    name: DEFAULT_SUBJECT_NAME,
    description: '',
    augmentationLevel: 'standard',
    createdAt: now,
    updatedAt: now,
  };
  sqlite
    .prepare(
      `INSERT INTO subjects (id, slug, name, description, augmentation_level, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      subject.id,
      subject.slug,
      subject.name,
      subject.description,
      subject.augmentationLevel,
      subject.createdAt,
      subject.updatedAt,
    );
  return subject;
}

/**
 * 保证「至少有一个 project」这个不变量：零 project 时建一个 slug 为
 * `general` 的空 project，形态与 `POST /api/subjects` 手动新建完全一致。
 *
 * 非零时不做任何写入：优先返回 general，general 不存在则返回列表第一个
 * ——「general 缺失」在 general 可删之后是合法状态，不得据此补建。
 *
 * 事务用 `immediate()`：Next.js 与 worker 两个进程可能同时发现零 project，
 * slug UNIQUE 会拒掉第二次插入，而调用方要的是幂等返回而不是抛错。
 */
export function ensureDefaultSubject(): EnsureDefaultSubjectResult {
  const sqlite = getRawDb();
  const ensure = sqlite.transaction((): EnsureDefaultSubjectResult => {
    const existing = sqlite
      .prepare(`SELECT id FROM subjects ORDER BY name ASC`)
      .all() as Array<{ id: string }>;
    if (existing.length > 0) {
      return { subject: getFallbackSubject()!, created: false };
    }
    return { subject: insertGeneralSubject(sqlite), created: true };
  });
  return ensure.immediate();
}

/**
 * 保证「**slug 为 general 的行**存在」——与 `ensureDefaultSubject` 不同，
 * 即使已有其他 project 也会补建。唯一使用方是全局 `/api/reset`：它保留 general 行、
 * 重建它的 stub 页、并拿它的 id 当 vault staging marker，这三件事都需要具体的 general。
 */
export function ensureGeneralSubject(): EnsureDefaultSubjectResult {
  const sqlite = getRawDb();
  const ensure = sqlite.transaction((): EnsureDefaultSubjectResult => {
    const existing = sqlite
      .prepare(`SELECT id FROM subjects WHERE slug = ?`)
      .get(GENERAL_SUBJECT_SLUG) as { id: string } | undefined;
    if (existing) {
      return { subject: getById(existing.id)!, created: false };
    }
    return { subject: insertGeneralSubject(sqlite), created: true };
  });
  return ensure.immediate();
}

export interface RenameSubjectInput extends Partial<SubjectAppearance> {
  name?: string;
  description?: string;
}

export function rename(id: string, input: RenameSubjectInput): Subject {
  const subject = getById(id);
  if (!subject) {
    throw new SubjectError('not-found', `Subject ${id} not found`);
  }

  const updates: Partial<Subject> = { updatedAt: new Date().toISOString() };
  if (input.name !== undefined) updates.name = input.name.trim();
  if (input.description !== undefined) updates.description = input.description.trim();

  return getDb().transaction((tx) => {
    tx.update(subjects).set(updates).where(eq(subjects.id, id)).run();
    if (input.description !== undefined) {
      tx.delete(subjectGeneratedDescriptions).where(eq(subjectGeneratedDescriptions.subjectId, id)).run();
    }
    const { icon, color } = input;
    if (icon || color) {
      tx.insert(subjectAppearance)
        .values({ subjectId: id, icon, color })
        .onConflictDoUpdate({ target: subjectAppearance.subjectId, set: { icon, color } })
        .run();
    }
    return getById(id)!;
  });
}

/** 在描述任务的写回事务中调用，不覆盖已经填写的描述。 */
export function saveGeneratedDescription(id: string, description: string): boolean {
  return getDb().transaction((tx) => {
    const changed = tx.update(subjects).set({ description, updatedAt: new Date().toISOString() })
      .where(and(eq(subjects.id, id), eq(subjects.description, ''), eq(subjects.maintenanceState, 'active')))
      .run();
    if (!changed.changes) return false;
    tx.insert(subjectGeneratedDescriptions).values({ subjectId: id }).run();
    return true;
  });
}

const nonMetaPage = sql`NOT EXISTS (
  SELECT 1 FROM json_each(CASE WHEN json_valid(${pages.tags}) THEN ${pages.tags} ELSE '[]' END)
  WHERE value = 'meta'
)`;

/** 仅取当前主题的标题和摘要，限制读取量，避免向模型发送整篇原文。 */
export function descriptionSeed(subjectId: string, limit = 32) {
  const db = getDb();
  const subject = db.select({ name: subjects.name, epoch: subjects.mutationEpoch })
    .from(subjects)
    .where(and(eq(subjects.id, subjectId), eq(subjects.description, ''), eq(subjects.maintenanceState, 'active')))
    .get();
  if (!subject) return null;
  const samples = db.select({
    title: sql<string>`substr(${pages.title}, 1, 120)`,
    summary: sql<string>`substr(coalesce(${pages.summary}, ''), 1, 180)`,
  }).from(pages)
    .where(and(eq(pages.subjectId, subjectId), nonMetaPage, notInArray(pages.slug, [...META_PAGE_SLUGS])))
    .orderBy(asc(pages.slug))
    .limit(limit)
    .all();
  return samples.length ? { ...subject, pages: samples } : null;
}

export function countPages(subjectId: string): number {
  const db = getDb();
  const result = db
    .select({ count: sql<number>`count(*)` })
    .from(pages)
    .where(and(eq(pages.subjectId, subjectId), nonMetaPage))
    .get();
  return Number(result?.count ?? 0);
}

export function countSources(subjectId: string): number {
  return (
    getDb()
      .select({ count: sql<number>`count(*)` })
      .from(sources)
      .where(eq(sources.subjectId, subjectId))
      .get()?.count ?? 0
  );
}

function rowToSubject({
  subject: row,
  appearance,
  generatedId,
}: {
  generatedId: string | null;
  subject: typeof subjects.$inferSelect;
  appearance: typeof subjectAppearance.$inferSelect | null;
}): Subject {
  const parsed = SubjectAppearanceSchema.safeParse(appearance);
  return {
    ...(parsed.success ? parsed.data : DEFAULT_SUBJECT_APPEARANCE),
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    ...(generatedId && { descriptionGenerated: true }),
    augmentationLevel: (row.augmentationLevel ?? 'standard') as Subject['augmentationLevel'],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function setAugmentationLevel(id: string, level: Subject['augmentationLevel']): Subject {
  const subject = getById(id);
  if (!subject) {
    throw new SubjectError('not-found', `Subject ${id} not found`);
  }
  const updatedAt = new Date().toISOString();
  const db = getDb();
  db.update(subjects)
    .set({ augmentationLevel: level, updatedAt })
    .where(eq(subjects.id, id))
    .run();
  return { ...subject, augmentationLevel: level, updatedAt };
}

/**
 * 列出"其他 subject 指向本 subject"的去重 referencing subject（用于删除前的入站引用守卫）。
 * 仅计 subject_id ≠ id 的 wiki_links（排除本 subject 自指链接）。
 */
export function listInboundReferences(id: string): { id: string; slug: string }[] {
  const sqlite = getRawDb();
  return sqlite
    .prepare(
      `SELECT DISTINCT s.id AS id, s.slug AS slug
         FROM wiki_links wl
         JOIN subjects s ON s.id = wl.subject_id
        WHERE wl.target_subject_id = ? AND wl.subject_id != ?`
    )
    .all(id, id) as { id: string; slug: string }[];
}

export interface SubjectMaintenanceClaim {
  id: string;
  slug: string;
  mutationEpoch: number;
}

function assertNoActiveJobs(sqlite: ReturnType<typeof getRawDb>, id: string): void {
  const activeJob = sqlite.prepare(`
    SELECT id FROM jobs
    WHERE status IN ('pending', 'running')
      AND (subject_id = ? OR subject_id IS NULL)
    LIMIT 1
  `).get(id);
  if (activeJob) {
    throw new SubjectError(
      'active-jobs',
      'Subject or global jobs are still active; wait for them before deleting',
    );
  }
}

function assertNoInboundReferences(sqlite: ReturnType<typeof getRawDb>, id: string): void {
  const inbound = sqlite.prepare(`
    SELECT DISTINCT s.slug AS slug
    FROM wiki_links wl
    JOIN subjects s ON s.id = wl.subject_id
    WHERE wl.target_subject_id = ? AND wl.subject_id != ?
    ORDER BY s.slug
  `).all(id, id) as Array<{ slug: string }>;
  if (inbound.length === 0) return;

  const names = inbound.map((row) => row.slug);
  const shown = names.slice(0, 5).join(', ');
  const suffix = names.length > 5 ? ', …' : '';
  throw new SubjectError(
    'has-inbound-refs',
    `This subject is referenced by other subjects (${shown}${suffix}). Remove those cross-subject links first.`,
  );
}

/**
 * 在移动 vault 目录前领取删除维护权；active job 与入站引用均在同一 IMMEDIATE
 * 事务内检查。epoch 暂不提升，供崩溃恢复判断 DB 删除是否已经提交。
 */
export function beginDeleteMaintenance(id: string): SubjectMaintenanceClaim {
  const sqlite = getRawDb();
  const begin = sqlite.transaction(() => {
    const subject = sqlite.prepare(`
      SELECT id, slug, maintenance_state, mutation_epoch FROM subjects WHERE id = ?
    `).get(id) as {
      id: string;
      slug: string;
      maintenance_state: string;
      mutation_epoch: number;
    } | undefined;
    if (!subject) {
      throw new SubjectError('not-found', `Subject ${id} not found`);
    }
    if (subject.maintenance_state !== 'active') {
      throw new SubjectError('maintenance', 'Subject is currently under maintenance');
    }

    assertNoActiveJobs(sqlite, id);
    assertNoInboundReferences(sqlite, id);
    sqlite.prepare(`
      UPDATE subjects
      SET maintenance_state = 'resetting', updated_at = ?
      WHERE id = ?
    `).run(new Date().toISOString(), id);

    return {
      id: subject.id,
      slug: subject.slug,
      mutationEpoch: subject.mutation_epoch,
    };
  });
  return begin.immediate();
}

/** 取消未提交的删除维护，并提升 epoch 使领取维护前的同步写租约失效。 */
export function cancelDeleteMaintenance(id: string, expectedMutationEpoch: number): void {
  getRawDb().prepare(`
    UPDATE subjects
    SET maintenance_state = 'active',
        mutation_epoch = mutation_epoch + 1,
        updated_at = ?
    WHERE id = ?
      AND maintenance_state = 'resetting'
      AND mutation_epoch = ?
  `).run(new Date().toISOString(), id, expectedMutationEpoch);
}

/**
 * 级联删除 subject 及其全部关联数据（单事务，按子→父顺序原生删除）。
 * 守卫：subject 不存在→not-found；维护中→maintenance；有 active job→active-jobs；
 * 有入站跨主题引用→has-inbound-refs。`general` **不再受特殊保护**，与其他 subject 同权；
 * 「至少留一个 project」的不变量由调用方（DELETE 路由）用 `ensureDefaultSubject` 补齐。
 * 仅清理 DB 行；vault 目录与 git commit 由路由层负责。
 */
export function deleteWithContents(
  id: string,
  options: { expectedMutationEpoch?: number } = {},
): void {
  const sqlite = getRawDb();
  const purge = sqlite.transaction(() => {
    const subject = sqlite.prepare(`
      SELECT slug, maintenance_state, mutation_epoch FROM subjects WHERE id = ?
    `).get(id) as {
      slug: string;
      maintenance_state: string;
      mutation_epoch: number;
    } | undefined;
    if (!subject) {
      throw new SubjectError('not-found', `Subject ${id} not found`);
    }
    const expectedEpoch = options.expectedMutationEpoch;
    const expectedState = expectedEpoch === undefined ? 'active' : 'resetting';
    if (
      subject.maintenance_state !== expectedState
      || (expectedEpoch !== undefined && subject.mutation_epoch !== expectedEpoch)
    ) {
      throw new SubjectError('maintenance', 'Subject is currently under maintenance');
    }

    // 搬目录后、真正 purge 前再次检查，和 epoch 提升 + 删除共用一个事务。
    assertNoActiveJobs(sqlite, id);
    assertNoInboundReferences(sqlite, id);
    if (expectedEpoch !== undefined) {
      sqlite.prepare(`
        UPDATE subjects SET mutation_epoch = mutation_epoch + 1 WHERE id = ?
      `).run(id);
    }

    // Research provenance 保存历史快照；删除 Subject 的产品语义是同时删除整条历史。
    sqlite.prepare(`DELETE FROM research_candidate_ingests WHERE run_id IN (SELECT id FROM research_runs WHERE subject_id = ?)`).run(id);
    sqlite.prepare(`DELETE FROM research_candidates WHERE run_id IN (SELECT id FROM research_runs WHERE subject_id = ?)`).run(id);
    sqlite.prepare(`DELETE FROM research_approvals WHERE run_id IN (SELECT id FROM research_runs WHERE subject_id = ?)`).run(id);
    sqlite.prepare(`DELETE FROM research_run_findings WHERE run_id IN (SELECT id FROM research_runs WHERE subject_id = ?)`).run(id);
    sqlite.prepare(`DELETE FROM research_runs WHERE subject_id = ?`).run(id);
    sqlite.prepare(`DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE subject_id = ?)`).run(id);
    sqlite.prepare(`DELETE FROM conversations WHERE subject_id = ?`).run(id);
    sqlite.prepare(`DELETE FROM page_embeddings WHERE subject_id = ?`).run(id);
    sqlite.prepare(`DELETE FROM page_sources WHERE subject_id = ?`).run(id);
    sqlite.prepare(`DELETE FROM pages_fts WHERE subject_id = ?`).run(id);
    sqlite.prepare(`DELETE FROM wiki_links WHERE subject_id = ? OR target_subject_id = ?`).run(id, id);
    sqlite.prepare(`DELETE FROM page_aliases WHERE subject_id = ?`).run(id);
    sqlite.prepare(`DELETE FROM pages WHERE subject_id = ?`).run(id);
    sqlite.prepare(`DELETE FROM sources WHERE subject_id = ?`).run(id);
    // FK CASCADE 也会清掉，但 purge 事务逐表列举是这里的约定——审计「证据清干净了吗」
    // 的人应该在这份清单里找得到它。
    sqlite.prepare(`DELETE FROM page_evidence WHERE subject_id = ?`).run(id);
    sqlite.prepare(`DELETE FROM concept_difficulties WHERE subject_id = ?`).run(id);
    sqlite.prepare(`DELETE FROM explain_card_assets WHERE card_id IN (SELECT id FROM explain_cards WHERE subject_id = ?)`).run(id);
    sqlite.prepare(`DELETE FROM explain_cards WHERE subject_id = ?`).run(id);
    sqlite.prepare(`DELETE FROM page_highlights WHERE subject_id = ?`).run(id);
    sqlite.prepare(`DELETE FROM page_reading_progress WHERE subject_id = ?`).run(id);
    sqlite.prepare(`DELETE FROM research_backlog WHERE subject_id = ?`).run(id);
    sqlite.prepare(`DELETE FROM ingest_checkpoints WHERE job_id IN (SELECT id FROM jobs WHERE subject_id = ?)`).run(id);
    sqlite.prepare(`DELETE FROM job_events WHERE job_id IN (SELECT id FROM jobs WHERE subject_id = ?)`).run(id);
    sqlite.prepare(`DELETE FROM operations WHERE subject_id = ?`).run(id);
    sqlite.prepare(`DELETE FROM jobs WHERE subject_id = ?`).run(id);
    sqlite.prepare(`DELETE FROM subject_appearance WHERE subject_id = ?`).run(id);
    sqlite.prepare(`DELETE FROM subjects WHERE id = ?`).run(id);
  });
  purge.immediate();
}
