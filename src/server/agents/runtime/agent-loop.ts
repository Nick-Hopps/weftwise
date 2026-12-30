// 流式调用（streamText/streamObject + collectStream*）而非一次性 generate*：
// 非流式长响应会被中转网关（taluna 等）在 ~100s 处切断返回 524；流式下持续收到字节不触发该超时。
// 聚合后对外契约与 generate* 等价，见 llm/stream-aggregate.ts。
import { streamObject, streamText, InvalidToolInputError, NoObjectGeneratedError, stepCountIs, type ToolSet, type ModelMessage } from 'ai';
import { collectStreamText, collectStreamObject, normalizeStreamErrorPayload } from '../../llm/stream-aggregate';
import { guardLanguageModel, isDispatchFailure, trackStreamUsage } from '../../llm/dispatch-guard';
import { randomUUID } from 'node:crypto';
import type { ZodSchema } from 'zod';
import type { AgentContext, SkillTemplate } from '../types';
import { extractFirstJsonValue } from '../../llm/json-value';
import { createCliRun, safeCliError } from '../../llm/cli-run';
import { isCliRoute } from '../../llm/config-schema';
import { resolveTask } from '../../llm/task-router';
import { resolveModel, withProviderDefaults, schemaRetrySystemPrompt, startCancelPolling } from '../../llm/provider-registry';
import { annotateLlmError, summarizeGenerationError } from '../../llm/generation-error';
import { getAgentTaskRouterMode } from '../../db/repos/settings-repo';
import { recordUsage } from '../../db/repos/usage-repo';
import { createRunStepTracker } from './budget';
import { agentToolContext } from '../tools/tool-context';
import { countRasterImages } from '@/server/wiki/figure-slot';
import { compileToolSet, synthesizeFinishTool, FINISH_TOOL_NAME } from '../tools/compile';
import {
  createToolExecutionPolicy,
  profileForIngestSkill,
  resolveToolProfile,
} from '../tools/profiles';

// 下沉到 errors.ts（叶子模块）以打破与 provider-registry 的循环依赖；此处 re-export 兼容既有调用方。
export { AgentCancelled } from './errors';
export { summarizeGenerationError } from '../../llm/generation-error';
import { AgentCancelled } from './errors';

export interface AgentRunResult {
  runId: string;
  /** 只记录本轮规划实际读到的同主题页面，搜索命中不算阅读。 */
  plannerReadSlugs?: string[];
  output: unknown;
  tokensUsed: number;
  stepCount: number;
  /** 本次 run 命中缓存的输入 token（遥测用；DeepSeek/OpenAI/Anthropic 各自字段，见 readCacheHitTokens） */
  cacheHitTokens: number;
}

