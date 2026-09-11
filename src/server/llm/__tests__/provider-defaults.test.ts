import { describe, it, expect } from 'vitest';
import { withProviderDefaults } from '../provider-registry';
import type { ResolvedTaskRoute, LLMProviderProfile } from '../config-schema';

/**
 * providerOptions 的 provider 级默认注入（spec 2026-09-11-provider-defaults-openai-stateless-tools）。
 *
 * 两条默认的语义边界不同，这是本文件锁的核心：
 * - openai 的 `store: false`：**无条件**注入。Responses API 的 store 默认 true 会让 SDK
 *   在工具循环第二轮把 function_call 换成 item_reference，被不落库的中转整单 400。
 * - anthropic 的 `structuredOutputMode: 'auto'`：**仅结构化调用**注入。它会连带
 *   `betas.add("structured-outputs-2025-11-13")`（@ai-sdk/anthropic dist:2534，不受
 *   responseFormat 约束），无差别注入会给纯文本路径凭空加一个中转未必认的 beta header。
 *
 * `structured` 的判据是「SDK 层是否带 responseFormat json」，不是「业务上是否产出结构化
 * 结果」——runCombinedAttempt 靠合成 finish 工具产出结构化结果，但对 SDK 是纯文本调用。
 */

function profileOf(provider: LLMProviderProfile['provider']): LLMProviderProfile {
  switch (provider) {
    case 'openai-compatible':
      return { provider, name: 'custom', baseURL: 'http://x/v1' } as LLMProviderProfile;
    default:
      return { provider, apiKeyEnv: 'X_API_KEY' } as LLMProviderProfile;
  }
}

function routeOf(
  provider: LLMProviderProfile['provider'],
  providerOptions?: ResolvedTaskRoute['providerOptions'],
): ResolvedTaskRoute {
  return {
    task: 'ingest:planner',
    profileName: provider,
    provider: profileOf(provider),
    model: 'm',
    maxTokens: 1024,
    timeoutMs: 1000,
    providerOptions,
  } as ResolvedTaskRoute;
}

describe('withProviderDefaults — openai store:false（无条件）', () => {
  it('structured: true 时注入 store:false', () => {
    const out = withProviderDefaults(routeOf('openai'), { structured: true });
    expect(out?.openai?.store).toBe(false);
  });

  it('structured: false 时同样注入 store:false', () => {
    const out = withProviderDefaults(routeOf('openai'), { structured: false });
    expect(out?.openai?.store).toBe(false);
  });

  it('不给 openai 注入 anthropic 的字段', () => {
    const out = withProviderDefaults(routeOf('openai'), { structured: true });
    expect(out?.anthropic).toBeUndefined();
  });

  it('保留同 namespace 下已有的其他字段', () => {
    const out = withProviderDefaults(
      routeOf('openai', { openai: { reasoningEffort: 'high' } }),
      { structured: false },
    );
    expect(out?.openai).toMatchObject({ reasoningEffort: 'high', store: false });
  });
});

describe('withProviderDefaults — anthropic structuredOutputMode（仅结构化）', () => {
  it('structured: true 时注入 auto', () => {
    const out = withProviderDefaults(routeOf('anthropic'), { structured: true });
    expect(out?.anthropic?.structuredOutputMode).toBe('auto');
  });

  it('structured: false 时不注入（纯文本路径不得多带 beta header）', () => {
    const out = withProviderDefaults(routeOf('anthropic'), { structured: false });
    expect(out?.anthropic?.structuredOutputMode).toBeUndefined();
  });

  it('structured: false 且本无 providerOptions 时原样返回 undefined', () => {
    const out = withProviderDefaults(routeOf('anthropic'), { structured: false });
    expect(out).toBeUndefined();
  });
});

describe('withProviderDefaults — 显式配置优先', () => {
  it('显式 store:true 不被 openai 默认覆盖', () => {
    const out = withProviderDefaults(
      routeOf('openai', { openai: { store: true } }),
      { structured: false },
    );
    expect(out?.openai?.store).toBe(true);
  });

  it('显式 structuredOutputMode 不被 anthropic 默认覆盖', () => {
    const out = withProviderDefaults(
      routeOf('anthropic', { anthropic: { structuredOutputMode: 'jsonTool' } }),
      { structured: true },
    );
    expect(out?.anthropic?.structuredOutputMode).toBe('jsonTool');
  });
});

describe('withProviderDefaults — 其余 provider 原样返回', () => {
  it.each(['openai-compatible', 'deepseek', 'google', 'mistral', 'xai', 'ollama'] as const)(
    '%s 不被注入任何默认',
    (provider) => {
      const route = routeOf(provider, { custom: { a: 1 } });
      expect(withProviderDefaults(route, { structured: true })).toEqual(route.providerOptions);
      expect(withProviderDefaults(route, { structured: false })).toEqual(route.providerOptions);
    },
  );

  it('openai-compatible 明确不注入 store —— 它走 Chat Completions，无 item_reference 概念', () => {
    const out = withProviderDefaults(routeOf('openai-compatible'), { structured: false });
    expect(out?.openai).toBeUndefined();
  });
});
