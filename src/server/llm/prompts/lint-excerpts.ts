import type { RootContent } from 'mdast';
import { createArticleParser } from '@/lib/article-toc';

export interface LintPage {
  slug: string;
  title: string;
  content: string;
}

export interface LintSpan {
  start: number;
  end: number;
}

interface Candidate {
  body: LintSpan;
  context: LintSpan[];
  score: number;
}

const PAGE_LIMIT = 10_000;
const SKIP = '\n\n[…]\n\n';
const parser = createArticleParser(true, { frontmatter: false });

/** 只给跨页出现的术语加权。不给普通数字加权，避免把不同条件的同值当成同一实验。 */
function terms(text: string) {
  return text.match(/[A-Z][A-Za-z0-9_-]{2,}|\p{Script=Han}{2,12}(?=定义为|是指|称为)|[“「][^”」\n]{2,20}[”」]/gu) ?? [];
}

export function lintExcerpts(pages: readonly LintPage[], budget = PAGE_LIMIT) {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const page of pages) {
    for (const term of new Set(terms(page.content))) {
      if (seen.has(term)) shared.add(term);
      else seen.add(term);
    }
  }
  return new Map(pages.map(page => [page.slug, select(page.content, shared, budget)]));
}

/** 省略标记不属于原文，校验证据时仅使用分开的原文片段。 */
export function renderLintExcerpts(parts: readonly LintSpan[], content: string) {
  if (!parts.length) return SKIP;
  return (parts[0].start === 0 ? '' : SKIP)
    + parts.map(p => content.slice(p.start, p.end)).join(SKIP)
    + (parts.at(-1)?.end === content.length ? '' : SKIP);
}

/** 用完整 Markdown 块摘录，保留标题、表头与相邻条件。正文短时不经过重排或序列化。 */
function select(text: string, shared: ReadonlySet<string>, budget: number): LintSpan[] {
  if (text.length <= PAGE_LIMIT) return [{ start: 0, end: text.length }];

  const nodes: RootContent[] = parser.parse(text).children;
  const spans = nodes.map(node => {
    const start = node.position?.start.offset, end = node.position?.end.offset;
    return start === undefined || end === undefined ? undefined : { start, end };
  });
  const headings: LintSpan[] = [];
  const candidates: Candidate[] = [];
  const raw = (s: LintSpan) => text.slice(s.start, s.end);
  function add(body: LintSpan, context: LintSpan[], priority = 0) {
    const value = raw(body);
    const score = priority
      + (/\d/.test(value) ? 2 : 0)
      + (/\d[.,]\d|[%‰°]|[12]\d{3}\s*年/.test(value) ? 1 : 0)
      + (/定义为|是指|称为|分母|勘误|\b(?:defined as|means|correction)\b/i.test(value) ? 4 : 0)
      + (terms(value).some(term => shared.has(term)) ? 2 : 0);
    candidates.push({ body, context, score });
  }
  let previous: LintSpan | undefined;
  for (const [index, node] of nodes.entries()) {
    const block = spans[index];
    if (!block) continue;
    const { start: from, end: to } = block;
    if (node.type === 'heading') {
      headings.length = node.depth - 1;
      headings.push(block);
      previous = undefined;
      continue;
    }
    const context = headings.filter(Boolean);
    if (node.type === 'table' && node.children.length > 1) {
      if (previous && previous.end - previous.start <= 500) context.push(previous);
      const note = spans[index + 1];
      if (note && /^(?:>\s*)?\**(?:注(?:释|意)?|说明|更正|勘误|notes?|correction|erratum)\**\s*[:：.．]/i.test(raw(note))) {
        context.push(note);
      }
      if (to - from <= PAGE_LIMIT / 3) {
        add(block, context, 8);
      } else {
        // 过长表格按整行取样。每行依赖同一份表头和对齐行，绝不将不同列拼在一起。
        const rows = node.children.slice(1);
        const first = rows[0].position!.start.offset!;
        context.push({ start: from, end: first });
        for (const row of rows) {
          add({ start: row.position!.start.offset!, end: row.position!.end.offset! }, context, 8);
        }
      }
    } else if (node.type === 'paragraph' && to - from > PAGE_LIMIT / 3
      && node.children.length === 1 && node.children[0].type === 'text') {
      // 超长纯文本段只沿句末拆开，不裁开数值、公式、代码或代理对。
      let start = from;
      for (const match of raw(block).matchAll(/[。！？]|[.!?](?=\s)/g)) {
        const end = from + match.index + 1;
        add({ start, end }, context);
        // 句中的加减号或大于号位于行首时会变成列表或引用。必要时保留前面的句号。
        start = /^[ \t]*(?:[-+][ \t]|>)/.test(text.slice(end, to)) ? end - 1 : end;
      }
      if (start < to) add({ start, end: to }, context);
    } else {
      add(block, context, node.type === 'code' ? -8 : 0);
    }
    previous = node.type === 'paragraph' || node.type === 'blockquote' ? block : undefined;
  }

  // 首尾给出论述范围。在同等优先级内轮流取不同位置，避免长表或重复段落挤掉文末。
  const picked = new Set<LintSpan>();
  let remaining = budget - SKIP.length;
  function take(candidate: Candidate) {
    const next = [...candidate.context, candidate.body].filter(span => !picked.has(span));
    const cost = next.reduce((n, span) => n + span.end - span.start + SKIP.length, 0);
    if (cost > remaining) return;
    for (const span of next) picked.add(span);
    remaining -= cost;
  }
  if (candidates.length) {
    take(candidates[0]);
    take(candidates.at(-1)!);
  }
  const buckets = Array.from({ length: 12 }, () => [] as Candidate[]);
  for (const c of candidates) buckets[Math.floor(c.body.start / text.length * buckets.length)].push(c);
  const ranked = buckets.flatMap(bucket => bucket.sort((a, b) => b.score - a.score).map((c, rank) => ({ c, rank })));
  ranked.sort((a, b) => b.c.score - a.c.score || a.rank - b.rank);
  for (const { c } of ranked) take(c);

  const ranges: LintSpan[] = [];
  for (const span of [...picked].sort((a, b) => a.start - b.start)) {
    const prev = ranges.at(-1);
    if (prev && span.start - prev.end <= SKIP.length && !text.slice(prev.end, span.start).trim()) {
      prev.end = span.end;
    } else {
      ranges.push({ ...span });
    }
  }
  return ranges;
}
