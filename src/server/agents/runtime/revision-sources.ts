import matter from 'gray-matter';
import type { Root, RootContent } from 'mdast';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { rawFrontmatterData } from './assemble-writer-page';
import { degradeAllFigureSlots } from '../../wiki/figure-slot';
import { parseFrontmatter } from '../../wiki/frontmatter';
import type { AgentContext, CitedSource } from '../types';
import type { WebSearchResult } from '../../search/web-search';

const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

/** 追加一条实际采用的摘录，或在重做该页时撤销其全部摘录。旧断点无法细分的内容归原引用页共享。 */
export function updatePageCitation(source: CitedSource, slug: string, snippet: string | null): CitedSource {
  const { excerptsByPage, ...base } = source;
  const pages = new Map<string, string[]>();
  for (const page of source.citedBy) {
    const previous = excerptsByPage?.[page];
    pages.set(page, Array.isArray(previous) ? previous : [source.fallbackContent]);
  }
  if (snippet === null) pages.delete(slug);
  else pages.set(slug, [...new Set([...(pages.get(slug) ?? []), snippet])]);
  const excerpts = [...new Set([...pages.values()].flat().filter(Boolean))];
  return {
    ...base, citedBy: [...pages.keys()], fallbackContent: excerpts.join('\n\n'),
    ...(pages.size > 1 || excerpts.length > 1 ? { excerptsByPage: Object.fromEntries(pages) } : {}),
  };
}

/** 使用渲染侧的 Markdown 语义，跳过代码、公式以及本地资产路径。 */
function visibleMarkdown(body: string) {
  const tree: Root = markdown.parse(degradeAllFigureSlots(body).content);
  const links = new Set<string>();
  const definitions = new Map<string, string>();
  const references = new Set<string>();
  const add = (url: string) => {
    if (/^(?:https?:)?\/\//i.test(url)) links.add(url);
  };
  const visit = (node: Root | RootContent) => {
    if (node.type === 'link' || node.type === 'image') add(node.url);
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    if (node.type === 'linkReference' || node.type === 'imageReference') references.add(node.identifier);
    if ('children' in node) node.children.forEach(visit);
  };
  visit(tree);
  for (const id of references) add(definitions.get(id) ?? '');
  return { links, hasBody: tree.children.some(node => node.type !== 'definition' && node.type !== 'footnoteDefinition') };
}

export function hasArticleBody(content: string): boolean {
  return visibleMarkdown(parseFrontmatter(content).body).hasBody;
}

/** 增益、补讲和核查只信任本页实际返回的证据。无法佐证新增正文外链时保留输入，避免删掉出处后留下断言。 */
export function checkSources(
  page: { slug?: string; content?: string },
  candidate: string | undefined,
  ctx: Pick<AgentContext, 'emit'>,
  results: WebSearchResult[] = [],
  declared: Array<{ url?: unknown }> = [],
): { content: string; cited: WebSearchResult[] } | undefined {
  const previous = page.content ?? '';
  const baseline = parseFrontmatter(previous);
  const { body } = parseFrontmatter(candidate ?? '');
  const hits = new Map(results.map((r) => [r.url, r]));
  const { links: added, hasBody } = visibleMarkdown(body);
  if (added.size) for (const url of visibleMarkdown(baseline.body).links) added.delete(url);
  if (!hasBody || [...added].some(url => !hits.has(url))) {
    ctx.emit('ingest:warn', 'Revision returned an empty body or an unsupported link. Kept the draft.', {
      slug: page.slug ?? null,
    });
    return;
  }
  if (Array.isArray(declared)) {
    for (const entry of declared) {
      const url = typeof entry?.url === 'string' ? entry.url.trim() : '';
      if (url && hits.has(url)) added.add(url);
    }
  }
  const cited = [...added].map(url => hits.get(url)!);
  const sources = [...baseline.data.sources];
  for (const url of added) if (!sources.includes(url)) sources.push(url);
  // 只序列化页头。整篇 stringify 会给原本没有换行的正文追加换行。
  const header = sources.length === baseline.data.sources.length
    ? previous.slice(0, previous.length - baseline.body.length)
    : matter.stringify('', { ...rawFrontmatterData(previous), sources }).trimEnd() + '\n';
  return { content: header + body, cited };
}
