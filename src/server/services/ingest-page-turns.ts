import type { Job, Subject, WikiPage } from '@/lib/contracts';
import type { AgentContext } from '../agents/types';
import { AgentCancelled } from '../agents/runtime/errors';
import { InvalidIngestPlanError } from '../agents/runtime/ingest-plan';
import type { PageTurns } from '../agents/runtime/orchestrator';
import { activeIngestPages, ingestPageStates, putCheckpoint } from '../db/repos/checkpoints-repo';
import { writeForAttempt } from '../db/repos/jobs-repo';
import { pageReadVersion } from '../db/repos/operations-repo';
import { getPageBySlug } from '../db/repos/pages-repo';
import { parseFrontmatter } from '../wiki/frontmatter';
import { contentHash, matchesIndexedPageContent } from '../wiki/indexer';
import { assertCanonicalPageSlug, buildWikiPath, META_PAGE_SLUGS } from '../wiki/page-identity';
import { acquireVaultWriteLock } from '../wiki/vault-mutex';
import { readPageRawInSubject } from '../wiki/wiki-store';

export class IngestPageConflictError extends Error {
  readonly code = 'ingest-page-changed';
  constructor(slug: string) {
    super(`页面「${slug}」已更新，采集已停止。已保留最新版本，请重新采集。`);
    this.name = 'IngestPageConflictError';
  }
}

// 未登记基准表示尚未轮到这页。null 表示写作时页面不存在，不能让创建稿覆盖后来新增的页面。
type PageBases = Map<string, string | null>;

function checkTarget(slug: string) {
  assertCanonicalPageSlug(slug);
  if (META_PAGE_SLUGS.has(slug)) throw new Error('Cannot write an ingest article to a system page');
}

export function assertIngestPageBases(subject: Subject, bases: PageBases) {
  for (const [slug, base] of bases) {
    const raw = readPageRawInSubject(subject.slug, slug);
    if ((raw === null ? null : contentHash(raw)) !== base) throw new IngestPageConflictError(slug);
  }
}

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

export function loadCommittedPageBases(subject: Subject, job: Job) {
  return withCommittedPages(() => resumePageBases(subject, job));
}

/** 调用方已持锁。在继续入队与 Worker 恢复两处核对，防止排队期间另一任务刚提交。 */
export function resumePageBases(subject: Subject, job: Job): PageBases {
  const { states, legacy } = ingestPageStates(job.id);
  const bases: PageBases = new Map();
  for (const { slug, data } of states) {
    checkTarget(slug);
    const { base } = JSON.parse(data);
    if (base !== undefined) bases.set(slug, base);
  }
  for (const { slug, action } of legacy) {
    if (bases.has(slug)) continue;
    checkTarget(slug);
    // 旧版没有原文哈希。创建稿和深度大纲只能恢复到空位，更新稿须能从索引证明早于原任务。
    if (action !== 'update') {
      bases.set(slug, null);
      continue;
    }
    const indexed = getPageBySlug(subject.id, slug);
    const raw = readPageRawInSubject(subject.slug, slug);
    if (!indexed || raw === null || !(Date.parse(indexed.updatedAt) < Date.parse(job.createdAt))
      || !matchesIndexedPageContent(raw, indexed.contentHash)) {
      throw new IngestPageConflictError(slug);
    }
    bases.set(slug, contentHash(raw));
  }
  assertIngestPageBases(subject, bases);
  return bases;
}

/** 一次短事务登记整份计划。只等登记在前的轮次，多套交叉计划也不会相互等待。 */
export function beginIngestPages(
  ctx: AgentContext,
  slugs: string[],
  bases: PageBases,
  existingPages: Pick<WikiPage, 'slug' | 'title' | 'summary' | 'tags'>[],
): PageTurns {
  const { job, subject } = ctx;
  const attempt = job.attemptCount;
  const indexes = new Map(slugs.map((slug, index) => [slug, index]));
  const blocked = new Set<number>();
  const earlier = new Map<string, number>();
  const interval = 250;
  let nextCheck = 0;
  const persist = (slug: string) => putCheckpoint(job.id, 'page-state', slug, { attempt, base: bases.get(slug) });
  const write = (fn: () => void) => {
    if (!writeForAttempt(job.id, attempt, fn)) throw new AgentCancelled();
  };
  function refresh(register: boolean) {
    blocked.clear();
    for (const other of activeIngestPages(subject.id, job.id, slugs)) {
      const index = indexes.get(other.slug);
      if (index === undefined) continue;
      if (register) earlier.set(other.id, other.attempt);
      if (earlier.get(other.id) === other.attempt) blocked.add(index);
    }
    nextCheck = Date.now() + interval;
  }
  slugs.forEach(checkTarget);
  write(() => {
    refresh(true);
    slugs.forEach(persist);
  });

  let waiting: Promise<void> | undefined;
  function poll() {
    if (!blocked.size || Date.now() < nextCheck) return;
    if (ctx.cancelled()) throw new AgentCancelled();
    refresh(false);
  }
  return {
    blocked,
    refresh: poll,
    wait() {
      // 同一任务的空闲执行者共用一次查询。等待时不持有写锁或模型额度。
      waiting ??= new Promise<void>(resolve => setTimeout(resolve, Math.max(0, nextCheck - Date.now()))).then(() => {
        waiting = undefined;
        poll();
      });
      return waiting;
    },
    async start(index) {
      const slug = slugs[index];
      const read = () => ctx.overlay.readPage(subject.slug, slug).catch((error: NodeJS.ErrnoException) => {
        // 目录分段合法时，完整路径仍有可能超过当前文件系统的限制。
        if (error.code === 'ENAMETOOLONG') throw new InvalidIngestPlanError();
        throw error;
      });
      const page = bases.has(slug) ? await withCommittedPages(read) : await readCommittedPage(subject, slug, read);
      const base = page ? contentHash(page.markdown) : null;
      const pos = existingPages.findIndex(p => p.slug === slug);
      if ((bases.has(slug) && bases.get(slug) !== base) || (!page && pos !== -1)) {
        throw new IngestPageConflictError(slug);
      }
      // 规划时可能尚无此页。用与写作完全相同的原文更新本页清单，增强和核查也按更新处理。
      if (page) {
        const { data } = parseFrontmatter(page.markdown);
        const info = { slug, title: data.title || slug, summary: data.summary ?? '', tags: data.tags ?? [] };
        if (pos === -1) existingPages.push(info);
        else existingPages[pos] = info;
      }
      if (!bases.has(slug)) {
        bases.set(slug, base);
        write(() => persist(slug));
      }
      return page;
    },
  };
}
