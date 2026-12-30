// src/server/services/ingest-service.ts
import { isDeepStrictEqual } from 'node:util';
import { joinConcurrent, mapConcurrent } from '@/lib/concurrency';
import { readPageRawInSubject } from '../wiki/wiki-store';
import { decideJobFailureAction, MAX_RETRIES, registerHandler } from '../jobs/worker';
import { subjectReaderContext } from '../profile/subject-reader-context';
import * as subjectsRepo from '../db/repos/subjects-repo';
import * as pagesRepo from '../db/repos/pages-repo';
import * as sourcesRepo from '../db/repos/sources-repo';
import {
  updateSourceChunks,
  updateSourcePresentation,
  updateUrlSourceReaderText,
} from '../sources/source-store';
import {
  firstMeaningfulParagraph,
  normalizeSourcePresentation,
  type SourcePresentation,
} from '../sources/source-presentation';
import { previewVersions } from '../db/repos/checkpoints-repo';
import { chunkVersion, fetchedTextHash, PdfChunkVersionError, SourceChunkVersionError } from '../sources/preview-version';
import { cleanerKindFor } from '../sources/source-cleaner';
import { persistIngestSnapshots } from '../sources/source-ingest-transaction';
import { SourceChangedError } from '../sources/source-staleness';
import { loadSourceForIngest, type LoadedSourceForIngest } from '../sources/source-loader';
import { SourceInputError } from '../sources/source-input-error';
import { rollbackUnfetchedUrlSource } from '../sources/source-rollback';
import { deriveUrlFilename, UrlAuthenticationRequiredError } from '../sources/url-fetcher';
import {
  deleteSourceAuthGrant,
  readSourceAuthGrant,
} from '../sources/source-auth-grant';
import {
  getAgentMaxSteps,
  getAgentMaxTokensPerJob,
  getAgentMaxParallelSubAgents,
  getWikiLanguage,
  getAgentAutoCurate,
} from '../db/repos/settings-repo';
import * as queue from '../jobs/queue';
import * as difficultyRepo from '../db/repos/difficulty-repo';
import { extractDifficultyPriors, type PlanPageDifficultyEntry } from './ingest-difficulty';
import {
  renderLanguageDirective,
  renderAugmentationDirective,
  renderExpositionDirective,
  renderBriefExpansionDirective,
} from '../llm/prompts/prompt-context';
import { LLMConfigError } from '../llm/errors';
import { isImageCheckConfigured } from '../llm/provider-registry';
import { readPromptSourceReference } from '../sources/prompt-source';
import { readUrlSourceIngestText } from '../sources/source-reader';
import { readUrlSourceReference } from '../sources/url-source';
import { runPipeline, type PipelineStep } from '../agents/runtime/orchestrator';
import { hybridRankSlugs } from '../search/hybrid-retrieval';
import { createBudgetTracker } from '../agents/runtime/budget';
import { createOverlayVault } from '../agents/runtime/overlay-vault';
import { loadCheckpoint } from '../agents/runtime/checkpoint';
import { commitPending } from '../agents/runtime/commit-pending';
import { ingestPlanPageCount, InvalidIngestPlanError } from '../agents/runtime/ingest-plan';
import { buildWikiPath, META_PAGE_SLUGS, parseWikiPath } from '../wiki/page-identity';
import { parseFrontmatter } from '../wiki/frontmatter';
import { AgentCancelled } from '../agents/runtime/errors';
import { buildReadingPathEntry, readReadingPath } from '../reading-path/store';
import { repairOrder } from '../reading-path/order';
import { computeReadingPath, type ReadingPathMode, type ReadingPathPage } from './reading-path-service';
import { createIngestSummaries, refreshPendingPathSummaries, withCancelSignal } from './reading-path-pending';
import { assertIngestPageBases, beginIngestPages, loadCommittedPageBases } from './ingest-page-turns';
import { readCommittedPage, withCommittedPages } from '../wiki/committed-pages';
import { tryEnqueueReadingPath } from './reading-path-enqueue';
import {
  renderIndexPage,
  renderLogPage,
  parseLogEntries,
  buildIngestLogEntry,
  resolveTemplateLang,
} from '../wiki/meta-pages';
import {
  attributePagesToSources,
  prepareIngest,
  parseMultiSources,
  type IngestSourceRef,
  fillInlineContent,
  isInlinePath,
  estimateIngestCost,
  reduceCostForResume,
  estimatePerPageTokens,
} from './ingest-prep';
import { getRuntimeRegistries } from '../worker-runtime';
import { enqueueEmbedIndex } from './embedding-service';
import { randomUUID } from 'node:crypto';
import { extractContent } from '../search/web-search';
import type { AgentContext, CitedSource } from '../agents/types';
import type { AugmentationLevel, ChangesetEntry, IngestResult, Job } from '@/lib/contracts';

/**
 * 单源（默认）：`sourceId` + `filename`，worker 现场加载/抓取正文。
 * 多源（研究候选统一采集）：`sources[]`，正文已由取文阶段写进各 source 的 reader text，
 * handler 只读不抓；两组字段互斥，有 `sources` 时忽略 `sourceId` / `filename`。
 */
interface IngestParams {
  sourceId: string;
  filename: string;
  sources?: IngestSourceRef[];
  resumeSourceVersions?: Record<string, string>;
  fetchedTextHashes?: Record<string, string>;
  /** 仅标识从手动继续入队到 Worker 第一次验文之间的窗口。 */
  pendingSourceCheck?: boolean;
  resumeContentHash?: string;
  subjectId: string;
  sourceAuthGrantId?: string;
  /** 由服务端注入的 Research lineage；这里只判有无（见取原文失败的回滚分支）。 */
  researchProvenance?: unknown;
}

