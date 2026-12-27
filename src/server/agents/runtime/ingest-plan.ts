import { fitsPageFileNames, isCanonicalPageSlug, META_PAGE_SLUGS } from '../../wiki/page-identity';

/** 与写作登记共用页面身份规则。空计划仍是可执行的计划，null 表示不能复用。 */
export function ingestPlanPageCount(output: unknown): number | null {
  const pages = (output as { plan?: { pages?: unknown } } | null)?.plan?.pages;
  if (!Array.isArray(pages)) return null;
  const seen = new Set<string>();
  for (const page of pages) {
    const slug: unknown = page?.slug;
    if (typeof slug !== 'string' || !isCanonicalPageSlug(slug) || !fitsPageFileNames(slug)
      || META_PAGE_SLUGS.has(slug) || seen.has(slug)) {
      return null;
    }
    seen.add(slug);
  }
  return pages.length;
}

export class InvalidIngestPlanError extends Error {
  readonly code?: 'ingest-invalid-plan';

  constructor(hasReusableSummaries = false) {
    super('采集计划的页面标识无效或重复。' +
      (hasReusableSummaries ? '已保留分块摘要，请重试以重新规划。' : '请从头采集。'));
    this.name = 'InvalidIngestPlanError';
    if (!hasReusableSummaries) this.code = 'ingest-invalid-plan';
  }
}
