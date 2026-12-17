import type { Root } from 'mdast';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type { ReadingConnectionsData, WikiPage } from '@/lib/contracts';
import { extractWikiLinks } from '../wiki/wikilinks';
import { isMetaPage } from '../db/repos/pages-repo';
import { META_PAGE_SLUGS } from '../wiki/page-identity';
import { pruneOrder } from './order';

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
type Group = Exclude<keyof ReadingConnectionsData, 'next' | 'previous'>;

/** 推荐顺序只用于上一篇和下一篇。标注有冲突时退为背景。 */
export function readingConnections(input: {
  subjectSlug: string;
  slug: string;
  body: string;
  order: readonly string[];
  pages: readonly Pick<WikiPage, 'slug' | 'title' | 'tags'>[];
  titleToSlug: ReadonlyMap<string, string>;
}): ReadingConnectionsData {
  const { subjectSlug, slug, body, order, titleToSlug } = input;
  const links: ReadingConnectionsData = { prerequisites: [], background: [], applications: [] };
  const titles = new Map(input.pages.filter(p => !isMetaPage(p) && !META_PAGE_SLUGS.has(p.slug)).map(p => [p.slug, p.title]));
  if (!titles.has(slug)) return links;
  const groups = new Map<string, Set<Group>>();
  if (body.includes('[!background]')) {
    const tree: Root = parser.parse(body);
    const lines = body.split(/\r\n?|\n/);
    for (const block of tree.children) {
      if (block.type !== 'blockquote') continue;
      const first = block.children[0];
      const head = first?.type === 'paragraph' && first.children[0];
      if (!head || head.type !== 'text' || !head.position) continue;
      const match = /^\[!background\][ \t]*([^\r\n]*)/.exec(head.value);
      if (!match) continue;
      const label = match[1].trim();
      const kind = /^(先修|Prerequisites)$/i.test(label) ? 'prerequisites'
        : /^(应用|Applications)$/i.test(label) ? 'applications' : 'background';
      // Markdown 硬换行将标题和正文拆成不同节点。用源码行定位，后续说明不参与分类。
      const line = head.position.start.line + 1;
      const source = lines[line - 1]?.replace(/^ {0,3}>[ \t]*/, '').trimStart();
      if (!source) continue;
      for (const node of first.children) {
        if (node.type !== 'text' || !node.position) continue;
        const text = node.value.split(/\r\n?|\n/)[line - node.position.start.line];
        if (!text) continue;
        for (const link of extractWikiLinks(text, {
          currentSubjectSlug: subjectSlug,
          titleResolver: title => titleToSlug.get(title) ?? titleToSlug.get(title.toLowerCase()),
        })) {
          const { target } = link;
          if (link.targetSubjectSlug !== subjectSlug || target === slug || !titles.has(target)) continue;
          const types = groups.get(target) ?? new Set<Group>();
          const firstLink = source.startsWith('[[') && !text.slice(0, link.position.start).trim()
            && (node.position.start.line < line || node.position.start.column === lines[line - 1].indexOf('[[') + 1);
          types.add(firstLink ? kind : 'background');
          groups.set(target, types);
        }
      }
    }
  }
  for (const [target, types] of groups) {
    const pre = types.has('prerequisites');
    const app = types.has('applications');
    const key = pre === app ? 'background' : pre ? 'prerequisites' : 'applications';
    links[key].push({ slug: target, title: titles.get(target)! });
  }
  const path = pruneOrder(order, new Set(titles.keys()));
  const index = path.indexOf(slug);
  const next = index >= 0 && path[index + 1];
  if (index > 0) links.previous = { slug: path[index - 1], title: titles.get(path[index - 1])! };
  if (next) links.next = { slug: next, title: titles.get(next)! };
  return links;
}
