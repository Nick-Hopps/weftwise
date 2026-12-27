// 一次性生成也走流式后聚合（streamObject/streamText + collectStream*）：
// 非流式长响应会被中转网关（taluna 等）在 ~100s 处切断返回 524。
// 聚合层契约见 stream-aggregate.ts；对外返回值与错误语义不变。
import {
  embedMany,
  NoObjectGeneratedError,
  stepCountIs,
  streamObject,
  streamText,
} from 'ai';
import { collectStreamText, collectStreamObject } from './stream-aggregate';
import type { ModelMessage, Tool } from 'ai';
import { guardEmbeddingModel, guardLanguageModel, isDispatchFailure, trackStreamUsage } from './dispatch-guard';
import type { ZodType } from 'zod';
import { isCliRoute, type LLMRouteOverride, type LLMTask, type ResolvedTaskRoute } from './config-schema';
import { hasEmbeddingModel } from './route-options';
import { getLLMConfig } from './config-loader';
import { getEmbeddingModel, getLanguageModel } from './provider-factory';
import { resolveTask } from './task-router';
import { LLMConfigError } from './errors';
import { AgentCancelled } from '../agents/runtime/errors';
import { createCliRun, safeCliError } from './cli-run';
import type { CliHooks } from './cli-model';
import { recordUsage } from '../db/repos/usage-repo';
import { annotateLlmError, summarizeGenerationError } from './generation-error';

/** shouldCancel 轮询间隔（ms）——固定 2s，兼顾及时性与开销。 */
const CANCEL_POLL_INTERVAL_MS = 2000;

/**
 * 记一次调用用量（best-effort 双保险：repo 内部已 try/catch，这里再兜一层
 * 保证 mock/异常场景下也绝不影响 LLM 调用返回）。usage 缺失守卫在 repo 层。
 */
function recordCallUsage(
  route: { task: string; model: string },
  usage: { inputTokens?: number; outputTokens?: number } | undefined,
  subjectId?: string,
): void {
  try {
    recordUsage({
      task: route.task,
      model: route.model,
      inputTokens: usage?.inputTokens,
      outputTokens: usage?.outputTokens,
      ...(subjectId ? { subjectId } : {}),
    });
  } catch (err) {
    console.warn('[usage] record failed (ignored)', err);
  }
}

/**
 * 若传入 shouldCancel，则以固定间隔轮询该函数；一旦返回 true 就 abort 传入的
 * controller，供调用方据 aborted 标记决定是否需要抛 AgentCancelled。
 * 未传 shouldCancel 时不创建定时器，行为与改动前完全一致。
 * 返回的 cleanup 必须在所有退出路径（正常完成/异常/取消）调用，定时器已 unref。
 */
export function startCancelPolling(
  shouldCancel: (() => boolean) | undefined,
  controller: AbortController,
): { cleanup: () => void; cancelledRef: { current: boolean } } {
  const cancelledRef = { current: false };
  if (!shouldCancel) return { cleanup: () => {}, cancelledRef };
  const timer = setInterval(() => {
    if (shouldCancel()) {
      cancelledRef.current = true;
      controller.abort();
    }
  }, CANCEL_POLL_INTERVAL_MS);
  timer.unref?.();
  return { cleanup: () => clearInterval(timer), cancelledRef };
}

export function resolveModel(route: ResolvedTaskRoute, hooks?: CliHooks): ReturnType<typeof getLanguageModel> {
  return getLanguageModel(route, hooks);
}