// 这只是写作提示，不能因模型配置暂缺而阻断已有断点的提交。
// 真正发起请求时仍由路由层校验配置，填图时再次核对视觉核查能力。
function canPlanRasterImages(): boolean {
  try {
    return isImageCheckConfigured();
  } catch (error) {
    if (error instanceof LLMConfigError) return false;
    throw error;
  }
}

/**
 * 构造 ingest 流水线 steps。`level === 'off'` 时跳过 enricher + verify（退回纯忠实层）。
 * 抽为纯函数以便单测；handler 把 inline/level/carryKeys 传入。
 */
export function buildIngestSteps(opts: {
  inline: boolean;
  level: AugmentationLevel;
  carryKeys: string[];
  /** 自定义技能若读取其他草稿，必须等整批就绪。 */
  needsBatchOverlay?: boolean;
}): PipelineStep[] {
  const { inline, level, carryKeys } = opts;
  const augmentSteps: PipelineStep[] =
    level === 'off'
      ? []
      : [
          { kind: 'fanout', afterEachPage: !opts.needsBatchOverlay, skillId: 'ingest-enricher', fromOutput: 'plan.pages', injectPriorPageAs: 'draftContent', checkpointAs: 'enricher-page', calloutGuards: true, resolveFigureSlots: true, protectAssetImages: true },
          { kind: 'verify', afterEachPage: !opts.needsBatchOverlay, fromOutput: 'plan.pages', injectPriorPageAs: 'content', checkpointAs: 'verifier-page', protectAssetImages: true },
        ];
  return [
    ...(inline
      ? []
      : [{ kind: 'map', skillId: 'ingest-chunk-summarizer', fromOutput: 'chunkRefs', intoOutput: 'chunkRefs', checkpointAs: 'chunk-summary' } as PipelineStep]),
    { kind: 'sequence', skillId: 'ingest-planner', carryThrough: carryKeys, checkpointAs: 'plan' },
    // writer v7 起为文本产出（无 outputSchema），entry 由 orchestrator 确定性组装。
    { kind: 'fanout', skillId: 'ingest-writer', fromOutput: 'plan.pages', checkpointAs: 'writer-page', injectExistingPageForUpdate: true, assemblePageFromText: true, sectionedDeepDive: true },
    ...augmentSteps,
  ];
}

