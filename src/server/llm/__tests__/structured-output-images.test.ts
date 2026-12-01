import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * `generateStructuredOutput` 附带图片的形态，以及核查路由「必须显式配置」的判定
 *（spec 2026-12-01-figure-slots「核查」）。
 *
 * 两条要锁的事：
 * - 不带图片时请求形态逐字段不变（仍是 `prompt`，没有 `messages`）——现有全部调用点不受影响。
 * - `ingest:image-check` 没在 `tasks` 里配置时判为不可用，**不继承 defaults**。继承等于把核查
 *   交给一个不确定能不能看图的模型：旧版 deepseek provider 会静默丢图，模型照着提示词回答「相符」。
 */

const mocks = vi.hoisted(() => ({
  streamObject: vi.fn(),
  tasks: {} as Record<string, unknown>,
}));

vi.mock('ai', () => ({
  embedMany: vi.fn(),
  streamObject: mocks.streamObject,
  streamText: vi.fn(),
  stepCountIs: (n: number) => ({ stepCount: n }),
  NoObjectGeneratedError: class extends Error {
    static isInstance(e: unknown): boolean { return e instanceof this; }
  },
}));
vi.mock('../task-router', () => ({
  resolveTask: vi.fn(() => ({
    task: 'ingest:image-check',
    profileName: 'openai',
    provider: { provider: 'openai', apiKeyEnv: 'OPENAI_API_KEY' },
    model: 'gpt-6.2-sol',
    logLabel: 'openai:gpt-6.2-sol',
    timeoutMs: 60_000,
    maxTokens: 1000,
    maxRetries: 0,
    providerOptions: undefined,
  })),
}));
vi.mock('../provider-factory', () => ({
  getLanguageModel: vi.fn(() => ({}) as unknown),
  getEmbeddingModel: vi.fn(() => ({}) as unknown),
}));
vi.mock('../config-loader', () => ({ getLLMConfig: vi.fn(() => ({ tasks: mocks.tasks })) }));
vi.mock('../../db/repos/usage-repo', () => ({ recordUsage: vi.fn() }));

import { generateStructuredOutput, isImageCheckConfigured, IMAGE_CHECK_TASK } from '../provider-registry';
import { streamObjectResultStub } from './stream-stubs.helper';
import { z } from 'zod';

const Schema = z.object({ ok: z.boolean() });
const lastCall = () => mocks.streamObject.mock.calls.at(-1)?.[0] as Record<string, unknown>;

beforeEach(() => {
  mocks.streamObject.mockReset();
  mocks.streamObject.mockReturnValue(streamObjectResultStub({ object: { ok: true }, usage: {} }));
  mocks.tasks = {};
});

describe('generateStructuredOutput 附带图片', () => {
  it('不带图片：仍用 prompt，不出现 messages', async () => {
    await generateStructuredOutput('lint', Schema, 'sys', 'user text');
    const args = lastCall();
    expect(args.prompt).toBe('user text');
    expect('messages' in args).toBe(false);
    expect(args.system).toBe('sys');
  });

  it('images 为空数组等同于不带图片', async () => {
    await generateStructuredOutput('lint', Schema, 'sys', 'user text', {}, { images: [] });
    expect(lastCall().prompt).toBe('user text');
    expect('messages' in lastCall()).toBe(false);
  });

  it('带图片：改用 messages，文字在前、图片在后，system 与 providerOptions 照旧', async () => {
    const data = new Uint8Array([1, 2, 3]);
    await generateStructuredOutput('ingest:image-check', Schema, 'sys', 'spec text', {}, {
      images: [{ data, mediaType: 'image/jpeg' }],
    });
    const args = lastCall();
    expect('prompt' in args).toBe(false);
    expect(args.system).toBe('sys');
    expect(args.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'spec text' },
          { type: 'image', image: data, mediaType: 'image/jpeg' },
        ],
      },
    ]);
    expect((args.providerOptions as { openai?: { store?: boolean } }).openai?.store).toBe(false);
  });
});

describe('generateStructuredOutput 的 onUsage（评审 I-2：核查 token 计入任务预算）', () => {
  it('成功后把本次用量交给 onUsage', async () => {
    mocks.streamObject.mockReturnValue(streamObjectResultStub({ object: { ok: true }, usage: { inputTokens: 1500, outputTokens: 200 } }));
    const onUsage = vi.fn();
    await generateStructuredOutput('lint', Schema, 'sys', 'u', {}, { onUsage });
    expect(onUsage).toHaveBeenCalledWith({ inputTokens: 1500, outputTokens: 200 });
  });
});

describe('isImageCheckConfigured —— 核查路由必须显式配置', () => {
  it('tasks 里没有该路由时为 false（即使 defaults 能解析出模型）', () => {
    expect(isImageCheckConfigured()).toBe(false);
  });

  it('tasks 里配置了该路由时为 true', () => {
    mocks.tasks = { [IMAGE_CHECK_TASK]: { profile: 'openai', model: 'gpt-6.2-sol' } };
    expect(isImageCheckConfigured()).toBe(true);
  });

  it('路由名固定为 ingest:image-check', () => {
    expect(IMAGE_CHECK_TASK).toBe('ingest:image-check');
  });
});
