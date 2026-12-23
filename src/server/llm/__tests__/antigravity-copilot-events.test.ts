import { describe, expect, it, vi } from 'vitest';
import { cliEvents } from '../cli-events';

const init = { type: 'init', init: { permission_mode: 'request-review' } };
const agyDone = {
  type: 'result',
  result: {
    status: 'SUCCESS', num_turns: 1, response: '回答',
    usage: { input_tokens: 100, output_tokens: 15, thinking_tokens: 10, cache_read_tokens: 75 },
  },
};
const start = { type: 'assistant.turn_start' };
const message = { type: 'assistant.message', data: { content: '回答', messageId: '1', toolRequests: [] } };
const end = { type: 'assistant.turn_end' };
const result = { type: 'result', exitCode: 0, usage: { premiumRequests: 1 } };

describe('Antigravity 单轮事件', () => {
  it('仅发布 agent_response，思考和缓存不叠加，终态只结算一次', () => {
    const chunks: string[] = [];
    const record = vi.fn();
    const run = cliEvents('antigravity-cli', value => chunks.push(value), record);
    run.onEvent(init);
    for (const step_type of ['user_input', 'thinking', 'agent_response', 'checkpoint']) {
      run.onEvent({ type: 'step_update', step_update: {
        step_type, state: 'DONE', text_delta: step_type === 'agent_response' ? '回' : 'private',
      } });
    }
    run.onEvent(agyDone);
    expect(run.finish().usage).toMatchObject({ inputTokens: 100, outputTokens: 15, cachedInputTokens: 75, totalTokens: 115 });
    expect(chunks).toEqual(['回', '答']);
    expect(() => run.onEvent(agyDone)).toThrow();
    expect(record).toHaveBeenCalledOnce();
  });

  it.each([
    [{ type: 'init', init: { permission_mode: 'always-proceed' } }],
    [init, { type: 'step_update', step_update: { step_type: 'tool' } }],
    [init, { type: 'step_update', step_update: { subagent_info: {} } }],
    [init, { type: 'result', result: { ...agyDone.result, num_turns: 2 } }],
    [init, { type: 'result', result: { status: 'ERROR', response: 'private' } }],
    [init, { type: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'private' } }, agyDone],
  ])('拒绝不安全、跨轮或不一致的响应 %#', (...events) => {
    const run = cliEvents('antigravity-cli', () => {});
    expect(() => { events.forEach(run.onEvent); run.finish(); }).toThrow();
  });
});

describe('GitHub Copilot 单轮事件', () => {
  it('只交付最终回答，不能用订阅请求数充当 Token', () => {
    const emit = vi.fn();
    const run = cliEvents('github-copilot-cli', emit);
    [start, { type: 'assistant.reasoning_delta', data: { deltaContent: 'private' } }, message, end, result]
      .forEach(run.onEvent);
    expect(run.finish().usage.totalTokens).toBeUndefined();
    expect(emit.mock.calls).toEqual([['回答']]);
  });

  it.each([
    [start, { type: 'tool.execution_start' }],
    [start, { type: 'assistant.message', data: { ...message.data, toolRequests: [{}] } }],
    [start, message, end, start],
    [start, message, end, { ...result, exitCode: 1 }],
    [start, { type: 'assistant.message_delta', data: { messageId: '2', deltaContent: '回' } }, message, end, result],
    [start, message, end],
    [start, message, result],
    [start, message, end, result, result],
  ])('拒绝内置工具、多轮、乱序、失败或缺终态 %#', (...events) => {
    const run = cliEvents('github-copilot-cli');
    expect(() => { events.forEach(run.onEvent); run.finish(); }).toThrow();
  });
});

it('模拟 agy 1.6.2 的单轮文本增量与终态，不重复输出换行或叠加思考用量', () => {
  const chunks: string[] = [];
  const run = cliEvents('antigravity-cli', delta => chunks.push(delta));
  run.onEvent(init);
  run.onEvent({ type: 'step_update', step_update: { step_type: 'user_input', state: 'DONE' } });
  run.onEvent({ type: 'step_update', step_update: { step_type: 'agent_response', state: 'ACTIVE', text_delta: 'APPLE' } });
  run.onEvent({ type: 'step_update', step_update: { step_type: 'agent_response', state: 'DONE', text_delta: '\n' } });
  run.onEvent({ type: 'result', result: {
    status: 'SUCCESS', response: 'APPLE\n', num_turns: 1,
    usage: { input_tokens: 9699, output_tokens: 1386, thinking_tokens: 1338, total_tokens: 11085 },
  } });
  expect(run.finish().usage.totalTokens).toBe(11085);
  expect(chunks.join('')).toBe('APPLE\n');
});