/**
 * providerOptions 的 provider 级默认注入——所有 **provider 可变**调用点的唯一真实源。
 * llm-config 里显式配置的 providerOptions 永远优先于这里的默认。
 *
 * 唯一不经此函数的传递点是 `agents/tools/builtin/image-generate.ts`：它走 `generateImage`
 * （`/images/generations`，非 Responses API，无 `store` 概念），入口硬卡
 * `route.provider.provider !== 'openai'` 抛错，providerOptions 原样透传。
 *
 * `structured` 的判据是「**SDK 层是否带 `responseFormat: json`**」，不是「业务上是否产出
 * 结构化结果」：`agent-loop.ts::runCombinedAttempt` 靠合成 finish 工具产出结构化结果，但
 * 对 SDK 而言是纯文本 streamText 调用，故传 `false`。判错会让下面 anthropic 那条默认
 * 漏到纯文本路径上去。
 *
 * - **anthropic / 仅结构化**：`structuredOutputMode: 'auto'`（支持时用原生 output_format）。
 *   SDK 默认的 jsonTool 模式会以 tool_choice 强制自定义 'json' 工具，被 Claude Code 系中转
 *   （code.taluna.ai 等）整单拒绝。之所以不无差别注入：它会连带
 *   `betas.add("structured-outputs-2025-11-13")`（@ai-sdk/anthropic dist:2534，该分支**不受**
 *   responseFormat 约束），实测 claude-sonnet-5 下纯文本调用会凭空多出
 *   `anthropic-beta: structured-outputs-2025-11-13` 请求头——给现在正常的 query / curate /
 *   fix / explain:card 加一个中转未必认的 header，是白送的回归风险。
 *
 * - **openai / 无条件**：`store: false`。Responses API 的 store 默认 true 时，SDK 在工具循环
 *   第二轮不内联 function_call，而是换成 `{ type: 'item_reference', id }`（dist:2374，reasoning
 *   同理 dist:2436），依赖服务端存住上一轮条目。第三方 Responses 代理（Codex 反代）在 HTTP
 *   路径上不落库，解析不出与 function_call_output 配对的 call_id，整单 400：
 *   `function_call_output requires item_reference ids matching each call_id on HTTP requests`。
 *   `store: false` 让 SDK 改回内联形状（并自动补 `include: ["reasoning.encrypted_content"]`），
 *   两者真实代理均已验证返 200。见 `docs/specs/2026-09-11-provider-defaults-openai-stateless-tools.md`。
 *   不含 `openai-compatible`：它走 `p.chatModel(id)` → Chat Completions，无状态且无
 *   item_reference 概念，其 providerOptions namespace 也是自定义 name 而非 'openai'。
 */
export function withProviderDefaults(
  route: ResolvedTaskRoute,
  { structured }: { structured: boolean },
): ResolvedTaskRoute['providerOptions'] {
  switch (route.provider.provider) {
    case 'anthropic': {
      if (!structured) return route.providerOptions;
      const anthropic = route.providerOptions?.anthropic ?? {};
      if (anthropic.structuredOutputMode !== undefined) return route.providerOptions;
      return {
        ...route.providerOptions,
        anthropic: { ...anthropic, structuredOutputMode: 'auto' },
      };
    }
    case 'openai': {
      const openai = route.providerOptions?.openai ?? {};
      if (openai.store !== undefined) return route.providerOptions;
      return {
        ...route.providerOptions,
        openai: { ...openai, store: false },
      };
    }
    default:
      return route.providerOptions;
  }
}

export interface StructuredOutputOptions {
  /** 只从 defaults 选模型和请求参数，task 仍用于记录用量。 */
  useDefaultRoute?: boolean;
  /** 仅在 JSON 解析或 schema 校验失败时重试；上限 2 次。 */
  schemaRetries?: number;
  /** 每次请求（包括格式重试）前复查。与中止已在途请求的 abortSignal 分开。 */
  assertCanDispatch?: () => void;
  /** Usage 项目归因；已知 Subject 的调用必须传入。 */
  usageSubjectId?: string;
  /** 调用方生命周期取消；与 task route timeout 共同终止当前 generateObject。 */
  abortSignal?: AbortSignal;
  /**
   * 随 user 消息一并发送的图片。非空时请求从 `prompt` 改为 `messages` 形态（文字在前、图片在后）；
   * 缺省或空数组时请求逐字段不变。调用方须确认所用路由的模型与 provider 真的能看图。
   */
  images?: StructuredOutputImage[];
  /** 成功时回传用量。启用停派检查的 API 调用按尝试即时回传已报告的增量，包括格式错误和断连。 */
  onUsage?: (usage: { inputTokens?: number; outputTokens?: number }) => void;
}

