/**
 * Source 的 vault 落点清理与「采集失败回滚」。
 *
 * 两个调用方共用同一份落点清单与提交口径：
 *  - `DELETE /api/sources/[id]`（用户在 Health 页删孤立来源）；
 *  - ingest worker 取原文失败后的回滚（URL 型，见 `rollbackUnfetchedUrlSource`）。
 *
 * 提交前必须过滤成 git 已跟踪的子集：URL 型 source 从不写 `raw/<subject>/<filename>`，
 * legacy 平铺 sidecar 也早已不再产生，而 `git add` 对任一未匹配 pathspec 会整体 fatal。
 */
import type { Source, Subject } from '@/lib/contracts';
import * as sourcesRepo from '../db/repos/sources-repo';
import { commitVaultChanges, listTrackedVaultFiles } from '../git/git-service';
import { acquireVaultWriteLock } from '../wiki/vault-mutex';
import { deleteRawSourceFiles } from './source-store';
import { URL_SOURCE_KIND } from './url-source';

type SourceIdentity = Pick<Source, 'id' | 'filename' | 'metadataJson'>;

/** 该 source 在 vault 里**可能**占用的落点（URL 型没有 raw 文件，legacy 平铺 sidecar 多半不存在）。 */
export function sourceVaultPaths(subjectSlug: string, source: SourceIdentity): string[] {
  return [
    ...(isUrlKindSource(source) ? [] : [`raw/${subjectSlug}/${source.filename}`]),
    `.llm-wiki/sources/${subjectSlug}/${source.id}.json`,
    `.llm-wiki/sources/${source.id}.json`,
  ];
}

/**
 * 删除 source 的 vault 落点，并只为其中 git 已跟踪的部分提交一次。
 * **调用方必须已持有 vault 锁。** 无已跟踪落点时跳过提交（未跟踪文件删掉即可，无需 commit）。
 */
export async function purgeSourceVaultFiles(
  subjectSlug: string,
  source: SourceIdentity,
  commitMessage: string,
): Promise<void> {
  // `:(literal)` 防止文件名里的 * ? [ 被 git 当 glob 展开、连累无关的已跟踪文件。
  const tracked = await listTrackedVaultFiles(
    sourceVaultPaths(subjectSlug, source).map((path) => `:(literal)${path}`),
  );
  deleteRawSourceFiles(subjectSlug, isUrlKindSource(source) ? null : source.filename, source.id);
  if (tracked.length > 0) await commitVaultChanges(commitMessage, tracked);
}

/** 只有 metadata 明确标了 `kind: 'url'` 才算链接型；带 originUrl 的网页快照 raw source 不算。 */
export function isUrlKindSource(source: Pick<Source, 'metadataJson'>): boolean {
  try {
    const metadata: unknown = JSON.parse(source.metadataJson);
    return typeof metadata === 'object'
      && metadata !== null
      && !Array.isArray(metadata)
      && (metadata as Record<string, unknown>).kind === URL_SOURCE_KIND;
  } catch {
    return false;
  }
}

/**
 * 取原文失败后的回滚：采集不成功就不在库里留行，Health 也就不会冒出这条孤立来源。
 *
 * 三个条件同时成立才执行——
 *  1. 链接型 source（本地上传/粘贴的原文在请求里就已落盘，解析失败仍保留，由用户处置）；
 *  2. 零 `page_sources` 关联（同 URL 会复用既有行；此前已成功摄入并挂着页面引用的 source
 *     绝不能因为这次抓取失败被删掉）；
 *  3. 没有其他在途或已取消待处理的采集依赖这条来源，发起回滚的采集轮次仍有效。
 *  条件 2、3 与删除是同一条原子语句（`deleteUnusedSourceAtomic`），先查后删有竞态窗口。
 *
 * 两个不走这里的分支：鉴权挑战（401/403）要靠 source 行还在等用户补 cookie 重试；
 * worker 还会自动重试的瞬时错误（调用方按 `decideJobFailureAction` 判定）也不能删——
 * 删了下一次尝试会直接死在「Source not found」。
 *
 * @returns 是否真的回滚了。
 */
export async function rollbackUnfetchedUrlSource(input: {
  subject: Pick<Subject, 'id' | 'slug'>;
  source: SourceIdentity;
  /** 发起回滚的 job（它自己此刻是 running，不算「别的在途 job」）。 */
  jobId: string;
  attempt?: number;
  /** 只有本次取文仍独占该来源时才能回滚。 */
  researchClaimToken?: string;
}): Promise<boolean> {
  const { subject, source, jobId } = input;
  if (!isUrlKindSource(source)) return false;

  const deleted = sourcesRepo.deleteUnusedSourceAtomic({
    sourceId: source.id,
    subjectId: subject.id,
    exceptJobId: jobId,
    attempt: input.attempt,
    researchClaimToken: input.researchClaimToken,
  });
  if (!deleted) return false;

  // 行已删干净，文件清理与提交失败也不该反过来吞掉真正的采集错误。
  const release = await acquireVaultWriteLock();
  try {
    await purgeSourceVaultFiles(
      subject.slug,
      source,
      `[subject:${subject.slug}] Roll back unfetched source ${source.filename}`,
    );
  } finally {
    release();
  }
  return true;
}
