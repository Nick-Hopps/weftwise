import type { Subject } from '@/lib/contracts';
import { pageReadVersion } from '../db/repos/operations-repo';
import { buildWikiPath } from './page-identity';
import { acquireVaultWriteLock } from './vault-mutex';

/** 等待写者提交或回滚后再核对基准。锁只覆盖文件读取，不等待模型或同页队列。 */
export async function withCommittedPages<T>(read: () => T | Promise<T>): Promise<T> {
  const release = await acquireVaultWriteLock();
  try {
    return await read();
  } finally {
    release();
  }
}

/** 独立页并行读取，遇到未决操作或读取期间开始的发布，再等写者提交或回滚后重读。 */
export async function readCommittedPage<T>(subject: Subject, slug: string, read: () => Promise<T>): Promise<T> {
  const path = buildWikiPath(subject.slug, slug);
  const version = pageReadVersion(subject.id, path);
  if (version !== null) {
    const page = await read();
    if (version === pageReadVersion(subject.id, path)) return page;
  }
  return withCommittedPages(read);
}
