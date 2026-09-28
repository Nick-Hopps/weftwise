/**
 * 任务类型 `reading-path`：非 ingest 建页路径与存量回填的学习路线重排。
 *
 * 1. 为缺 pathSummary 的页补摘要（LLM）；
 * 2. computeReadingPath 重排（不在旧清单中的页自动视为新页）；
 * 3. 现读页面 → 回写摘要 + 清单文件 + 重渲染 index.md，一次 Saga 提交。
 *
 * LLM 结果先算好，第 3 步才记 preHead 并现读正文：并发提交推进 HEAD 时只重做第 3 步，
 * 不会把 LLM 再调一遍，也不会用旧快照覆盖并发写入。见 docs/specs/2026-09-28-reading-path.md D7。
 */
import type { ChangesetEntry, Job, Subject } from '@/lib/contracts';
import { registerHandler } from '../jobs/worker';
import * as queue from '../jobs/queue';
import * as subjectsRepo from '../db/repos/subjects-repo';
import * as pagesRepo from '../db/repos/pages-repo';
import { getWikiLanguage } from '../db/repos/settings-repo';
import { getVaultHead } from '../git/git-service';
import { AgentCancelled } from '../agents/runtime/errors';
import { parseFrontmatter, serializeFrontmatter } from '../wiki/frontmatter';
import { buildWikiPath, META_PAGE_SLUGS } from '../wiki/page-identity';
import { renderIndexPage, resolveTemplateLang } from '../wiki/meta-pages';
import { readPageRawInSubject } from '../wiki/wiki-store';
import {
  ActionStalePreviewError,
  applyChangeset,
  captureSubjectMutationEpoch,
  createChangeset,
  validateChangeset,
} from '../wiki/wiki-transaction';
import { buildReadingPathEntry, readReadingPath } from '../reading-path/store';
import { repairOrder } from '../reading-path/order';
import { computeReadingPath, generatePathSummaries, type ReadingPathMode } from './reading-path-service';

/** HEAD 在读与写之间被并发提交推进时的重做次数 */
const MAX_STALE_RETRIES = 1;

type Emit = (type: string, message: string, data?: Record<string, unknown>) => void;

interface LivePage {
  slug: string;
  title: string;
  summary: string;
  raw: string;
  pathSummary?: string;
  body: string;
}

function readLivePages(subject: Subject): LivePage[] {
  const out: LivePage[] = [];
  for (const page of pagesRepo.getAllPages(subject.id)) {
    if (META_PAGE_SLUGS.has(page.slug)) continue;
    const raw = readPageRawInSubject(subject.slug, page.slug);
    if (raw === null) continue;
    const { data, body } = parseFrontmatter(raw);
    out.push({
      slug: page.slug,
      title: page.title,
      summary: page.summary,
      raw,
      body,
      ...(data.pathSummary?.trim() ? { pathSummary: data.pathSummary.trim() } : {}),
    });
  }
  return out;
}

async function withJobCancelSignal<T>(jobId: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setInterval(() => {
    if (queue.isCancelRequested(jobId)) controller.abort();
  }, 2000);
  try {
    const result = await fn(controller.signal);
    if (queue.isCancelRequested(jobId)) throw new AgentCancelled();
    return result;
  } catch (err) {
    if (queue.isCancelRequested(jobId)) throw new AgentCancelled();
    throw err;
  } finally {
    clearInterval(timer);
  }
}

