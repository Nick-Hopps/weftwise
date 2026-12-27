/**
 * Page identity and slug management for the wiki.
 *
 * Vault layout (subject-aware):
 *   vault/wiki/<subject-slug>/<page-slug>.md
 *
 * The "slug" component is namespaced by its subject — different subjects may
 * each have a page with the same slug.
 */

import { normalizeSlug } from '@/lib/slug';

export { normalizeSlug };

export const GENERAL_SUBJECT_SLUG = 'general';

/**
 * 页面 slug 的规范形：允许以单个 `/` 分隔的嵌套路径，但必须已完成 normalizeSlug。
 * 因而会拒绝空值、绝对路径、`.`/`..`、反斜杠、重复斜杠及大小写/空白/标点漂移。
 */
export function isCanonicalPageSlug(slug: string): boolean {
  return slug.length > 0 && normalizeSlug(slug) === slug;
}

/** 在任何路径拼接或 vault 读取前拒绝非规范页面 slug。 */
export function assertCanonicalPageSlug(slug: string, field = 'page slug'): void {
  if (!isCanonicalPageSlug(slug)) {
    throw new Error(`${field} must be a non-empty canonical page slug`);
  }
}

/**
 * Wiki 内置系统页（meta 页）的 slug 集合：`index` / `log`。由系统维护、非用户内容，
 * 在多处被排除或保护：成熟度初始化 / 邻居唤醒（indexer）、re-enrich 入队（reenrich-enqueue）、
 * 孤儿检测（lint-deterministic）、策展 scope 与 merge/split/delete 护栏（curate-plan/curate-service）、
 * 删除守卫（page-write）。单一真实源，杜绝多处副本各自漂移。
 */
export const META_PAGE_SLUGS: ReadonlySet<string> = new Set(['index', 'log']);

const WIKI_DIR_PREFIX = 'wiki/';
const MD_SUFFIX = '.md';

/** 按 vault 文件名的 UTF-8 字节上限逐段检查，只有最后一段需要为 Markdown 后缀留空间。 */
export function fitsPageFileNames(slug: string): boolean {
  return (slug + MD_SUFFIX).split('/').every(part => Buffer.byteLength(part) <= 255);
}

export interface WikiPathParts {
  subjectSlug: string;
  slug: string;
}

/**
 * Strip leading `wiki/` prefix and trailing `.md` suffix from a vault-relative
 * path, returning the raw inner string. Examples:
 *   `wiki/general/foo.md`     → `general/foo`
 *   `wiki/foo.md`             → `foo`
 *   `wiki/programming/a/b.md` → `programming/a/b`
 */
function stripWikiEnvelope(path: string): string {
  let stripped = path.trim();
  if (stripped.startsWith(WIKI_DIR_PREFIX)) {
    stripped = stripped.slice(WIKI_DIR_PREFIX.length);
  }
  if (stripped.endsWith(MD_SUFFIX)) {
    stripped = stripped.slice(0, -MD_SUFFIX.length);
  }
  return stripped;
}

/**
 * Parse a vault-relative wiki path into its `(subjectSlug, slug)` components.
 *
 * Returns `null` when the path is not a valid wiki path (e.g. not under
 * `wiki/`, or empty). Returns `{ subjectSlug: GENERAL_SUBJECT_SLUG, slug }` for
 * legacy flat layouts (`wiki/foo.md`), giving the caller a sensible default.
 */
export function parseWikiPath(path: string): WikiPathParts | null {
  const inner = stripWikiEnvelope(path);
  if (inner === '') return null;

  const firstSlash = inner.indexOf('/');
  if (firstSlash === -1) {
    return { subjectSlug: GENERAL_SUBJECT_SLUG, slug: inner };
  }

  return {
    subjectSlug: inner.slice(0, firstSlash),
    slug: inner.slice(firstSlash + 1),
  };
}

/**
 * Build the canonical vault-relative wiki file path for a given
 * `(subjectSlug, slug)` pair.
 */
export function buildWikiPath(subjectSlug: string, slug: string): string {
  return `${WIKI_DIR_PREFIX}${subjectSlug.trim()}/${slug.trim()}${MD_SUFFIX}`;
}

/**
 * Legacy: convert a vault-relative wiki path to its flat slug (subject prefix
 * preserved as part of the slug). Kept for callers not yet aware of subjects.
 *
 * `wiki/general/foo.md` → `general/foo`
 * `wiki/foo.md`         → `foo`
 */
export function slugFromWikiPath(path: string): string {
  return stripWikiEnvelope(path);
}

/**
 * Legacy: convert a flat slug back to its wiki file path. Kept for callers not
 * yet aware of subjects. Prefer `buildWikiPath(subjectSlug, slug)` for new code.
 */
export function wikiPathFromSlug(slug: string): string {
  return `${WIKI_DIR_PREFIX}${slug.trim()}${MD_SUFFIX}`;
}

/**
 * Convert a human-readable page title to a URL slug.
 */
export function slugFromTitle(title: string): string {
  return normalizeSlug(title);
}

/**
 * 从标题派生在给定 slug 集合内唯一的 slug：`normalizeSlug(title)`（空则 `'page'`）为 base，
 * 与 `taken` 冲突时追加 `-2`/`-3`…。纯函数。create 与 split 共用，杜绝两份派生逻辑漂移。
 */
export function deriveUniqueSlug(title: string, taken: Iterable<string>): string {
  const set = taken instanceof Set ? taken : new Set(taken);
  const base = normalizeSlug(title) || 'page';
  let slug = base;
  let n = 2;
  while (set.has(slug)) {
    slug = `${base}-${n}`;
    n += 1;
  }
  return slug;
}
