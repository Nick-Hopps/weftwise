/**
 * Fix 写后的语义复检。**两条判据，各走各的路**：
 *
 * - `missing-crossref` → `fix-crossref-postcondition.ts` 的确定性判据（零 LLM，读全文，
 *   **不看本轮写入范围**）。它与 lint discovery 同源，所以「复检说修好了」与「下次
 *   discovery 不会再报」不可能相反。
 * - `contradiction` → 保留单次无工具 LLM 复检（没有确定性判据可用），且只在**确有写入**
 *   时才跑：零写入时它的真实语义是「模型主动留着」，不值得为此付一次模型调用。
 *
 * 这个分流同时是 D3 的落点：模型调用失败只污染 contradiction，crossref 的确定性结论照常
 * 生效——否则一次网关抖动就会把已经修好的交叉引用判成失败。
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  VERIFICATION_ERROR_REASON_MARKER,
  type EnrichedLintFinding,
  type LintFinding,
  type PostconditionFinding,
  type PostconditionScope,
  type Subject,
} from '@/lib/contracts';
import * as pagesRepo from '../db/repos/pages-repo';
import { getWikiLanguage } from '../db/repos/settings-repo';
import { summarizeGenerationError } from '../llm/generation-error';
import { generateStructuredOutput } from '../llm/provider-registry';
import { sanitizeHead } from '../llm/stream-aggregate';
import { normalizeSlug } from '../wiki/page-identity';
import { scanWikiPages } from '../wiki/wiki-store';
import { recheckCrossrefFindings } from './fix-crossref-postcondition';
import {
  allocatePageBudgets,
  windowAroundQuote,
} from './fix-semantic-prompt-budget';

const SemanticDecisionSchema = z.object({
  decisions: z.array(
    z.object({
      findingId: z.string().length(64),
      status: z.enum(['resolved', 'residual']),
      reason: z.string().max(500),
    }),
  ),
});

type SemanticDecision = z.infer<typeof SemanticDecisionSchema>['decisions'][number];

export const MAX_SEMANTIC_RECHECK_FINDINGS = 40;
export const MAX_SEMANTIC_RECHECK_PAGES = 24;
export const MAX_SEMANTIC_PROMPT_CHARS = 120_000;

const FIX_POSTCONDITION_SYSTEM_PROMPT = `你是 Wiki 修复结果复检器。只判断输入中的原始 finding 在当前页面内容中是否已经解决。
不得提出新 finding，不得执行工具，不得把证据不足判断为 resolved。证据不足时返回 residual。
页面对象带 "truncated": true 表示只给了正文片段而非全文：缺少判定所需内容时一律返回 residual，不得据残缺正文推断已解决。`;

export interface FixSemanticPostconditionResult {
  status: 'clean' | 'residual' | 'failed';
  residualFindings: PostconditionFinding[];
  /** 确定性或模型判为已解决的 finding 稳定 ID，供逐 finding 归因直接采信。 */
  resolvedFindingIds: string[];
  error: string | null;
}

export function semanticFindingId(
  finding: Pick<LintFinding, 'type' | 'pageSlug' | 'description'>,
): string {
  return createHash('sha256')
    .update(`${finding.type}\0${finding.pageSlug}\0${finding.description}`)
    .digest('hex');
}

function toResidualFinding(
  finding: LintFinding,
  reason?: string,
): PostconditionFinding {
  return {
    type: finding.type as 'contradiction' | 'missing-crossref',
    severity: finding.severity,
    pageSlug: finding.pageSlug,
    description: reason
      ? `${finding.description} 复检结果：${reason}`
      : finding.description,
  };
}

const RECHECK_FAILED_PREFIX = 'Fix 语义后置复检未完成。';

/**
 * 把真实失败原因带进落库文案。原实现恒是一句固定话、真因只 `console.warn` 进 worker
 * 终端，用户在 Health 上只能看到「没验成」而看不到为什么（本轮排查这条缺陷时，只能靠
 * 本地复现才拿到报错）。脱敏复用 `stream-aggregate::sanitizeHead`（遮蔽内联凭证 + 截断），
 * 并固定 `includeRawText: false` —— 模型原始输出可能整页 wiki 正文，不进 job result。
 */
function describeRecheckFailure(error: unknown): string {
  const summary = summarizeGenerationError(error, { includeRawText: false });
  const reason = summary.detail
    ?? (error instanceof Error ? error.message : undefined);
  if (!reason) return RECHECK_FAILED_PREFIX;
  return `${RECHECK_FAILED_PREFIX}${VERIFICATION_ERROR_REASON_MARKER}${sanitizeHead(reason)}`;
}

