import { writeForAttempt } from '../../db/repos/jobs-repo';
import { AgentCancelled } from './errors';
import * as checkpointsRepo from '../../db/repos/checkpoints-repo';
import type { ChangesetEntry, CheckpointProgress } from '@/lib/contracts';
import type { IngestCheckpoint, CitedSource, FigurePageCheckpoint } from '../types';

/**
 * 从 DB 载入某 job 的检查点到内存索引，并对外暴露 get/put（put 同步双写内存 + DB）。
 * 一次性 getCheckpoints 载入，避免每次查询命中 DB。
 */
export function loadCheckpoint(jobId: string, attempt?: number): IngestCheckpoint {
  function persist(write: () => void) {
    if (attempt === undefined) return write();
    if (!writeForAttempt(jobId, attempt, write)) throw new AgentCancelled();
  }
  const put = (kind: string, key: string, data: unknown) =>
    persist(() => checkpointsRepo.putCheckpoint(jobId, kind, key, data));
  const remove = (kind: string, key: string) =>
    persist(() => checkpointsRepo.deleteCheckpoint(jobId, kind, key));

  const summaries = new Map<string, string>();
  const pathSummaries = new Map<string, { inputHash: string; summary: string }>();
  const pages = new Map<string, ChangesetEntry>();
  const enricherPages = new Map<string, ChangesetEntry>();
  const verifierPages = new Map<string, ChangesetEntry>();
  const supplementPages = new Map<string, ChangesetEntry>();
  const figurePages = new Map<string, FigurePageCheckpoint>();
  // P4 逐节深挖档：大纲按 slug 存；节按 `${idx}::${slug}` 存（idx 在前，slug 含 "::" 也无歧义）。
  const writerOutlines = new Map<string, unknown>();
  const writerSections = new Map<string, string>();
  const sectionKey = (slug: string, idx: number) => `${idx}::${slug}`;
  let plan: unknown | undefined;
  let citedSources: CitedSource[] = [];

  for (const row of checkpointsRepo.getCheckpoints(jobId)) {
    if (row.kind === 'chunk-summary') {
      const summary = (row.data as { summary?: string }).summary;
      if (typeof summary === 'string') summaries.set(row.key, summary);
    } else if (row.kind === 'path-summary') {
      const item = row.data as { inputHash?: unknown; summary?: unknown };
      if (typeof item?.inputHash === 'string' && typeof item.summary === 'string' && item.summary.trim()) {
        pathSummaries.set(row.key, { inputHash: item.inputHash, summary: item.summary });
      }
    } else if (row.kind === 'plan') {
      plan = row.data;
    } else if (row.kind === 'writer-page') {
      pages.set(row.key, row.data as ChangesetEntry);
    } else if (row.kind === 'enricher-page') {
      enricherPages.set(row.key, row.data as ChangesetEntry);
    } else if (row.kind === 'verifier-page') {
      verifierPages.set(row.key, row.data as ChangesetEntry);
    } else if (row.kind === 'supplement-page') {
      supplementPages.set(row.key, row.data as ChangesetEntry);
    } else if (row.kind === 'figure-page') {
      figurePages.set(row.key, row.data as FigurePageCheckpoint);
    } else if (row.kind === 'writer-outline') {
      writerOutlines.set(row.key, row.data);
    } else if (row.kind === 'writer-section') {
      const body = (row.data as { body?: string }).body;
      if (typeof body === 'string') writerSections.set(row.key, body);
    } else if (row.kind === 'cited-sources') {
      citedSources = (row.data as { list?: CitedSource[] }).list ?? [];
    }
  }

  function progress(): CheckpointProgress {
    let totalPages: number | null = null;
    if (plan && typeof plan === 'object') {
      const p = (plan as { plan?: { pages?: unknown[] } }).plan;
      if (p?.pages && Array.isArray(p.pages)) totalPages = p.pages.length;
    }
    return {
      plan: plan !== undefined,
      chunkSummaries: summaries.size,
      writerPages: pages.size,
      totalPages,
    };
  }

  return {
    getChunkSummary: (key) => summaries.get(key),
    pathSummaries: {
      get(slug, inputHash) {
        const item = pathSummaries.get(slug);
        return item?.inputHash === inputHash ? item.summary : undefined;
      },
      put(slug, inputHash, summary) {
        put('path-summary', slug, { inputHash, summary });
        pathSummaries.set(slug, { inputHash, summary });
      },
    },
    putChunkSummary: (key, summary) => {
      // DB 优先：落盘成功后再写内存，避免 DB 抛错时留下半提交态。
      put('chunk-summary', key, { summary });
      summaries.set(key, summary);
    },
    getPlan: () => plan,
    putPlan: (output) => {
      // plan 每个 job 仅一份，key 固定空串（getProgress 按 key='' 反查）
      put('plan', '', output);
      plan = output;
    },
    getWriterPage: (slug) => pages.get(slug),
    putWriterPage: (slug, entry) => {
      put('writer-page', slug, entry);
      pages.set(slug, entry);
    },
    getEnricherPage: (slug) => enricherPages.get(slug),
    putEnricherPage: (slug, entry) => {
      put('enricher-page', slug, entry);
      enricherPages.set(slug, entry);
    },
    getVerifierPage: (slug) => verifierPages.get(slug),
    putVerifierPage: (slug, entry) => {
      put('verifier-page', slug, entry);
      verifierPages.set(slug, entry);
    },
    getWriterOutline: (slug) => writerOutlines.get(slug),
    putWriterOutline: (slug, outline) => {
      put('writer-outline', slug, outline);
      writerOutlines.set(slug, outline);
    },
    deleteWriterOutline: (slug) => {
      remove('writer-outline', slug);
      writerOutlines.delete(slug);
    },
    getWriterSection: (slug, idx) => writerSections.get(sectionKey(slug, idx)),
    putWriterSection: (slug, idx, body) => {
      put('writer-section', sectionKey(slug, idx), { body });
      writerSections.set(sectionKey(slug, idx), body);
    },
    // 页级 writer-page 落盘后清理该页大纲/节条目，避免双份存储（P4 R4）。
    deleteWriterStage: (slug) => {
      if (writerOutlines.has(slug)) {
        remove('writer-outline', slug);
        writerOutlines.delete(slug);
      }
      for (const key of [...writerSections.keys()]) {
        if (key.slice(key.indexOf('::') + 2) === slug) {
          remove('writer-section', key);
          writerSections.delete(key);
        }
      }
    },
    getSupplementPage: (slug) => supplementPages.get(slug),
    putSupplementPage: (slug, entry) => {
      put('supplement-page', slug, entry);
      supplementPages.set(slug, entry);
    },
    getFigurePage: (slug) => figurePages.get(slug),
    putFigurePage: (slug, data) => {
      put('figure-page', slug, data);
      figurePages.set(slug, data);
    },
    // T1.6：WriterConflict 场景撤销单条检查点条目，DB 与内存索引同步清除。
    deleteStagePage: (kind, slug) => {
      remove(kind, slug);
      if (kind === 'writer-page') pages.delete(slug);
      else if (kind === 'enricher-page') enricherPages.delete(slug);
      else if (kind === 'verifier-page') verifierPages.delete(slug);
      else if (kind === 'supplement-page') supplementPages.delete(slug);
    },
    // ⑨ 续传补源：整张去重后列表存为单 blob（kind='cited-sources'，key 固定空串）。
    getCitedSources: () => citedSources,
    putCitedSources: (list) => {
      // DB 优先：落盘成功后再写内存（与其余 put* 一致）。
      put('cited-sources', '', { list });
      citedSources = list;
    },
    hasAny: () => summaries.size > 0 || plan !== undefined || pages.size > 0 || enricherPages.size > 0 || verifierPages.size > 0 || supplementPages.size > 0 || figurePages.size > 0 || writerOutlines.size > 0 || writerSections.size > 0 || citedSources.length > 0,
    progress,
    clear: () => {
      persist(() => checkpointsRepo.deleteCheckpoints(jobId));
      writerOutlines.clear();
      writerSections.clear();
      summaries.clear();
      pathSummaries.clear();
      pages.clear();
      enricherPages.clear();
      verifierPages.clear();
      supplementPages.clear();
      figurePages.clear();
      plan = undefined;
      citedSources = [];
    },
  };
}
