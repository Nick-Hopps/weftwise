/**
 * Wikilink extraction and resolution utilities.
 * All functions are pure with no side effects.
 *
 * Supported formats:
 *   [[Target]]
 *   [[Target|Alias]]
 *   [[Target#Section]]
 *   [[Target#Section|Alias]]
 *   [[other-subject:Target]]
 *   [[other-subject:Target|Alias]]
 *   [[other-subject:page-slug#Section]]
 *
 * The `subject:` prefix opts a link out of the current page's subject and
 * routes it to a different subject's page. The prefix must be a kebab-case
 * subject slug; otherwise the entire token is treated as a same-subject title.
 */

import { normalizeSlug } from './page-identity';
import { SUBJECT_SLUG_RE } from '@/lib/slug';
import type { ExtractedLink, TitleResolver } from '@/lib/contracts';

export type { ExtractedLink, TitleResolver };

/** DB 目录和写入前预览共用标题、旧地址的大小写与优先级。 */
export function pageTitleMap(
  pages: Iterable<{ slug: string; title: string }>,
  aliases: Iterable<{ oldSlug: string; newSlug: string }>,
) {
  const map = new Map<string, string>();
  for (const { title, slug } of pages) {
    map.set(title, slug);
    map.set(title.toLowerCase(), slug);
  }
  for (const { oldSlug, newSlug } of aliases) {
    map.set(oldSlug, newSlug);
    map.set(oldSlug.toLowerCase(), newSlug);
  }
  return map;
}

export function pageAliasSlugs(slug: string, aliases: readonly string[]) {
  return [...new Set(aliases.map(normalizeSlug))].filter(alias => alias && alias !== slug);
}

export interface ExtractWikiLinksOptions {
  /**
   * The slug of the subject whose markdown is being parsed. Used as the fallback
   * subject for any wikilink without an explicit `subject:` prefix.
   */
  currentSubjectSlug?: string;
  /**
   * Optional resolver from raw page title + target Subject to slug. Returning
   * `undefined` falls back to `normalizeSlug(title)`.
   */
  titleResolver?: TitleResolver;
}

interface ResolvedTarget {
  targetSubjectSlug: string;
  rawTitle: string;
  pagePart: string;
}

const WIKILINK_RE = /\[\[([^\[\]]+?)\]\]/g;