export async function runAgentLoop(opts: {
  skill: SkillTemplate;
  ctx: AgentContext;
  input: unknown;
}): Promise<AgentRunResult> {
  const { skill, input } = opts;
  let ownFailure: Error | undefined;
  const { stopDispatch } = opts.ctx;
  const ctx: AgentContext = stopDispatch ? {
    ...opts.ctx,
    stopDispatch(error) {
      ownFailure = error;
      stopDispatch(error);
    },
  } : opts.ctx;
  // 规划和分块没有逐页调度器，也必须在每次 SDK 发送前检查任务本身。
  const assertCanDispatch = ctx.job.type === 'ingest' ? () => {
    ctx.assertCanDispatch?.();
    if (ctx.cancelled()) throw new AgentCancelled();
  } : ctx.assertCanDispatch;
  assertCanDispatch?.();
  const runId = randomUUID();
  const label = inputLabel(input); // 哪页/哪块，贯穿本 run 的所有事件，便于排查

  ctx.emit('agent:run-started', `${skill.name} started${label ? `: ${label}` : ''}`, {
    runId,
    parentRunId: ctx.parentRunId,
    skillId: skill.id,
    label,
    subjectId: ctx.subject.id,
  });

  const startedAt = Date.now();
  const runSteps = createRunStepTracker(ctx.budgetSnapshot.maxSteps);

  const route = resolveSkillRoute(skill);
  const cli = createCliRun(route, {
    subjectId: ctx.subject.id,
    shouldCancel: () => ctx.cancelled(),
    beforeStep: () => {
      assertCanDispatch?.();
      ctx.budget.assertWithin();
    },
    chargeTokens: n => ctx.budget.chargeTokens(n),
  });
  const writerBody = !!cli && ctx.job.type === 'ingest' && !skill.outputSchema
    && (skill.id === 'ingest-writer' || skill.id === 'ingest-writer-section');
  const model = guardLanguageModel(
    resolveModel(route, writerBody ? { ...cli.hooks, writerBody } : cli?.hooks),
    ctx.job.type === 'ingest' ? () => {
      assertCanDispatch?.();
      ctx.budget.assertWithin();
    } : assertCanDispatch,
  );
  const declaredTools = ctx.toolRegistry.resolve(skill.tools);
  // 同批新页尚未写入，查库工具只读本批开始时的页面。不能用裁剪后的 existingPages 判断。
  const toolDefs = writerBody && ctx.emptySubjectAtIngest && readStringProperty(input, 'existingPageContent') === undefined
    ? declaredTools.filter(t => t.name !== 'wiki.read' && t.name !== 'wiki.search')
    : declaredTools;
  const currentPageSlug = currentPageSlugForSkill(skill.id, input);
  const draftContent = currentPageSlug ? readStringProperty(input, 'draftContent') : undefined;
  const toolCtx = agentToolContext(ctx, currentPageSlug, {
    existingRasterCount: draftContent ? countRasterImages(draftContent) : 0,
  });
  const plannerReads = new Set<string>();
  if (ctx.job.type === 'ingest' && skill.id === 'ingest-planner') {
    toolCtx.onAccess = ({ slug, body, subjectSlug }) => {
      if (body !== undefined && (subjectSlug === undefined || subjectSlug === ctx.subject.slug)) plannerReads.add(slug);
    };
  }
  const profile = resolveToolProfile(profileForIngestSkill(skill.id));
  const toolSet = compileToolSet(toolDefs, toolCtx, {
    policy: createToolExecutionPolicy(profile, ctx.subject.id, {
      jobCapability: { jobId: ctx.job.id, jobType: ctx.job.type },
    }),
    chargeStep: () => runSteps.chargeStep(),
    onToolCall: (info) => ctx.emit('agent:step', `${skill.name} called ${info.tool}`, {
      runId,
      parentRunId: ctx.parentRunId,
      skillId: skill.id,
      stepIndex: runSteps.stepCount,
      kind: 'tool-call',
      tool: info.tool,
      input: info.input,
      outputPreview: info.output !== undefined ? previewOutput(info.output) : undefined,
      error: info.error,
      durationMs: info.durationMs,
    }),
  });
  const messages = buildMessages(skill, input);

  // LLM 调用前的取消闸门
  if (ctx.cancelled()) throw new AgentCancelled();
  ctx.budget.assertWithin();

  const hasTools = skill.tools.length > 0;
  // 本机 CLI 可能长时间不产生事件，取消时需及时结束整组子进程。
  const controller = cli ? new AbortController() : undefined;
  const polling = controller && startCancelPolling(() => ctx.cancelled(), controller);
  const signal = controller?.signal;
  let generation: GenerationResult;
  try {
    generation =
      skill.outputSchema && hasTools
        ? await generateCombinedResult(skill, ctx, runId, model, route, messages, toolSet, skill.outputSchema, signal)
        : skill.outputSchema
          ? await generateStructuredResult(skill, ctx, runId, runSteps, model, route, messages, signal)
          : await generateTextResult(skill, ctx, runId, model, route, messages, toolSet, signal);
    if (polling?.cancelledRef.current || (cli && ctx.cancelled())) throw new AgentCancelled();
  } catch (err) {
    if (polling?.cancelledRef.current || (cli && ctx.cancelled())) throw new AgentCancelled();
    if (!ownFailure || err !== ownFailure) assertCanDispatch?.();
    // CLI 校验错误包含原始输出，恢复与重试结束后再脱敏，避免影响 SDK 错误分类。
    if (cli) err = safeCliError(err);
    // agent 路径自行 streamObject/streamText，不经 provider-registry，故任务/模型在此标注。
    annotateLlmError(err, route);
    ctx.emit('agent:error', `${skill.name} generation failed${label ? ` for ${label}` : ''}`, {
      runId,
      parentRunId: ctx.parentRunId,
      skillId: skill.id,
      label,
      ...summarizeGenerationError(err),
    });
    throw err;
  } finally {
    polling?.cleanup();
  }
  const { output } = generation;
  const { inputTokens, outputTokens, cacheHitTokens } = cli?.totals ?? generation;

  // CLI 逐步记账，采集的 API 请求由 trackIngestAttempt 按尝试结算。
  if (!cli && !generation.usageSettled) {
    ctx.budget.chargeTokens(inputTokens + outputTokens);
    recordApiUsage(ctx, route, inputTokens, outputTokens);
  }

  // SDK 可能因达到步数上限而正常返回。终态检查不可吞掉上面已经报告的用量。
  if (ctx.job.type === 'ingest' && ctx.cancelled()) throw new AgentCancelled();
  runSteps.chargeStep(); // final 输出本身计 1 步
  ctx.emit('agent:step', `${skill.name} produced final output${label ? `: ${label}` : ''}`, {
    runId,
    parentRunId: ctx.parentRunId,
    skillId: skill.id,
    label,
    stepIndex: runSteps.stepCount,
    kind: 'final',
    tokensIn: inputTokens,
    tokensOut: outputTokens,
    cacheHitTokens,
  });

  ctx.emit('agent:run-completed', `${skill.name} completed${label ? `: ${label}` : ''}`, {
    runId,
    label,
    tokensUsed: inputTokens + outputTokens,
    cacheHitTokens,
    stepCount: runSteps.stepCount,
    durationMs: Date.now() - startedAt,
  });

  return {
    runId,
    ...(plannerReads.size ? { plannerReadSlugs: [...plannerReads] } : {}),
    output,
    tokensUsed: inputTokens + outputTokens,
    stepCount: runSteps.stepCount,
    cacheHitTokens,
  };
}