function failedResult(
  findings: LintFinding[],
  error?: unknown,
): FixSemanticPostconditionResult {
  return {
    status: 'failed',
    residualFindings: findings.map((finding) => toResidualFinding(finding)),
    resolvedFindingIds: [],
    error: error === undefined
      ? RECHECK_FAILED_PREFIX
      : describeRecheckFailure(error),
  };
}

interface VaultSnapshot {
  fileBySlug: Map<string, { slug: string; content: string }>;
  allPageSlugs: string[];
  /** 原始标题 → canonical slug；未命中返回 undefined 以回落 normalizeSlug。 */
  resolveTitle: (title: string) => string | undefined;
}

/**
 * 标题解析器必须与 lint discovery 的 `buildPageResolver` 同构（同样的 map、同样的填充
 * 顺序），否则「判据同源」只做到了链接匹配那一半：判据 = 链接匹配 ∘ 标题解析。
 *
 * `getTitleToSlugMap` 里含 `page_aliases` 的 `oldSlug → newSlug`——少了它，页面改名后源页
 * 留着的 `[[old-slug]]` 在 discovery 侧解析得出（不报 finding）、在复检侧解析不出（判
 * residual），旧快照里的那条 finding 就又变成永远清不掉的了，正是本轮要根治的那一类。
 */
function loadVaultSnapshot(subject: Subject): VaultSnapshot {
  const files = scanWikiPages(subject.slug);
  const fileBySlug = new Map(files.map((file) => [file.slug, file]));
  const pages = pagesRepo.getAllPages(subject.id);
  const knownSlugs = new Set(pages.map((page) => page.slug));

  const slugByName = new Map<string, string>();
  for (const page of pages) {
    slugByName.set(normalizeSlug(page.slug), page.slug);
    slugByName.set(normalizeSlug(page.title), page.slug);
  }
  // 与 buildPageResolver 一致：knownNames 后填充（可覆盖），且只认仍存在的目标页。
  for (const [name, slug] of pagesRepo.getTitleToSlugMap(subject.id)) {
    if (knownSlugs.has(slug)) slugByName.set(normalizeSlug(name), slug);
  }

  return {
    fileBySlug,
    allPageSlugs: pages.map((page) => page.slug),
    resolveTitle: (title) => slugByName.get(normalizeSlug(title)),
  };
}

