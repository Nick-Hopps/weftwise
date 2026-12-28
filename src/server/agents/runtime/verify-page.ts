import { applyIndependentVerificationEdits, type ClaimEvidence, type EditRange } from './verification-edits';
import { uniqueExcerptStart, VerificationExcerpts } from './verification-excerpts';
import { parseFrontmatter } from '../../wiki/frontmatter';
import { restoreAssetImageLines } from '../../wiki/asset-image-lines';
import { runAgentLoop, type AgentRunResult } from './agent-loop';
import { AgentCancelled } from './errors';
import { isDispatchFailure } from '../../llm/dispatch-guard';
import { BudgetExceededError } from './budget';
import { createWebSearchClient, isWebSearchConfigured, type WebSearchResult } from '../../search/web-search';
import { isWebUrl } from '../../search/web-search-providers';
import { checkSources, hasArticleBody, updatePageCitation } from './revision-sources';
import type { AgentContext, SkillTemplate } from '../types';
import type { ChangesetEntry, WebSearchProvider } from '@/lib/contracts';
import { derivePageDepthTier } from '@/server/profile/difficulty';
import type { DifficultyTier } from '@/server/db/repos/difficulty-repo';

const TRIAGE_SKILL = 'ingest-verifier-triage';
const APPLY_SKILL = 'ingest-verifier-apply';
const SELF_CHECK_SKILL = 'ingest-verifier';
// P1 T5：搜索预算随难点档位缩放——深挖页（含 high 难点）正文更长、模型自有知识断言更多，
// 未核查断言的暴露面随之变大，核查预算与篇幅分配同源同比例。判定共用 derivePageDepthTier，
// 防 writer 篇幅与 verifier 预算两处档位判定漂移。
const MAX_SEARCHES_NORMAL = 3;
const MAX_SEARCHES_DEEP = 6;

interface DoubtfulClaim { excerpt: string; query: string; reason: string }

interface PageInput {
  slug?: string;
  subjectSlug?: string;
  content?: string;
  relevantChunks?: Array<{ text?: string }>;
  existingPages?: Array<{ slug?: string }>;
  /** planner v4 的难点标注（经 fanout item 透传）；缺失时按 normal 档。 */
  difficulties?: Array<{ difficulty?: string }>;
}

function searchCapForPage(page: PageInput): number {
  const tiers = (page.difficulties ?? [])
    .map((d) => d.difficulty)
    .filter((t): t is DifficultyTier => t === 'low' || t === 'medium' || t === 'high');
  return derivePageDepthTier(tiers) === 'deep' ? MAX_SEARCHES_DEEP : MAX_SEARCHES_NORMAL;
}

interface VerificationOptions {
  resolveSkill: (id: string) => SkillTemplate;
  ctx: AgentContext;
  input: unknown;
  /** 仅检查批次和取消状态，保留原稿不需要额外的模型额度。 */
  checkStopped?: () => void;
}

/**
 * 逐页两段式核查：triage（挑存疑断言）→ 编排层 web 搜索 → apply（证据驱动修正）。
 * 筛选阶段先用本页材料校正转述。无外查项即可定稿，零命中时按已修订的稿件自检。
 * 返回与 runAgentLoop 同形的 AgentRunResult（token 经同一 ctx.budget 计入）。
 */
