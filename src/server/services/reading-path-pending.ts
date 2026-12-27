/**
 * 本批页定稿后生成排序摘要，收尾时回写 ctx.pending 的 frontmatter（ingest 与 re-enrich 共用）。
 * 采集可在其他页仍工作时准备已定稿的页。见
 * docs/specs/2026-09-28-reading-path.md D4。
 */
import type { ChangesetEntry } from '@/lib/contracts';
import type { AgentContext } from '../agents/types';
import { AgentCancelled } from '../agents/runtime/errors';
import { parseFrontmatter, serializeFrontmatter } from '../wiki/frontmatter';
import { parseWikiPath } from '../wiki/page-identity';
import { generatePathSummaries, SUMMARY_CONCURRENCY } from './reading-path-service';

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

function summaryInput(entry: ChangesetEntry, subjectSlug: string) {
  if (entry.action === 'delete' || entry.auxiliary || entry.content == null) return;
  const parts = parseWikiPath(entry.path);
  if (!parts || parts.subjectSlug !== subjectSlug) return;
  const { data, body } = parseFrontmatter(entry.content);
  return { entry, slug: parts.slug, title: data.title || parts.slug, body, data };
}
type SummaryInput = NonNullable<ReturnType<typeof summaryInput>>;

/**
 * 剩余文章少于并发上限时，空出的名额可供摘要使用。定稿只读，收尾时才写 frontmatter。
 * 每个执行者依次领取已就绪的页，全部内容完成后可用原有的 4 个摘要名额继续，不重复生成。
 */
export function createIngestSummaries(ctx: AgentContext, readLanguage: () => string) {
  const ready: SummaryInput[] = [];
  const known = new Map<ChangesetEntry, SummaryInput>();
  const workers: Promise<void>[] = [];
  const summaries = new Map<string, string>();
  let language: string | undefined;
  const batchLanguage = () => language ??= readLanguage();
  let next = 0;
  let active = 0;
  let stopped = false;
  let failure: { error: unknown } | undefined;
  const stop = (error: unknown) => { failure ??= { error }; };
  const check = () => {
    if (failure) throw failure.error;
    if (stopped || ctx.cancelled()) throw new AgentCancelled();
  };

  async function work(checkStopped?: () => void, stopPages?: (error: unknown) => void) {
    const assertCanDispatch = () => {
      checkStopped?.();
      check();
    };
    active++;
    try {
      while (!stopped && !failure && next < ready.length) {
        assertCanDispatch();
        const { slug, title, body } = ready[next++];
        const result = await withCancelSignal(ctx.cancelled, signal =>
          generatePathSummaries(ctx.subject, [{ slug, title, body }], {
            language: batchLanguage(), abortSignal: signal,
            checkpoint: ctx.checkpoint?.pathSummaries,
            assertCanDispatch,
            onWarning: message => ctx.emit('ingest:warn', message),
          }));
        const note = result.get(slug);
        if (note) summaries.set(slug, note);
      }
    } catch (error) {
      stop(error);
      // 普通模型错误已由 generatePathSummaries 降级。断点等致命错误须同步通知仍在写作的页。
      stopPages?.(error);
    } finally {
      active--;
    }
  }

  function fill(limit: number, checkStopped?: () => void, stopPages?: (error: unknown) => void) {
    while (!stopped && !failure && next < ready.length && active < limit) workers.push(work(checkStopped, stopPages));
  }

  return {
    stop,
    assertCanDispatch: check,
    onFinalPage(entry: ChangesetEntry, spare: number, checkStopped: () => void, stopPages?: (error: unknown) => void) {
      if (known.has(entry)) return;
      const page = summaryInput(entry, ctx.subject.slug);
      if (!page) return;
      ready.push(page);
      known.set(entry, page);
      if (spare) fill(Math.min(spare, SUMMARY_CONCURRENCY), checkStopped, stopPages);
    },
    language: batchLanguage,
    input: (entry: ChangesetEntry) => known.get(entry),
    async finish(batch: SummaryInput[]) {
      for (const page of batch) if (!known.has(page.entry)) ready.push(page);
      fill(SUMMARY_CONCURRENCY);
      await Promise.all(workers);
      if (failure) throw failure.error;
      return summaries;
    },
    async drain() {
      stopped = true;
      await Promise.all(workers);
    },
    get started() { return workers.length > 0; },
  };
}

export async function refreshPendingPathSummaries(
  ctx: AgentContext,
  language: string,
  warnEvent = 'ingest:warn',
  early?: ReturnType<typeof createIngestSummaries>,
): Promise<PendingPathSummaries> {
  const batch: SummaryInput[] = [];
  const createdSlugs: string[] = [];
  for (const entry of ctx.pending.entries) {
    const page = early?.input(entry) ?? summaryInput(entry, ctx.subject.slug);
    if (!page) continue;
    batch.push(page);
    if (entry.action === 'create') createdSlugs.push(page.slug);
  }

  const summaries = early?.started ? await early.finish(batch) : await withCancelSignal(ctx.cancelled, (signal) =>
    generatePathSummaries(
      ctx.subject,
      batch.map(({ slug, title, body }) => ({ slug, title, body })),
      {
        language, abortSignal: signal, onWarning: (message) => ctx.emit(warnEvent, message),
        checkpoint: early ? ctx.checkpoint?.pathSummaries : undefined,
        assertCanDispatch: early?.assertCanDispatch,
      },
    ),
  );
  early?.assertCanDispatch();
  for (const item of batch) {
    if (item.entry.content == null) continue;
    const { data, body } = item;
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
