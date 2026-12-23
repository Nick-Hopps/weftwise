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

// Qwen Code 0.31.0 在同一个 message_start / message_stop 内分别发出思考和正文快照。
const qwenThinking = [
  ...qwen.slice(0, 2),
  { ...qwen[2], event: { type: 'content_block_start', content_block: { type: 'thinking' } } },
  { ...qwen[2], event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'private' } } },
  { ...qwen[2], event: { type: 'content_block_stop' } },
  { ...qwen[3], uuid: 'm', message: {
    ...message, content: [{ type: 'thinking', thinking: 'private' }], stop_reason: null,
    usage: { input_tokens: 0, output_tokens: 0 },
  } },
  { ...qwen[2], event: { type: 'content_block_start', content_block: { type: 'text' } } },
  qwen[2],
  { ...qwen[2], event: { type: 'content_block_stop' } },
];
const qwenBody = { ...qwen[3], uuid: 'body', message: { ...message, id: 'body', usage: qwen[5].usage } };

it('Qwen Code 同轮思考和正文的快照 ID 不同，只交付正文并结算一次', () => {
  const chunks: string[] = [];
  const record = vi.fn();
  const run = cliEvents('qwen-code', text => chunks.push(text), record);
  [...qwenThinking, qwenBody, qwen[4], qwen[5]].forEach(run.onEvent);
  run.close();
  expect(run.finish().text).toBe('OK');
  expect(chunks.join('')).toBe('OK');
  expect(record).toHaveBeenCalledOnce();
  expect(record).toHaveBeenCalledWith(expect.objectContaining({ totalTokens: 20 }));
});

it.each([
  qwen[1],
  { ...qwenBody, session_id: 'other' },
  { ...qwenBody, uuid: 'different' },
  { ...qwenBody, message: { ...qwenBody.message, content: [{ type: 'tool_use' }] } },
  { ...qwenBody, message: { ...qwenBody.message, content: [{ type: 'thinking' }] } },
])('Qwen Code 分开发送思考后仍拒绝新轮次、串消息和原生工具 %#', event => {
  const run = cliEvents('qwen-code');
  qwenThinking.forEach(run.onEvent);
  expect(() => run.onEvent(event)).toThrow();
});

it.each([undefined, {}, { input_tokens: 0, output_tokens: 0 }])('Qwen Code 的 result 用量为空时保留正文消息用量 %#', usage => {
  const record = vi.fn();
  const run = cliEvents('qwen-code', undefined, record);
  [...qwen.slice(0, 3), { ...qwen[3], message: { ...message, usage: qwen[5].usage } },
    qwen[4], { ...qwen[5], usage }].forEach(run.onEvent);
  run.close();
  expect(run.finish().usage.totalTokens).toBe(20);
  expect(record).toHaveBeenCalledOnce();
});

it('Qwen Code 的其他会话不能覆盖本轮用量或交付结果', () => {
  const record = vi.fn();
  const run = cliEvents('qwen-code', undefined, record);
  [...qwen.slice(0, 3), { ...qwen[3], message: { ...message, usage: qwen[5].usage } }, qwen[4]].forEach(run.onEvent);
  expect(() => run.onEvent({
    ...qwen[5], session_id: 'other', usage: { input_tokens: 300, output_tokens: 20 },
  })).toThrow();
  run.close();
  expect(() => run.finish()).toThrow();
  expect(record).toHaveBeenCalledOnce();
  expect(record).toHaveBeenCalledWith(expect.objectContaining({ totalTokens: 20 }));
});

it.each(['interrupted', 'empty', 'complete'])('Pi 累计快照与终态仅结算一次 %s', mode => {
  const record = vi.fn();
  const run = cliEvents('pi-cli', undefined, record);
  pi.slice(0, 4).forEach(run.onEvent);
  run.onEvent({ ...pi[4], usage: { input: 10, output: 1 } });
  run.onEvent({ ...pi[5], usage: { input: 10, cacheRead: 5, output: 2 } });
  if (mode !== 'interrupted') {
    run.onEvent({ ...pi[6], message: { ...piMessage, usage: mode === 'empty' ? {} : piMessage.usage } });
    pi.slice(7).forEach(run.onEvent);
  }
  run.close();
  run.close();
  if (mode === 'interrupted') expect(() => run.finish()).toThrow();
  else expect(run.finish().text).toBe('OK');
  expect(record).toHaveBeenCalledOnce();
  expect(record).toHaveBeenCalledWith(expect.objectContaining({ totalTokens: mode === 'complete' ? 20 : 17 }));
});
