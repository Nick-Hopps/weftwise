import type { ExplainCard, SelectionAnchorInput, Subject } from '@/lib/contracts';
import * as pagesRepo from '../db/repos/pages-repo';
import * as cardsRepo from '../db/repos/explain-cards-repo';
import * as queue from '../jobs/queue';
import { readPageInSubject } from '../wiki/wiki-store';
import { isCanonicalPageSlug } from '../wiki/page-identity';
import { createMarkdownBlockAnchor } from '../wiki/markdown-block-anchor';
import { buildPageDifficulties, type PageDifficultyEntry } from '../profile/difficulty-io';
import { parseImageDirective } from '../llm/prompts/explain-card-prompt';
import { recordEvidenceBatch } from './record-evidence';

const LOCAL_USER_ID = 'local';

/**
 * 深入解释卡片 service（P2）。route 只做 auth/subject/SSE 编排，业务在此收口：
 * prepare（读页 + 锚点规范化 + 建卡 + 难点条目）→ 调用方流式生成 → finalize
 * （剥例图标记 + 落卡 + 证据 + best-effort 入队例图 job）。
 */
export interface PreparedExplainCard {
  card: ExplainCard;
  anchorMarkdown: string;
  pageTitle: string;
  pageSummary: string;
  difficulties: PageDifficultyEntry[];
}

export function prepareExplainCard(
  subject: Subject,
  pageSlug: string,
  selection: SelectionAnchorInput,
): PreparedExplainCard {
  if (selection.sourceKind !== 'canonical') {
    throw new Error('Switch to Original before requesting a deep explanation.');
  }
  const normalizedSlug = pageSlug.trim();
  if (!isCanonicalPageSlug(normalizedSlug)) {
    throw new Error('page slug must be a non-empty canonical page slug');
  }
  const page = pagesRepo.getPageBySlug(subject.id, normalizedSlug);
  if (!page) throw new Error('Page not found in this subject.');
  if (pagesRepo.isMetaPage(page)) {
    throw new Error('Cannot explain a protected system page.');
  }
  const document = readPageInSubject(subject.slug, normalizedSlug);
  if (!document) throw new Error('Page content not found in the vault.');

  const anchor = createMarkdownBlockAnchor(document.body, selection);
  const card = cardsRepo.createCard({
    subjectId: subject.id,
    pageSlug: normalizedSlug,
    anchor,
    quote: selection.quote,
    section: selection.section,
  });
  return {
    card,
    anchorMarkdown: anchor.markdown,
    pageTitle: page.title,
    pageSummary: page.summary ?? '',
    difficulties: buildPageDifficulties(subject.id, normalizedSlug),
  };
}

export function finalizeExplainCard(opts: {
  cardId: string;
  subjectId: string;
  pageSlug: string;
  section: string | null;
  fullText: string;
}): { imageQueued: boolean } {
  const { content, imagePrompt } = parseImageDirective(opts.fullText);
  cardsRepo.updateContent(opts.cardId, content, 'ready');

  // 证据与例图都是 best-effort：卡片本体已落地，附属失败不回滚、不上抛
  //（recordEvidenceBatch 自带逐条 try/catch）。
  recordEvidenceBatch([
    {
      userId: LOCAL_USER_ID,
      subjectId: opts.subjectId,
      slug: opts.pageSlug,
      kind: 'deep-explain-request',
      anchor: opts.section ?? undefined,
    },
  ]);

  if (!imagePrompt) return { imageQueued: false };
  try {
    queue.enqueue(
      'card-image',
      { cardId: opts.cardId, prompt: imagePrompt, subjectId: opts.subjectId },
      opts.subjectId,
    );
    return { imageQueued: true };
  } catch (err) {
    console.error('[explain-card] card-image enqueue failed (ignored):', err);
    return { imageQueued: false };
  }
}

export function failExplainCard(cardId: string): void {
  try {
    cardsRepo.setStatus(cardId, 'failed');
  } catch (err) {
    console.error('[explain-card] setStatus(failed) failed (ignored):', err);
  }
}
