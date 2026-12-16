import type { ReadingConnectionsData, ReadingFooterData, Subject, WikiPage } from '@/lib/contracts';
import { readingMetrics } from '@/lib/reading-metrics';
import { isMetaPage } from '../db/repos/pages-repo';
import { META_PAGE_SLUGS } from '../wiki/page-identity';

type Page = Pick<WikiPage, 'slug' | 'subjectId' | 'title' | 'summary' | 'tags'>;
type Workspace = Pick<Subject, 'id' | 'slug' | 'name'>;
interface Input {
  subject: Workspace;
  slug: string;
  links: ReadingConnectionsData;
  pages: readonly Page[];
  outgoing: readonly Page[];
  backlinks: readonly Page[];
  subjectById: (id: string) => Workspace | null | undefined;
  readBody: (slug: string) => string | null;
}

/** 上下篇来自同一份有效路线。应用标注优先，再按正文出现顺序、反向引用补齐。 */
export function readingFooter(input: Input): ReadingFooterData {
  const { subject, slug, links } = input;
  const local = new Map(input.pages.map((page) => [page.slug, page]));
  const result: ReadingFooterData = { related: [], previous: links.previous };
  const next = links.next && local.get(links.next.slug);
  if (next) {
    const body = input.readBody(next.slug);
    if (body !== null) {
      result.next = {
        slug: next.slug,
        title: next.title,
        summary: next.summary,
        minutes: readingMetrics(body).minutes || undefined,
      };
    }
  }
  const key = (subjectId: string, slug: string) => subjectId + ':' + slug;
  const seen = new Set([key(subject.id, slug)]);
  for (const target of [links.previous, links.next, ...links.prerequisites, ...links.background]) {
    if (target) seen.add(key(subject.id, target.slug));
  }
  function add(page: Page | undefined, kind: ReadingFooterData['related'][number]['kind']) {
    if (!page || isMetaPage(page) || META_PAGE_SLUGS.has(page.slug)) return;
    const identity = key(page.subjectId, page.slug);
    if (seen.has(identity)) return;
    const workspace = page.subjectId === subject.id ? subject : input.subjectById(page.subjectId);
    if (!workspace) return;
    seen.add(identity);
    result.related.push({
      kind,
      subjectSlug: workspace.slug,
      subjectName: workspace.name,
      slug: page.slug,
      title: page.title,
      summary: page.summary,
    });
  }
  for (const item of links.applications) {
    if (result.related.length >= 3) break;
    add(local.get(item.slug), 'application');
  }
  for (const page of input.outgoing) {
    if (result.related.length >= 3) break;
    add(page, 'outgoing');
  }
  for (const page of input.backlinks) {
    if (result.related.length >= 3) break;
    add(page, 'incoming');
  }
  return result;
}