export async function runPageVerification(options: VerificationOptions): Promise<AgentRunResult> {
  const opts = { ...options, revisions: { proposed: 0, local: 0 } };
  const { resolveSkill, ctx } = opts;
  let page = (opts.input ?? {}) as PageInput;
  // 主题简报中的问题与假设不是材料。只信任服务端加载结果，所有核查路径共用过滤后的输入。
  if (ctx.isPromptSource) page = { ...page, relevantChunks: [] };

  // 全局降级：未配置 web 搜索 → 既有自检 skill。
  if (!isWebSearchConfigured()) {
    return selfCheckOrPassthrough({ ...opts, page });
  }

  // ① triage。核查是可降级步骤：triage 自身抛错（典型是 reasoning 吃光输出预算、
  // generateObject 拿到空响应）不该让已经产出的写页成果整个 job 失败——orchestrator 的
  // fanout 是刻意的 fail-fast，异常一路冒上去就是 job failed。
  let triage: AgentRunResult;
  try {
    triage = await runAgentLoop({ skill: resolveSkill(TRIAGE_SKILL), ctx, input: page });
  } catch (err) {
    assertCanRecover(opts, err);
    ctx.emit('ingest:warn', `Verifier triage failed for ${page.slug ?? '?'} — falling back to self-check`, {
      slug: page.slug ?? null,
      error: err instanceof Error ? err.message : String(err),
    });
    return selfCheckOrPassthrough({ ...opts, page });
  }
  const selected = extractClaims(triage.output);

  // 同一轮筛选可以解决原文已给出依据的错误，不必为了修订而发起搜索。
  const localEdits = (triage.output as { edits?: unknown } | null)?.edits;
  let claims = selected;
  if (localEdits !== undefined) {
    const draft = page.content ?? '';
    let covered: EditRange[] = [];
    if (!Array.isArray(localEdits) || localEdits.length) {
      const checked = checkEdits(page, localEdits, 'triage', opts);
      if (checked) {
        page = { ...page, content: checked.content };
        covered = checked.ranges;
        opts.revisions.local = checked.accepted;
      } else if (!selected.length) return unverified(opts, page, triage);
    }
    // 先在原稿坐标中排除本地已处理的区间。即使同一句话恰好被另一次改动移到别处也不能借用证据。
    if (selected.length) {
      const original = parseFrontmatter(draft).body;
      const current = page.content === draft ? original : parseFrontmatter(page.content ?? '').body;
      const excerpts = new VerificationExcerpts();
      claims = selected.filter(({ excerpt }) => {
        const start = uniqueExcerptStart(original, excerpt, excerpts);
        return start >= 0 && !covered.some(r => r.start < start + excerpt.length && r.end > start)
          && (current === original || uniqueExcerptStart(current, excerpt, excerpts) >= 0);
      });
      if (claims.length !== selected.length) {
        ctx.emit('ingest:warn', 'Skipped ambiguous or locally edited search claims.', {
          slug: page.slug ?? null, skipped: selected.length - claims.length,
        });
        if (!claims.length) return unverified(opts, page, triage);
      }
    }
  }
  if (claims.length === 0) {
    const output = passthroughEntry(page);
    ctx.emit('ingest:verify', `No claims selected for external search on ${page.slug ?? '?'}`, {
      slug: page.slug ?? null, outcome: localEdits === undefined ? 'not-selected' : 'self', ...editCounts(opts),
    });
    return { ...triage, output };
  }

  // ② 编排层搜索：query 去重 + 按档位上限（normal 3 / deep 6）+ 并发。
  const queries = dedupe(claims.map((c) => c.query)).slice(0, searchCapForPage(page));
  ctx.assertCanDispatch?.();
  const client = createWebSearchClient();
  const settled = await Promise.allSettled(queries.map((q) => client.search(q)));
  const resultsByQuery = new Map<string, WebSearchResult[]>();
  queries.forEach((q, i) => {
    const s = settled[i];
    if (s.status === 'fulfilled') {
      // 全文提取发生在引用确定之后，核查时只能依据搜索返回的摘录。
      resultsByQuery.set(q, s.value.filter(({ url, snippet }) => isWebUrl(url) && snippet.trim()));
    } else {
      resultsByQuery.set(q, []);
      ctx.emit('ingest:warn', `Web search failed for query: ${q}`, {
        slug: page.slug ?? null,
        error: s.reason instanceof Error ? s.reason.message : String(s.reason),
      });
    }
  });

  const evidence: ClaimEvidence[] = claims
    .filter((c) => queries.includes(c.query))
    .map((c) => ({
      query: c.query,
      reason: c.reason,
      excerpt: c.excerpt,
      results: resultsByQuery.get(c.query) ?? [],
    }));
  const search = {
    flagged: selected.length,
    searched: queries.length,
    matched: queries.filter(query => resultsByQuery.get(query)?.length).length,
  };

  // 有存疑但零证据 → 退回自检（与全局降级统一收口）。
  if (!search.matched) {
    return selfCheckOrPassthrough({ ...opts, page, search });
  }

  // ③ apply：把 evidence（仅 snippet）喂给无 tools 结构化输出。
  ctx.assertCanDispatch?.();
  const applyRun = await runAgentLoop({
    skill: resolveSkill(APPLY_SKILL),
    ctx,
    input: { ...page, evidence },
  });
  const applied = applyRun.output as {
    edits?: unknown;
    content?: string;
    citedSources?: Array<{ url?: unknown; title?: unknown }>;
  } | undefined;

  // 兼容自定义旧版的整篇响应。内置模板仅能修改命中的断言。
  const checked = applied?.edits === undefined
    ? checkSources(page, applied?.content, ctx, evidence.flatMap(e => e.results), applied?.citedSources)
    : checkEdits(page, applied.edits, evidence, opts);
  if (!checked) return unverified(opts, page, applyRun, search);
  const { content, cited } = checked;

  if (cited.length > 0) {
    // 旧整篇模板可能丢失题框或让围栏吞掉图片。退回底稿时不能持久化弃用稿的引用。
    const draft = page.content ?? '';
    if (draft.includes('/api/assets/') && restoreAssetImageLines(draft, content).keptDraft) {
      ctx.emit('ingest:warn', 'Cannot safely restore missing images. Discarded the revision and its citations.', {
        slug: page.slug ?? null,
      });
      return unverified(opts, page, applyRun, search);
    }
    recordCitedSources(ctx, page.slug ?? '', cited, client.provider);
    // ⑨ 续传补源：record 后同步持久化整张累积列表。JS 单线程——record 与此处快照之间无
    // await，同一 microtask 内并发 fanout 页不会穿插改 Map；citedSources 单调增长，每个有源页
    // 都 persist，故末次写必为完整集，不丢源。续传命中 verifier-page 检查点跳过本函数时，
    // finalize 仍能从 checkpoint rehydrate 出本页的源。
    if (ctx.citedSources) ctx.checkpoint?.putCitedSources([...ctx.citedSources.values()]);
  }

  ctx.emit('ingest:verify', `Reviewed search results for ${page.slug ?? '?'}`, {
    slug: page.slug ?? null,
    outcome: 'searched',
    ...search,
    ...editCounts(opts, checked),
    cited: new Set(cited.map(hit => hit.url)).size,
  });

  const entry: ChangesetEntry = {
    action: pageAction(page),
    path: `wiki/${String(page.subjectSlug)}/${String(page.slug)}.md`,
    content,
  };
  return { ...applyRun, output: entry };
}

