import type { WikiPage } from './contracts';
import { withSubjectParam } from './subject-nav';
import { contentPages } from './tags';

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