type TaskRoute = ReturnType<typeof resolveTask>;
type ResolvedModel = ReturnType<typeof resolveModel>;
type RunStepTracker = ReturnType<typeof createRunStepTracker>;

interface GenerationResult {
  output: unknown;
  inputTokens: number;
  outputTokens: number;
  cacheHitTokens: number;
  usageSettled?: boolean;
}

/**
 * skill id → LLM 路由 task key：把 `<pipeline>-<stage>` 形式 id 的**首个**连字符换成冒号，
 * 得到 `<pipeline>:<stage>`（`ingest-planner` → `ingest:planner`、
 * `ingest-verifier-triage` → `ingest:verifier-triage`）。无连字符的 id 原样返回。
 * 冒号只存在于路由 key——id/文件名仍用连字符（文件名不能含冒号）。
 */
export function skillTaskKey(id: string): string {
  return id.replace('-', ':');
}

/** 解析 LLM 模型：task-router defaults < tasks['<pipeline>:<stage>'] < frontmatter（视 mode 而定）。 */
function resolveSkillRoute(skill: SkillTemplate): TaskRoute {
  const taskKey = skillTaskKey(skill.id);
  const routerMode = getAgentTaskRouterMode();
  return resolveTask(taskKey, routerMode === 'frontmatter-override' ? skill.model : undefined);
}

/** 构造 system + user 消息（非字符串 input 序列化为 JSON）。 */
function buildMessages(skill: SkillTemplate, input: unknown): ModelMessage[] {
  return [
    { role: 'system', content: skill.systemPrompt },
    { role: 'user', content: typeof input === 'string' ? input : JSON.stringify(input) },
  ];
}

/** 结构化路径的 schema 重试次数（固定，不设配置面；与 lint-semantic 的 schemaRetries: 1 对齐）。 */
const STRUCTURED_SCHEMA_RETRIES = 1;

/**
 * 结构化输出路径：streamObject；失败时先尝试从 err.text 恢复，救不回再带错误反馈重试。
 *
 * 顺序与门限（spec 2026-09-08-agent-loop-schema-retries）：
 * - 恢复优先：recoverStructuredOutput 能救就不花钱重试；
 * - 只对 NoObjectGeneratedError 重试（解析/校验失败）；网络类错误交给 worker 任务级重试；
 * - finishReason=length（截断）不重试：预算不足再来一次必然再截；
 * - 失败尝试的 token **当场**记入 budget 与 Usage（不等最终结果）：这样重试后仍失败 /
 *   被闸门挡住时花费不丢，且紧随其后的 assertWithin 看得见这笔钱；步数不额外计。
 * - messages[0] 必须是 buildMessages 产出的 system（重试时整条替换为带反馈的 system）。
 */
