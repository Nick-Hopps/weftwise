import { describe, it, expect } from 'vitest';
import { createOpenAI } from '@ai-sdk/openai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { streamText, tool, stepCountIs } from 'ai';
import { z } from 'zod';
import { withProviderDefaults } from '../provider-registry';
import type { ResolvedTaskRoute, LLMProviderProfile } from '../config-schema';

/**
 * 工具循环第二轮的**线上请求形状**（spec 2026-09-11-provider-defaults-openai-stateless-tools）。
 *
 * 这里刻意不 mock SDK，而是用真实的 OpenAIResponsesLanguageModel / AnthropicMessagesLanguageModel
 * 配捕获式 fetch 断言最终 body/header：本次故障的根因发生在 SDK 内部的 prompt → input 转换里
 *（store=true 时 function_call 被换成 item_reference），mock 掉 SDK 就等于把要锁的东西一起
 * mock 掉了。捕获后即抛，不产生任何网络请求。
 */

const CAPTURED = '__CAPTURED__';

/** Responses API 请求体里我们关心的部分（其余字段不参与断言）。 */
interface CapturedBody {
  input: Array<{ type?: string; call_id?: string }>;
  store?: boolean;
}

interface Sink {
  body?: CapturedBody;
  headers?: Record<string, string>;
}

function capturingFetch(sink: Sink): typeof fetch {
  return (async (_url: string | URL | Request, init?: RequestInit) => {
    sink.body = JSON.parse(String(init?.body)) as CapturedBody;
    sink.headers = init?.headers as Record<string, string> | undefined;
    throw new Error(CAPTURED);
  }) as unknown as typeof fetch;
}

/** input 里各条目的 type 列表——本文件全部形状断言的共同基础。 */
function inputKinds(body: CapturedBody | undefined): string[] {
  return (body?.input ?? []).map((i) => i.type ?? '');
}

function routeOf(
  provider: LLMProviderProfile['provider'],
  providerOptions?: ResolvedTaskRoute['providerOptions'],
): ResolvedTaskRoute {
  return {
    task: 'ingest:planner',
    profileName: provider,
    provider: { provider, apiKeyEnv: 'X_API_KEY' } as LLMProviderProfile,
    model: 'm',
    maxTokens: 1024,
    timeoutMs: 1000,
    providerOptions,
  } as ResolvedTaskRoute;
}

const TOOLS = {
  'wiki.read': tool({
    description: 'read a page',
    inputSchema: z.object({ slug: z.string() }),
    execute: async () => 'content',
  }),
};

/** planner 的真实形态：上一轮模型调了 wiki.read，这一轮要把结果回填。 */
const MESSAGES_WITH_TOOL_ROUNDTRIP = [
  { role: 'user' as const, content: 'plan it' },
  {
    role: 'assistant' as const,
    content: [
      {
        type: 'tool-call' as const,
        toolCallId: 'call_abc',
        toolName: 'wiki.read',
        input: { slug: 'matrix' },
        // 上一轮响应带回来的 item id —— store=true 时 SDK 就是靠它换成 item_reference 的
        providerOptions: { openai: { itemId: 'fc_xyz' } },
      },
    ],
  },
  {
    role: 'tool' as const,
    content: [
      {
        type: 'tool-result' as const,
        toolCallId: 'call_abc',
        toolName: 'wiki.read',
        output: { type: 'text' as const, value: 'content' },
      },
    ],
  },
];

async function captureOpenAIRequest(providerOptions: ResolvedTaskRoute['providerOptions']) {
  const sink: Sink = {};
  const p = createOpenAI({ apiKey: 'sk-test', baseURL: 'http://127.0.0.1:1/v1', fetch: capturingFetch(sink) });
  try {
    const r = streamText({
      model: p('gpt-6-astra'),
      tools: TOOLS,
      stopWhen: stepCountIs(4),
      providerOptions,
      messages: MESSAGES_WITH_TOOL_ROUNDTRIP,
    });
    for await (const _ of r.fullStream) { /* drain */ }
  } catch { /* 捕获后即抛，预期 */ }
  return sink;
}

describe('openai Responses 工具循环 —— 第二轮必须内联 function_call', () => {
  it('不注入默认时会发出 item_reference（故障形状，作为对照）', async () => {
    const { body } = await captureOpenAIRequest(undefined);
    const kinds = inputKinds(body);

    // 这正是被代理整单 400 的形状：
    // "function_call_output requires item_reference ids matching each call_id on HTTP requests"
    expect(kinds).toContain('item_reference');
    expect(kinds).not.toContain('function_call');
    expect(body?.store).toBeUndefined();
  });

  it('注入 withProviderDefaults 后内联 function_call、不含 item_reference', async () => {
    const { body } = await captureOpenAIRequest(
      withProviderDefaults(routeOf('openai'), { structured: false }),
    );
    const kinds = inputKinds(body);

    expect(kinds).toContain('function_call');
    expect(kinds).not.toContain('item_reference');
    expect(body?.store).toBe(false);
  });

  it('function_call_output 与 function_call 的 call_id 配对出现在同一 input 里', async () => {
    const { body } = await captureOpenAIRequest(
      withProviderDefaults(routeOf('openai'), { structured: false }),
    );
    const call = body?.input.find((i) => i.type === 'function_call');
    const output = body?.input.find((i) => i.type === 'function_call_output');

    // 代理正是因为解析不出与 output 配对的 call 才 400 的
    expect(call?.call_id).toBe('call_abc');
    expect(output?.call_id).toBe('call_abc');
  });

  it('显式配置 store:true 时仍按配置走（逃生舱不被默认吃掉）', async () => {
    const { body } = await captureOpenAIRequest(
      withProviderDefaults(routeOf('openai', { openai: { store: true } }), { structured: false }),
    );
    expect(body?.store).toBe(true);
    expect(inputKinds(body)).toContain('item_reference');
  });
});

describe('anthropic 纯文本路径 —— 不得多带 structured-outputs beta', () => {
  async function captureAnthropicRequest(providerOptions: ResolvedTaskRoute['providerOptions']) {
    const sink: Sink = {};
    const p = createAnthropic({ apiKey: 'sk-test', baseURL: 'http://127.0.0.1:1/v1', fetch: capturingFetch(sink) });
    try {
      const r = streamText({
        model: p('claude-sonnet-5'),
        tools: TOOLS,
        stopWhen: stepCountIs(2),
        providerOptions,
        messages: [{ role: 'user', content: 'plan it' }],
      });
      for await (const _ of r.fullStream) { /* drain */ }
    } catch { /* 预期 */ }
    return sink;
  }

  it('structured:false 时请求头不含 structured-outputs beta', async () => {
    const { headers } = await captureAnthropicRequest(
      withProviderDefaults(routeOf('anthropic'), { structured: false }),
    );
    // @ai-sdk/anthropic dist:2534 的 betas.add 不受 responseFormat 约束——
    // 无差别注入会给这条现在正常的路径凭空加一个中转未必认的 header。
    expect(String(headers?.['anthropic-beta'] ?? '')).not.toContain('structured-outputs');
  });

  it('structured:true 时该 beta 仍在（证明不是把功能删没了）', async () => {
    const { headers } = await captureAnthropicRequest(
      withProviderDefaults(routeOf('anthropic'), { structured: true }),
    );
    expect(String(headers?.['anthropic-beta'] ?? '')).toContain('structured-outputs');
  });
});