registerHandler('ingest', async (job: Job, emit): Promise<Record<string, unknown>> => {
  const params = JSON.parse(job.paramsJson) as Partial<IngestParams>;
  const multiSources = parseMultiSources(params.sources);
  const { subjectId, sourceAuthGrantId } = params;
  const sourceId = multiSources ? multiSources[0].sourceId : params.sourceId;
  const filename = multiSources
    ? multiSources.map((source) => source.filename).join(', ')
    : params.filename;
  if (!multiSources && (!sourceId || !filename)) throw new Error('Ingest job missing sourceId or filename');
  if (!subjectId) throw new Error('Ingest job missing subjectId — re-queue with a subject');
  if (!sourceId || !filename) throw new Error('Ingest job missing sourceId or filename');

  const subject = subjectsRepo.getById(subjectId);
  if (!subject) throw new SourceInputError(`Subject ${subjectId} not found`);

  const sourcesForRun: IngestSourceRef[] = multiSources ?? [{ sourceId, filename }];
  // 重试与租约接管都沿用 job.id。在覆盖来源分块前确认旧断点是否仍可用。
  const checkpoint = loadCheckpoint(job.id, job.attemptCount);
  const hadCheckpoint = checkpoint.hasAny();
  // 旧多来源任务可由连续的分块事件核对，须先于本轮 ingest:start 读取。
  const expected = params.resumeSourceVersions ?? (multiSources && hadCheckpoint
    ? Object.fromEntries(previewVersions(job.id, true, 'resume')) : undefined);
  let loadedSource: LoadedSourceForIngest | undefined;
  let loadedKind: 'raw' | 'url' | 'prompt' | 'multi';
  let prep: ReturnType<typeof prepareIngest>;

  if (multiSources) {
    // 多源必须读取完整快照。旧预览和推断重叠的历史片段只供阅读。
    emit('ingest:start', `Ingest started for subject ${subject.slug}`, {
      subject: subject.slug,
      attempt: job.attemptCount,
      filename,
      sourceKind: 'multi',
      sourceCount: multiSources.length,
    });
    const inputs = multiSources.map((ref) => {
      const source = sourcesRepo.getSource(ref.sourceId);
      if (!source || source.subjectId !== subject.id) {
        throw new SourceInputError(`Source ${ref.sourceId} not found in subject ${subject.slug}`);
      }
      const cleanText = readUrlSourceIngestText(ref.sourceId);
      if (!cleanText) {
        throw new SourceInputError(`网页 ${ref.filename} (${ref.sourceId}) 缺少完整正文，请重新获取后再采集。`);
      }
      // 首次分块前 URL 身份不足以证明正文未变。后续以任务保存或用户重新确认的分块为准。
      if (!expected && params.researchProvenance
          && params.fetchedTextHashes?.[ref.sourceId] !== fetchedTextHash(cleanText)) {
        throw new SourceChunkVersionError();
      }
      return { sourceId: ref.sourceId, filename: ref.filename, cleanText };
    });
    emit('ingest:parsing', `Parsing ${inputs.length} fetched source(s)`);
    loadedKind = 'multi';
    prep = prepareIngest(inputs);
  } else {
  const source = sourcesRepo.getSource(sourceId);
  if (!source || source.subjectId !== subject.id) {
    throw new SourceInputError(`Source ${sourceId} not found in subject ${subject.slug}`);
  }

  emit('ingest:start', `Ingest started for subject ${subject.slug}`, {
    subject: subject.slug,
    attempt: job.attemptCount,
    filename,
    sourceKind: readPromptSourceReference(source) ? 'prompt' : readUrlSourceReference(source) ? 'url' : 'raw',
  });

  emit('ingest:parsing', `Parsing source: ${filename}`);
  const sourceAuthGrant = sourceAuthGrantId
    ? readSourceAuthGrant(sourceAuthGrantId, { jobId: job.id, sourceId })
    : null;
  try {
    loadedSource = await loadSourceForIngest(source, subject.slug, {
      expectedContentHash: params.resumeContentHash,
      credentials: sourceAuthGrant
        ? {
            origin: sourceAuthGrant.authOrigin,
            cookie: sourceAuthGrant.cookie,
            authorization: sourceAuthGrant.authorization,
          }
        : undefined,
    });
  } catch (error) {
    if (error instanceof SourceChangedError || queue.isCancelRequested(job.id, job.attemptCount)) throw new AgentCancelled();
    if (error instanceof UrlAuthenticationRequiredError) {
      // 鉴权挑战不回滚：source 行是 url-auth 补凭据后重试的落点。
      emit('ingest:auth-required', error.message, {
        code: error.code,
        status: error.status,
        authOrigin: error.authOrigin,
        sourceId,
      });
      throw error;
    }
    // 取原文失败 = 这次采集根本没成功，链接型 source 不该在库里留行（否则 Health 报孤立来源）。
    // 标记随错误落进 job result，重试时据此重建 source 再重抓（见 POST /api/jobs/[id]/retry）。
    //
    // 两道排除：
    //  - Research child：它的 sourceId 是 delivery lineage 的锚，删了对不上 provenance 状态机；
    //  - worker 还要自动重试的瞬时错误（`Fetch failed: HTTP 503` 一类都命中 isRetryableError）：
    //    此刻删掉 source，下一次尝试会在 handler 顶部直接死在「Source not found」，
    //    连带把 failJob 写进 result 的回滚标记覆盖掉，手动重试入口从此只剩 409。
    const isResearchChild = params.researchProvenance !== undefined;
    const willFailTerminally = decideJobFailureAction(error, job.attemptCount, MAX_RETRIES) === 'fail';
    if (
      !isResearchChild
      && !hadCheckpoint
      && willFailTerminally
      && await rollbackUnfetchedUrlSource({ subject, source, jobId: job.id, attempt: job.attemptCount })
    ) {
      emit(
        'ingest:source-rolled-back',
        `Fetch failed; rolled back source ${filename}`,
        { sourceId },
      );
      if (error instanceof Error) {
        (error as Error & { sourceRolledBack?: boolean }).sourceRolledBack = true;
      }
    }
    throw error;
  }
  if (queue.isCancelRequested(job.id, job.attemptCount)) throw new AgentCancelled();
  // 先切块，再于同一写事务核验轮次并更新侧车，防止已取消的旧解析覆盖新采集或重建已删来源。
  loadedKind = loadedSource.kind;
  prep = prepareIngest([{ sourceId, filename, cleanText: loadedSource.cleanText, isPrompt: loadedKind === 'prompt' }]);
  }

  // 取文成功仍可能在去除页边和控制符后变空，不能让其余来源掩盖缺失正文。
  if (sourcesForRun.some(ref => !prep.chunksBySource[ref.sourceId]?.length)) {
    throw new SourceInputError('资料清洗后没有可采集的正文，请检查原件。');
  }
  const cachedPlan = checkpoint.getPlan();
  if (cachedPlan !== undefined && ingestPlanPageCount(cachedPlan) === null) throw new InvalidIngestPlanError();
  // 即使单 URL 重抓需要丢弃断点，也要先识别冲突，不能因自动重试额外消耗模型额度。
  const pageBases = hadCheckpoint ? await loadCommittedPageBases(subject, job) : new Map<string, string | null>();
  const sourceVersions = Object.fromEntries(
    Object.entries(prep.chunksBySource).map(([id, chunks]) => [id, chunkVersion(chunks)]),
  );
  if (!queue.writeForAttempt(job.id, job.attemptCount, () => {
    const changed = sourcesForRun.some(ref => expected?.[ref.sourceId] !== sourceVersions[ref.sourceId]);
    // 多源点击继续后，另一项采集可能在排队期间改写共享快照，仍按原流程退回取消态。
    if (multiSources && params.pendingSourceCheck && changed) throw new AgentCancelled();
    if ((hadCheckpoint || (multiSources && expected)) && changed) {
      if (loadedKind === 'raw' && cleanerKindFor(filename) === 'pdf') throw new PdfChunkVersionError();
      throw new SourceChunkVersionError();
    }
    if (!hadCheckpoint || !params.resumeSourceVersions || params.pendingSourceCheck) {
      sourcesRepo.recordIngestChunkVersions(job.id, sourceVersions);
    }
    if (loadedSource?.kind === 'url') {
      updateSourcePresentation(sourceId, {
        title: loadedSource.title,
        description: loadedSource.description,
      });
      updateUrlSourceReaderText(sourceId, loadedSource.cleanText);
    }
    for (const ref of sourcesForRun) {
      updateSourceChunks(ref.sourceId, prep.chunksBySource[ref.sourceId]);
    }
  })) throw new AgentCancelled();

  const budgetSnapshot = {
    maxSteps: getAgentMaxSteps(),
    maxTokensPerJob: getAgentMaxTokensPerJob(),
    maxParallelSubAgents: getAgentMaxParallelSubAgents(),
  };

  const canReuseCheckpoint = loadedKind !== 'url';
  if (!canReuseCheckpoint && hadCheckpoint) {
    checkpoint.clear();
    pageBases.clear();
    emit('ingest:url-refreshed', 'URL source was fetched again; cleared old checkpoint');
  }
  const resumeProgress = canReuseCheckpoint && hadCheckpoint ? checkpoint.progress() : null;
  if (resumeProgress) {
    emit(
      'ingest:resuming',
      `Resuming ingest: plan ${resumeProgress.plan ? 'cached' : 'pending'}, ${resumeProgress.chunkSummaries} summaries, ${resumeProgress.writerPages}${resumeProgress.totalPages ? `/${resumeProgress.totalPages}` : ''} pages done`,
      { progress: resumeProgress },
    );
  }

  // 预算预检（spec E.2）：任何 LLM 调用前 fail-fast；恢复态按已完成产物折减估算
  const inline = isInlinePath(prep.totalTokens);
  const fullEstimate = estimateIngestCost(prep.totalTokens, prep.chunkCount, inline);
  const estimatedCost = resumeProgress ? reduceCostForResume(fullEstimate, resumeProgress) : fullEstimate;
  emit('ingest:chunking', `Chunked into ${prep.chunkCount} chunks (~${prep.totalTokens} tokens)`, {
    attempt: job.attemptCount,
    chunkCount: prep.chunkCount,
    totalTokens: prep.totalTokens,
    estimatedCost,
    ...((loadedKind === 'url' || loadedKind === 'multi') && {
      reuseSources: loadedKind === 'multi' && hadCheckpoint,
      sourceVersions,
    }),
  });
  if (estimatedCost > budgetSnapshot.maxTokensPerJob) {
    throw new SourceInputError(
      `Estimated cost ~${estimatedCost} tokens exceeds budget agentMaxTokensPerJob=${budgetSnapshot.maxTokensPerJob}; ` +
      `raise it to >= ${Math.ceil(estimatedCost * 1.1)} in Settings and retry`,
    );
  }

  const { skillRegistry, toolRegistry } = getRuntimeRegistries();

  // Skill 契约版本守卫：planner v2 起产 sourceRefs / writer 收 relevantChunks；
  // writer v3 起 outputSchema 扁平化（去掉 entry 包装——单键包装会被 DeepSeek 等拍平致
  // 结构化输出失败），与 orchestrator 扁平消费强绑定。
  // writer v6 起：复述者→讲解者契约 + 新增 expositionDirective 输入。
  // 播种不覆盖已存在文件，存量 vault 的旧 skill 会静默产零素材/丢页，必须拦截。
  // planner v4 起：每页标注概念难点 difficulties；writer v7 起：文本产出 + 难点定向（P1）。
  const MIN_SKILL_VERSIONS: Record<string, number> = {
    'ingest-planner': 4, 'ingest-writer': 7,
    'ingest-writer-outline': 2, 'ingest-writer-section': 1,
    'ingest-enricher': 9, 'ingest-verifier': 2,
    'ingest-verifier-triage': 2, 'ingest-verifier-apply': 3,
  };
  let needsBatchOverlay = false;
  for (const [skillId, minVersion] of Object.entries(MIN_SKILL_VERSIONS)) {
    const s = skillRegistry.get(skillId);
    if (!s) throw new Error(`Skill not loaded: ${skillId}`);
    if ((skillId === 'ingest-enricher' || skillId.startsWith('ingest-verifier'))
      && s.tools?.some(tool => tool.startsWith('wiki.'))) needsBatchOverlay = true;
    if (s.version < minVersion) {
      throw new Error(
        `Skill "${skillId}" is v${s.version} but this pipeline requires v${minVersion}+. ` +
        `Your vault has an outdated copy: delete vault/.llm-wiki/skills/${skillId}.md (or merge the new template from examples/skills/) and restart the worker to re-seed.`,
      );
    }
  }

  const budget = createBudgetTracker(budgetSnapshot);
  const overlay = createOverlayVault({ subjectSlug: subject.slug });
  const isPromptSource = loadedKind === 'prompt';

  const ctx: AgentContext = {
    job,
    isPromptSource,
    subject,
    emit,
    budget,
    overlay,
    toolRegistry,
    skillRegistry,
    rootRunId: randomUUID(),
    parentRunId: null,
    cancelled: () => queue.isCancelRequested(job.id, job.attemptCount),
    committed: { value: false },
    pending: { entries: [] },
    chunkStore: prep.chunkStore,
    budgetSnapshot,
    checkpoint,
    citedSources: new Map(),
    // T1.5：fanout 逐页预扣按同一份预检估算折算，与 estimatedCost/reduceCostForResume 同源。
    estimateFanoutReserve: (itemCount) => estimatePerPageTokens(estimatedCost, itemCount),
    // T2.2：fanout 每页 existingPages 检索式子集裁剪，避免全量注入随库规模 O(N·M) 膨胀。
    retrieveRelevantPages: hybridRankSlugs,
  };

  const existingPages = await withCommittedPages(() => pagesRepo
    .getAllPages(subjectId)
    .map((p) => ({ slug: p.slug, title: p.title, summary: p.summary, tags: p.tags })));

  ctx.emptySubjectAtIngest = existingPages.length === 0;
  const languageDirective = renderLanguageDirective(getWikiLanguage());

  const augmentationLevel = subject.augmentationLevel;
  const augmentationDirective =
    augmentationLevel === 'off' ? '' : renderAugmentationDirective(augmentationLevel);
  // 简报自行指定深度和范围，规划与写作共用简报展开指令。
  const sourceDirective = isPromptSource ? renderBriefExpansionDirective() : undefined;
  let expositionDirective = sourceDirective ?? renderExpositionDirective(augmentationLevel);
  // 关闭增强时不填图。原文的忠实档已禁用图位，简报另用展开指令，需要单独说明。
  const skipRasterImages = augmentationLevel === 'off' ? isPromptSource : !canPlanRasterImages();
  if (skipRasterImages) {
    expositionDirective += '\nRaster images are unavailable. Skip figure slots and image.generate. '
      + 'Explain relationships directly in prose, tables or equations. Preserve existing images.';
  }

  // carry 透传 key：让 planner 输出后 fanout/reviewer 仍能读到上下文（planner outputSchema 只有 plan）
  const carryKeys = ['chunkRefs', 'sources', 'subjectSlug', 'existingPages', 'outline', 'languageDirective', 'augmentationDirective', 'expositionDirective', 'sourceDirective', 'readerContext'];
  const steps = buildIngestSteps({ inline, level: augmentationLevel, carryKeys, needsBatchOverlay });
  // 快页可能在另一页初稿失败前完成核查。续传时若关闭增强，只采用初稿，
  // 不能向外部服务发送旧核查稿的链接。启用核查时，重做的页面会按页清除旧引用。
  if (steps.some(step => step.kind === 'verify')) {
    for (const c of checkpoint.getCitedSources()) ctx.citedSources!.set(c.url, c);
  }

  emit('ingest:planning', `Planning source: ${filename}`, {
    attempt: job.attemptCount,
    augment: augmentationLevel !== 'off',
    path: inline ? 'inline' : 'map-reduce',
    sourceCount: sourcesForRun.length,
  });

  // 内容阶段（planner → writer → enricher → verifier）把每页暂存进 ctx.pending；
  // runPipeline 返回末阶段 carry（含 plan/sources/languageDirective），不在 agent 内提交。
  const readerContext = subjectReaderContext(subject.id);
  const early = createIngestSummaries(ctx, getWikiLanguage);
  const writeArticles = async () => {
    const carry = await runPipeline({
      steps,
      canReuseChunkSummaries: canReuseCheckpoint,
      beginPages: slugs => beginIngestPages(ctx, slugs, pageBases, existingPages),
      onFinalPage: early.onFinalPage,
      resolveSkill: (id) => {
        const s = skillRegistry.get(id);
        if (!s) throw new Error(`Skill not loaded: ${id}`);
        return s;
      },
      ctx,
      initialInput: {
        chunkRefs: inline ? fillInlineContent(prep.chunkRefs, prep.chunkStore) : prep.chunkRefs,
        sources: sourcesForRun,
        subjectSlug: subject.slug,
        existingPages,
        outline: prep.outline,
        languageDirective,
        augmentationDirective,
        expositionDirective,
        ...(sourceDirective ? { sourceDirective } : {}),
        ...(readerContext ? { readerContext } : {}),
      },
    }) as {
      plan?: {
        pages?: Array<{
          slug: string;
          title: string;
          summary?: string;
          difficulties?: PlanPageDifficultyEntry[];
          sourceRefs?: Array<{ sourceId: string; chunkIds?: string[] }>;
        }>;
      };
      sources?: Array<{ sourceId: string; filename: string }>;
    };

    // 多源：page_sources 按 planner 的 sourceRefs 逐源归属（commitPending 只会按单 params.sourceId 全量挂，
    // 多源 job 没有 params.sourceId，故这里显式给出）；单源保持 commitPending 既有行为。
    const plannedBySource = multiSources
      ? attributePagesToSources(carry.plan?.pages ?? [], multiSources)
      : null;
    const sourceLinks = plannedBySource
      ? Object.entries(plannedBySource)
          .filter(([, slugs]) => slugs.length > 0)
          .map(([linkedSourceId, pageSlugs]) => ({ sourceId: linkedSourceId, pageSlugs }))
      : [];

    // finalize：确定性渲染 index.md / log.md（T2.1，不再走 LLM），
    // 然后 commitPending 把 ctx.pending（全部内容页）∪ index/log 一次性原子提交。
    // 旧的 tool-using reviewer 阶段（在 packyapi openai-compatible 上工具死循环）已删除。
    const result = await finalizeIngest(ctx, {
      // 索引覆盖主题存量页和本批计划，标题、摘要与标签以定稿为准。
      planPages: carry.plan?.pages ?? [],
      sources: carry.sources ?? sourcesForRun,
      subjectName: subject.name,
      wikiLanguage: early.language(),
      early,
      assertArticlesCurrent: () => assertIngestPageBases(subject, pageBases),
      sourceLinks,
    });
    return { carry, result, plannedBySource };
  };
  const { carry, result, plannedBySource } = await writeArticles().finally(early.drain);
  // 多源：把实际提交的页按 source 归属回填给 result，供 research 对账逐 delivery 记 touchedPages。
  const pagesBySource = plannedBySource
    ? attributePagesToSources(
        carry.plan?.pages ?? [],
        multiSources!,
        [...result.pagesCreated, ...result.pagesUpdated],
      )
    : undefined;

  // 难点先验落库（P1）：commit 成功后按 plan 条目 upsert 概念难点表。
  // best-effort——难点表是增强层，落库失败不应废掉已提交的 ingest 成果。
  try {
    const priors = extractDifficultyPriors(carry.plan?.pages ?? []);
    if (priors.length > 0) {
      difficultyRepo.upsertPriors(subject.id, priors);
      emit('ingest:difficulties', `Recorded ${priors.length} concept difficulty prior(s).`, {
        count: priors.length,
      });
    }
  } catch (err) {
    console.error('[ingest] failed to record difficulty priors:', err);
  }

  // 等 Worker 写成功终态时一并清除断点，以便 Git 已提交但进程中断时恢复多源归属。
  // 写后触发向量回填（未配置 embedding 时 no-op）
  enqueueEmbedIndex(subject.id);

  // 自动策展：ingest 已提交成功 → 对本次受影响页（+ 邻居）做一次保守策展（受全局开关控制）。
  // fire-and-forget 入队，不影响本次 ingest 的成功返回。
  if (getAgentAutoCurate()) {
    const touchedSlugs = [...result.pagesCreated, ...result.pagesUpdated].filter(
      (s) => s !== 'index' && s !== 'log',
    );
    if (touchedSlugs.length > 0) {
      try {
        queue.enqueue('curate', { scope: 'pages', slugs: touchedSlugs, subjectId: subject.id }, subject.id);
        emit('ingest:complete', `Queued auto-curation for ${touchedSlugs.length} touched page(s).`, {
          curateSlugs: touchedSlugs.length,
        });
      } catch {
        // fire-and-forget：自动策展入队失败不影响本次 ingest 的成功返回
      }
    }
  }

  if (sourceAuthGrantId) {
    try {
      deleteSourceAuthGrant(sourceAuthGrantId);
    } catch {
      emit(
        'ingest:warn',
        'Authentication grant cleanup failed; it will expire automatically',
      );
    }
  }

  return {
    ...(result as unknown as Record<string, unknown>),
    ...(pagesBySource ? { pagesBySource } : {}),
  };
});