export interface StructuredOutputImage {
  data: Uint8Array;
  mediaType: string;
}

/** 带图片的结构化调用所用的 user 消息：文字在前、图片在后。 */
export function buildStructuredUserMessages(userPrompt: string, images: StructuredOutputImage[]): ModelMessage[] {
  return [
    {
      role: 'user',
      content: [
        { type: 'text', text: userPrompt },
        ...images.map((image) => ({ type: 'image' as const, image: image.data, mediaType: image.mediaType })),
      ],
    },
  ];
}

/** 生成图片的核查路由。 */
export const IMAGE_CHECK_TASK = 'ingest:image-check' satisfies LLMTask;

/**
 * 核查路由是否**显式**配置。刻意不继承 defaults：继承等于把「对照规格看图」交给一个不确定
 * 能不能看图的模型——provider 丢掉图片时请求照常成功，模型会照着提示词里的规格回答「相符」。
 */
export function isImageCheckConfigured(): boolean {
  return getLLMConfig().tasks?.[IMAGE_CHECK_TASK] !== undefined;
}

export function schemaRetrySystemPrompt(systemPrompt: string, detail: string | undefined): string {
  return `${systemPrompt}

=== STRUCTURED OUTPUT RETRY ===
The previous response could not be validated against the required JSON schema${detail ? `: ${detail}` : '.'}
Generate the complete result again. Preserve factual accuracy, include every required field, and return only data matching the schema.`;
}

/**
 * Generate a structured JSON object validated against a Zod schema.
 *
 * The model is selected by resolving the task route:
 *   defaults < task config < call-site overrides
 */
