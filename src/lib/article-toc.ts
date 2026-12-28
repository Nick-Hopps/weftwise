import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type { Heading, Node, Parent, Root } from 'mdast';
import type { Plugin } from 'unified';
import { SUBJECT_SLUG_RE } from '@/lib/slug';

export interface ArticleTocHeading {
  id: string;
  text: string;
  depth: 2 | 3 | 4;
}

interface HeadingData {
  hProperties?: Record<string, unknown>;
}

const WIKILINK_RE = /\[\[([^\[\]]+?)\]\]/g;

function isParent(node: Node): node is Parent {
  return 'children' in node && Array.isArray((node as Parent).children);
}

/**
 * 别名里不能出现的节点类型：它们的源码必然带方括号，提取侧因此一条都不认。
 * `link` / `linkReference` 还会渲染成非法的嵌套 `<a>`（SSR 出的 HTML 被浏览器
 * 自动闭合，与 React 虚拟 DOM 不一致 → hydration mismatch）。
 */
const ALIAS_FORBIDDEN_TYPES = new Set([
  'link',
  'linkReference',
  'image',
  'imageReference',
  'footnoteReference',
]);

/**
 * 别名节点是否可以进链接。判据对齐提取侧的正则：裸方括号一律拒绝，**行内代码除外**
 * —— 提取侧先 mask 掉 `` `…` `` 再匹配，那里的方括号它根本看不见，拒绝反而制造反向漂移。
 * 拿不准一律判不安全：少成一条链接只是原文照显，多成一条则是凭空捏造链接图外的目标。
 */
export function isSafeAliasNode(node: Node): boolean {
  if (ALIAS_FORBIDDEN_TYPES.has(node.type)) return false;
  if (node.type === 'inlineCode' || node.type === 'code') return true;
  const value = 'value' in node ? node.value : undefined;
  if (typeof value === 'string') return !/[[\]]/.test(value);
  if (isParent(node)) return node.children.every(isSafeAliasNode);
  return true;
}

function visibleWikiLinkText(inner: string, slugTitles?: Record<string, string>): string {
  const pipeIndex = inner.indexOf('|');
  if (pipeIndex >= 0) {
    const alias = inner.slice(pipeIndex + 1).trim();
    if (alias || !slugTitles) return alias;
    inner = inner.slice(0, pipeIndex);
  }

  let body = inner;
  const colonIndex = inner.indexOf(':');
  if (colonIndex > 0 && SUBJECT_SLUG_RE.test(inner.slice(0, colonIndex).trim())) {
    body = inner.slice(colonIndex + 1);
  }
  const hashIndex = body.indexOf('#');
  const label = (hashIndex >= 0 ? body.slice(0, hashIndex) : body).trim();
  return body === inner && slugTitles && Object.hasOwn(slugTitles, label) ? slugTitles[label] : label;
}

/** 取 Markdown 节点的可见文字，供目录标题和采集时的链接标签比较共用。 */
export function visibleText(node: Node): string {
  if ('value' in node && typeof node.value === 'string') return node.value;
  if (node.type === 'image' && 'alt' in node) {
    return typeof node.alt === 'string' ? node.alt : '';
  }
  if (node.type === 'break') return ' ';
  if (!isParent(node)) return '';
  return node.children.map(visibleText).join('');
}

function headingText(heading: Heading, slugTitles?: Record<string, string>): string {
  // 锚点沿用历史算法。阅读目录里目标须和正文一样完整落在普通文本节点中，
  // 别名可以跨节点。先记录起点，避免把代码或公式中的同形文字当成链接。
  const starts = new Set<number>();
  let value = '';
  function collect(node: Node) {
    if (isParent(node)) return node.children.forEach(collect);
    const part = visibleText(node);
    if (node.type === 'text') {
      for (const match of part.matchAll(/\[\[[^[\]|]+(?:\||\]\])/g)) starts.add(value.length + match.index);
    }
    value += part;
  }
  if (slugTitles) collect(heading);
  else value = visibleText(heading);
  return value
    .replace(WIKILINK_RE, (match, inner: string, at: number) =>
      slugTitles && !starts.has(at) ? match : visibleWikiLinkText(inner, slugTitles))
    .replace(/\s+/g, ' ')
    .trim();
}

function headingId(text: string): string {
  return text
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/^-+|-+$/g, '') || 'section';
}

export function annotateArticleHeadings(tree: Root, slugTitles?: Record<string, string>): ArticleTocHeading[] {
  const counts = new Map<string, number>();
  const used = new Set<string>();
  const headings: ArticleTocHeading[] = [];

  for (const node of tree.children) {
    if (node.type !== 'heading' || node.depth < 2 || node.depth > 4) continue;

    const text = headingText(node) || 'Section';
    const baseId = headingId(text);
    const count = (counts.get(baseId) ?? 0) + 1;
    counts.set(baseId, count);
    const preferred = count === 1 ? baseId : `${baseId}-${count}`;
    // “Plan 2”与第二个“Plan”都想用 plan-2。原锚点仍指向首项。
    // 标题归一化不会产生连续短横线，冲突后缀不会占用其他标题的旧 ID。
    let id = preferred;
    for (let suffix = 2; used.has(id); suffix++) id = `${preferred}--${suffix}`;
    used.add(id);
    const data = (node.data ?? {}) as HeadingData;
    const depth = node.depth as ArticleTocHeading['depth'];
    node.data = {
      ...node.data,
      hProperties: { ...data.hProperties, id },
    };
    // 目录跟随正文显示标题，锚点仍由原始标题确定，保留历史链接。
    headings.push({ id, text: slugTitles ? headingText(node, slugTitles) || text : text, depth });
  }

  return headings;
}

export const remarkArticleHeadings: Plugin<[], Root> = () => (tree: Root) => {
  annotateArticleHeadings(tree);
};

// 标题中的行内公式、删除线等会改变可见文本，两条路径须使用相同的解析规则。
export function createArticleParser(enableMath: boolean, { frontmatter = true } = {}) {
  const parser = unified().use(remarkParse);
  if (frontmatter) parser.use(remarkFrontmatter, ['yaml']);
  parser.use(remarkGfm);
  return enableMath ? parser.use(remarkMath) : parser;
}

export function extractArticleToc(markdown: string, slugTitles?: Record<string, string>): ArticleTocHeading[] {
  return annotateArticleHeadings(createArticleParser(true).parse(markdown), slugTitles);
}