async function generateStructuredResult(
  skill: SkillTemplate,
  ctx: AgentContext,
  runId: string,
  runSteps: RunStepTracker,
  model: ResolvedModel,
  route: TaskRoute,
  messages: ModelMessage[],
  abortSignal?: AbortSignal,
): Promise<GenerationResult> {
  const schema = skill.outputSchema!;
  let currentMessages = messages;

  for (let attempt = 0; ; attempt += 1) {
    const tracking = trackIngestAttempt(ctx, route, model);
    try {
      const result = await collectStreamObject(streamObject({
        model: tracking?.model ?? model,
        schema,
        messages: currentMessages,
        abortSignal,
        maxOutputTokens: skill.model?.maxTokens ?? route.maxTokens,
        temperature: skill.model?.temperature ?? route.temperature,
        providerOptions: withProviderDefaults(route, { structured: true }),
      }));
      const usage = tracking?.settle(result.usage) ?? result.usage;
      return {
        output: result.object,
        usageSettled: !!tracking,
        inputTokens: usage?.inputTokens ?? 0,
        outputTokens: usage?.outputTokens ?? 0,
        cacheHitTokens: readCacheHitTokens(result.providerMetadata),
      };
    } catch (err) {
      const stopped = isDispatchFailure(err, ctx.assertCanDispatch);
      const usage = tracking?.settle(stopped ? undefined : errorUsage(err));
      if (stopped) throw err;
      const recovered = recoverStructuredOutput(err, schema);
      if (recovered) {
        ctx.emit('agent:step', `${skill.name} recovered structured output`, {
          runId,
          parentRunId: ctx.parentRunId,
          skillId: skill.id,
          stepIndex: runSteps.stepCount,
          kind: 'structured-output-recovery',
          reason: recovered.reason,
        });
        return {
          output: recovered.object,
          usageSettled: !!tracking,
          inputTokens: usage?.inputTokens ?? recovered.inputTokens,
          outputTokens: usage?.outputTokens ?? recovered.outputTokens,
          cacheHitTokens: 0, // 恢复路径（解析失败）不追踪缓存命中
        };
      }

      const summary = summarizeGenerationError(isCliRoute(route) ? safeCliError(err) : err, { includeRawText: false });
      const retryable =
        attempt < STRUCTURED_SCHEMA_RETRIES &&
        NoObjectGeneratedError.isInstance(err) &&
        summary.finishReason !== 'length';
      if (!tracking && !isCliRoute(route) && retryable) {
        settleApiUsage(ctx, route, readUsageToken(err, 'inputTokens'), readUsageToken(err, 'outputTokens'));
      }
      if (!retryable) throw err;
      if (ctx.cancelled()) throw new AgentCancelled();
      ctx.assertCanDispatch?.();
      ctx.budget.assertWithin();

      ctx.emit('agent:step', `${skill.name} retrying structured output (${attempt + 1}/${STRUCTURED_SCHEMA_RETRIES})`, {
        runId,
        parentRunId: ctx.parentRunId,
        skillId: skill.id,
        stepIndex: runSteps.stepCount,
        kind: 'structured-output-retry',
        attempt: attempt + 1,
        finishReason: summary.finishReason,
        detail: summary.detail,
      });
      currentMessages = [
        { role: 'system', content: schemaRetrySystemPrompt(skill.systemPrompt, summary.detail) },
        ...messages.slice(1),
      ];
    }
  }
}

function recordApiUsage(ctx: AgentContext, route: TaskRoute, inputTokens: number, outputTokens: number): void {
  try {
    recordUsage({ task: route.task, model: route.model, inputTokens, outputTokens, subjectId: ctx.subject.id });
  } catch (err) {
    console.warn('[usage] record failed (ignored)', err);
  }
}

function settleApiUsage(ctx: AgentContext, route: TaskRoute, inputTokens: number, outputTokens: number): void {
  if (inputTokens + outputTokens === 0) return;
  ctx.budget.chargeTokens(inputTokens + outputTokens);
  recordApiUsage(ctx, route, inputTokens, outputTokens);
}

function trackIngestAttempt(ctx: AgentContext, route: TaskRoute, model: ResolvedModel) {
  if (ctx.job.type !== 'ingest' || isCliRoute(route)) return;
  return trackStreamUsage(
    model,
    total => recordApiUsage(ctx, route, total.inputTokens, total.outputTokens),
    delta => ctx.budget.chargeTokens(delta.inputTokens + delta.outputTokens),
  );
}