export async function generateStructuredOutput<T>(
  task: LLMTask,
  schema: ZodType<T>,
  systemPrompt: string,
  userPrompt: string,
  overrides: LLMRouteOverride = {},
  options: StructuredOutputOptions = {},
): Promise<T> {
  const route = options.useDefaultRoute
    ? { ...resolveTask('defaults', overrides), task }
    : resolveTask(task, overrides);
  const prefix = `[LLM][Task: ${route.task}][Model: ${route.logLabel}]`;

  const controller = new AbortController();
  const abortFromCaller = () => controller.abort(options.abortSignal?.reason);
  if (options.abortSignal?.aborted) abortFromCaller();
  else options.abortSignal?.addEventListener('abort', abortFromCaller, { once: true });
  const timeoutId = setTimeout(() => {
    console.error(`${prefix} abort: timeout reached after ${route.timeoutMs}ms`);
    controller.abort();
  }, route.timeoutMs);

  const t0 = Date.now();
  console.log(`${prefix} streamObject started`);

  try {
    const schemaRetries = Math.min(2, Math.max(0, Math.trunc(options.schemaRetries ?? 0)));
    const cli = createCliRun(route, { subjectId: options.usageSubjectId, beforeStep: options.assertCanDispatch });
    let currentSystemPrompt = systemPrompt;

    for (let attempt = 0; attempt <= schemaRetries; attempt += 1) {
      options.assertCanDispatch?.();
      const model = guardLanguageModel(getLanguageModel(route, cli?.hooks), options.assertCanDispatch);
      const tracking = !cli && options.assertCanDispatch
        ? trackStreamUsage(model, total => recordCallUsage(route, total, options.usageSubjectId), options.onUsage)
        : undefined;
      try {
        const result = await collectStreamObject(streamObject({
          model: tracking?.model ?? model,
          schema,
          system: currentSystemPrompt,
          ...(options.images && options.images.length > 0
            ? { messages: buildStructuredUserMessages(userPrompt, options.images) }
            : { prompt: userPrompt }),
          maxOutputTokens: route.maxTokens,
          temperature: route.temperature,
          topP: route.topP,
          topK: route.topK,
          presencePenalty: route.presencePenalty,
          frequencyPenalty: route.frequencyPenalty,
          seed: route.seed,
          maxRetries: route.maxRetries,
          headers: route.headers,
          providerOptions: withProviderDefaults(route, { structured: true }),
          abortSignal: controller.signal,
        }));

        const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
        console.log(
          `${prefix} done in ${elapsed}s | tokens: in=${result.usage?.inputTokens ?? 'n/a'} out=${result.usage?.outputTokens ?? 'n/a'}`,
        );
        // CLI 在每个终态结算，预算回调还需包含本次结构化重试的消耗。
        if (tracking) tracking.settle(result.usage);
        else {
          if (!cli) recordCallUsage(route, result.usage, options.usageSubjectId);
          const usage = cli?.totals ?? result.usage;
          options.onUsage?.({ inputTokens: usage?.inputTokens, outputTokens: usage?.outputTokens });
        }
        return result.object;
      } catch (err) {
        // 采集即使已停止，也要先结算收到的响应。CLI 已自行记账。
        const stopped = isDispatchFailure(err, options.assertCanDispatch);
        tracking?.settle(!stopped && NoObjectGeneratedError.isInstance(err) ? err.usage : undefined);
        if (stopped) throw err;
        if (attempt >= schemaRetries || !NoObjectGeneratedError.isInstance(err)) {
          throw cli ? safeCliError(err) : err;
        }

        options.assertCanDispatch?.();
        const summary = summarizeGenerationError(cli ? safeCliError(err) : err, { includeRawText: false });
        console.warn(
          `${prefix} structured output invalid; retrying (${attempt + 1}/${schemaRetries})`,
          summary,
        );
        currentSystemPrompt = schemaRetrySystemPrompt(systemPrompt, summary.detail);
      }
    }

    throw new Error('Structured output retry loop exhausted unexpectedly');
  } catch (err) {
    // 并发任务的停止原因属于调用方，不能给同一个错误补上本次模型的标记。
    options.assertCanDispatch?.();
    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    const details: Record<string, unknown> = { elapsed };
    if (err && typeof err === 'object') {
      const e = err as Record<string, unknown>;
      if (e.usage) details.usage = e.usage;
      if (e.finishReason) details.finishReason = e.finishReason;
      if (e.cause) {
        // cause 现在可能是归一化保留下来的原始裸载荷，String() 会打出 [object Object]
        // ——正是本次要根治的症状，别在诊断日志里复刻一遍。
        if (e.cause instanceof Error) details.cause = e.cause.message;
        else if (typeof e.cause === 'string') details.cause = e.cause;
        else {
          try {
            details.cause = JSON.stringify(e.cause);
          } catch {
            details.cause = String(e.cause);
          }
        }
      }
    }
    // console 行已有 `prefix` 承载 task/model，故先取未标注的文案再标注，避免同一前缀
    // 在一行里打两遍；标注本身是给事件与 UI 用的（那两处没有 prefix）。
    const rawMessage = err instanceof Error ? err.message : err;
    console.error(`${prefix} failed after ${elapsed}s:`, rawMessage, details);
    throw annotateLlmError(err, route);
  } finally {
    clearTimeout(timeoutId);
    options.abortSignal?.removeEventListener('abort', abortFromCaller);
  }
}

/**
 * Stream a plain text response from the LLM for the given task route.
 */