// 停派可能在 SDK 实际请求前发生，也可能与在途回复的解析错误同时发生。
// 两种情况都不能把未完成的核查当作可续传的定稿。
function assertCanRecover(opts: VerificationOptions, err: unknown) {
  opts.checkStopped?.();
  if (err instanceof AgentCancelled || err instanceof BudgetExceededError || isDispatchFailure(err, opts.ctx.assertCanDispatch)) {
    throw err;
  }
}

type ArticleEntry = ChangesetEntry & { content: string };

interface SearchCounts { flagged: number; searched: number; matched: number }

type VerificationRun = VerificationOptions & { revisions: { proposed: number; local: number } };

/** 两个阶段都可能部分采纳。最终稿确定后才计入第二阶段，确认原句的有效引用也算一项建议。 */
function editCounts({ revisions }: VerificationRun, final?: { content: string; accepted?: number }) {
  const acceptedEdits = revisions.local + (final?.accepted ?? 0);
  const rejectedEdits = revisions.proposed - acceptedEdits;
  return acceptedEdits > 0 && rejectedEdits > 0 ? { acceptedEdits, rejectedEdits } : {};
}

function unverified(opts: VerificationRun, page: PageInput, result: AgentRunResult, search?: SearchCounts): AgentRunResult {
  opts.checkStopped?.();
  const output = passthroughEntry(page);
  // 进入网页核查或降级自检前，筛选阶段可能已经按本地材料修过稿。仅按实际内容变化标记。
  const localRevised = output.content !== (opts.input as PageInput | undefined)?.content;
  const message = localRevised ? 'Kept local edits without further changes' : 'No usable verification result';
  opts.ctx.emit('ingest:verify', `${message} for ${page.slug ?? '?'}`, {
    slug: page.slug ?? null, outcome: 'unverified', ...(search && { ...search, cited: 0 }),
    ...(localRevised && { localRevised }), ...editCounts(opts),
  });
  return { ...result, output };
}

