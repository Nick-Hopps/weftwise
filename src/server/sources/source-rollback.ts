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
import { acquireVaultLock } from '../wiki/vault-mutex';
import { deleteRawSourceFiles } from './source-store';
import { URL_SOURCE_KIND } from './url-source';

type SourceIdentity = Pick<Source, 'id' | 'filename' | 'metadataJson'>;

/** 该 source 在 vault 里**可能**占用的落点（URL 型没有 raw 文件，legacy 平铺 sidecar 多半不存在）。 */
export function sourceVaultPaths(subjectSlug: string, source: SourceIdentity): string[] {
  return [
    `raw/${subjectSlug}/${source.filename}`,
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
  const tracked = await listTrackedVaultFiles(sourceVaultPaths(subjectSlug, source));
  deleteRawSourceFiles(subjectSlug, source.filename, source.id);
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
 * 只在两个条件同时成立时执行——
 *  1. 链接型 source（本地上传/粘贴的原文在请求里就已落盘，解析失败仍保留，由用户处置）；
 *  2. 零 `page_sources` 关联（同 URL 会复用既有行；此前已成功摄入并挂着页面引用的 source
 *     绝不能因为这次抓取失败被删掉）。
 *
 * 鉴权挑战（401/403）不走这里：那条路径要靠 source 行还在，等用户补 cookie 重试。
 *
 * @returns 是否真的回滚了。
 */
export async function rollbackUnfetchedUrlSource(input: {
  subject: Pick<Subject, 'id' | 'slug'>;
  source: SourceIdentity;
}): Promise<boolean> {
  const { subject, source } = input;
  if (!isUrlKindSource(source)) return false;
  const unreferenced = sourcesRepo
    .listUnreferencedSources(subject.id)
    .some((candidate) => candidate.id === source.id);
  if (!unreferenced) return false;

  const release = await acquireVaultLock();
  try {
    await purgeSourceVaultFiles(
      subject.slug,
      source,
      `[subject:${subject.slug}] Roll back unfetched source ${source.filename}`,
    );
    sourcesRepo.deleteSource(source.id);
  } finally {
    release();
  }
  return true;
}
