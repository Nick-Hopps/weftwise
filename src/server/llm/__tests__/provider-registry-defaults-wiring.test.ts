import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * provider-registry 四个导出入口是否真的把 providerOptions 交给了 SDK
 *（spec 2026-09-11-provider-defaults-openai-stateless-tools 的 7 个调用点里的 4 个）。
 *
 * 为什么单独成文件：`withProviderDefaults` 自身的分派逻辑由 provider-defaults.test.ts 锁，
 * 请求形状由 responses-tool-loop-shape.test.ts 锁，但「调用点有没有接上这根线」此前无人锁——
 * 把这几处改回 `route.providerOptions` 全量测试依然全绿。而 generateTextWithTools 正是
 * curate / fix 的工具循环入口、streamTextWithTools 是 query 的，llm-config 里这三个任务都指向
 * openai profile，退回去就是原样复发那个 400。
 *
 * route 固定为 openai，因为它是唯一会被注入的非结构化 provider（anthropic 在 structured:false
 * 下原样返回，断不出「有没有接线」）。
 */

const mocks = vi.hoisted(() => ({
  streamObject: vi.fn(),
  streamText: vi.fn(),
  resolveTask: vi.fn(() => ({
    task: 'curate',
    profileName: 'openai',
    provider: { provider: 'openai', apiKeyEnv: 'OPENAI_API_KEY' },
    model: 'gpt-6-astra',
    logLabel: 'openai:gpt-6-astra',
    timeoutMs: 60_000,
    maxTokens: 1000,
    maxRetries: 0,
    providerOptions: undefined,
  })),
}));

vi.mock('ai', () => ({
  embedMany: vi.fn(),
  streamObject: mocks.streamObject,
  streamText: mocks.streamText,
  stepCountIs: (n: number) => ({ stepCount: n }),
  NoObjectGeneratedError: class extends Error {
    static isInstance(e: unknown): boolean { return e instanceof this; }
  },
}));

vi.mock('../task-router', () => ({ resolveTask: mocks.resolveTask }));
vi.mock('../provider-factory', () => ({
  getLanguageModel: vi.fn(() => ({}) as unknown),
  getEmbeddingModel: vi.fn(() => ({}) as unknown),
}));
vi.mock('../config-loader', () => ({
  getLLMConfig: vi.fn(() => ({ tasks: {} })),
}));
vi.mock('../../db/repos/usage-repo', () => ({ recordUsage: vi.fn() }));

import {
  generateStructuredOutput,
  generateTextWithTools,
  streamTextWithTools,
  streamTextResponse,
} from '../provider-registry';
import { streamTextResultStub, streamObjectResultStub } from './stream-stubs.helper';
import { z } from 'zod';

/** 取某次 SDK 调用实际收到的 providerOptions。 */
function optionsOf(fn: typeof mocks.streamText, call = 0): Record<string, unknown> | undefined {
  const arg = fn.mock.calls[call]?.[0] as { providerOptions?: Record<string, unknown> } | undefined;
  return arg?.providerOptions;
}

beforeEach(() => {
  mocks.streamText.mockReset();
  mocks.streamObject.mockReset();
});

describe('provider-registry 调用点接线 —— openai 的 store:false 必须抵达 SDK', () => {
  it('generateTextWithTools（curate / fix 的工具循环入口）', async () => {
    mocks.streamText.mockReturnValue(streamTextResultStub({ text: 'ok', usage: {} }));

    await generateTextWithTools('curate', { system: 's', messages: [], tools: {}, maxSteps: 3 });

    expect(optionsOf(mocks.streamText)).toEqual({ openai: { store: false } });
  });

  it('streamTextWithTools（query 的工具循环入口）', () => {
    mocks.streamText.mockReturnValue(streamTextResultStub({ text: 'ok', usage: {} }));

    streamTextWithTools('query', { system: 's', messages: [], tools: {}, maxSteps: 3 });

    expect(optionsOf(mocks.streamText)).toEqual({ openai: { store: false } });
  });

  it('streamTextResponse（explain:card 纯流式）', () => {
    mocks.streamText.mockReturnValue(streamTextResultStub({ text: 'ok', usage: {} }));

    streamTextResponse('explain:card', 'sys', 'user');

    expect(optionsOf(mocks.streamText)).toEqual({ openai: { store: false } });
  });

  it('generateStructuredOutput 走 structured:true，openai 同样注入 store:false', async () => {
    mocks.streamObject.mockReturnValue(streamObjectResultStub({ object: { a: 1 }, usage: {} }));

    await generateStructuredOutput('lint', z.object({ a: z.number() }), 'sys', 'user');

    expect(optionsOf(mocks.streamObject)).toEqual({ openai: { store: false } });
  });
});
