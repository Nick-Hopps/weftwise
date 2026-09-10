/** 已标注标记：错误会穿过多层 catch，用它保证前缀不叠加。 */
const ANNOTATED = Symbol.for('weftwise.llm.errorAnnotated');

/**
 * 给错误打上任务与模型标记，返回**同一对象**。
 *
 * 为什么就地改写而不包装：`NoObjectGeneratedError.isInstance`（`provider-registry:168`、
 * `agent-loop:255`）、`AgentCancelled` 与 `worker:157` 的重试归类都按错误身份判定，
 * 包装会让这些分支全部失配。
 *
 * 为什么进 `message` 而不是只挂属性：这条文本要落进 `job_events.message` 与 UI，
 * 多供应商下「哪个任务打的哪个模型」是排障的第一个问题，而 `prefix` 此前只进 console。
 */
export function annotateLlmError<T>(err: T, route: { task: string; logLabel: string }): T {
  if (!(err instanceof Error)) return err;

  const marked = err as Error & { [ANNOTATED]?: boolean };
  if (marked[ANNOTATED]) return err;
  // 冻结/密封的错误对象会让赋值抛 TypeError，把真实错误顶替掉——标注是诊断增强，
  // 失败必须静默降级，绝不能在错误路径上制造第二个错误。
  try {
    marked[ANNOTATED] = true;
    err.message = `[Task: ${route.task}][Model: ${route.logLabel}] ${err.message}`;
  } catch {
    // 保持原错误原样上抛
  }
  return err;
}

export interface GenerationErrorSummary {
  finishReason?: string;
  /** 模型原始输出（截断）；仅允许在明确可承载正文的内部诊断事件中启用。 */
  rawText?: string;
  /** schema 校验问题（Zod issue 路径）或解析错误信息。 */
  detail?: string;
}

export interface GenerationErrorSummaryOptions {
  includeRawText?: boolean;
  rawTextLimit?: number;
}

/** 把 AI SDK 结构化输出错误提炼为稳定、可选择脱敏的诊断数据。 */
export function summarizeGenerationError(
  err: unknown,
  options: GenerationErrorSummaryOptions = {},
): GenerationErrorSummary {
  if (!err || typeof err !== 'object') return {};

  const { includeRawText = true, rawTextLimit = 800 } = options;
  const e = err as Record<string, unknown>;
  const out: GenerationErrorSummary = {};
  if (typeof e.finishReason === 'string') out.finishReason = e.finishReason;
  if (includeRawText && typeof e.text === 'string') {
    out.rawText = e.text.length > rawTextLimit
      ? `${e.text.slice(0, rawTextLimit)}…`
      : e.text;
  }

  const issues = readZodIssues(e);
  if (issues) {
    out.detail = issues;
  } else {
    const cause = e.cause as Record<string, unknown> | undefined;
    if (cause && typeof cause.message === 'string') out.detail = cause.message;
    else if (typeof e.message === 'string') out.detail = e.message;
  }
  return out;
}

/** 从 TypeValidationError 内层 ZodError 提取有限数量的问题路径。 */
function readZodIssues(e: Record<string, unknown>): string | undefined {
  const c1 = e.cause as Record<string, unknown> | undefined;
  const c2 = c1?.cause as Record<string, unknown> | undefined;
  const raw = c2?.issues ?? c1?.issues;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  return raw
    .slice(0, 5)
    .map((item) => {
      const issue = item as Record<string, unknown>;
      const path = Array.isArray(issue.path) ? issue.path.join('.') : '';
      return `${path || '(root)'}: ${String(issue.message ?? 'invalid')}`;
    })
    .join('; ');
}
