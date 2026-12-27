/**
 * 流水线收尾时为 ctx.pending 中本批页生成排序摘要并回写 frontmatter（ingest 与 re-enrich 共用）。
 * 摘要从最终正文生成：此时 writer / enricher / verifier 均已落定。见
 * docs/specs/2026-09-28-reading-path.md D4。
 */
import type { ChangesetEntry } from '@/lib/contracts';
import type { AgentContext } from '../agents/types';
import { AgentCancelled } from '../agents/runtime/errors';
import { parseFrontmatter, serializeFrontmatter } from '../wiki/frontmatter';
import { parseWikiPath } from '../wiki/page-identity';
import { generatePathSummaries } from './reading-path-service';

/** cancelled() 变真时中止 LLM 调用；结束后若已取消抛 AgentCancelled。 */
export async function withCancelSignal<T>(
  cancelled: () => boolean,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (cancelled()) throw new AgentCancelled();
  const controller = new AbortController();
  const timer = setInterval(() => {
    if (cancelled()) controller.abort();
  }, 2000);
  try {
    const result = await fn(controller.signal);
    if (cancelled()) throw new AgentCancelled();
    return result;
  } catch (err) {
    if (cancelled()) throw new AgentCancelled();
    throw err;
  } finally {
    clearInterval(timer);
  }
}

export interface PendingPathSummaries {
  /** 本批页的有效 slug → pathSummary（新生成的；生成失败时为 pending 内容里的旧值） */
  summaries: Map<string, string>;
  /** 本批（ctx.pending 中）的页 slug */
  batchSlugs: Set<string>;
  /** 本批中新建的页 slug */
  createdSlugs: string[];
}

export async function refreshPendingPathSummaries(
  ctx: AgentContext,
  language: string,
  warnEvent = 'ingest:warn',
): Promise<PendingPathSummaries> {
  const batch: Array<{ entry: ChangesetEntry; slug: string; title: string; body: string }> = [];
  const createdSlugs: string[] = [];
  for (const entry of ctx.pending.entries) {
    if (entry.action === 'delete' || entry.auxiliary || entry.content == null) continue;
    const parts = parseWikiPath(entry.path);
    if (!parts || parts.subjectSlug !== ctx.subject.slug) continue;
    const { data, body } = parseFrontmatter(entry.content);
    batch.push({ entry, slug: parts.slug, title: data.title || parts.slug, body });
    if (entry.action === 'create') createdSlugs.push(parts.slug);
  }

  const summaries = await withCancelSignal(ctx.cancelled, (signal) =>
    generatePathSummaries(
      ctx.subject,
      batch.map(({ slug, title, body }) => ({ slug, title, body })),
      { language, abortSignal: signal, onWarning: (message) => ctx.emit(warnEvent, message) },
    ),
  );
  for (const item of batch) {
    if (item.entry.content == null) continue;
    const { data, body } = parseFrontmatter(item.entry.content);
    const note = summaries.get(item.slug);
    if (note) {
      item.entry.content = serializeFrontmatter({ ...data, pathSummary: note }, body);
    } else if (data.pathSummary?.trim()) {
      // 生成失败的更新页：沿用 pending 内容里保留下来的旧摘要参与排序（不改写 entry）
      summaries.set(item.slug, data.pathSummary.trim());
    }
  }

  return { summaries, batchSlugs: new Set(batch.map((b) => b.slug)), createdSlugs };
}
