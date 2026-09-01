import type { ExplainCard, SelectionAnchorInput, Subject } from '@/lib/contracts';
import * as pagesRepo from '../db/repos/pages-repo';
import * as cardsRepo from '../db/repos/explain-cards-repo';
import * as queue from '../jobs/queue';
import { readPageInSubject } from '../wiki/wiki-store';
import { isCanonicalPageSlug } from '../wiki/page-identity';
import { createMarkdownBlockAnchor, resolveMarkdownBlockAnchor } from '../wiki/markdown-block-anchor';
import { updatePageInSubject } from './page-write';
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

/**
 * 剥离卡片内容里的 DB 资产例图引用——/api/card-assets/ 是 DB 存储，引用不进 vault 真源。
 * 整行引用连同该行一起删；行内引用（用户编辑可产生）只删引用本体。
 * **不做全局空行折叠**：卡片内代码块的连续空行是合法内容（评审 Minor-1/2）。
 */
export function stripCardAssetImages(content: string): string {
  return content
    .replace(/^[ \t]*!\[[^\]]*\]\(\/api\/card-assets\/[^)]+\)[ \t]*(\n|$)/gm, '')
    .replace(/!\[[^\]]*\]\(\/api\/card-assets\/[^)]+\)/g, '')
    .trim();
}

/**
 * 把卡片内容并入 canonical 正文（D2 的「一键并入」）：锚点重定位 → 剥例图引用 →
 * 在锚点块之后插入 → 走既有 updatePageInSubject（Saga + 忠实度护栏 + embed 回填）。
 * 内容是读者已阅读/编辑过的文本，非 LLM 即兴提案，故走直接写 + 前端二次确认，
 * 不借道 PendingAction（其 NULL-conversation 通道是 tag-batch 专用，见 plan 偏差记录）。
 * 成功后卡片标记 merged 并收起（C1：解释不双活，vault 为唯一真源）。
 */
export async function mergeExplainCardIntoPage(subject: Subject, cardId: string): Promise<void> {
  const card = cardsRepo.getCard(cardId);
  if (!card) throw new Error('Card not found.');
  if (card.subjectId !== subject.id) throw new Error('Card not found.');
  if (card.status !== 'ready') {
    throw new Error(card.status === 'merged' ? 'Card already merged.' : 'Card is not ready to merge.');
  }
  const document = readPageInSubject(subject.slug, card.pageSlug);
  if (!document) throw new Error(`Page "${card.pageSlug}" not found in this subject.`);

  const range = resolveMarkdownBlockAnchor(document.body, card.anchor);
  const insertion = stripCardAssetImages(card.contentMd);
  if (!insertion) throw new Error('Card has no mergeable text content.');

  // 空行规整只做插入接缝，绝不 touch 全文——页面其他位置的连续空行（典型是
  // fenced code block 内）是合法内容，全局折叠会静默改写未触及的正文，而忠实度
  // 护栏只查缩水比例检不出这种改写（评审 I-1）。
  const before = document.body.slice(0, range.end);
  const after = document.body.slice(range.end).replace(/^\n+/, '');
  const body = `${before}\n\n${insertion}${after ? `\n\n${after}` : '\n'}`;

  await updatePageInSubject(subject, { slug: card.pageSlug, body });
  cardsRepo.setStatus(cardId, 'merged');
  cardsRepo.setCollapsed(cardId, true);
}

export function failExplainCard(cardId: string): void {
  try {
    cardsRepo.setStatus(cardId, 'failed');
  } catch (err) {
    console.error('[explain-card] setStatus(failed) failed (ignored):', err);
  }
}
