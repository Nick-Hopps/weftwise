import type { HighlightCreateInput, PageHighlight, Subject } from '@/lib/contracts';
import * as pagesRepo from '../db/repos/pages-repo';
import * as highlightsRepo from '../db/repos/highlights-repo';
import { readPageInSubject } from '../wiki/wiki-store';
import { isCanonicalPageSlug } from '../wiki/page-identity';
import { createSingleBlockAnchor } from '../wiki/markdown-block-anchor';

/** 用户输入类错误：route 只把这一类映射 400，其余一律 500（不回传内部消息）。 */
export class HighlightInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HighlightInputError';
  }
}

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
    throw new HighlightInputError('page slug must be a non-empty canonical page slug');
  }
  const page = pagesRepo.getPageBySlug(subject.id, normalizedSlug);
  if (!page) throw new HighlightInputError('Page not found in this subject.');
  if (pagesRepo.isMetaPage(page)) {
    throw new HighlightInputError('Cannot highlight a protected system page.');
  }
  const document = readPageInSubject(subject.slug, normalizedSlug);
  if (!document) throw new HighlightInputError('Page content not found in the vault.');

  // 单块 + 完整块一次解析出锚点（块内 occurrence 以一个块的渲染文本为基准，
  // 跨块无从表达）。解析整篇 Markdown 只做一遍。
  let blockAnchor;
  try {
    blockAnchor = createSingleBlockAnchor(document.body, input);
  } catch (err) {
    throw new HighlightInputError(err instanceof Error ? err.message : 'invalid selection');
  }

  return highlightsRepo.create({
    subjectId: subject.id,
    pageSlug: normalizedSlug,
    anchor: { ...blockAnchor, occurrence: input.occurrence, ...(input.linkPoint && { linkPoint: input.linkPoint }) },
    color: input.color,
  });
}

export function listHighlights(subjectId: string, pageSlug: string): PageHighlight[] {
  return highlightsRepo.listForPage(subjectId, pageSlug.trim());
}
