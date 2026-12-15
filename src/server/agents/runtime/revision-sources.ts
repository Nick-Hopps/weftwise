import matter from 'gray-matter';
import type { Root, RootContent } from 'mdast';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { rawFrontmatterData } from './assemble-writer-page';
import { degradeAllFigureSlots } from '../../wiki/figure-slot';
import { parseFrontmatter } from '../../wiki/frontmatter';
import type { AgentContext } from '../types';
import type { WebSearchResult } from '../../search/web-search';

const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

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
  // 无新增出处时保留头部字节。需要重排 YAML 时仍保留用户自定义字段。
  const content = sources.length === baseline.data.sources.length
    ? previous.slice(0, previous.length - baseline.body.length) + body
    : matter.stringify(body, { ...rawFrontmatterData(previous), sources });
  return { content, cited };
}