function buildPrompt(input: {
  subject: Subject;
  findings: LintFinding[];
  scope: PostconditionScope;
  vault: VaultSnapshot;
}): {
  prompt: string;
  requested: LintFinding[];
} {
  const cappedFindings = input.findings.slice(0, MAX_SEMANTIC_RECHECK_FINDINGS);
  const { fileBySlug, allPageSlugs } = input.vault;

  const orderedSlugs = new Set<string>();
  for (const finding of cappedFindings) orderedSlugs.add(finding.pageSlug);
  for (const slug of input.scope.touchedSlugs) orderedSlugs.add(slug);
  for (const finding of cappedFindings) {
    for (const slug of allPageSlugs) {
      if (finding.description.includes(slug)) orderedSlugs.add(slug);
    }
  }

  const findingPayload = cappedFindings.map((finding) => ({
    findingId: semanticFindingId(finding),
    type: finding.type,
    severity: finding.severity,
    pageSlug: finding.pageSlug,
    description: finding.description.slice(0, 2_000),
  }));
  const basePayload = {
    language: getWikiLanguage().slice(0, 200),
    subject: {
      slug: input.subject.slug.slice(0, 200),
      name: input.subject.name.slice(0, 500),
      description: input.subject.description.slice(0, 2_000),
    },
    findings: findingPayload,
    pages: [] as Array<{ slug: string; content: string; truncated?: true }>,
  };
  const remainingChars = Math.max(
    0,
    MAX_SEMANTIC_PROMPT_CHARS - JSON.stringify(basePayload).length,
  );

  // 先定下入选页，再在剩余预算里 max-min 公平分配——贪心先到先得会让第一页吃光预算，
  // 后面的页一个字都拿不到（contradiction 天生跨两页，另一侧拿不到正文就必然误判 residual）。
  const selectedFiles = [...orderedSlugs]
    .map((slug) => fileBySlug.get(slug))
    .filter((file): file is NonNullable<typeof file> => file !== undefined)
    .slice(0, MAX_SEMANTIC_RECHECK_PAGES);
  const budgets = allocatePageBudgets(
    selectedFiles.map((file) => file.content.length),
    remainingChars,
  );
  /** 该页在本轮 finding 证据里的首条引文，作开窗中心。 */
  const quoteBySlug = new Map<string, string>();
  for (const finding of cappedFindings) {
    for (const item of finding.evidence ?? []) {
      if (!quoteBySlug.has(item.pageSlug)) quoteBySlug.set(item.pageSlug, item.quote);
    }
  }

  selectedFiles.forEach((file, index) => {
    const budget = budgets[index];
    if (budget <= 0) return;
    const window = windowAroundQuote(
      file.content,
      quoteBySlug.get(file.slug),
      budget,
    );
    basePayload.pages.push(
      window.truncated
        ? { slug: file.slug, content: window.text, truncated: true }
        : { slug: file.slug, content: window.text },
    );
  });

  const selectedPageSlugs = new Set(basePayload.pages.map((page) => page.slug));
  const requested = cappedFindings.filter((finding) =>
    selectedPageSlugs.has(finding.pageSlug),
  );
  const requestedIds = new Set(requested.map((finding) => semanticFindingId(finding)));
  basePayload.findings = basePayload.findings.filter((finding) =>
    requestedIds.has(finding.findingId),
  );

  let prompt = JSON.stringify(basePayload);
  while (prompt.length > MAX_SEMANTIC_PROMPT_CHARS && basePayload.pages.length > 0) {
    const lastPage = basePayload.pages.at(-1);
    if (!lastPage) break;
    const excess = prompt.length - MAX_SEMANTIC_PROMPT_CHARS;
    if (lastPage.content.length <= excess) {
      basePayload.pages.pop();
    } else {
      // JSON 转义带来的溢出：这里再削一刀，页面就不再是全文了。
      lastPage.truncated = true;
      lastPage.content = lastPage.content.slice(0, lastPage.content.length - excess);
    }
    prompt = JSON.stringify(basePayload);
  }

  const finalPageSlugs = new Set(basePayload.pages.map((page) => page.slug));
  const finalRequested = requested.filter((finding) =>
    finalPageSlugs.has(finding.pageSlug),
  );
  const finalRequestedIds = new Set(
    finalRequested.map((finding) => semanticFindingId(finding)),
  );
  basePayload.findings = basePayload.findings.filter((finding) =>
    finalRequestedIds.has(finding.findingId),
  );

  return { prompt: JSON.stringify(basePayload), requested: finalRequested };
}

/**
 * 模型判词只决定「进不进 residual」，**不进 `resolvedFindingIds`**。
 *
 * 那条通道是给确定性判据的：消费端 `buildPerFindingOutcomes` 对它无条件短路成 `fixed`，
 * 越过触达与 `blockedWrite` 两道判据。把模型的自由心证放进去，等于让它对一条本轮压根
 * 没被触达、甚至写入被写白名单挡下的 contradiction 说一句 resolved 就判定已修好——
 * 那是 2026-07-30「被门控挡住不得渲染成『无需更改』」的静默回退，也与本轮
 * 「验的是问题本身没了，而不是模型自由心证」的立论相反。
 *
 * 模型说 resolved 的 contradiction 因此照旧落回原有判据链：触达且无残留才是 fixed。
 */
function mapDecisions(
  findings: LintFinding[],
  requested: LintFinding[],
  decisions: SemanticDecision[],
): PostconditionFinding[] {
  const requestedIds = new Set(requested.map((finding) => semanticFindingId(finding)));
  const decisionsById = new Map<string, SemanticDecision[]>();
  for (const decision of decisions) {
    if (!requestedIds.has(decision.findingId)) continue;
    const current = decisionsById.get(decision.findingId) ?? [];
    current.push(decision);
    decisionsById.set(decision.findingId, current);
  }

  const residualFindings: PostconditionFinding[] = [];
  for (const finding of findings) {
    const id = semanticFindingId(finding);
    if (!requestedIds.has(id)) {
      residualFindings.push(toResidualFinding(finding));
      continue;
    }
    const matches = decisionsById.get(id) ?? [];
    if (matches.length !== 1) {
      residualFindings.push(toResidualFinding(finding));
      continue;
    }
    if (matches[0].status === 'residual') {
      residualFindings.push(toResidualFinding(finding, matches[0].reason));
    }
  }
  return residualFindings;
}

