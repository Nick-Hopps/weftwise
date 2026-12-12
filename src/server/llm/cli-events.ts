import type { LanguageModelV2Usage } from '@ai-sdk/provider';
import { LLMProviderError } from './errors';
import type { CliProvider } from './cli-process';

function fields(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function tokens(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function cliUsage(provider: CliProvider, raw: unknown): LanguageModelV2Usage {
  const usage = fields(raw);
  const cachedInputTokens = tokens(provider === 'codex-cli' ? usage.cached_input_tokens : usage.cache_read_input_tokens);
  let inputTokens = tokens(usage.input_tokens);
  // Codex 的 input 已含命中，Claude 则把缓存读、写各列一项。
  if (provider === 'claude-code' && inputTokens !== undefined) {
    inputTokens += (tokens(usage.cache_creation_input_tokens) ?? 0) + (cachedInputTokens ?? 0);
  }
  const outputTokens = tokens(usage.output_tokens);
  return {
    inputTokens, outputTokens, cachedInputTokens,
    totalTokens: inputTokens === undefined || outputTokens === undefined ? undefined : inputTokens + outputTokens,
  };
}

// 不将任意 CLI 诊断、提示词和推理内容转入页面或 job_events。
function cliFailure(provider: CliProvider, detail: unknown) {
  const message = typeof detail === 'string' ? detail : '';
  if (/unauthorized|authenticat|not logged in|login|401|403/i.test(message)) {
    return new LLMProviderError(provider + ' 认证失败，请在终端检查当前登录和网关');
  }
  if (/limit|quota|credit|429/i.test(message)) return new LLMProviderError(provider + ' 额度不足或达到限流上限');
  return new LLMProviderError(provider + ' 生成失败，请检查 CLI 模型、登录和服务状态');
}

export function cliEvents(
  provider: CliProvider,
  onDelta?: (text: string) => void,
  onUsage?: (usage: LanguageModelV2Usage) => void,
) {
  let finalText = '';
  let usage: LanguageModelV2Usage | undefined;
  let error: LLMProviderError | undefined;
  let partial = '';
  let turnStarted = false;
  function complete(raw: unknown) {
    // 终态确认这一轮的用量。后续协议校验失败也已发生推理。
    usage = cliUsage(provider, raw);
    onUsage?.(usage);
  }
  function onEvent(event: Record<string, unknown>) {
    if (usage) {
      // 每个进程只有一轮。防止借用先前终态执行另一轮尚未完成的工具请求。
      if (provider === 'codex-cli' || event.type === 'result' || event.type === 'stream_event' ||
          event.type === 'assistant') throw new LLMProviderError(provider + ' 在终态后返回额外事件');
      return;
    }
    if (provider === 'codex-cli') {
      // 允许省略开始事件，但一个进程内不能重开轮次或把旧消息移入新轮次。
      if (event.type === 'turn.started') {
        if (turnStarted) throw new LLMProviderError('codex-cli 返回了多轮或乱序事件');
        turnStarted = true;
        return;
      }
      const item = fields(event.item);
      if (event.type === 'item.completed' && item.type === 'agent_message' && typeof item.text === 'string') {
        turnStarted = true;
        // 旧版没有 phase，仍以最后一条消息为准。显式的进度消息不能授权工具。
        finalText = item.phase === 'commentary' ? '' : item.text;
      } else if (event.type === 'turn.completed') {
        complete(event.usage);
      } else if (event.type === 'turn.failed') {
        if (event.usage) complete(event.usage);
        throw cliFailure(provider, fields(event.error).message);
      } else if (event.type === 'error') {
        // Codex 的中间重连通知也是 error，仍以最终 turn 状态为准。
        error = cliFailure(provider, event.message);
      }
      return;
    }
    if (event.type === 'stream_event' && onDelta) {
      const block = fields(event.event);
      const delta = fields(block.delta);
      if (block.type === 'content_block_delta' && delta.type === 'text_delta' && typeof delta.text === 'string') {
        partial += delta.text;
        onDelta(delta.text);
      }
    } else if (event.type === 'result') {
      complete(event.usage);
      if (event.is_error || event.subtype !== 'success') throw cliFailure(provider, event.result);
      finalText = typeof event.result === 'string' ? event.result : '';
    }
  }

  function finish() {
    if (!usage || !finalText.trim()) throw error ?? new LLMProviderError(provider + ' 未返回完整结果');
    if (partial && !finalText.startsWith(partial)) throw new LLMProviderError(provider + ' 流式内容与终态不一致');
    if (onDelta && finalText.length > partial.length) onDelta(finalText.slice(partial.length));
    return { text: finalText, usage };
  }
  return { onEvent, finish };
}
