/**
 * 学习路线排序的容量推算（纯函数）。
 *
 * AI SDK 不暴露模型上下文窗口，故输入侧预算来自路由配置 `contextWindow`（缺省 32k）；
 * 输出侧来自 `maxTokens`（映射 maxOutputTokens）。整体重排要输出整份清单，两侧都约束 n；
 * 另设质量上限 `fullRerankLimit`——「装得下」不等于「排得好」。见
 * docs/specs/2026-09-28-reading-path.md D3 / D6。
 */

export const DEFAULT_CONTEXT_WINDOW = 32_000;
export const DEFAULT_FULL_RERANK_LIMIT = 80;
/** 末级兜底（检索候选）每次最多给模型的锚点数 */
export const RETRIEVAL_CANDIDATE_CAP = 20;
/** 输出预算只用 80%，给 JSON 包装与 reasoning 模型留余量 */
const OUTPUT_BUDGET_SHARE = 0.8;

export interface CapacityInput {
  maxTokens: number;
  contextWindow?: number;
  fullRerankLimit?: number;
  /** 系统指令与固定说明的 token 数 */
  fixedPromptTokens: number;
  /** 整体重排输入里每篇条目（slug + 标题 + 排序摘要）的 token 数 */
  fullItemTokens: readonly number[];
  /** 标题全景里每篇条目（slug + 标题）的 token 数 */
  titleItemTokens: readonly number[];
  /** 输出清单里每个 slug 的 token 数（含 JSON 包装由调用方计入） */
  slugTokens: readonly number[];
}

export interface Capacity {
  /** 整体重排可容纳的篇数 */
  n: number;
  /** 标题全景可容纳的篇数（只选锚点，无质量上限） */
  nTitle: number;
  /** 检索兜底的候选锚点数 */
  k: number;
  /** 条目可用的输入 token 预算（窗口 − 输出预留 − 固定指令），≤0 时为 0 */
  inputBudget: number;
  /** 单次锚点插入最多容纳的新页数（每条 placement 的输出开销约束） */
  placementCap: number;
}

/** 每条 placement 输出（`{"slug":…,"after":…}`）的保守 token 估计 */
const PLACEMENT_OUTPUT_TOKENS = 30;
/** 单次锚点插入的新页上限：批量太大时模型容易漏答、前向引用也更多 */
export const PLACEMENT_BATCH_CAP = 40;

function average(values: readonly number[]): number {
  if (values.length === 0) return 1;
  const sum = values.reduce((acc, v) => acc + v, 0);
  return Math.max(1, sum / values.length);
}

export function computeCapacity(input: CapacityInput): Capacity {
  const contextWindow = input.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
  const fullRerankLimit = input.fullRerankLimit ?? DEFAULT_FULL_RERANK_LIMIT;

  const inputBudget = contextWindow - input.maxTokens - input.fixedPromptTokens;
  if (inputBudget <= 0) return { n: 0, nTitle: 0, k: 0, inputBudget: 0, placementCap: 0 };

  const outputBudget = input.maxTokens * OUTPUT_BUDGET_SHARE;
  const nInput = Math.floor(inputBudget / average(input.fullItemTokens));
  const nOutput = Math.floor(outputBudget / average(input.slugTokens));
  const nTitle = Math.floor(inputBudget / average(input.titleItemTokens));

  return {
    n: Math.max(0, Math.min(nInput, nOutput, fullRerankLimit)),
    nTitle: Math.max(0, nTitle),
    k: Math.max(0, Math.min(RETRIEVAL_CANDIDATE_CAP, nTitle)),
    inputBudget,
    placementCap: Math.max(0, Math.min(PLACEMENT_BATCH_CAP, Math.floor(outputBudget / PLACEMENT_OUTPUT_TOKENS))),
  };
}