function errorUsage(err: unknown) {
  return { inputTokens: readUsageToken(err, 'inputTokens'), outputTokens: readUsageToken(err, 'outputTokens') };
}

async function collectToolSteps(ctx: AgentContext, route: TaskRoute, options: Parameters<typeof streamText>[0] & { model: ResolvedModel }) {
  const attempt = trackIngestAttempt(ctx, route, options.model);
  if (!attempt) return { ...await collectStreamText(streamText(options)), usageSettled: false };
  // SDK 独立运行工具，连接断开时 fullStream 可能比正在生图的 execute 更早结束。
  // 每次尝试单独跟踪，格式重试不能与上一轮工具交叠。
  const pending = new Set<Promise<unknown>>();
  let failure: Error | undefined;
  let stoppedElsewhere = false;
  function fail(error: unknown) {
    if (failure) return;
    failure = error instanceof Error ? error : normalizeStreamErrorPayload(error);
    stoppedElsewhere = isDispatchFailure(failure, ctx.assertCanDispatch);
    if (!stoppedElsewhere && !isFinishArgsError(failure)) ctx.stopDispatch?.(failure);
  }
  const tools: ToolSet = { ...options.tools };
  for (const [name, tool] of Object.entries(tools)) {
    const execute = tool.execute;
    if (!execute) continue;
    tools[name] = { ...tool, execute: async (args, call) => {
      if (failure) throw failure;
      const task = Promise.resolve(execute(args, call));
      pending.add(task);
      try { return await task; } finally { pending.delete(task); }
    } };
  }
  try {
    const result = await collectStreamText(streamText({
      ...options,
      model: attempt.model,
      tools,
      // 普通 error 事件后 SDK 仍会尝试续轮。立即停派，继续消费流里的用量。
      onError: ({ error }) => fail(error),
      prepareStep(step) {
        if (failure) throw failure;
        if (step.stepNumber > 0) {
          ctx.assertCanDispatch?.();
          if (ctx.cancelled()) throw new AgentCancelled();
          ctx.budget.assertWithin();
        }
        return options.prepareStep?.(step) ?? {};
      },
      onStepFinish: ({ usage }) => attempt.finishStep(usage),
    }));
    const totals = result.totalUsage ?? result.usage;
    const usage = { ...totals, ...attempt.settle(totals) };
    return { ...result, usage, usageSettled: true };
  } catch (error) {
    fail(error);
    attempt.settle(stoppedElsewhere ? undefined : errorUsage(failure));
    throw failure;
  } finally {
    if (pending.size) await Promise.allSettled(pending);
  }
}

/** 自由文本路径：generateText + 工具调用循环。 */
async function generateTextResult(
  skill: SkillTemplate,
  ctx: AgentContext,
  runId: string,
  model: ResolvedModel,
  route: TaskRoute,
  messages: ModelMessage[],
  toolSet: ToolSet,
  abortSignal?: AbortSignal,
): Promise<GenerationResult> {
  const result = await collectToolSteps(ctx, route, {
    model,
    tools: toolSet,
    messages,
    abortSignal,
    maxOutputTokens: skill.model?.maxTokens ?? route.maxTokens,
    temperature: skill.model?.temperature ?? route.temperature,
    // structured: false —— 这是 SDK 层的纯文本调用（无 responseFormat json）。
    // 不传则 openai 的 store:false 无处注入，工具循环第二轮会发 item_reference。
    providerOptions: withProviderDefaults(route, { structured: false }),
    // SDK maxSteps 是第一道防线（静默截断工具轮次）；runSteps 是纵深防御——
    // generateObject 路径的唯一步数防线，也是全路径的步数遥测来源。
    // 两者同值是有意的，不要为让 runSteps 先触发而改成 N-1。
    stopWhen: stepCountIs(ctx.budgetSnapshot.maxSteps),
    prepareStep: () => {
      ctx.assertCanDispatch?.();
      return {};
    },
    // 工具调用参数修复：部分供应商（如 DeepSeek）会在合法 JSON 参数后多吐尾随字符
    //（典型多一个 `}`），AI SDK 严格 JSON.parse 拒绝 → InvalidToolInputError。
    // 提取第一个配平 JSON 值剥离尾随垃圾后重试；仅修参数解析错误，schema 不匹配不误修。
    experimental_repairToolCall: async ({ toolCall, error }) => {
      if (!InvalidToolInputError.isInstance(error)) return null;
      const repaired = repairToolCallArgs(toolCall.input);
      if (!repaired) return null;
      ctx.emit('agent:step', `${skill.name} repaired tool-call args for ${toolCall.toolName}`, {
        runId,
        parentRunId: ctx.parentRunId,
        skillId: skill.id,
        kind: 'tool-call-repair',
        tool: toolCall.toolName,
      });
      return { ...toolCall, input: repaired };
    },
  });
  const usage = result.usage;
  return {
    output: result.text,
    usageSettled: result.usageSettled,
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    cacheHitTokens: readCacheHitTokens(result.providerMetadata),
  };
}

