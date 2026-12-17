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
import { IMAGE_MEDIA_TYPES, extensionForMediaType } from '../agents/tools/builtin/image-generate';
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
  selection: SelectionAnchorInput | { retryCardId: string },
): PreparedExplainCard {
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

  const difficulties = buildPageDifficulties(subject.id, normalizedSlug);
  let card: ExplainCard;
  if ('retryCardId' in selection) {
    const failed = cardsRepo.getCard(selection.retryCardId);
    if (!failed || failed.subjectId !== subject.id || failed.pageSlug !== normalizedSlug) {
      throw new Error('Card not found.');
    }
    if (failed.status !== 'failed') throw new Error('Card is not available for retry.');
    // 只用原始锚点。段落允许整体移动，已改写或有歧义时保留失败卡。
    resolveMarkdownBlockAnchor(document.body, failed.anchor);
    const retried = cardsRepo.retryFailedCard(failed.id, subject.id, normalizedSlug);
    if (!retried) throw new Error('Card has already changed.');
    card = retried;
  } else {
    const anchor = createMarkdownBlockAnchor(document.body, selection);
    card = cardsRepo.createCard({
      subjectId: subject.id,
      pageSlug: normalizedSlug,
      anchor,
      quote: selection.quote,
      section: selection.section,
    });
  }
  return {
    card,
    anchorMarkdown: card.anchor.markdown,
    pageTitle: page.title,
    pageSummary: page.summary ?? '',
    difficulties,
  };
}

export function finalizeExplainCard(opts: {
  cardId: string;
  generation: string;
  subjectId: string;
  pageSlug: string;
  section: string | null;
  fullText: string;
}): { imageQueued: boolean } {
  const { content, imagePrompt } = parseImageDirective(opts.fullText);
  const card = cardsRepo.settleGeneration(opts.cardId, opts.generation, content);
  if (!card) throw new Error('Explanation generation no longer active.');

  // 证据与例图都是 best-effort：卡片本体已落地，附属失败不回滚、不上抛
  //（recordEvidenceBatch 自带逐条 try/catch）。
  recordEvidenceBatch([
    {
      userId: LOCAL_USER_ID,
      subjectId: opts.subjectId,
      slug: card.pageSlug,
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
 * 把卡片内容里的 DB 资产例图引用（`/api/card-assets/<id>`）改写成 vault 资产 URL。
 * `urlByAssetId` 里没有的资产（已被删、或 media type 不在白名单）按原先的规则剥掉：
 * 整行引用连同该行一起删；行内引用（用户编辑可产生）只删引用本体。
 * **不做全局空行折叠**：卡片内代码块的连续空行是合法内容（评审 Minor-1/2）。
 */
export function rewriteCardAssetImages(
  content: string,
  urlByAssetId: ReadonlyMap<string, string>,
): string {
  const REFERENCE = /!\[[^\]]*\]\(\/api\/card-assets\/([^)]+)\)/;
  const mapped = content.replace(
    new RegExp(REFERENCE.source, 'g'),
    (match, assetId: string) => {
      const url = urlByAssetId.get(assetId);
      return url ? match.replace(`/api/card-assets/${assetId}`, url) : match;
    },
  );
  // 剩下的（映射缺失）引用才剥离；先整行后行内，与改造前逐字一致。
  return mapped
    .replace(new RegExp(`^[ \\t]*${REFERENCE.source}[ \\t]*(\\n|$)`, 'gm'), '')
    .replace(new RegExp(REFERENCE.source, 'g'), '')
    .trim();
}

/**
 * 把卡片内容并入 canonical 正文（D2 的「一键并入」）：锚点重定位 → 例图转存 vault →
 * 在锚点块之后插入 → 走既有 updatePageInSubject（Saga + 忠实度护栏 + embed 回填），
 * 正文与例图资产同属一个 changeset，绝不出现「正文引用了不存在的资产」的中间态。
 * 内容是读者已阅读/编辑过的文本，非 LLM 即兴提案，故走直接写 + 前端二次确认，
 * 不借道 PendingAction（其 NULL-conversation 通道是 tag-batch 专用，见 plan 偏差记录）。
 * 成功后仅删除并入的那个版本，另一窗口已保存的新版本不属于本次提交。
 */
export async function mergeExplainCardIntoPage(
  subject: Subject,
  cardId: string,
  base: Pick<ExplainCard, 'pageSlug' | 'contentMd'>,
): Promise<'changed' | 'removed' | 'retained'> {
  const card = cardsRepo.getCard(cardId);
  if (!card) throw new Error('Card not found.');
  if (card.subjectId !== subject.id) throw new Error('Card not found.');
  if (card.status !== 'ready') throw new Error('Card is not ready to merge.');
  if (card.pageSlug !== base.pageSlug || card.contentMd !== base.contentMd) return 'changed';
  const document = readPageInSubject(subject.slug, card.pageSlug);
  if (!document) throw new Error(`Page "${card.pageSlug}" not found in this subject.`);

  const range = resolveMarkdownBlockAnchor(document.body, card.anchor);

  // 例图随正文进真源：DB 资产 → vault 资产。白名单外的 media type 不转存，
  // 按「资产缺失」剥引用——vault 资产路径只接受 png/jpg/webp。
  const candidates: Array<{ filename: string; contentBase64: string; url: string }> = [];
  const urlByAssetId = new Map<string, string>();
  for (const asset of cardsRepo.listAssets(cardId)) {
    if (!IMAGE_MEDIA_TYPES.has(asset.mediaType)) continue;
    const filename = `card-${asset.id}.${extensionForMediaType(asset.mediaType)}`;
    const url = `/api/assets/${subject.slug}/${filename}`;
    candidates.push({ filename, contentBase64: asset.dataBase64, url });
    urlByAssetId.set(asset.id, url);
  }

  const insertion = rewriteCardAssetImages(card.contentMd, urlByAssetId);
  if (!insertion) throw new Error('Card has no mergeable text content.');

  // 只写并入正文真正引用到的图：读者常把自动追加的例图行删掉，无条件转存会在
  // vault 里留下永远无人引用、也没有清理路径的资产（评审 I-2）。
  const assets = candidates
    .filter((candidate) => insertion.includes(candidate.url))
    .map(({ filename, contentBase64 }) => ({ filename, contentBase64 }));

  // 空行规整只做插入接缝，绝不 touch 全文——页面其他位置的连续空行（典型是
  // fenced code block 内）是合法内容，全局折叠会静默改写未触及的正文，而忠实度
  // 护栏只查缩水比例检不出这种改写（评审 I-1）。
  const before = document.body.slice(0, range.end);
  const after = document.body.slice(range.end).replace(/^\n+/, '');
  const body = `${before}\n\n${insertion}${after ? `\n\n${after}` : '\n'}`;

  await updatePageInSubject(subject, {
    slug: card.pageSlug,
    body,
    ...(assets.length > 0 ? { assets } : {}),
  });
  // 写成功之后才删卡：updatePageInSubject 抛错时卡片原样存活可重试（spec C6）。
  try {
    return cardsRepo.deleteMergedCard(card) ? 'removed' : 'retained';
  } catch (error) {
    // 正文和例图已提交。清理失败不能把成功返回成失败，诱导重复并入。
    console.error('[explain-card] cleanup after merge failed', cardId, error instanceof Error ? error.name : 'unknown');
    return 'retained';
  }
}

export function failExplainCard(cardId: string, generation: string): void {
  try {
    cardsRepo.settleGeneration(cardId, generation);
  } catch (err) {
    console.error('[explain-card] settleGeneration(failed) failed (ignored):', err);
  }
}
