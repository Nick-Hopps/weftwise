import type { MessageKey } from './i18n/messages';
import type { ResearchCandidateIngestStatus, WikiPage } from './contracts';
import { withSubjectParam } from './subject-nav';
import { contentPages } from './tags';

export const DELIVERY_STATUS_MESSAGE = {
  pending: 'health.researchCandidates.delivery.pending',
  fetching: 'health.researchCandidates.delivery.fetching',
  fetched: 'health.researchCandidates.delivery.fetched',
  'auth-required': 'health.researchCandidates.delivery.authRequired',
  queued: 'health.researchCandidates.delivery.queued',
  running: 'health.researchCandidates.delivery.running',
  completed: 'health.researchCandidates.delivery.completed',
  failed: 'health.researchCandidates.delivery.failed',
  skipped: 'health.researchCandidates.delivery.skipped',
} satisfies Record<ResearchCandidateIngestStatus, MessageKey>;

export function countResearchDeliveries(deliveries: unknown[]) {
  const counts = new Map<MessageKey, number>();
  for (const item of deliveries) {
    const status = item && typeof item === 'object' && 'status' in item ? item.status : null;
    const key =
      typeof status === 'string' && Object.hasOwn(DELIVERY_STATUS_MESSAGE, status)
        ? DELIVERY_STATUS_MESSAGE[status as ResearchCandidateIngestStatus]
        : 'tasks.unknownDelivery';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** 只取持久化结果里明确列出的页面。旧结果可能缺失，也可能有已删除的页面。 */
export function resultSlugs(result: Record<string, unknown> | null) {
  const slugs = [result?.pagesCreated, result?.pagesUpdated].flatMap((value) =>
    Array.isArray(value) ? value : [],
  );
  slugs.push(result?.slug, result?.pageSlug);
  return new Set(slugs.filter((slug): slug is string => typeof slug === 'string' && !!slug));
}

export function taskArticleLinks(slugs: Set<string>, pages: WikiPage[], subjectSlug: string) {
  const titles = new Map(contentPages(pages).map((page) => [page.slug, page.title]));
  return Array.from(slugs).flatMap((slug) => {
    const title = titles.get(slug);
    return title ? [{ title, href: withSubjectParam('/wiki/' + slug, subjectSlug) }] : [];
  });
}
