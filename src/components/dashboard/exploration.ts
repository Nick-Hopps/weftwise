import { distinguishPageTitles } from '@/lib/path-display';
import { connections, visibleEdges, type Edge } from '@/components/graph/graph-data';
import type { WikiLink, WikiPage } from '@/lib/contracts';

type Page = Pick<WikiPage, 'slug' | 'title' | 'summary' | 'tags' | 'updatedAt'>;
export interface Exploration {
  pages: Page[];
  edges: Edge[];
  initial: string | null;
}

/** 只把当前主题内实际存在的页面和去重后的有向边交给客户端，避免发送原文上下文。 */
export function buildExploration(
  subjectId: string,
  records: (Page & { subjectId: string })[],
  links: Omit<WikiLink, 'context'>[],
): Exploration {
  const pages = distinguishPageTitles(
    records.filter((p) => p.subjectId === subjectId && !p.tags.includes('meta')),
  )
    .map(({ slug, title, summary, tags, updatedAt }) => ({ slug, title, summary, tags, updatedAt }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.slug.localeCompare(b.slug));
  const slugs = new Set(pages.map((p) => p.slug));
  const edges = visibleEdges(slugs, links
    .filter(({ subjectId: from, targetSubjectId: to }) => from === subjectId && to === subjectId)
    .map(({ sourceSlug, targetSlug }) => [sourceSlug, targetSlug]));
  const graph = connections(edges);
  let initial: string | null = null;
  let best = -1;
  for (const page of pages) {
    const degree = graph.get(page.slug)?.size ?? 0;
    if (degree > best) {
      initial = page.slug;
      best = degree;
    }
  }
  return { pages, edges, initial };
}
