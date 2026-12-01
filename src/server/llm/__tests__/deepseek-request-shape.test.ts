import { describe, it, expect } from 'vitest';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { streamText, type JSONValue, type ModelMessage } from 'ai';

/**
 * deepseek 的**线上请求形状**：锁两条依赖 `@ai-sdk/deepseek` 版本的行为。
 *
 * 1. 图片输入必须真的发出去。1.0.45 拼 user 消息时只取文本 part，图片被丢弃且只发一条
 *    warning、请求照常成功——模型没看到图，却会照着提示词里的描述作答，形同静默放行
 *   （2026-12-01 探测「让模型核对配图」时踩到）。图片输入自 1.0.51 起支持。
 * 2. `llm-config.json` 里用到的 `deepseek.reasoningEffort: "low"` 必须原样落到请求体。
 *    1.0.53 起 SDK 会把 `medium` / `xhigh` 映射成 DeepSeek 的规范值并告警，`low` 不在映射之列；
 *    这条断言守住「现有配置升级后语义不变」。
 *
 * 与 `responses-tool-loop-shape.test.ts` 同一手法：真实 provider model + 捕获式 fetch，
 * 捕获后即抛，不产生任何网络请求。
 */

const CAPTURED = '__CAPTURED__';

interface CapturedBody {
  messages: Array<{ role: string; content: unknown }>;
  reasoning_effort?: string;
}

async function captureRequest(args: {
  messages: ModelMessage[];
  providerOptions?: Record<string, Record<string, JSONValue>>;
}): Promise<CapturedBody | undefined> {
  let body: CapturedBody | undefined;
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    body = JSON.parse(String(init?.body)) as CapturedBody;
    throw new Error(CAPTURED);
  }) as unknown as typeof fetch;
  const p = createDeepSeek({ apiKey: 'sk-test', baseURL: 'http://127.0.0.1:1', fetch: fetchImpl });
  try {
    const r = streamText({ model: p('deepseek-flash'), maxRetries: 0, onError: () => {}, ...args });
    for await (const part of r.fullStream) void part; // drain
  } catch { /* 捕获后即抛，预期 */ }
  return body;
}

/** 1x1 透明 PNG。 */
const PNG_1PX = Uint8Array.from(
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'),
);

describe('deepseek 请求形状', () => {
  it('user 消息里的图片以 image_url data URL 发出，不被丢弃', async () => {
    const body = await captureRequest({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: '图里有几个圆点？' },
            { type: 'image', image: PNG_1PX, mediaType: 'image/png' },
          ],
        },
      ],
    });

    const content = body?.messages.at(-1)?.content;
    expect(Array.isArray(content)).toBe(true);
    const parts = content as Array<{ type: string; text?: string; image_url?: { url: string } }>;
    expect(parts.map((p) => p.type)).toEqual(['text', 'image_url']);
    expect(parts[1].image_url?.url.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('纯文本 user 消息仍以字符串发出', async () => {
    const body = await captureRequest({ messages: [{ role: 'user', content: 'hi' }] });
    expect(body?.messages.at(-1)).toMatchObject({ role: 'user', content: 'hi' });
  });

  it('reasoningEffort: "low" 原样落到 reasoning_effort', async () => {
    const body = await captureRequest({
      messages: [{ role: 'user', content: 'hi' }],
      providerOptions: { deepseek: { reasoningEffort: 'low' } },
    });
    expect(body?.reasoning_effort).toBe('low');
  });
});
