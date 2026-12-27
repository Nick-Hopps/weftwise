import type { ChangesetEntry, IngestResult } from '@/lib/contracts';
import { AgentCancelled } from './errors';
import type { AgentContext } from '../types';
import {
  applyChangeset,
  createChangeset,
  validateChangeset,
  type SourceLinkOps,
} from '../../wiki/wiki-transaction';
import { stampSystemFrontmatter } from '../../wiki/frontmatter';
import { findQuizSeparatorViolations } from '../../wiki/quiz-separator';
import { findBareCalloutViolations } from '../../wiki/bare-callout';
import { degradeAllFigureSlots } from '../../wiki/figure-slot';
import * as pagesRepo from '../../db/repos/pages-repo';
import * as sourcesRepo from '../../db/repos/sources-repo';
import { refreshSourcePageLinks, updateSourcePageLinks } from '../../sources/source-store';

const PATH_RE = /^wiki\/[^/]+\/(.+?)\.md$/;

function slugFromPath(path: string): string | null {
  const match = path.match(PATH_RE);
  return match ? match[1] : null;
}

/** 正常提交和崩溃恢复必须以同一规则从实际变更列出页面。 */
export function committedPageSlugs(entries: ChangesetEntry[]) {
  const pagesCreated = entries
    .filter((entry) => entry.action === 'create')
    .map((entry) => slugFromPath(entry.path))
    .filter((slug): slug is string => slug !== null);
  const pagesUpdated = entries
    .filter((entry) => entry.action === 'update')
    .map((entry) => slugFromPath(entry.path))
    .filter((slug): slug is string => slug !== null);
  return { pagesCreated, pagesUpdated };
}

/**
 * quiz 答案分隔符的**终审**：只观测、不改内容、不阻断，零 LLM 调用。
 *
 * enricher 那道护栏（`quiz-separator-guard.ts`）之后还有 verify 阶段会整页重写。verifier
 * skill 要求 verbatim 复现，实测 30/30 分隔符都活着穿过了它，所以没给它加重写面；但这条
 * 日志是「万一它真吃掉了」时唯一的凭据——护栏之后仍在终审报警，就说明责任在 verify。
 */
function auditQuizSeparators(ctx: AgentContext, entries: ChangesetEntry[]): void {
  for (const entry of entries) {
    if (entry.auxiliary || entry.action === 'delete' || typeof entry.content !== 'string') continue;
    const violations = findQuizSeparatorViolations(entry.content);
    if (violations.length === 0) continue;
    ctx.emit(
      'ingest:warn',
      `Quiz answer separator missing at commit time in ${entry.path} — answers will not fold`,
      { path: entry.path, violations },
    );
  }
}

/**
 * callout 形状的**终审**：与 quiz 分隔符终审同规格——只观测、不改内容、不阻断，零 LLM 调用。
 *
 * enricher 那道护栏（`bare-callout-guard.ts`）之后还有 verify 阶段会整页重写。这条日志是
 * 「万一它把 `>` 吃掉了」时唯一的凭据——护栏之后仍在终审报警，就说明责任在 verify。
 */
function auditBareCallouts(ctx: AgentContext, entries: ChangesetEntry[]): void {
  for (const entry of entries) {
    if (entry.auxiliary || entry.action === 'delete' || typeof entry.content !== 'string') continue;
    const violations = findBareCalloutViolations(entry.content);
    if (violations.length === 0) continue;
    ctx.emit(
      'ingest:warn',
      `Callouts missing blockquote markers at commit time in ${entry.path} — they will render as literal text`,
      { path: entry.path, violations },
    );
  }
}

/**
 * 没被填上的图位的**兜底**：提交前把残留的 `figure` 围栏块确定性地退化成文字说明。
 *
 * 正常情况下图位在 enrich 阶段开头就被填掉了；会漏到这里的是 `off` 档（没有 enrich 阶段）
 * 以及任何没走那道处理的路径。原始的图位块不得进入 vault——它在阅读页上只是一段代码。
 * 这是本文件里唯一会改内容的处理（另外两道终审只观测），所以排在它们前面，
 * 让它产出的 callout 也被终审看到。
 */
function degradeUnfilledFigureSlots(ctx: AgentContext, entries: ChangesetEntry[]): ChangesetEntry[] {
  return entries.map((entry) => {
    if (entry.auxiliary || entry.action === 'delete' || typeof entry.content !== 'string') return entry;
    const { content, degraded } = degradeAllFigureSlots(entry.content);
    if (degraded === 0) return entry;
    ctx.emit(
      'ingest:warn',
      `Unfilled figure slot(s) at commit time in ${entry.path} — degraded to text descriptions`,
      { path: entry.path, degraded },
    );
    return { ...entry, content };
  });
}

