import type { Subject, TitleResolver, WikiFrontmatter } from '@/lib/contracts';
import { pageAliasSlugs, pageTitleMap } from './wikilinks';
import * as pagesRepo from '../db/repos/pages-repo';
import * as subjectsRepo from '../db/repos/subjects-repo';

/** 校验与索引共用原始标题查找。未命中时由 extractWikiLinks 统一退回 slug。 */
export function buildTitleResolver(
  currentSubject: Subject,
  local = pagesRepo.getTitleToSlugMap(currentSubject.id),
  resolveSubject: (slug: string) => Subject | null = subjectsRepo.getBySlug,
): TitleResolver {
  const titleMaps = new Map([[currentSubject.slug, local]]);
  return (title, targetSubjectSlug = currentSubject.slug) => {
    let titleMap = titleMaps.get(targetSubjectSlug);
    if (!titleMap) {
      const target = resolveSubject(targetSubjectSlug);
      if (!target) return undefined;
      titleMap = pagesRepo.getTitleToSlugMap(target.id);
      titleMaps.set(targetSubjectSlug, titleMap);
    }
    return titleMap.get(title) ?? titleMap.get(title.toLowerCase());
  };
}

/** 模拟索引第一遍写入后的本主题目录。未变页面保留标题和旧地址，已改页面以新文件头为准。 */
export function projectedPageDirectory(
  subjectId: Subject['id'],
  changes: ReadonlyMap<string, Pick<WikiFrontmatter, 'title' | 'aliases'> | null>,
) {
  const pages = new Map(pagesRepo.getAllPages(subjectId).map(({ slug, title }) => [slug, { slug, title }]));
  const aliases = pagesRepo.getPageAliases(subjectId).filter(({ newSlug }) => !changes.has(newSlug));
  for (const [slug, next] of changes) {
    if (!next) {
      pages.delete(slug);
      continue;
    }
    pages.set(slug, { slug, title: next.title || slug });
    for (const oldSlug of pageAliasSlugs(slug, next.aliases ?? [])) aliases.push({ oldSlug, newSlug: slug });
  }
  const knownSlugs = new Set(pages.keys());
  for (const { oldSlug, newSlug } of aliases) if (pages.has(newSlug)) knownSlugs.add(oldSlug);
  return { knownSlugs, titleMap: pageTitleMap(pages.values(), aliases) };
}