/** 现读正文并组 changeset；无任何变化返回空数组 */
function buildEntries(
  subject: Subject,
  summaries: Map<string, string>,
  proposedOrder: readonly string[],
): ChangesetEntry[] {
  const pages = readLivePages(subject);
  const entries: ChangesetEntry[] = [];

  for (const page of pages) {
    const note = summaries.get(page.slug);
    if (!note || page.pathSummary) continue;
    const { data, body } = parseFrontmatter(page.raw);
    // 只补排序元数据，不刷新 updated：页面内容并未改变
    entries.push({
      action: 'update',
      path: buildWikiPath(subject.slug, page.slug),
      content: serializeFrontmatter({ ...data, pathSummary: note }, body),
    });
  }

  const titleOf = new Map(pages.map((p) => [p.slug, p.title]));
  const order = repairOrder(proposedOrder, pages.map((p) => p.slug), proposedOrder, (slug) => titleOf.get(slug) ?? slug);
  const previous = readReadingPath(subject.slug);
  const orderChanged = !previous.exists || order.length !== previous.order.length
    || order.some((slug, i) => slug !== previous.order[i]);
  if (orderChanged) entries.push(buildReadingPathEntry(subject.slug, order, previous.exists));

  const name = subjectsRepo.getById(subject.id)?.name ?? subject.name;
  const indexMd = renderIndexPage(
    pages.map((p) => ({ slug: p.slug, title: p.title, summary: p.summary })),
    { subjectSlug: subject.slug, subjectName: name, language: resolveTemplateLang(getWikiLanguage()), order },
  );
  const existingIndex = readPageRawInSubject(subject.slug, 'index');
  if (existingIndex === null || parseFrontmatter(existingIndex).body !== parseFrontmatter(indexMd).body) {
    entries.push({
      action: existingIndex === null ? 'create' : 'update',
      path: buildWikiPath(subject.slug, 'index'),
      content: existingIndex === null
        ? indexMd
        : serializeFrontmatter(
            { ...parseFrontmatter(existingIndex).data, title: parseFrontmatter(indexMd).data.title, updated: new Date().toISOString() },
            parseFrontmatter(indexMd).body,
          ),
    });
  }
  return entries;
}

export async function runReadingPathJob(
  job: Job,
  emit: Emit,
): Promise<{ mode: ReadingPathMode; summarized: number; changed: boolean }> {
  const params = JSON.parse(job.paramsJson) as { subjectId?: string };
  const subjectId = job.subjectId ?? params.subjectId;
  if (!subjectId) throw new Error('reading-path job requires subjectId');
  const subject = subjectsRepo.getById(subjectId);
  if (!subject) throw new Error(`Subject ${subjectId} not found`);
  const language = getWikiLanguage();
  const warn = (message: string) => emit('reading-path:warn', message);

  const pages = readLivePages(subject);
  const missing = pages.filter((p) => !p.pathSummary);
  emit('reading-path:start', `Ordering ${pages.length} page(s); ${missing.length} need a path summary`, {
    pages: pages.length,
    missingSummaries: missing.length,
  });
  const summaries = await withJobCancelSignal(job.id, (signal) =>
    generatePathSummaries(
      subject,
      missing.map(({ slug, title, body }) => ({ slug, title, body })),
      { language, abortSignal: signal, onWarning: warn },
    ),
  );

  const previous = readReadingPath(subject.slug);
  const result = await withJobCancelSignal(job.id, (signal) =>
    computeReadingPath({
      subject,
      language,
      pages: pages.map((p) => ({
        slug: p.slug,
        title: p.title,
        summary: p.summary,
        ...((p.pathSummary ?? summaries.get(p.slug)) ? { pathSummary: p.pathSummary ?? summaries.get(p.slug) } : {}),
      })),
      previousOrder: previous.order,
      newSlugs: [],
      abortSignal: signal,
    }),
  );
  for (const w of result.warnings) warn(w);

  for (let attempt = 0; ; attempt++) {
    const mutationEpoch = captureSubjectMutationEpoch(subject.id);
    const preHead = await getVaultHead();
    const entries = buildEntries(subject, summaries, result.order);
    if (entries.length === 0) {
      emit('reading-path:complete', 'Reading path unchanged', { mode: result.mode });
      return { mode: result.mode, summarized: summaries.size, changed: false };
    }
    const changeset = createChangeset(job.id, subject, entries, mutationEpoch);
    const validation = validateChangeset(changeset);
    if (!validation.valid) {
      throw new Error(`reading-path changeset invalid: ${validation.errors.join('; ')}`);
    }
    try {
      await applyChangeset(changeset, undefined, { expectedPreHead: preHead });
    } catch (err) {
      if (err instanceof ActionStalePreviewError && attempt < MAX_STALE_RETRIES) continue;
      throw err;
    }
    emit('reading-path:complete', `Reading path updated (${result.mode})`, {
      mode: result.mode,
      summarized: summaries.size,
    });
    return { mode: result.mode, summarized: summaries.size, changed: true };
  }
}

registerHandler('reading-path', async (job, emit) => runReadingPathJob(job, emit));