export function streamTextResponse(
  task: LLMTask,
  systemPrompt: string,
  userPrompt: string,
  abortSignal?: AbortSignal,
  overrides: LLMRouteOverride = {},
  usageSubjectId?: string,
): ReturnType<typeof streamText> {
  const route = resolveTask(task, overrides);
  const prefix = `[LLM][Task: ${route.task}][Model: ${route.logLabel}]`;
  console.log(`${prefix} streamText started`);

  // Merge caller abort signal with route timeout
  const timeoutSignal = AbortSignal.timeout(route.timeoutMs);
  let mergedSignal: AbortSignal;
  if (abortSignal) {
    mergedSignal =
      typeof AbortSignal.any === 'function'
        ? AbortSignal.any([abortSignal, timeoutSignal])
        : abortSignal; // fallback: prefer caller signal on older runtimes
  } else {
    mergedSignal = timeoutSignal;
  }

  return streamText({
    model: getLanguageModel(route, createCliRun(route, { subjectId: usageSubjectId })?.hooks),
    system: systemPrompt,
    prompt: userPrompt,
    maxOutputTokens: route.maxTokens,
    temperature: route.temperature,
    topP: route.topP,
    topK: route.topK,
    presencePenalty: route.presencePenalty,
    frequencyPenalty: route.frequencyPenalty,
    stopSequences: route.stopSequences,
    seed: route.seed,
    maxRetries: route.maxRetries,
    headers: route.headers,
    providerOptions: withProviderDefaults(route, { structured: false }),
    abortSignal: mergedSignal,
    onFinish: ({ usage, totalUsage }) => {
      if (!isCliRoute(route)) recordCallUsage(route, totalUsage ?? usage, usageSubjectId);
    },
  });
}

/**
 * 工具循环版流式响应：传入 messages + tools + maxSteps，AI SDK 自动驱动
 * 「模型 call 工具 → 执行 execute → 结果回灌 → 重复」直至产出最终文本。
 * 复用 'query' 等任务路由的采样参数与超时/abort 合并逻辑。
 */
export function streamTextWithTools(
  task: LLMTask,
  opts: {
    system: string;
    messages: ModelMessage[];
    tools: Record<string, Tool>;
    maxSteps: number;
    abortSignal?: AbortSignal;
    overrides?: LLMRouteOverride;
    usageSubjectId?: string;
  },
): ReturnType<typeof streamText> {
  // 注：本函数暂无可取消 job 调用方（query 走 streamTextWithTools 但 query 本身
  // 不支持取消）；streamText 同步返回 stream、生命周期不像 generateText 那样能用
  // try/finally 包裹，若未来需要取消支持须额外设计资源释放时机，此处不引入。
  const route = resolveTask(task, opts.overrides ?? {});
  const prefix = `[LLM][Task: ${route.task}][Model: ${route.logLabel}]`;
  console.log(`${prefix} streamText (tools) started, maxSteps=${opts.maxSteps}`);

  const timeoutSignal = AbortSignal.timeout(route.timeoutMs);
  let mergedSignal: AbortSignal;
  if (opts.abortSignal) {
    mergedSignal =
      typeof AbortSignal.any === 'function'
        ? AbortSignal.any([opts.abortSignal, timeoutSignal])
        : opts.abortSignal;
  } else {
    mergedSignal = timeoutSignal;
  }

  return streamText({
    model: getLanguageModel(route, createCliRun(route, { subjectId: opts.usageSubjectId })?.hooks),
    system: opts.system,
    messages: opts.messages,
    tools: opts.tools,
    toolChoice: 'auto',
    stopWhen: stepCountIs(opts.maxSteps),
    maxOutputTokens: route.maxTokens,
    temperature: route.temperature,
    topP: route.topP,
    topK: route.topK,
    presencePenalty: route.presencePenalty,
    frequencyPenalty: route.frequencyPenalty,
    stopSequences: route.stopSequences,
    seed: route.seed,
    maxRetries: route.maxRetries,
    headers: route.headers,
    providerOptions: withProviderDefaults(route, { structured: false }),
    abortSignal: mergedSignal,
    onFinish: ({ usage, totalUsage }) => {
      if (!isCliRoute(route)) recordCallUsage(route, totalUsage ?? usage, opts.usageSubjectId);
    },
  });
}

/**
 * 工具循环版一次性（非流式）文本生成，供 save-as-page 一次性模式复用。
 */