// 存量页的索引版本覆盖正文和 pathSummary，避免用过期建议重排其他任务刚更新的旧页。
type IndexPage = { slug: string; title: string; summary: string; tags: string[]; contentHash?: string };
// 本地文件读取与模型调用分开限流。元页冲突只在写入之前重算，避免持续改写时无限重试。
const STORED_PAGE_READ_CONCURRENCY = 8;
const INGEST_METADATA_RETRIES = 4;

/** 计划决定本批的页序。正文更新可能保留先前的标题，元数据以最终稿为准。 */
function mergePagesForIndex(
  existing: Array<{ slug: string; title: string; summary: string | null; tags?: string[]; contentHash?: string }>,
  planPages: Array<{ slug: string; title: string; summary?: string }>,
  pending: ReadonlyMap<string, IndexPage>,
): IndexPage[] {
  const bySlug = new Map<string, IndexPage>();
  for (const p of existing) {
    bySlug.set(p.slug, { slug: p.slug, title: p.title, summary: p.summary ?? '', tags: p.tags ?? [], contentHash: p.contentHash });
  }
  for (const p of planPages) {
    bySlug.set(p.slug, pending.get(p.slug) ?? bySlug.get(p.slug)
      ?? { slug: p.slug, title: p.title, summary: p.summary ?? '', tags: [] });
  }
  return [...bySlug.values()].filter((p) => p.slug !== 'index' && p.slug !== 'log');
}

