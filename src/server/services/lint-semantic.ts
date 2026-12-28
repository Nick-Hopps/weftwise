/**
 * Lint Phase 2 — semantic 检查（LLM）。
 *
 * 覆盖：contradictions / missing cross-references / coverage gaps。
 * 页面按字符预算分批送入 LLM（generateObject + zod schema）。
 */

import * as pagesRepo from '../db/repos/pages-repo';
import { MARKDOWN_FRONTMATTER_START } from '@/lib/ingest-input';
import { parseMarkdown } from '../sources/parsers/markdown-parser';
import { resolveTask } from '../llm/task-router';
import { DEFAULT_CONTEXT_WINDOW } from '../reading-path/capacity';
import { countTokens } from '../sources/source-chunker';
import { lintExcerpts, renderLintExcerpts, type LintPage, type LintSpan } from '../llm/prompts/lint-excerpts';
import { scanWikiPages } from '../wiki/wiki-store';
import { generateStructuredOutput } from '../llm/provider-registry';
import {
  LintResultSchema,
  LINT_SYSTEM_PROMPT,
  buildLintUserPrompt,
} from '../llm/prompts/lint-prompt';
import { getWikiLanguage } from '../db/repos/settings-repo';
import type { PromptContext } from '../llm/prompts/prompt-context';
import type { LintFinding, Subject } from '@/lib/contracts';
import { validateSemanticFindings } from './lint-semantic-validation';

const MAX_SEMANTIC_PROMPT_CHARS = 120_000;

interface Page extends LintPage {
  rawLength: number;
}

/** 旧分批作为请求数上限。重排按实际摘录估算，避免一篇长文单独占满比较批次。 */
function batchesFor(pages: Page[], parts: Map<string, LintSpan[]>, context: PromptContext) {
  const legacy: Page[][] = [];
  let length = 0;
  for (const page of pages) {
    if (!legacy.length || length + page.rawLength > MAX_SEMANTIC_PROMPT_CHARS) {
      legacy.push([]);
      length = 0;
    }
    legacy.at(-1)!.push(page);
    length += page.rawLength;
  }
  if (legacy.length <= 1) return legacy;

  const route = resolveTask('lint');
  // 为结构化输出的 schema 和固定指令留量。只在有空间时合批，不提高调用上限。
  const fixed = buildLintUserPrompt([{ slug: '', title: '', content: '' }], context);
  const limit = (route.contextWindow ?? DEFAULT_CONTEXT_WINDOW) - route.maxTokens
    - countTokens(LINT_SYSTEM_PROMPT + fixed) - 1024;
  function sizeOf(page: Page, shown = parts) {
    const text = renderLintExcerpts(shown.get(page.slug)!, page.content);
    return { chars: text.length, tokens: countTokens(text) + countTokens(page.slug + ' ' + page.title) + 16 };
  }
  const costs = new Map(pages.map(page => [page, sizeOf(page)]));
  const compact: Page[][] = [];
  let chars = 0, tokens = 0;
  for (const page of pages) {
    const cost = costs.get(page)!;
    if (!compact.length || chars + cost.chars > MAX_SEMANTIC_PROMPT_CHARS || tokens + cost.tokens > limit) {
      compact.push([]);
      chars = tokens = 0;
    }
    compact.at(-1)!.push(page);
    chars += cost.chars;
    tokens += cost.tokens;
  }
  const batches = compact.length > legacy.length ? legacy : compact;
  // 末批落单时移一篇，或合并相邻的两篇单页。短文不裁减，长文最多让出两成摘录。
  for (let i = batches.length - 1; i > 0; i--) {
    const last = batches[i], previous = batches[i - 1];
    if (last.length !== 1 || previous.length === 2) continue;
    const a = previous.at(-1)!, b = last[0];
    const cost = costs.get(a)!.tokens + costs.get(b)!.tokens;
    if (cost > limit) {
      if (cost * 0.8 > limit) continue;
      const pair = lintExcerpts([a, b], 8000);
      if (!pair.get(a.slug)?.length || !pair.get(b.slug)?.length ||
          sizeOf(a, pair).tokens + sizeOf(b, pair).tokens > limit) continue;
      for (const [slug, partsShown] of pair) parts.set(slug, partsShown);
    }
    last.unshift(previous.pop()!);
    if (!previous.length) batches.splice(i - 1, 1);
  }
  return batches;
}

/** 复用采集对 YAML、JSON 和分隔线的判定，但逐字证据仍以含原行尾的文件正文为准。 */
function bodyForAudit(raw: string): string {
  if (!MARKDOWN_FRONTMATTER_START.test(raw)) {
    // 只处理已知数据格式。显式指定其他格式或标记异常时，不尝试执行解析引擎，也不把整页发给模型。
    return /^\uFEFF?---[^\S\r\n]*[a-z]/i.test(raw) ? '' : raw;
  }
  let body: string;
  try {
    body = parseMarkdown('wiki.md', raw, { wikiPage: true }).cleanText;
  } catch {
    // 头部边界不明时整页不外送。文件头本身由确定性检查独立报告。
    return '';
  }
  const content = raw.replace(/^\uFEFF/, '');
  const normalized = content.replace(/\r\n?/g, '\n');
  if (content === normalized) return body;
  const prefix = normalized.length - body.length;
  let offset = 0;
  for (let i = 0; i < prefix; i++) {
    offset += content.startsWith('\r\n', offset) ? 2 : 1;
  }
  return content.slice(offset);
}

export async function runSemanticChecksForSubject(subject: Subject): Promise<LintFinding[]> {
  const wikiFiles = scanWikiPages(subject.slug);
  if (wikiFiles.length === 0) return [];

  const allPages = pagesRepo.getAllPages(subject.id);
  const titleBySlug = new Map(allPages.map((p) => [p.slug, p.title]));
  const knownPageNames = pagesRepo.getTitleToSlugMap(subject.id);

  const pagesForPrompt = wikiFiles.map((f) => ({
    slug: f.slug,
    title: titleBySlug.get(f.slug) ?? f.slug,
    content: bodyForAudit(f.content),
    rawLength: f.content.length,
  }));
  // 无正文的页面仍参与页面存在性校验，不作为事实片段提交。
  const review = pagesForPrompt.filter(page => page.content.trim());
  if (!review.length) return [];
  const parts = lintExcerpts(review);
  const allFindings: LintFinding[] = [];
  const subjectCtx = {
    slug: subject.slug,
    name: subject.name,
    description: subject.description,
  };

  const promptCtx: PromptContext = {
    language: getWikiLanguage(),
    subject: subjectCtx,
  };

  for (const batch of batchesFor(review, parts, promptCtx)) {
    const shown = new Map(batch.map(page => [page.slug, parts.get(page.slug)!]));
    const userPrompt = buildLintUserPrompt(batch, promptCtx, shown);
    const result = await generateStructuredOutput(
      'lint',
      LintResultSchema,
      LINT_SYSTEM_PROMPT,
      userPrompt,
      { temperature: 0 },
      { schemaRetries: 1, usageSubjectId: subject.id },
    );

    allFindings.push(
      ...validateSemanticFindings(
        result.findings,
        pagesForPrompt,
        subject.slug,
        knownPageNames,
        shown,
      ),
    );
  }

  return allFindings;
}
