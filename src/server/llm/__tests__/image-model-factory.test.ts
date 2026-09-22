import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getImageModel,
  resetProviderFactoryCache,
  stripImageResponseFormat,
} from '../provider-factory';
import type { ResolvedTaskRoute } from '../config-schema';

function route(overrides: Partial<ResolvedTaskRoute> = {}): ResolvedTaskRoute {
  return {
    task: 'ingest:image',
    profileName: 'openai-image',
    provider: { provider: 'openai', apiKeyEnv: 'OPENAI_API_IMAGE_KEY' },
    model: 'gpt-image-2.5',
    logLabel: 'openai-image/gpt-image-2.5',
    ...overrides,
  } as ResolvedTaskRoute;
}

afterEach(() => {
  resetProviderFactoryCache();
  delete process.env.OPENAI_API_IMAGE_KEY;
});

describe('getImageModel', () => {
  it('openai profile → 返回 OpenAI 图片模型（走 /images/generations 而非 chat）', () => {
    process.env.OPENAI_API_IMAGE_KEY = 'test-key';
    const model = getImageModel(route());
    expect(model.modelId).toBe('gpt-image-2.5');
    expect(model.provider).toMatch(/openai/);
  });

  it('非 openai profile → 抛错并指出应配置到 openai profile', () => {
    expect(() => getImageModel(route({
      profileName: 'google',
      provider: { provider: 'google', apiKeyEnv: 'GOOGLE_API_KEY' },
      model: 'gemini-3.1-flash-image',
    }))).toThrow(/does not support image generation/i);
  });

  it('缺 API key 时按既有 requireApiKey 语义报错', () => {
    expect(() => getImageModel(route())).toThrow(/OPENAI_API_IMAGE_KEY/);
  });

  it('返回的模型真的经过 fetch 补丁：gpt-image-* 请求体不带 response_format', async () => {
    process.env.OPENAI_API_IMAGE_KEY = 'test-key';
    const captured: string[] = [];
    const stubFetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
      captured.push(String(init?.body));
      return new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'AQ==' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', stubFetch);
    try {
      const model = getImageModel(route());
      await model.doGenerate({
        prompt: 'x', n: 1, size: '1024x1024', aspectRatio: undefined, seed: undefined,
        providerOptions: {}, headers: undefined, abortSignal: undefined,
      });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(captured).toHaveLength(1);
    const body = JSON.parse(captured[0]);
    expect(body.model).toBe('gpt-image-2.5');
    expect(body).not.toHaveProperty('response_format');
  });
});

/**
 * @ai-sdk/openai 只对它认识的 gpt-image-* 型号省略 response_format；gpt-image-2.5
 * 不在其内置清单里，SDK 会补 `response_format: "b64_json"`，而 gpt-image 系列的
 * /images/generations 会以 "Unknown parameter" 拒绝该字段。请求侧剥掉它。
 */
describe('stripImageResponseFormat', () => {
  it('gpt-image-* 请求体带 response_format → 剥掉', () => {
    const out = stripImageResponseFormat(JSON.stringify({ model: 'gpt-image-2.5', prompt: 'x', response_format: 'b64_json' }));
    expect(out).toBe(JSON.stringify({ model: 'gpt-image-2.5', prompt: 'x' }));
  });

  it('dall-e 型号需要 response_format → 不改写', () => {
    expect(stripImageResponseFormat(JSON.stringify({ model: 'dall-e-3', prompt: 'x', response_format: 'b64_json' }))).toBeNull();
  });

  it('无 response_format / 非 JSON → 不改写', () => {
    expect(stripImageResponseFormat(JSON.stringify({ model: 'gpt-image-2.5', prompt: 'x' }))).toBeNull();
    expect(stripImageResponseFormat('not json')).toBeNull();
  });
});