/** 合并暂存条目与调用方补充条目；同 path 由调用方补充版本覆盖。 */
function mergeEntriesByPath(staged: ChangesetEntry[], supplied: ChangesetEntry[]): ChangesetEntry[] {
  const byPath = new Map<string, ChangesetEntry>();
  const add = (entry: ChangesetEntry): void => {
    const { attachments, ...pageEntry } = entry;
    byPath.set(pageEntry.path, pageEntry);
    for (const asset of attachments ?? []) byPath.set(asset.path, asset);
  };
  for (const entry of staged) add(entry);
  for (const entry of supplied) add(entry);
  return [...byPath.values()];
}

/**
 * 把 AgentContext 中的暂存页面与 service 补充页面通过一次 Saga 原子提交。
 *
 * 这是 ingest/re-enrich 的内部收口函数，不是模型工具。它负责系统 frontmatter、
 * changeset 校验、来源关联与 git 提交，并用 ctx.committed 防止同一 run 重复提交。
 */
export async function commitPending(
  ctx: AgentContext,
  supplied: ChangesetEntry[],
  webSources?: { links: Array<{ sourceId: string; pageSlugs: string[] }>; extraStagePaths: string[] },
  /** Saga 持锁登记前检查正文和元页基准。仅元页可以确定性重算。 */
  assertPagesCurrent?: () => void,
): Promise<IngestResult> {
  if (ctx.committed.value) {
    throw new Error('commitPending already invoked in this run');
  }

  const stagedEntries = mergeEntriesByPath(ctx.pending.entries, supplied);
  if (stagedEntries.length === 0) {
    throw new Error('commitPending: nothing to commit (no staged or supplied entries)');
  }
  const mergedEntries = degradeUnfilledFigureSlots(ctx, stagedEntries);

  // 排列顺序与护栏保持一致便于对读；两者都是纯观测、不改 mergedEntries，无先后依赖。
  auditBareCallouts(ctx, mergedEntries);
  auditQuizSeparators(ctx, mergedEntries);

  const now = new Date().toISOString();
  const entries = mergedEntries.map((entry) => {
    if (entry.action === 'delete' || entry.auxiliary) return entry;
    const slug = slugFromPath(entry.path);
    const existing = slug ? pagesRepo.getPageBySlug(ctx.subject.id, slug) : null;
    return {
      ...entry,
      content: stampSystemFrontmatter(entry.content ?? '', {
        now,
        existingCreated: existing?.createdAt ?? null,
      }),
    };
  });

  const changeset = createChangeset(ctx.job.id, ctx.subject, entries);
  const validation = validateChangeset(changeset);
  if (!validation.valid) {
    throw new Error(`Changeset validation failed:\n${validation.errors.join('\n')}`);
  }

  const { pagesCreated, pagesUpdated } = committedPageSlugs(mergedEntries);

  const links: Array<{ sourceId: string; pageSlugs: string[] }> = [];
  if (ctx.job.type === 'ingest') {
    const params = JSON.parse(ctx.job.paramsJson || '{}') as { sourceId?: string };
    if (params.sourceId) {
      links.push({ sourceId: params.sourceId, pageSlugs: [...pagesCreated, ...pagesUpdated] });
    }
  }
  if (webSources?.links?.length) links.push(...webSources.links);

  const extraStagePaths = webSources?.extraStagePaths ?? [];
  let sourceOps: SourceLinkOps | undefined;
  if (ctx.job.type === 'ingest' || links.length > 0 || extraStagePaths.length > 0) {
    sourceOps = {
      links,
      extraStagePaths,
      linkPageSource: sourcesRepo.linkPageSource,
      ingest: ctx.job.type === 'ingest',
      updateSourcePageLinks: ctx.job.type === 'ingest'
        ? (id) => refreshSourcePageLinks(ctx.subject.id, id)
        : updateSourcePageLinks,
      unlinkPageSource: sourcesRepo.unlinkPageSource,
      onWarning: (message) => ctx.emit('ingest:warn', message),
    };
  }

  // 领取后到真正写入之间可能等待 vault 锁。拿到锁并读取 HEAD 后再检查一次执行权。
  const applied = ctx.job.type === 'ingest'
    ? await applyChangeset(changeset, sourceOps, {
        assertBaseVersion: () => {
          if (ctx.cancelled()) throw new AgentCancelled();
          assertPagesCurrent?.();
        },
      })
    : await applyChangeset(changeset, sourceOps);
  ctx.committed.value = true;
  const commitSha = applied.postHead ?? '';

  ctx.emit('ingest:committing', `Committed ${pagesCreated.length + pagesUpdated.length} pages`, {
    commitSha,
    pagesCreated,
    pagesUpdated,
  });

  return { commitSha, pagesCreated, pagesUpdated, linksAdded: 0 };
}
