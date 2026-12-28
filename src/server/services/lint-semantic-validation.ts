import type { LintFinding, LintFindingEvidence } from '@/lib/contracts';
import type { LintSpan } from '../llm/prompts/lint-excerpts';
import type { LintResult } from '../llm/prompts/lint-prompt';
import { VerificationExcerpts } from '../agents/runtime/verification-excerpts';
import { normalizeSlug } from '../wiki/page-identity';
import { hasSameSubjectLinkTo } from '../wiki/wikilinks';

export interface SemanticValidationPage {
  slug: string;
  title: string;
  content: string;
}

function buildPageResolver(
  pages: SemanticValidationPage[],
  knownNames?: ReadonlyMap<string, string>,
) {
  const bySlug = new Map(pages.map((page) => [page.slug, page]));
  const slugByName = new Map<string, string>();

  for (const page of pages) {
    slugByName.set(normalizeSlug(page.slug), page.slug);
    slugByName.set(normalizeSlug(page.title), page.slug);
  }
  for (const [name, slug] of knownNames ?? []) {
    if (bySlug.has(slug)) slugByName.set(normalizeSlug(name), slug);
  }

  const resolve = (value: string): string | undefined => {
    const direct = bySlug.has(value) ? value : undefined;
    return direct ?? slugByName.get(normalizeSlug(value));
  };

  return { bySlug, resolve };
}

function validateEvidence(
  evidence: LintResult['findings'][number]['evidence'],
  pages: Map<string, SemanticValidationPage>,
  resolve: (value: string) => string | undefined,
  excerpts: VerificationExcerpts,
  shown?: ReadonlyMap<string, readonly LintSpan[]>,
): LintFindingEvidence[] | null {
  const validated: LintFindingEvidence[] = [];

  for (const item of evidence) {
    const pageSlug = resolve(item.pageSlug);
    const quote = item.quote.trim();
    if (!pageSlug) return null;
    const page = pages.get(pageSlug);
    if (!page || quote.length === 0 || !page.content.includes(quote)) return null;
    // 在原页解析符号和 Markdown，再确认同一位置完整落在本批的一个连续片段内。
    // 未展示的同值数字不能为摘录里的另一条记录提供依据。
    const parts = shown ? shown.get(pageSlug) : [{ start: 0, end: page.content.length }];
    if (!parts?.some(({ start, end }) => {
      const at = excerpts.find(page.content, quote, start);
      return at >= start && at + quote.length <= end;
    })) return null;
    validated.push({ pageSlug, quote });
  }

  return validated;
}

/** 只接受能由当前 vault 页面与 wikilink 事实直接证明的语义 finding。 */
export function validateSemanticFindings(
  findings: LintResult['findings'],
  pages: SemanticValidationPage[],
  subjectSlug: string,
  knownNames?: ReadonlyMap<string, string>,
  shown?: ReadonlyMap<string, readonly LintSpan[]>,
): LintFinding[] {
  const { bySlug, resolve } = buildPageResolver(pages, knownNames);
  const validated: LintFinding[] = [];
  const excerpts = new VerificationExcerpts();

  for (const finding of findings) {
    const pageSlug = resolve(finding.pageSlug);
    if (!pageSlug) continue;

    const evidence = validateEvidence(finding.evidence, bySlug, resolve, excerpts, shown);
    if (!evidence?.some(item => item.pageSlug === pageSlug)) continue;

    if (finding.type === 'missing-crossref') {
      if (!finding.targetSlug) continue;
      const targetSlug = resolve(finding.targetSlug);
      if (!targetSlug || targetSlug === pageSlug) continue;
      if (shown && !shown.has(targetSlug)) continue;

      const source = bySlug.get(pageSlug);
      if (!source) continue;
      // 判据与 Fix 写后复检共用同一实现，见 wikilinks.ts::hasSameSubjectLinkTo。
      if (hasSameSubjectLinkTo(source.content, targetSlug, subjectSlug, resolve)) continue;

      validated.push({
        ...finding,
        pageSlug,
        targetSlug,
        evidence,
      });
      continue;
    }

    if (finding.type === 'coverage-gap') {
      if (!finding.targetSlug) continue;
      const targetSlug = normalizeSlug(finding.targetSlug);
      if (!targetSlug || resolve(targetSlug)) continue;
      if (new Set(evidence.map((item) => item.pageSlug)).size < 2) continue;

      validated.push({
        ...finding,
        pageSlug,
        targetSlug,
        evidence,
      });
      continue;
    }

    if (new Set(evidence.map((item) => item.pageSlug)).size < 2) continue;
    validated.push({
      ...finding,
      pageSlug,
      targetSlug: undefined,
      evidence,
    });
  }

  return validated;
}
