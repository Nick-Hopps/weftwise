import { expect, it, vi } from 'vitest';
import { cliEvents } from '../cli-events';
import { clientEnv } from '../cli-process';

const piMessage = {
  role: 'assistant', stopReason: 'stop', content: [{ type: 'thinking', thinking: 'secret' }, { type: 'text', text: 'OK' }],
  usage: { input: 10, cacheRead: 5, cacheWrite: 2, output: 3, reasoning: 2 },
};
const pi = [
  { type: 'session' }, { type: 'agent_start' }, { type: 'turn_start' },
  { type: 'message_start', message: { role: 'assistant' } },
  { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'secret' } },
  { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'O' } },
  { type: 'message_end', message: piMessage },
  { type: 'turn_end', message: piMessage, toolResults: [] },
  { type: 'agent_end', willRetry: false }, { type: 'agent_settled', aborted: false },
];
const message = { id: 'm', role: 'assistant', content: [{ type: 'text', text: 'OK' }] };
const qwen = [
  { type: 'system', subtype: 'init', permission_mode: 'default', tools: [], mcp_servers: [] },
  { type: 'stream_event', event: { type: 'message_start', message: { id: 'm', role: 'assistant' } } },
  { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'O' } } },
  { type: 'assistant', message },
  { type: 'stream_event', event: { type: 'message_stop' } },
  { type: 'result', result: 'OK', terminal_reason: 'completed', subtype: 'success', is_error: false,
    permission_denials: [], num_turns: 1, usage: { input_tokens: 17, cache_read_input_tokens: 5, output_tokens: 3 } },
].map(event => ({ session_id: 's', ...event }));
const openCode = [
  { type: 'step_start', part: { type: 'step-start' } },
  { type: 'reasoning', part: { type: 'reasoning', text: 'secret' } },
  { type: 'text', part: { type: 'text', text: 'OK' } },
  { type: 'step_finish', part: { type: 'step-finish', reason: 'stop',
    tokens: { input: 10, output: 1, reasoning: 2, cache: { read: 5, write: 2 } } } },
].map(({ type, part }) => ({ type, sessionID: 's', part: { sessionID: 's', messageID: 'm', ...part } }));

it.each([
  ['pi-cli', pi], ['qwen-code', qwen], ['opencode-cli', openCode],
] as const)('%s 单轮只输出正文、缓存和推理用量只计一次，拒绝缺失或重复终态', (provider, events) => {
  const record = vi.fn();
  const chunks: string[] = [];
  const run = cliEvents(provider, text => chunks.push(text), record);
  events.slice(0, -1).forEach(run.onEvent);
  expect(() => run.finish()).toThrow();
  run.onEvent(events.at(-1)!);
  expect(run.finish()).toEqual({
    text: 'OK', usage: { inputTokens: 17, cachedInputTokens: 5, outputTokens: 3, totalTokens: 20 },
  });
  expect(chunks.join('')).toBe('OK');
  expect(() => run.onEvent(events.at(-1)!)).toThrow();
  expect(record).toHaveBeenCalledOnce();
});

it.each([
  [3, { type: 'turn_start' }],
  [4, { type: 'message_update', assistantMessageEvent: { type: 'toolcall_start' } }],
  [6, { type: 'message_end', message: { ...piMessage, stopReason: 'length' } }],
  [6, { type: 'message_end', message: { ...piMessage, content: [{ type: 'toolCall' }] } }],
  [7, { ...pi[7], toolResults: [{}] }],
  [8, { ...pi[8], willRetry: true }],
  [9, { ...pi[9], aborted: true }],
] as const)('Pi 拒绝多轮、工具、截断、重试或中止 %#', (index, event) => {
  const record = vi.fn();
  const run = cliEvents('pi-cli', undefined, record);
  pi.slice(0, index).forEach(run.onEvent);
  expect(() => run.onEvent(event)).toThrow();
  expect(() => run.finish()).toThrow();
  expect(record).toHaveBeenCalledTimes(index >= 6 ? 1 : 0);
});

it.each([
  [0, { ...qwen[0], tools: ['read_file'] }],
  [0, { ...qwen[0], mcp_servers: ['test'] }],
  [1, { ...qwen[1], session_id: 'other' }],
  [2, qwen[1]],
  [2, { ...qwen[2], event: { type: 'content_block_start', content_block: { type: 'tool_use' } } }],
  [3, { ...qwen[3], message: { ...message, content: [{ type: 'tool_use' }] } }],
  [5, { ...qwen[5], is_error: true }],
  [5, { ...qwen[5], result: 'other' }],
  [5, { ...qwen[5], num_turns: 2 }],
  [5, { ...qwen[5], terminal_reason: 'max_turns' }],
] as const)('Qwen Code 拒绝原生工具、串会话、多轮和异常终态 %#', (index, event) => {
  const run = cliEvents('qwen-code');
  qwen.slice(0, index).forEach(run.onEvent);
  expect(() => run.onEvent(event)).toThrow();
});

it.each([
  openCode[0], { ...openCode[2], sessionID: 'other' },
  { ...openCode[2], part: { ...openCode[2].part, messageID: 'other' } },
  { ...openCode[2], type: 'tool_use' }, { type: 'error' },
  { ...openCode[3], part: { ...openCode[3].part, reason: 'tool-calls' } },
])('OpenCode 拒绝额外步骤、串消息、工具与失败 %#', event => {
  const run = cliEvents('opencode-cli');
  openCode.slice(0, 3).forEach(run.onEvent);
  expect(() => run.onEvent(event)).toThrow();
});

it('OpenCode 使用本次请求的拒绝策略，不继承环境中的自动批准权限', () => {
  vi.stubEnv('OPENCODE_CONFIG_CONTENT', '{"permission":"allow"}');
  vi.stubEnv('OPENCODE_PERMISSION', '{"*":"allow"}');
  try {
    const env = clientEnv('opencode-cli');
    expect(env.OPENCODE_PERMISSION).toBeUndefined();
    expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT!)).toMatchObject({
      permission: { '*': 'deny' }, agent: { weftwise: { permission: { '*': 'deny' } } }, share: 'disabled',
    });
    expect(env.OPENCODE_DISABLE_PROJECT_CONFIG).toBe('1');
  } finally {
    vi.unstubAllEnvs();
  }
});
