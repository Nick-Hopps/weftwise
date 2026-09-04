import type { HighlightCreateInput, PageHighlight, Subject } from '@/lib/contracts';
import * as pagesRepo from '../db/repos/pages-repo';
import * as highlightsRepo from '../db/repos/highlights-repo';
import { readPageInSubject } from '../wiki/wiki-store';
import { isCanonicalPageSlug } from '../wiki/page-identity';
import { createMarkdownBlockAnchor, isSingleBlockRange } from '../wiki/markdown-block-anchor';

/**
 * 选中文本高亮 service。route 只做 auth/subject/zod，页面校验与锚点规范化在此收口
 * （同 explain-card-service）。与卡片的差别：不入队、不写证据、不碰 vault。
 */
export function createHighlight(
  subject: Subject,
  pageSlug: string,
  input: HighlightCreateInput,
): PageHighlight {
  const normalizedSlug = pageSlug.trim();
  if (!isCanonicalPageSlug(normalizedSlug)) {
    throw new Error('page slug must be a non-empty canonical page slug');
  }
  const page = pagesRepo.getPageBySlug(subject.id, normalizedSlug);
  if (!page) throw new Error('Page not found in this subject.');
  if (pagesRepo.isMetaPage(page)) {
    throw new Error('Cannot highlight a protected system page.');
  }
  const document = readPageInSubject(subject.slug, normalizedSlug);
  if (!document) throw new Error('Page content not found in the vault.');

  // 先要求完整块（与卡片同一把校验），再收紧到单块——块内 occurrence 以一个块的
  // 渲染文本为基准，跨块无从表达。
  const blockAnchor = createMarkdownBlockAnchor(document.body, input);
  if (!isSingleBlockRange(document.body, input.blockStart, input.blockEnd)) {
    throw new Error('Selection must fall within a single Markdown block.');
  }

  return highlightsRepo.create({
    subjectId: subject.id,
    pageSlug: normalizedSlug,
    anchor: { ...blockAnchor, occurrence: input.occurrence },
    color: input.color,
  });
}

export function listHighlights(subjectId: string, pageSlug: string): PageHighlight[] {
  return highlightsRepo.listForPage(subjectId, pageSlug.trim());
}