/** 组合路径下「未产出可用结构化结果」的可重试信号：模型既没调 finish，文本也无法恢复。 */
class NoFinishOutputError extends Error {
  constructor(message: string, readonly usage: { inputTokens?: number; outputTokens?: number }) {
    super(message);
  }
}

/**
 * 「finish 工具入参校验失败」判定：模型偶发以空/不合规入参调 finish（典型 packyapi+Claude：
 * extended thinking 后函数调用参数串为空 → AI SDK 以 {} 校验 schema → InvalidToolInputError）。
 * 这类抖动靠重试恢复，而非补字段；普通工具（wiki.read/search）的入参错误不在此列。
 */
function isFinishArgsError(err: unknown): boolean {
  return InvalidToolInputError.isInstance(err)
    && (err as { toolName?: unknown }).toolName === FINISH_TOOL_NAME;
}

/**
 * 组合路径：工具调用循环 + 合成 finish 工具产出结构化结果。
 * 适用于 skill.outputSchema 非空且 skill.tools 非空时（如 ingest-planner / ingest-writer）。
 * 末步强制 finish（experimental_prepareStep），杜绝"只读不交"。
 *
 * 重试：模型偶发以空入参调 finish（packyapi+Claude 间歇抖动，参数串为空 → schema 校验失败），
 * 或干脆不调 finish 且文本不可恢复。这类失败是单页级偶发的（同 job 多数页正常产出），
 * 故做有界重试再行上抛，避免单页抖动让整个 ingest job 硬失败。
 */
async function generateCombinedResult(
  skill: SkillTemplate,
  ctx: AgentContext,
  runId: string,
  model: ResolvedModel,
  route: TaskRoute,
  messages: ModelMessage[],
  toolSet: ToolSet,
  schema: ZodSchema,
  abortSignal?: AbortSignal,
): Promise<GenerationResult> {
  const MAX_ATTEMPTS = 3;
  let lastError: unknown;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      return await runCombinedAttempt(skill, ctx, model, route, messages, toolSet, schema, abortSignal);
    } catch (err) {
      lastError = err;
      const retryable = isFinishArgsError(err) || err instanceof NoFinishOutputError;
      // 采集和 CLI 在收到回复时已经完成结算，不能在格式重试时重复计费。
      if (retryable && ctx.job.type !== 'ingest' && !isCliRoute(route)) {
        settleApiUsage(ctx, route, readUsageToken(err, 'inputTokens'), readUsageToken(err, 'outputTokens'));
      }
      if (attempt >= MAX_ATTEMPTS || !retryable) throw err;
      if (ctx.cancelled()) throw new AgentCancelled();
      ctx.assertCanDispatch?.();
      ctx.budget.assertWithin();
      ctx.emit('agent:step', `${skill.name} retrying structured output (attempt ${attempt}/${MAX_ATTEMPTS - 1})`, {
        runId,
        parentRunId: ctx.parentRunId,
        skillId: skill.id,
        kind: 'finish-retry',
        attempt,
        reason: isFinishArgsError(err) ? 'invalid-finish-args' : 'no-finish-output',
      });
    }
  }
  // 不可达：最后一次 attempt 必 return 或 throw；保留以满足类型完整性。
  throw lastError ?? new Error(`${skill.name} combined generation failed`);
}