/** 索引和学习路线共用最终稿的标题、摘要和标签，只解析一次。 */
function pendingIndexPages(ctx: AgentContext): Map<string, IndexPage> {
  const map = new Map<string, IndexPage>();
  for (const entry of ctx.pending.entries) {
    if (entry.action === 'delete' || entry.auxiliary) continue;
    const parts = parseWikiPath(entry.path);
    if (!parts) continue;
    const { data } = parseFrontmatter(entry.content ?? '');
    map.set(parts.slug, {
      slug: parts.slug, title: data.title || parts.slug, summary: data.summary ?? '', tags: data.tags ?? [],
    });
  }
  return map;
}

/**
 * 收口阶段：确定性渲染 index.md / log.md（T2.1：不再走 LLM，见 src/server/wiki/meta-pages.ts），
 * 再用 commitPending 把内容页（ctx.pending）与 index/log 一并原子提交。
 */
async function finalizeIngest(
  ctx: AgentContext,
  args: {
    planPages: Array<{ slug: string; title: string; summary?: string }>;
    sources: Array<{ sourceId: string; filename: string }>;
    subjectName: string;
    wikiLanguage: string;
    early: ReturnType<typeof createIngestSummaries>;
    assertArticlesCurrent: () => void;
    /** 多源 job 的 page_sources 归属（单源为空，由 commitPending 按 params.sourceId 挂）。 */
    sourceLinks?: Array<{ sourceId: string; pageSlugs: string[] }>;
  },
): Promise<IngestResult> {
  if (ctx.cancelled()) throw new AgentCancelled();
  const pending = pendingIndexPages(ctx);
  const currentPages = () => mergePagesForIndex(pagesRepo.getAllPages(ctx.subject.id), args.planPages, pending);
  const cites = ctx.citedSources ? [...ctx.citedSources.values()] : [];
  const { orderingPages, previous } = await withCommittedPages(() => {
    if (ctx.cancelled()) throw new AgentCancelled();
    args.assertArticlesCurrent();
    return { orderingPages: currentPages(), previous: readReadingPath(ctx.subject.slug) };
  });
  // 等待写锁时，已在途的摘要可能先保存失败。启动排序和取文之前统一复核。
  args.early.assertCanDispatch();
  const [suggestion, extractedByUrl] = await joinConcurrent([
    resolveIngestReadingPath(ctx, orderingPages, args.wikiLanguage, pending, args.early, previous),
    extractCitations(ctx, cites),
  ]);
  if (ctx.cancelled()) throw new AgentCancelled();

  let webSources: { links: Array<{ sourceId: string; pageSlugs: string[] }>; extraStagePaths: string[] } | undefined;
  if (cites.length > 0) {
    // 抓取返回时原任务可能已被取消、删除或重新领取。写原件、来源和元数据前一起复核。
    const plan = await withCommittedPages(() => {
      if (ctx.cancelled()) throw new AgentCancelled();
      args.assertArticlesCurrent();
      return persistIngestSnapshots(ctx.job, ctx.subject, save => buildWebSourceImports({
        cites,
        subjectSlug: ctx.subject.slug,
        contentFor: (url) => extractedByUrl.get(url) ?? null,
        saveSource: (filename, content, url, presentation) => save(filename, content, presentation, url),
      }));
    });
    if (!plan) throw new AgentCancelled();
    if (plan.links.length > 0) {
      webSources = { links: plan.links, extraStagePaths: plan.extraStagePaths };
    }
  }

  const sourceLinks = args.sourceLinks ?? [];
  const linkOps = sourceLinks.length > 0
    ? { links: [...sourceLinks, ...(webSources?.links ?? [])], extraStagePaths: webSources?.extraStagePaths ?? [] }
    : webSources;
  ctx.emit('ingest:saving', 'Saving articles');
  const language = resolveTemplateLang(args.wikiLanguage);
  const currentName = () => subjectsRepo.getById(ctx.subject.id)?.name ?? args.subjectName;
  const touchedPageCount = ctx.pending.entries.filter(e => e.action !== 'delete').length;
  const newLogEntry = buildIngestLogEntry(args.sources, touchedPageCount);
  // 另一个采集可能刚刚提交。只重做确定性的元页拼装，不重新请求模型、抓取网页或保存来源。
  for (let retry = 0; ; retry++) {
    if (ctx.cancelled()) throw new AgentCancelled();
    const [index, log] = await joinConcurrent([
      ctx.overlay.readPage(ctx.subject.slug, 'index'),
      ctx.overlay.readPage(ctx.subject.slug, 'log'),
    ]);
    const pages = currentPages();
    const latest = readReadingPath(ctx.subject.slug);
    const stale = !isDeepStrictEqual(suggestion.previous, latest) || !isDeepStrictEqual(orderingPages, pages);
    const order = mergeIngestOrder(pages, latest.order, suggestion, stale);
    const subjectName = currentName();
    const renderOpts = { subjectSlug: ctx.subject.slug, subjectName, language };
    const metaEntries: ChangesetEntry[] = [
      {
        action: index ? 'update' : 'create', path: buildWikiPath(ctx.subject.slug, 'index'),
        content: renderIndexPage(pages, { ...renderOpts, order }),
      },
      {
        action: log ? 'update' : 'create', path: buildWikiPath(ctx.subject.slug, 'log'),
        content: renderLogPage([newLogEntry, ...parseLogEntries(log?.markdown ?? null)], renderOpts),
      },
    ];
    if (!latest.exists || order.length !== latest.order.length || order.some((slug, i) => slug !== latest.order[i])) {
      metaEntries.push(buildReadingPathEntry(ctx.subject.slug, order, latest.exists));
    }
    let result: IngestResult;
    try {
      result = await commitPending(ctx, metaEntries, linkOps, () => {
        args.assertArticlesCurrent();
        // 其他进程先写文件再更新 SQLite，可能读到新元页和旧标题、摘要。持锁复核整组渲染输入。
        if (readPageRawInSubject(ctx.subject.slug, 'log') !== (log?.markdown ?? null)
          || readPageRawInSubject(ctx.subject.slug, 'index') !== (index?.markdown ?? null)
          || currentName() !== subjectName
          || !isDeepStrictEqual(readReadingPath(ctx.subject.slug), latest)
          || !isDeepStrictEqual(currentPages(), pages)) {
          throw new IngestMetadataChanged('Subject metadata changed while waiting for the vault lock');
        }
      });
    } catch (error) {
      if (error instanceof IngestMetadataChanged && retry < INGEST_METADATA_RETRIES) continue;
      throw error;
    }

    // 写入后如果又出现了清单外的页面，仍交给独立任务补排。
    const inOrder = new Set(order);
    const missed = pagesRepo.getAllPages(ctx.subject.id)
      .some(p => !META_PAGE_SLUGS.has(p.slug) && !inOrder.has(p.slug));
    if (missed) tryEnqueueReadingPath(ctx.subject.id);
    return result;
  }
}