/** Fix 写后仅复检原语义 finding；任何不确定性都保守保留为 residual。 */
export async function recheckFixSemanticPostconditions(input: {
  subject: Subject;
  scope: PostconditionScope;
  findings: EnrichedLintFinding[];
  shouldCancel: () => boolean;
}): Promise<FixSemanticPostconditionResult> {
  const crossrefFindings = input.findings.filter(
    (finding) => finding.type === 'missing-crossref',
  );
  const contradictionFindings = input.findings.filter(
    (finding) => finding.type === 'contradiction',
  );
  // 两种什么都不用做的形态一起短路：没有语义 finding；或只剩 contradiction 且本轮零写入
  // （D7 那条路只会记 skipped）。后者是用户反复点 Fix 时的常态，不该每次白扫一遍整个
  // subject 的 md 文件。
  const needsVault = crossrefFindings.length > 0
    || (contradictionFindings.length > 0 && input.scope.operationIds.length > 0);
  if (!needsVault) {
    return {
      status: 'clean',
      residualFindings: [],
      resolvedFindingIds: [],
      error: null,
    };
  }
  if (input.shouldCancel()) {
    return failedResult([...crossrefFindings, ...contradictionFindings]);
  }

  try {
    const vault = loadVaultSnapshot(input.subject);

    // ① 确定性：不依赖本轮写入范围，零写入时同样判定（D4）。
    const crossref = crossrefFindings.length > 0
      ? recheckCrossrefFindings({
        findings: crossrefFindings,
        readPage: (slug) => vault.fileBySlug.get(slug)?.content ?? null,
        subjectSlug: input.subject.slug,
        resolveTitle: vault.resolveTitle,
      })
      : { resolvedFindingIds: [] as string[], residualFindings: [] as PostconditionFinding[] };

    // ② contradiction 的 LLM 复检：没有确定性判据，且只在确有写入时才值得跑（D7）。
    if (contradictionFindings.length === 0 || input.scope.operationIds.length === 0) {
      return {
        status: crossref.residualFindings.length > 0 ? 'residual' : 'clean',
        residualFindings: crossref.residualFindings,
        resolvedFindingIds: crossref.resolvedFindingIds,
        error: null,
      };
    }

    const { prompt, requested } = buildPrompt({
      subject: input.subject,
      findings: contradictionFindings,
      scope: input.scope,
      vault,
    });
    if (requested.length === 0) {
      return {
        status: 'residual',
        residualFindings: [
          ...crossref.residualFindings,
          ...contradictionFindings.map((finding) => toResidualFinding(finding)),
        ],
        resolvedFindingIds: crossref.resolvedFindingIds,
        error: null,
      };
    }

    let decisions;
    try {
      const result = await generateStructuredOutput(
        'lint',
        SemanticDecisionSchema,
        FIX_POSTCONDITION_SYSTEM_PROMPT,
        prompt,
        {},
        // 与 lint-semantic 同一条 lint 路由、同一档重试：代理侧结构化输出偶发漂移时
        // 零重试会把一次抖动直接判成复检失败（commit 04b76a78 漏了这个调用点）。
        { usageSubjectId: input.subject.id, schemaRetries: 1 },
      );
      decisions = result.decisions;
    } catch (error) {
      // D3：模型调用失败只污染 contradiction，crossref 的确定性结论照常生效。
      console.warn('[fix-postcondition] 语义复检失败', error);
      const failed = failedResult(contradictionFindings, error);
      return {
        ...failed,
        residualFindings: [...crossref.residualFindings, ...failed.residualFindings],
        resolvedFindingIds: crossref.resolvedFindingIds,
      };
    }
    if (input.shouldCancel()) {
      return failedResult([...crossrefFindings, ...contradictionFindings]);
    }

    const residualFindings = [
      ...crossref.residualFindings,
      ...mapDecisions(contradictionFindings, requested, decisions),
    ];
    return {
      status: residualFindings.length === 0 ? 'clean' : 'residual',
      residualFindings,
      // 只有确定性结论进这条通道，见 mapDecisions 上方的说明。
      resolvedFindingIds: crossref.resolvedFindingIds,
      error: null,
    };
  } catch (error) {
    console.warn('[fix-postcondition] 语义复检失败', error);
    return failedResult([...crossrefFindings, ...contradictionFindings], error);
  }
}
