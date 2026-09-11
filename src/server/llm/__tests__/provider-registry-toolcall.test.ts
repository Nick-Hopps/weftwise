/**
 * generateTextWithTools 的 onToolCall 透传：fix/curate tool-loop 借此
 * 把每步工具调用转成 job 事件日志。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  streamText: vi.fn(),
}));

vi.mock('ai', () => ({
  streamText: mocks.streamText,
  stepCountIs: vi.fn(() => 'step-count-is'),
}));

vi.mock('../task-router', () => ({
  // provider 是 ResolvedTaskRoute 的必填字段（resolveTask 保证）：
  // withProviderDefaults 按它分派 provider 级默认。
  resolveTask: vi.fn(() => ({
    task: 'fix',
    logLabel: 'test-model',
    provider: { provider: 'anthropic' },
    timeoutMs: 60_000,
    maxRetries: 0,
  })),
}));

vi.mock('../provider-factory', () => ({
  getLanguageModel: vi.fn(() => 'fake-model'),
}));

import { generateTextWithTools } from '../provider-registry';
import { streamTextResultStub } from './stream-stubs.helper';

describe('generateTextWithTools — onToolCall 透传', () => {
  beforeEach(() => {
    mocks.streamText.mockReset();
  });

  it('onStepFinish 触发时按 toolCalls 逐个回调 onToolCall', async () => {
    mocks.streamText.mockImplementation((opts: { onStepFinish?: (step: unknown) => void }) => {
      opts.onStepFinish?.({
        toolCalls: [
          { toolName: 'wiki_read', input: { slug: 'a' } },
          { toolName: 'wiki_search', input: { query: 'q' } },
        ],
      });
      return streamTextResultStub({ text: 'done' });
    });
    const seen: { tool: string; args: unknown }[] = [];
    await generateTextWithTools('fix', {
      system: 's',
      messages: [],
      tools: {},
      maxSteps: 3,
      onToolCall: (info: { tool: string; args: unknown }) => seen.push(info),
    } as never);
    expect(seen).toEqual([
      { tool: 'wiki_read', args: { slug: 'a' } },
      { tool: 'wiki_search', args: { query: 'q' } },
    ]);
  });

  it('onToolCall 抛错被吞掉，不影响主流程', async () => {
    mocks.streamText.mockImplementation((opts: { onStepFinish?: (step: unknown) => void }) => {
      opts.onStepFinish?.({ toolCalls: [{ toolName: 'wiki_read', input: {} }] });
      return streamTextResultStub({ text: 'done' });
    });
    const result = await generateTextWithTools('fix', {
      system: 's',
      messages: [],
      tools: {},
      maxSteps: 3,
      onToolCall: () => { throw new Error('boom'); },
    } as never);
    expect(result.text).toBe('done');
  });

  it('不传 onToolCall 时不挂 onStepFinish（零开销）', async () => {
    mocks.streamText.mockReturnValue(streamTextResultStub({ text: 'done' }));
    await generateTextWithTools('fix', {
      system: 's',
      messages: [],
      tools: {},
      maxSteps: 3,
    } as never);
    expect(mocks.streamText.mock.calls[0][0].onStepFinish).toBeUndefined();
  });
});