class IngestMetadataChanged extends Error {}

async function extractCitations(ctx: AgentContext, cites: CitedSource[]): Promise<Map<string, string>> {
  // 旧断点来自 Tavily。任务中途切换服务时也不能把其他服务的引用转发给它。
  const urls = cites.filter(c => (c.provider ?? 'tavily') === 'tavily').map(c => c.url);
  if (!urls.length) return new Map();
  try {
    const extracted = await extractContent(urls);
    return new Map(extracted.map(e => [e.url, e.content]));
  } catch (error) {
    if (error instanceof AgentCancelled || ctx.cancelled()) throw new AgentCancelled();
    ctx.emit('ingest:warn', 'Web extract failed; falling back to snippets', {
      error: error instanceof Error ? error.message : String(error),
    });
    return new Map();
  }
}

interface IngestOrderSuggestion {
  previous: ReturnType<typeof readReadingPath>;
  createdSlugs: string[];
  order: string[];
  mode: ReadingPathMode;
}

/** 排序期间已有别的提交时，锁定最新清单的相对顺序，只从旧建议提取本批新页的插入位置。 */
function mergeIngestOrder(pages: IndexPage[], latest: string[], suggestion: IngestOrderSuggestion, stale: boolean) {
  const titles = new Map(pages.map(page => [page.slug, page.title]));
  const slugs = [...titles.keys()];
  const titleOf = (slug: string) => titles.get(slug) ?? slug;
  if (!stale) return repairOrder(suggestion.order, slugs, latest, titleOf);
  if (!suggestion.createdSlugs.length || suggestion.mode === 'none' || suggestion.mode === 'fallback') {
    return repairOrder(latest, slugs, latest, titleOf);
  }
  const created = new Set(suggestion.createdSlugs);
  const fixed = repairOrder(latest, slugs.filter(slug => !created.has(slug)), latest, titleOf);
  return repairOrder(fixed, slugs, suggestion.order, titleOf);
}