/** 组合路径单次尝试，命中 finish 即捕获结构化结果，否则尝试从文本恢复。 */
async function runCombinedAttempt(
  skill: SkillTemplate,
  ctx: AgentContext,
  model: ResolvedModel,
  route: TaskRoute,
  messages: ModelMessage[],
  toolSet: ToolSet,
  schema: ZodSchema,
  abortSignal?: AbortSignal,
): Promise<GenerationResult> {
  let captured: unknown;
  const finishSet = synthesizeFinishTool(schema, (v) => { captured = v; });
  const tools = { ...toolSet, ...finishSet };
  const result = await collectToolSteps(ctx, route, {
    model,
    tools,
    messages,
    abortSignal,
    maxOutputTokens: skill.model?.maxTokens ?? route.maxTokens,
    temperature: skill.model?.temperature ?? route.temperature,
    // structured: false —— 本路径靠合成 finish 工具产出结构化结果，但对 SDK 而言
    // 是纯文本 streamText 调用（无 responseFormat json）。判成 true 会把 anthropic 的
    // structured-outputs beta header 漏到这条路径上。
    providerOptions: withProviderDefaults(route, { structured: false }),
    // 采集和 CLI 在 SDK 已校验并执行 finish 后停止，避免再次推理或重复提交。
    stopWhen: ctx.job.type === 'ingest' || isCliRoute(route)
      ? [stepCountIs(ctx.budgetSnapshot.maxSteps), () => captured !== undefined]
      : stepCountIs(ctx.budgetSnapshot.maxSteps),
    // 末步只留 finish 工具，杜绝"只读不交"：到达倒数第二步且尚未 finish 时用 activeTools
    // 收窄工具集（不用 tool_choice 强制——Claude Code 系中转会整单拒绝强制自定义工具；
    // 模型若仍以纯文本作答，由下方 recoverStructuredOutput 兜底）。
    prepareStep: ({ stepNumber }) => {
      ctx.assertCanDispatch?.();
      return stepNumber >= ctx.budgetSnapshot.maxSteps - 1 && captured === undefined
        ? { activeTools: [FINISH_TOOL_NAME] }
        : {};
    },
    experimental_repairToolCall: async ({ toolCall, error }) => {
      if (!InvalidToolInputError.isInstance(error)) return null;
      const repaired = repairToolCallArgs(toolCall.input);
      return repaired ? { ...toolCall, input: repaired } : null;
    },
  });
  if (captured === undefined) {
    // 兜底：模型把结构化结果写进了文本而非 finish 调用——尝试从 result.text 恢复。
    const recovered = recoverStructuredOutput({ text: result.text }, schema);
    if (!recovered) {
      throw new NoFinishOutputError(`${skill.name} did not call finish and text is not valid structured output`, {
        inputTokens: result.totalUsage?.inputTokens ?? result.usage?.inputTokens,
        outputTokens: result.totalUsage?.outputTokens ?? result.usage?.outputTokens,
      });
    }
    captured = recovered.object;
  }
  const usage = result.usage;
  return {
    output: captured,
    usageSettled: result.usageSettled,
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    cacheHitTokens: readCacheHitTokens(result.providerMetadata),
  };
}

function previewOutput(out: unknown): string {
  try {
    const s = typeof out === 'string' ? out : JSON.stringify(out);
    return s.length > 240 ? s.slice(0, 240) + '…' : s;
  } catch { return '<unserializable>'; }
}

function recoverStructuredOutput(err: unknown, schema: ZodSchema): {
  object: unknown;
  inputTokens: number;
  outputTokens: number;
  reason: string;
} | null {
  // AI SDK 4 `NoObjectGeneratedError` carries the raw model output on `err.text`.
  const rawText = readStringProperty(err, 'text');
  if (!rawText) return null;

  const parsed = parseJsonValue(rawText);
  if (parsed === undefined) return null;

  const direct = schema.safeParse(parsed);
  if (direct.success) {
    return {
      object: direct.data,
      inputTokens: readUsageToken(err, 'inputTokens'),
      outputTokens: readUsageToken(err, 'outputTokens'),
      reason: 'recovered JSON from err.text matched schema',
    };
  }

  const repaired = repairJsonStringContainers(parsed, schema);
  if (repaired === undefined) return null;

  return {
    object: repaired,
    inputTokens: readUsageToken(err, 'inputTokens'),
    outputTokens: readUsageToken(err, 'outputTokens'),
    reason: 'parsed JSON-string object fields from err.text',
  };
}

function repairJsonStringContainers(value: unknown, schema: ZodSchema): unknown | undefined {
  let current = cloneJson(value);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const result = schema.safeParse(current);
    if (result.success) return result.data;

    let changed = false;
    for (const issue of result.error.issues) {
      const expected = 'expected' in issue ? issue.expected : undefined;
      const received = 'received' in issue ? issue.received : undefined;
      if ((expected !== 'object' && expected !== 'array') || received !== 'string') continue;

      const text = getAtPath(current, issue.path);
      if (typeof text !== 'string') continue;

      const parsed = parseJsonValue(text);
      if (!matchesExpectedContainer(parsed, expected)) continue;

      current = setAtPath(current, issue.path, parsed);
      changed = true;
    }

    if (!changed) return undefined;
  }

  const final = schema.safeParse(current);
  return final.success ? final.data : undefined;
}

