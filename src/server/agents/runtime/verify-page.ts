import { parseFrontmatter } from '../../wiki/frontmatter';
import { runAgentLoop, type AgentRunResult } from './agent-loop';
import { AgentCancelled } from './errors';
import { isDispatchFailure } from '../../llm/dispatch-guard';
import { BudgetExceededError } from './budget';
import { createWebSearchClient, isWebSearchConfigured, type WebSearchResult } from '../../search/web-search';
import { isWebUrl } from '../../search/web-search-providers';
import { checkSources, hasArticleBody } from './revision-sources';
import type { AgentContext, SkillTemplate, CitedSource } from '../types';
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
interface EvidenceItem { query: string; reason: string; excerpt: string; results: WebSearchResult[] }

interface PageInput {
  slug?: string;
  subjectSlug?: string;
  content?: string;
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
 * 降级：未配置/零证据 → 既有 ingest-verifier 自检 skill；triage 空 → 原样通过。
 * 返回与 runAgentLoop 同形的 AgentRunResult（token 经同一 ctx.budget 计入）。
 */
export async function runPageVerification(opts: VerificationOptions): Promise<AgentRunResult> {
  const { resolveSkill, ctx, input } = opts;
  const page = (input ?? {}) as PageInput;

  // 全局降级：未配置 web 搜索 → 既有自检 skill。
  if (!isWebSearchConfigured()) {
    return selfCheckOrPassthrough({ ...opts, page });
  }

  // ① triage。核查是可降级步骤：triage 自身抛错（典型是 reasoning 吃光输出预算、
  // generateObject 拿到空响应）不该让已经产出的写页成果整个 job 失败——orchestrator 的
  // fanout 是刻意的 fail-fast，异常一路冒上去就是 job failed。
  let triage: AgentRunResult;
  try {
    triage = await runAgentLoop({ skill: resolveSkill(TRIAGE_SKILL), ctx, input });
  } catch (err) {
    assertCanRecover(opts, err);
    ctx.emit('ingest:warn', `Verifier triage failed for ${page.slug ?? '?'} — falling back to self-check`, {
      slug: page.slug ?? null,
      error: err instanceof Error ? err.message : String(err),
    });
    return selfCheckOrPassthrough({ ...opts, page });
  }
  const claims = extractClaims(triage.output);

  // triage 无存疑断言 → passthrough（不搜索、不 apply，比 P2 更省）。
  if (claims.length === 0) {
    const output = passthroughEntry(page);
    ctx.emit('ingest:verify', `No claims selected for external search on ${page.slug ?? '?'}`, {
      slug: page.slug ?? null, outcome: 'not-selected',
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

  const evidence: EvidenceItem[] = claims
    .filter((c) => queries.includes(c.query))
    .map((c) => ({
      query: c.query,
      reason: c.reason,
      excerpt: c.excerpt,
      results: resultsByQuery.get(c.query) ?? [],
    }));
  const search = {
    flagged: claims.length,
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
    input: { ...(input as object), evidence },
  });
  const applied = applyRun.output as {
    action?: 'create' | 'update';
    content?: string;
    citedSources?: Array<{ url?: unknown; title?: unknown }>;
  } | undefined;

  const checked = checkSources(page, applied?.content, ctx, evidence.flatMap(e => e.results), applied?.citedSources);
  if (!checked) return unverified(opts, page, applyRun, search);
  const { content, cited } = checked;

  if (cited.length > 0) {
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
    cited: cited.length,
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

function unverified(opts: VerificationOptions, page: PageInput, result: AgentRunResult, search?: SearchCounts): AgentRunResult {
  opts.checkStopped?.();
  const output = passthroughEntry(page);
  opts.ctx.emit('ingest:verify', `No usable verification result for ${page.slug ?? '?'}`, {
    slug: page.slug ?? null, outcome: 'unverified', ...(search && { ...search, cited: 0 }),
  });
  return { ...result, output };
}

/**
 * 「转自检」的唯一收口：跑自检 skill，它自己也挂就原样通过 + warn。
 *
 * 三处降级（未配 web 搜索 / triage 抛错 / 零证据）都走这里——自检 skill 与 triage 同样会撞
 * 输出预算天花板，任一处让它裸奔，一次可降级的核查就会废掉整个采集。warn 让「这页没被核查」
 * 在 job 事件与 UI 时间线里可见（ingest-live-view 收全部 `ingest:` 事件），而不是静默通过。
 */
/** 同一次自检的所有定位均基于原文。与允许顺序匹配前一步产物的 wiki.patch 语义不同。 */
function selfCheckedEntry(page: PageInput, value: unknown): ArticleEntry {
  const output = value as { edits?: unknown; content?: unknown } | null;
  if (output?.edits === undefined) {
    // 旧版整篇自检可能只返回 content。路径和新建/更新动作始终由当前页决定。
    if (typeof output?.content !== 'string') throw new Error('Self-check returned no article');
    return { ...passthroughEntry(page), content: output.content };
  }
  if (!Array.isArray(output.edits)) throw new Error('Invalid self-check edits');
  const entry = passthroughEntry(page);
  if (!output.edits.length) return entry;
  const { body } = parseFrontmatter(entry.content);
  const replacements = output.edits.map(edit => {
    if (typeof edit?.before !== 'string' || !edit.before.trim() || typeof edit.after !== 'string') {
      throw new Error('Invalid self-check replacement');
    }
    const start = body.indexOf(edit.before);
    if (start < 0 || body.indexOf(edit.before, start + 1) >= 0) {
      throw new Error('Self-check excerpt must match exactly once');
    }
    return { start, end: start + edit.before.length, text: edit.after };
  }).sort((a, b) => a.start - b.start);
  let content = entry.content.slice(0, entry.content.length - body.length);
  let offset = 0;
  for (const { start, end, text } of replacements) {
    if (start < offset) throw new Error('Overlapping self-check edits');
    content += body.slice(offset, start) + text;
    offset = end;
  }
  return { ...entry, content: content + body.slice(offset) };
}

async function selfCheckOrPassthrough(opts: VerificationOptions & {
  page: PageInput;
  search?: SearchCounts;
}): Promise<AgentRunResult> {
  const { resolveSkill, ctx, input, page, search } = opts;
  ctx.assertCanDispatch?.();
  let result: AgentRunResult | undefined;
  try {
    result = await runAgentLoop({ skill: resolveSkill(SELF_CHECK_SKILL), ctx, input });
    const output = selfCheckedEntry(page, result.output);
    const checked = checkSources(page, output.content, ctx);
    if (!checked) return unverified(opts, page, result, search);
    ctx.emit('ingest:verify', `Self-check on ${page.slug ?? '?'} without external evidence`, {
      slug: page.slug ?? null, outcome: 'self', ...search,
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

/** 累积 ctx.citedSources（跨页按 url 去重、合并 citedBy）；fallbackContent 取自匹配 snippet。 */
function recordCitedSources(
  ctx: AgentContext,
  slug: string,
  cited: WebSearchResult[],
  provider: WebSearchProvider,
): void {
  if (!ctx.citedSources) return;
  for (const c of cited) {
    const snippet = c.snippet;
    const existing = ctx.citedSources.get(c.url);
    if (existing) {
      if (!existing.citedBy.includes(slug)) existing.citedBy.push(slug);
      if (!existing.fallbackContent && snippet) existing.fallbackContent = snippet;
    } else {
      ctx.citedSources.set(c.url, {
        provider,
        url: c.url,
        title: c.title,
        citedBy: [slug],
        fallbackContent: snippet,
      } satisfies CitedSource);
    }
  }
}
