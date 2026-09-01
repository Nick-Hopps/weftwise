import { registerHandler } from '../jobs/worker';
import * as subjectsRepo from '../db/repos/subjects-repo';
import * as cardsRepo from '../db/repos/explain-cards-repo';
import { generateImageAsset } from '../agents/tools/builtin/image-generate';

/**
 * 深入解释卡片例图 job（P2 T3）。与 image-insert 的关键差异：卡片图不进 vault——
 * asset 落 explain_card_assets（base64），卡片正文追加 /api/card-assets/<id> 引用；
 * 卡片已删/已并入时安全跳过（图对暂存区外的实体没有意义）。生图路由复用 ingest:image。
 */
interface CardImageParams {
  cardId: string;
  prompt: string;
  subjectId: string;
}

registerHandler('card-image', async (job) => {
  const params = JSON.parse(job.paramsJson ?? '{}') as CardImageParams;
  if (!params.cardId || !params.prompt || !params.subjectId) {
    throw new Error('card-image job requires cardId, prompt and subjectId');
  }
  const subject = subjectsRepo.getById(params.subjectId);
  if (!subject) throw new Error(`Subject not found: ${params.subjectId}`);

  const card = cardsRepo.getCard(params.cardId);
  if (!card || card.status === 'merged') {
    return { skipped: true, reason: card ? 'card already merged' : 'card deleted' };
  }

  const generated = await generateImageAsset(
    { prompt: params.prompt, alt: params.prompt },
    subject.slug,
    undefined,
    undefined,
    subject.id,
  );

  const assetId = cardsRepo.appendImage(params.cardId, {
    mediaType: generated.asset.mediaType,
    dataBase64: generated.asset.content,
  });

  // 追加到当前内容之后（读者可能已编辑过卡片，读最新内容再拼接）。
  const latest = cardsRepo.getCard(params.cardId);
  if (!latest || latest.status === 'merged') {
    return { skipped: true, reason: 'card gone before image landed', assetId };
  }
  const alt = generated.output.alt || params.prompt;
  const withImage = `${latest.contentMd.trimEnd()}\n\n![${alt}](/api/card-assets/${assetId})`;
  cardsRepo.updateContent(params.cardId, withImage);

  return { assetId };
});
