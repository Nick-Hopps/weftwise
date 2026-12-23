import type { LanguageModelV2Usage } from '@ai-sdk/provider';
import { LLMProviderError } from './errors';
import { openCodeTurn, piTurn, qwenTurn } from './cli-turn';
import type { CliProvider } from './cli-process';

function fields(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function tokens(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function cliUsage(provider: CliProvider, raw: unknown): LanguageModelV2Usage {
  const usage = fields(raw);
  if (provider === 'pi-cli' || provider === 'opencode-cli') {
    // 两者的 input 不含缓存读写。OpenCode 还单列推理输出。
    const cache = fields(usage.cache);
    const pi = provider === 'pi-cli';
    const read = tokens(pi ? usage.cacheRead : cache.read);
    const write = tokens(pi ? usage.cacheWrite : cache.write);
    const input = tokens(usage.input);
    const output = tokens(usage.output);
    const inputTokens = input === undefined ? undefined : input + (read ?? 0) + (write ?? 0);
    const outputTokens = output === undefined ? undefined : output + (pi ? 0 : tokens(usage.reasoning) ?? 0);
    return {
      inputTokens, outputTokens, cachedInputTokens: read,
      totalTokens: inputTokens === undefined || outputTokens === undefined ? undefined : inputTokens + outputTokens,
    };
  }
  const cachedInputTokens = tokens(provider === 'codex-cli' ? usage.cached_input_tokens
    : provider === 'antigravity-cli' ? usage.cache_read_tokens : usage.cache_read_input_tokens);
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

// modelMetrics 已覆盖各 agent。不能再叠加 agentMetrics 或把 premiumRequests 当成 Token。
function copilotUsage(metrics: unknown) {
  const rows = Object.values(fields(metrics)).map(row => fields(fields(row).usage));
  function sum(key: string) {
    if (!rows.length) return undefined;
    let total = 0;
    for (const row of rows) {
      const value = tokens(row[key]);
      if (value === undefined) return undefined;
      total += value;
    }
    return total;
  }
  return {
    input_tokens: sum('inputTokens'), output_tokens: sum('outputTokens'), cache_read_input_tokens: sum('cacheReadTokens'),
  };
}

// 不将任意 CLI 诊断、提示词和推理内容转入页面或 job_events。
function cliFailure(provider: CliProvider, detail: unknown) {
  const message = typeof detail === 'string' ? detail : '';
  if (/unauthorized|authenticat|not logged in|login|401|403/i.test(message)) {
    return new LLMProviderError(provider + ' 认证失败，请在终端检查当前登录和网关');
  }
  if (/limit|quota|credit|429/i.test(message)) return new LLMProviderError(provider + ' 额度不足或达到限流上限');
  if (provider === 'github-copilot-cli') {
    return new LLMProviderError('GitHub Copilot CLI 调用失败，请检查 copilot login、账号权限和模型可用性');
  }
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
  let messageSeen = false;
  let turnEnded = false;
  let messageId: unknown;
  function delta(value: unknown) {
    if (!onDelta || typeof value !== 'string') return;
    partial += value;
    onDelta(value);
  }
  function invalid(): never {
    throw new LLMProviderError(provider + ' 返回非单轮事件或请求了客户端工具');
  }
  // Pi 增量、Qwen 消息都是快照，覆盖前值，不累加；无效或空白快照不能冲掉已报用量。
  let snapshot: LanguageModelV2Usage | undefined;
  function rememberUsage(raw: unknown) {
    const next = cliUsage(provider, raw);
    if (!next.inputTokens && !next.outputTokens) return;
    if (next.totalTokens !== undefined || snapshot?.totalTokens === undefined) snapshot = next;
  }
  function complete(raw: unknown) {
    // 终态确认这一轮的用量。后续协议校验失败也已发生推理。
    const final = cliUsage(provider, raw);
    usage = snapshot && (final.totalTokens === undefined || final.totalTokens === 0) ? snapshot : final;
    onUsage?.(usage);
  }
  const callbacks = {
    delta, rememberUsage, complete, invalid,
    failure(detail: unknown): never { throw cliFailure(provider, detail); },
  };
  const turn = provider === 'pi-cli' ? piTurn(callbacks)
    : provider === 'qwen-code' ? qwenTurn(callbacks)
    : provider === 'opencode-cli' ? openCodeTurn(callbacks) : undefined;
  let settled = false;
  function onEvent(event: Record<string, unknown>) {
    if (turn) {
      if (settled) invalid();
      const text = turn(event);
      if (text !== undefined) {
        finalText = text;
        settled = true;
      }
      return;
    }
    if (usage) {
      // 每个进程只有一轮。防止借用先前终态执行另一轮尚未完成的工具请求。
      if (provider !== 'claude-code' || event.type === 'result' || event.type === 'stream_event' ||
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
    if (provider === 'antigravity-cli') {
      if (event.type === 'init') {
        if (turnStarted || fields(event.init).permission_mode !== 'request-review') invalid();
        turnStarted = true;
      } else if (event.type === 'step_update') {
        const step = fields(event.step_update);
        if (!turnStarted || step.step_type === 'tool' || step.tool_info || step.subagent_info) invalid();
        if (step.step_type === 'user_input' && step.state === 'DONE') {
          if (messageSeen) invalid();
          messageSeen = true;
        }
        if (step.step_type === 'agent_response') delta(step.text_delta);
      } else if (event.type === 'result') {
        const result = fields(event.result);
        complete(result.usage);
        if (result.status !== 'SUCCESS') throw cliFailure(provider, fields(result.error).message);
        if (!turnStarted || result.num_turns !== 1) invalid();
        finalText = typeof result.response === 'string' ? result.response : '';
      } else if (event.type === 'error') throw cliFailure(provider, fields(event.error).message);
      return;
    }
    if (provider === 'github-copilot-cli') {
      const data = fields(event.data);
      switch (event.type) {
        case 'session.error':
          throw cliFailure(provider, data.message);
        case 'tool.execution_start':
        case 'tool.execution_complete':
        case 'subagent.started':
          return invalid();
        case 'assistant.turn_start':
          if (turnStarted) invalid();
          turnStarted = true;
          break;
        case 'assistant.message_delta':
        case 'assistant.message':
          if (!turnStarted || messageSeen || turnEnded || (messageId && data.messageId !== messageId)) invalid();
          messageId = data.messageId;
          if (event.type === 'assistant.message_delta') {
            delta(data.deltaContent);
          } else {
            if (data.toolRequests && (!Array.isArray(data.toolRequests) || data.toolRequests.length)) invalid();
            messageSeen = true;
            finalText = typeof data.content === 'string' ? data.content : '';
          }
          break;
        case 'assistant.turn_end':
          if (!messageSeen || turnEnded) invalid();
          turnEnded = true;
          break;
        case 'result':
          complete(copilotUsage(event.metrics));
          if (event.exitCode !== 0) throw cliFailure(provider, event.error);
          if (!turnEnded) invalid();
          break;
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
  function close() {
    // 截断重试、取消或丢失终态时也结算已经报告的消息，不以此认定响应成功。
    if (!usage && snapshot) {
      usage = snapshot;
      onUsage?.(usage);
    }
  }
  return { onEvent, finish, close };
}