function checkEdits(page: PageInput, edits: unknown, stage: 'triage' | 'self' | ClaimEvidence[], opts: VerificationRun) {
  const { ctx, revisions } = opts;
  if (Array.isArray(edits)) revisions.proposed += edits.length;
  let revision: ReturnType<typeof applyIndependentVerificationEdits>;
  try {
    revision = applyIndependentVerificationEdits(page, edits, stage);
  } catch (err) {
    ctx.emit('ingest:warn', 'Discarded unsupported verification edits. Kept the draft.', {
      slug: page.slug ?? null, stage: Array.isArray(stage) ? 'apply' : stage,
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }
  const checked = checkSources(page, revision.content, ctx, revision.cited, revision.cited);
  if (!checked) return;
  // 页头和事件按网址去重，网页快照要保存这些网址下所有实际采用的摘录。
  const accepted = new Set(checked.cited.map(hit => hit.url));
  return { ...revision, content: checked.content, cited: revision.cited.filter(hit => accepted.has(hit.url)) };
}

/** 未配搜索、筛选异常或零命中时共用。自检再失败则保留最新底稿并记录警告。 */
async function selfCheckOrPassthrough(opts: VerificationRun & {
  page: PageInput;
  search?: SearchCounts;
}): Promise<AgentRunResult> {
  const { resolveSkill, ctx, page, search } = opts;
  ctx.assertCanDispatch?.();
  let result: AgentRunResult | undefined;
  try {
    result = await runAgentLoop({ skill: resolveSkill(SELF_CHECK_SKILL), ctx, input: page });
    const response = result.output as { edits?: unknown; content?: unknown } | null;
    if (response?.edits === undefined && typeof response?.content !== 'string') {
      throw new Error('Self-check returned no article');
    }
    // 旧版整篇自检只接收正文，页面身份由服务端决定。
    const output = passthroughEntry(page);
    const checked = response?.edits === undefined
      ? checkSources(page, response.content as string, ctx)
      : checkEdits(page, response.edits, 'self', opts);
    if (!checked) return unverified(opts, page, result, search);
    ctx.emit('ingest:verify', `Self-check on ${page.slug ?? '?'} without external evidence`, {
      slug: page.slug ?? null, outcome: 'self', ...search, ...editCounts(opts, checked),
    });
    return { ...result, output: { ...output, content: checked.content } };
  } catch (err) {
    assertCanRecover(opts, err);
    // 没有上一阶段正文可原样通过时，宁可抛原异常也不要提交空页：pending 按 path
    // last-write-wins，空 content 会静默覆盖 enricher 已产出的整页。
    if (!page.content || !hasArticleBody(page.content)) throw err;
    ctx.emit('ingest:warn', `Verifier self-check failed for ${page.slug ?? '?'} — page passes through unverified`, {
      slug: page.slug ?? null,
      error: err instanceof Error ? err.message : String(err),
    });
    // 已收到响应时沿用实际用量。只有运行本身失败、拿不到结果时才合成空记录。
    return unverified(opts, page, result ?? {
      runId: 'passthrough-unverified', output: null, tokensUsed: 0, stepCount: 0, cacheHitTokens: 0,
    }, search);
  }
}

function extractClaims(output: unknown): DoubtfulClaim[] {
  const arr = (output as { doubtfulClaims?: unknown })?.doubtfulClaims;
  if (!Array.isArray(arr)) return [];
  return arr
    .filter(
      (c): c is DoubtfulClaim =>
        !!c &&
        typeof (c as DoubtfulClaim).excerpt === 'string' &&
        typeof (c as DoubtfulClaim).query === 'string' &&
        typeof (c as DoubtfulClaim).reason === 'string' &&
        (c as DoubtfulClaim).query.trim().length > 0,
    )
    .map((claim) => ({ ...claim, query: claim.query.trim() }));
}

function passthroughEntry(page: PageInput): ArticleEntry {
  if (!page.content || !hasArticleBody(page.content)) throw new Error('No article to retain after verification');
  return {
    action: pageAction(page),
    path: `wiki/${String(page.subjectSlug)}/${String(page.slug)}.md`,
    content: page.content,
  };
}

function pageAction(page: PageInput): 'create' | 'update' {
  const exists = Array.isArray(page.existingPages)
    ? page.existingPages.some((p) => p?.slug === page.slug)
    : false;
  return exists ? 'update' : 'create';
}

function dedupe(xs: string[]): string[] {
  return [...new Set(xs.map((x) => x.trim()).filter((x) => x.length > 0))];
}

/** 同一网页可以佐证多页多处，全文提取失败时仍要保留每条已采用的摘录。 */
function recordCitedSources(
  ctx: AgentContext,
  slug: string,
  cited: WebSearchResult[],
  provider: WebSearchProvider,
): void {
  if (!ctx.citedSources) return;
  for (const c of cited) {
    const source = ctx.citedSources.get(c.url) ?? {
      provider, url: c.url, title: c.title, citedBy: [], fallbackContent: '',
    };
    ctx.citedSources.set(c.url, updatePageCitation(source, slug, c.snippet));
  }
}