export async function generateTextWithTools(
  task: LLMTask,
  opts: {
    system: string;
    messages: ModelMessage[];
    tools: Record<string, Tool>;
    maxSteps: number;
    overrides?: LLMRouteOverride;
    usageSubjectId?: string;
    /** 每 2s 轮询一次；返回 true 时 abort 当前请求并抛出 AgentCancelled。 */
    shouldCancel?: () => boolean;
    /** 每步结束时对该步每个 tool call 回调一次；回调抛错被吞掉，不影响主流程。 */
    onToolCall?: (info: { tool: string; args: unknown }) => void;
  },
): Promise<{ text: string }> {
  const route = resolveTask(task, opts.overrides ?? {});
  const prefix = `[LLM][Task: ${route.task}][Model: ${route.logLabel}]`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    console.error(`${prefix} abort: timeout reached after ${route.timeoutMs}ms`);
    controller.abort();
  }, route.timeoutMs);
  const { cleanup: stopCancelPolling, cancelledRef } = startCancelPolling(opts.shouldCancel, controller);
  const cli = createCliRun(route, { subjectId: opts.usageSubjectId, shouldCancel: opts.shouldCancel });

  try {
    const result = await collectStreamText(streamText({
      model: getLanguageModel(route, cli?.hooks),
      system: opts.system,
      messages: opts.messages,
      tools: opts.tools,
      toolChoice: 'auto',
      stopWhen: stepCountIs(opts.maxSteps),
      maxOutputTokens: route.maxTokens,
      temperature: route.temperature,
      topP: route.topP,
      topK: route.topK,
      presencePenalty: route.presencePenalty,
      frequencyPenalty: route.frequencyPenalty,
      seed: route.seed,
      maxRetries: route.maxRetries,
      headers: route.headers,
      providerOptions: withProviderDefaults(route, { structured: false }),
      onStepFinish: opts.onToolCall
        ? (step) => {
            for (const tc of step.toolCalls) {
              try {
                opts.onToolCall!({ tool: tc.toolName, args: tc.input });
              } catch {
                // 观测回调不得影响 LLM 循环
              }
            }
          }
        : undefined,
      abortSignal: controller.signal,
    }));
    if (cancelledRef.current) throw new AgentCancelled();
    if (cli) cli.hooks.checkCancelled?.();
    else recordCallUsage(route, result.totalUsage ?? result.usage, opts.usageSubjectId);
    return { text: result.text };
  } catch (err) {
    if (cancelledRef.current || (cli && opts.shouldCancel?.())) throw new AgentCancelled();
    throw annotateLlmError(cli ? safeCliError(err) : err, route);
  } finally {
    clearTimeout(timeoutId);
    stopCancelPolling();
  }
}

// ---------------------------------------------------------------------------
// Embedding helpers
// ---------------------------------------------------------------------------

/** embedding 任务已配置 model 时返回 true；未配置时返回 false（勿在无 embedding 配置时调用）。 */
export function isEmbeddingConfigured(): boolean {
  return hasEmbeddingModel(getLLMConfig());
}

/** 返回 embedding 任务解析后的 modelId（tasks.embedding.model 或 defaults.model 兜底）。 */
export function embeddingModelId(): string {
  if (!isEmbeddingConfigured()) {
    throw new LLMConfigError('Embedding model not configured (set tasks.embedding.model in llm-config.json)');
  }
  return resolveTask('embedding').model;
}

/** 批量生成文本 embedding，返回 number[][] 向量数组。 */
export async function generateEmbeddings(
  texts: string[], usageSubjectId?: string, assertCanDispatch?: () => void,
): Promise<number[][]> {
  if (!isEmbeddingConfigured()) {
    throw new LLMConfigError('Embedding model not configured (set tasks.embedding.model in llm-config.json)');
  }
  const route = resolveTask('embedding');
  const { embeddings, usage } = await embedMany({
    model: guardEmbeddingModel(getEmbeddingModel(route), assertCanDispatch),
    values: texts,
  });
  recordCallUsage(route, { inputTokens: usage?.tokens, outputTokens: 0 }, usageSubjectId);
  return embeddings;
}
