import { AgentCancelled } from '../agents/runtime/errors';
import { recordUsage } from '../db/repos/usage-repo';
import type { CliHooks } from './cli-model';
import { isCliRoute, type ResolvedTaskRoute } from './config-schema';
import { LLMProviderError } from './errors';

/** 每次业务调用独享。SDK 可能不发 finish（协议错误、取消），故直接按 CLI 终态结算。 */
export function createCliRun(route: ResolvedTaskRoute, options: {
  subjectId?: string;
  shouldCancel?: () => boolean;
  beforeStep?: () => void;
  chargeTokens?: (tokens: number) => void;
} = {}) {
  if (!isCliRoute(route)) return undefined;
  const totals = { inputTokens: 0, outputTokens: 0, cacheHitTokens: 0 };
  const hooks: CliHooks = {
    beforeStep: options.beforeStep,
    checkCancelled() {
      if (options.shouldCancel?.()) throw new AgentCancelled();
    },
    onUsage({ inputTokens, outputTokens, cachedInputTokens }) {
      totals.inputTokens += inputTokens ?? 0;
      totals.outputTokens += outputTokens ?? 0;
      totals.cacheHitTokens += cachedInputTokens ?? 0;
      // recordUsage 自行处理写库失败。
      recordUsage({
        task: route.task, model: route.logLabel, subjectId: options.subjectId,
        inputTokens, outputTokens,
      });
      options.chargeTokens?.((inputTokens ?? 0) + (outputTokens ?? 0));
    },
  };
  return { hooks, totals };
}

/** 仅在恢复和重试判定之后替换 SDK 错误。text、cause 和校验消息都可能包含原文。 */
export function safeCliError(err: unknown): unknown {
  if (err instanceof Error && (err.name.startsWith('AI_') || err.name === 'ZodError' || err instanceof SyntaxError)) {
    return new LLMProviderError('CLI 返回内容未通过解析或校验');
  }
  return err;
}