/**
 * 学习路线收尾（docs/specs/2026-09-28-reading-path.md D4 / D7 / D8）：
 * 1. 从 ctx.pending 的最终正文为本批页生成 pathSummary 并回写 frontmatter；
 * 2. 读旧清单 → computeReadingPath；排序失败不阻断 ingest，保留旧序、新页按标题追加末尾。
 * 老页缺 pathSummary 时由排序服务兜底，本路径不为老页补摘要（成本只随本批页数增长）。
 */
async function resolveIngestReadingPath(
  ctx: AgentContext,
  pages: IndexPage[],
  wikiLanguage: string,
  pending: ReadonlyMap<string, IndexPage>,
  early: ReturnType<typeof createIngestSummaries>,
  previous: ReturnType<typeof readReadingPath>,
): Promise<IngestOrderSuggestion> {
  const warn = (message: string) => ctx.emit('ingest:warn', message);
  // 本批页使用刚生成的摘要，存量页的只读文件访问可以与摘要生成重叠。
  const [{ summaries, createdSlugs }, previousSummaries] = await joinConcurrent([
    refreshPendingPathSummaries(ctx, wikiLanguage, 'ingest:warn', early),
    mapConcurrent(pages, STORED_PAGE_READ_CONCURRENCY, async page => {
      if (pending.has(page.slug)) return;
      early.assertCanDispatch();
      try {
        const existing = await readCommittedPage(ctx.subject, page.slug, () => ctx.overlay.readPage(ctx.subject.slug, page.slug));
        return existing ? parseFrontmatter(existing.markdown).data.pathSummary : undefined;
      } catch (error) {
        // 在等其余读取完成之前通知摘要执行者，避免它们继续领页或重试。
        early.stop(error);
        throw error;
      }
    }),
  ]);
  const pathPages: ReadingPathPage[] = pages.map((page, i) => {
    const pathSummary = summaries.get(page.slug) ?? previousSummaries[i];
    return { slug: page.slug, title: page.title, summary: page.summary, ...(pathSummary ? { pathSummary } : {}) };
  });

  try {
    const result = await withCancelSignal(ctx.cancelled, (signal) =>
      computeReadingPath({
        subject: ctx.subject,
        language: wikiLanguage,
        pages: pathPages,
        previousOrder: previous.order,
        newSlugs: createdSlugs,
        abortSignal: signal,
        assertCanDispatch: early.assertCanDispatch,
      }),
    );
    for (const w of result.warnings) warn(w);
    return { previous, createdSlugs, order: result.order, mode: result.mode };
  } catch (err) {
    if (err instanceof AgentCancelled) throw err;
    const message = err instanceof Error ? err.message : String(err);
    ctx.emit('ingest:warn', `Reading path ordering failed; kept the previous order: ${message}`, { error: message });
    return { previous, createdSlugs, order: previous.order, mode: 'fallback' };
  }
}

