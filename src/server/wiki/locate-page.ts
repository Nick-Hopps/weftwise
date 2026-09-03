import type { Subject, WikiPage } from '@/lib/contracts';
import { resolvePageSubjectFallback } from '@/server/wiki/page-subject-fallback';

export interface ElsewhereHint {
  subject: Subject;
  page: WikiPage;
}

export type PageLocation =
  | { kind: 'page'; subject: Subject; page: WikiPage }
  | { kind: 'alias'; canonicalSlug: string }
  | { kind: 'elsewhere'; subject: Subject; hints: ElsewhereHint[] }
  | { kind: 'missing' };

/** 依赖注入，便于用内存 repo 锁定组合逻辑；生产由 `app/(app)/wiki/[...slug]/page.tsx` 传真实 repo。*/
export interface LocatePageDeps {
  getPageBySlug: (subjectId: string, slug: string) => WikiPage | null | undefined;
  resolvePageAlias: (subjectId: string, slug: string) => string | null | undefined;
  findPageBySlugAcrossSubjects: (slug: string) => WikiPage[];
  getSubjectById: (id: string) => Subject | null | undefined;
}

/**
 * 定位 `/wiki/<slug>` 要渲染的页。顺序：
 * 1. 当前 subject 有该页 → 渲染。
 * 2. 当前 subject 内 alias 命中 → 永久重定向到 canonical slug（先于跨 subject 回退）。
 * 3. 其他 subject 拥有该 slug：
 *    - `?s=` 未显式生效且恰有一个 → 直接渲染那一页（`resolvePageSubjectFallback`）；
 *    - 否则「位于另一个主题」提示页（hints 排除当前 subject 与已不存在的 subject）。
 * 4. 谁都没有 → 404。
 *
 * `generateMetadata` 与页面共用，保证两处结论一致。
 * 见 docs/specs/2026-09-03-page-declared-subject.md 决策 1。
 */
export function locatePage(
  input: { slug: string; activeSubject: Subject; explicitSubject: boolean },
  deps: LocatePageDeps,
): PageLocation {
  const { slug, activeSubject, explicitSubject } = input;

  const page = deps.getPageBySlug(activeSubject.id, slug);
  if (page) return { kind: 'page', subject: activeSubject, page };

  const canonicalSlug = deps.resolvePageAlias(activeSubject.id, slug);
  if (canonicalSlug) return { kind: 'alias', canonicalSlug };

  const elsewhere = deps
    .findPageBySlugAcrossSubjects(slug)
    .filter((p) => p.subjectId !== activeSubject.id);
  if (elsewhere.length === 0) return { kind: 'missing' };

  const fallbackSubjectId = resolvePageSubjectFallback({
    explicitSubject,
    candidateSubjectIds: elsewhere.map((p) => p.subjectId),
  });
  if (fallbackSubjectId) {
    const owning = deps.getSubjectById(fallbackSubjectId);
    const owned = owning ? deps.getPageBySlug(owning.id, slug) : null;
    if (owning && owned) return { kind: 'page', subject: owning, page: owned };
  }

  const hints = elsewhere
    .map((p): ElsewhereHint | null => {
      const owning = deps.getSubjectById(p.subjectId);
      return owning ? { subject: owning, page: p } : null;
    })
    .filter((h): h is ElsewhereHint => h !== null);
  if (hints.length === 0) return { kind: 'missing' };
  return { kind: 'elsewhere', subject: activeSubject, hints };
}