function maskCodeBlocks(markdown: string): string {
  let masked = markdown.replace(/```[\s\S]*?```/g, (match) =>
    ' '.repeat(match.length)
  );
  masked = masked.replace(/`[^`]*`/g, (match) => ' '.repeat(match.length));
  return masked;
}

function splitOnFirst(input: string, separator: string): [string, string | null] {
  const idx = input.indexOf(separator);
  if (idx === -1) return [input, null];
  return [input.slice(0, idx), input.slice(idx + separator.length)];
}

/**
 * Decompose the inner content of a `[[…]]` token into the subject slug, the
 * raw page title (before normalization), and the alias (if any).
 *
 * `currentSubjectSlug` is the fallback when no explicit `subject:` prefix is
 * present. Pass an empty string when the caller has no notion of "current
 * subject".
 */
function parseLinkInner(
  inner: string,
  currentSubjectSlug: string,
): ResolvedTarget & { alias: string | null } {
  // 1. Split off alias on the first `|`
  const [beforeAlias, aliasRaw] = splitOnFirst(inner, '|');
  const alias = aliasRaw !== null ? aliasRaw.trim() || null : null;

  // 2. Detect `subject:` prefix — only when the prefix is a valid slug
  let targetSubjectSlug = currentSubjectSlug;
  let body = beforeAlias;
  const colonIdx = beforeAlias.indexOf(':');
  if (colonIdx > 0) {
    const candidate = beforeAlias.slice(0, colonIdx).trim();
    if (SUBJECT_SLUG_RE.test(candidate)) {
      targetSubjectSlug = candidate;
      body = beforeAlias.slice(colonIdx + 1);
    }
  }

  // 3. Strip section anchor
  const [pagePart] = splitOnFirst(body, '#');
  const rawTitle = pagePart.trim();

  return { targetSubjectSlug, rawTitle, pagePart, alias };
}

function isExtractWikiLinksOptions(
  arg: TitleResolver | ExtractWikiLinksOptions | undefined,
): arg is ExtractWikiLinksOptions {
  return typeof arg === 'object' && arg !== null;
}

export function extractWikiLinks(markdown: string): ExtractedLink[];
export function extractWikiLinks(
  markdown: string,
  titleResolver: TitleResolver,
): ExtractedLink[];
export function extractWikiLinks(
  markdown: string,
  options: ExtractWikiLinksOptions,
): ExtractedLink[];
export function extractWikiLinks(
  markdown: string,
  arg?: TitleResolver | ExtractWikiLinksOptions,
): ExtractedLink[] {
  let titleResolver: TitleResolver | undefined;
  let currentSubjectSlug = '';

  if (typeof arg === 'function') {
    titleResolver = arg;
  } else if (isExtractWikiLinksOptions(arg)) {
    titleResolver = arg.titleResolver;
    currentSubjectSlug = arg.currentSubjectSlug ?? '';
  }

  const masked = maskCodeBlocks(markdown);
  const links: ExtractedLink[] = [];

  let match: RegExpExecArray | null;
  WIKILINK_RE.lastIndex = 0;

  while ((match = WIKILINK_RE.exec(masked)) !== null) {
    const raw = match[0];
    const inner = match[1];
    const start = match.index;
    const end = start + raw.length;

    const parsed = parseLinkInner(inner, currentSubjectSlug);
    const { rawTitle, alias, targetSubjectSlug } = parsed;

    const target = titleResolver?.(rawTitle, targetSubjectSlug) ?? normalizeSlug(rawTitle);
    if (target === '') continue;

    links.push({
      raw,
      rawTitle,
      target,
      targetSubjectSlug,
      alias,
      position: { start, end },
    });
  }

  return links;
}

/** 已解析链接的显示名范围。标题可能与主题或锚点同名，别名也可能与标题相同。 */
export function wikiLinkLabelRange(link: ExtractedLink, inlineAlias = false) {
  // 阅读页保留跨节点别名的行内排版及空格，单节点别名和普通标题各自去掉首尾空白。
  if (inlineAlias && link.alias) {
    return { start: link.position.start + link.raw.indexOf('|') + 1, end: link.position.end - 2 };
  }
  const label = link.alias ?? link.rawTitle;
  const limit = link.alias ? link.raw.length : link.raw.search(/[#|\]]/) - 1;
  const start = link.position.start + link.raw.lastIndexOf(label, limit);
  return { start, end: start + label.length };
}

/**
 * Resolve a raw wikilink text (the inner content of `[[…]]`) to a structured
 * subject + slug pair. Subject prefix is stripped, alias and section are
 * dropped.
 */
export function resolveWikiLinkTarget(
  link: string,
  currentSubjectSlug = '',
): { subjectSlug: string; slug: string } {
  const parsed = parseLinkInner(link, currentSubjectSlug);
  return {
    subjectSlug: parsed.targetSubjectSlug,
    slug: normalizeSlug(parsed.rawTitle),
  };
}

/**
 * Canonicalize a wikilink target text to its normalized page slug.
 * Subject prefix and alias/section are stripped.
 */
export function normalizeWikiLink(raw: string): string {
  return resolveWikiLinkTarget(raw).slug;
}

/**
 * 正文里是否已经存在一条指向本 subject 内 `targetSlug` 的 wikilink。
 *
 * missing-crossref 的判据单一真实源：lint discovery
 * （`services/lint-semantic-validation.ts`）与 Fix 写后复检
 * （`services/fix-crossref-postcondition.ts`）共用它。两边各写一份就会漂移成
 * 「发现时说缺链接、复检时说不缺」的相反结论。
 *
 * `resolveTitle` 把原始标题映射为 slug（未命中返回 `undefined` 以回落
 * `normalizeSlug`）；**只在同 subject 的链接上生效** —— 跨主题 `[[other:Title]]`
 * 的标题必须由对方 subject 解析，拿本 subject 的映射去解会串线。
 */
export function hasSameSubjectLinkTo(
  content: string,
  targetSlug: string,
  subjectSlug: string,
  resolveTitle?: (title: string) => string | undefined,
): boolean {
  const links = extractWikiLinks(content, {
    currentSubjectSlug: subjectSlug,
    titleResolver: (title, targetSubjectSlug) => (
      targetSubjectSlug === subjectSlug ? resolveTitle?.(title) : undefined
    ),
  });
  return links.some((link) => (
    link.targetSubjectSlug === subjectSlug && link.target === targetSlug
  ));
}