/** 从 URL 派生安全的 .md 文件名（host + 末段 + 短 hash）。 */
export function filenameFromUrl(url: string): string {
  return deriveUrlFilename(url, '.md');
}

export interface WebSourceImportPlan {
  links: Array<{ sourceId: string; pageSlugs: string[] }>;
  extraStagePaths: string[];
  filenames: string[];
}

/**
 * 把核查累积的网页引用源组装为导入计划（纯逻辑，IO 经回调注入便于测试）。
 * - contentFor(url): extract 正文或 null（null 则用 fallbackContent=snippet）。
 * - saveSource(filename, content, url, presentation): 落盘 source，返回 { id }；抛错则跳过该源。
 *   presentation 即左侧 Sources 列表展示用的网页标题与描述。
 */
export function buildWebSourceImports(args: {
  cites: CitedSource[];
  subjectSlug: string;
  contentFor: (url: string) => string | null;
  saveSource: (
    filename: string,
    content: string,
    url: string,
    presentation: SourcePresentation,
  ) => { id: string; filename?: string };
}): WebSourceImportPlan {
  const links: Array<{ sourceId: string; pageSlugs: string[] }> = [];
  const extraStagePaths: string[] = [];
  const filenames: string[] = [];
  for (const c of args.cites) {
    const filename = filenameFromUrl(c.url);
    const body = args.contentFor(c.url) ?? c.fallbackContent;
    const fileContent = `# ${c.title}\n\nSource: ${c.url}\n\n${body}`;
    const presentation = deriveWebSourcePresentation(c, body);
    try {
      const saved = args.saveSource(filename, fileContent, c.url, presentation);
      const storedName = saved.filename ?? filename;
      links.push({ sourceId: saved.id, pageSlugs: c.citedBy });
      extraStagePaths.push(
        `raw/${args.subjectSlug}/${storedName}`,
        `.llm-wiki/sources/${args.subjectSlug}/${saved.id}.json`,
      );
      filenames.push(storedName);
    } catch {
      // 单个源失败不阻断其余；frontmatter 中该 URL 仍保留（读者可见引用）。
    }
  }
  return { links, extraStagePaths, filenames };
}

/**
 * 网页引用源的展示元数据（纯函数）：
 * - 标题取搜索结果标题，缺失回退 hostname（再缺失回退 URL 原文）；
 * - 描述取搜索 snippet，缺失回退正文首个非空段落。
 * 归一化与长度上限由 `normalizeSourcePresentation` 统一负责。
 */
export function deriveWebSourcePresentation(
  cite: Pick<CitedSource, 'url' | 'title' | 'fallbackContent'>,
  body: string,
): SourcePresentation {
  return normalizeSourcePresentation({
    title: cite.title.trim() || hostnameForDisplay(cite.url),
    description: cite.fallbackContent.trim() || firstMeaningfulParagraph(body),
  });
}

function hostnameForDisplay(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '') || url;
  } catch {
    return url;
  }
}