function parseJsonValue(text: string): unknown | undefined {
  try {
    return JSON.parse(text);
  } catch {
    const extracted = extractFirstJsonValue(text);
    if (!extracted) return undefined;
    try { return JSON.parse(extracted); } catch { return undefined; }
  }
}

/**
 * 修复工具调用参数：部分供应商在合法 JSON 参数前后多吐字符（典型：DeepSeek 在结尾多一个
 * `}`）。提取第一个配平的 JSON 值（剥离前导/尾随垃圾）并确认其可解析；得不到与原文不同的
 * 合法 JSON 时返回 null（已是干净 JSON 的 schema 级错误不会被误修，也避免无意义重试）。
 */
export function repairToolCallArgs(rawArgs: string): string | null {
  const extracted = extractFirstJsonValue(rawArgs);
  if (!extracted || extracted === rawArgs) return null;
  try {
    JSON.parse(extracted);
  } catch {
    return null;
  }
  return extracted;
}

function matchesExpectedContainer(value: unknown, expected: unknown): boolean {
  if (expected === 'array') return Array.isArray(value);
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function getAtPath(value: unknown, path: Array<string | number>): unknown {
  return path.reduce<unknown>((acc, key) => {
    if (acc === null || typeof acc !== 'object') return undefined;
    return (acc as Record<string | number, unknown>)[key];
  }, value);
}

function setAtPath(value: unknown, path: Array<string | number>, next: unknown): unknown {
  if (path.length === 0) return next;

  const root = cloneJson(value);
  let cursor = root as Record<string | number, unknown>;
  for (let i = 0; i < path.length - 1; i += 1) {
    const key = path[i];
    const child = cursor[key];
    if (child === null || typeof child !== 'object') return value;
    cursor = child as Record<string | number, unknown>;
  }
  cursor[path[path.length - 1]] = next;
  return root;
}

function cloneJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

function readStringProperty(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const direct = (value as Record<string, unknown>)[key];
  if (typeof direct === 'string') return direct;
  return undefined;
}

/** 从 agent 输入提取一个简短 item 标识（写页 slug / 块 id 等），用于日志区分是哪块/哪页。 */
export function inputLabel(input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const o = input as Record<string, unknown>;
  for (const k of ['slug', 'path', 'id', 'key', 'title']) {
    const v = o[k];
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return undefined;
}

/** 图片能力只绑定 enricher 当前 fanout 页；页面身份来自编排输入，不交给模型填写。 */
export function currentPageSlugForSkill(skillId: string, input: unknown): string | undefined {
  return skillId === 'ingest-enricher' ? readStringProperty(input, 'slug') : undefined;
}

/**
 * 从 provider metadata 提取本次调用「命中缓存的输入 token」数（各供应商命名不同）：
 * DeepSeek `deepseek.promptCacheHitTokens` / OpenAI `openai.cachedPromptTokens` /
 * Anthropic `anthropic.cacheReadInputTokens`。无则 0。仅用于遥测，让缓存收益在页面可见。
 */
export function readCacheHitTokens(meta: unknown): number {
  if (!meta || typeof meta !== 'object') return 0;
  const m = meta as Record<string, unknown>;
  const candidates: Array<[string, string]> = [
    ['deepseek', 'promptCacheHitTokens'],
    ['openai', 'cachedPromptTokens'],
    ['anthropic', 'cacheReadInputTokens'],
  ];
  for (const [provider, field] of candidates) {
    const p = m[provider];
    if (p && typeof p === 'object') {
      const v = (p as Record<string, unknown>)[field];
      if (typeof v === 'number' && v >= 0) return v;
    }
  }
  return 0;
}

function readUsageToken(value: unknown, key: 'inputTokens' | 'outputTokens'): number {
  if (!value || typeof value !== 'object') return 0;
  const usage = (value as Record<string, unknown>).usage;
  if (!usage || typeof usage !== 'object') return 0;
  const token = (usage as Record<string, unknown>)[key];
  return typeof token === 'number' ? token : 0;
}
