import { createAnthropic } from '@ai-sdk/anthropic';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createMistral } from '@ai-sdk/mistral';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createXai } from '@ai-sdk/xai';
import { wrapLanguageModel, type EmbeddingModel, type ImageModel } from 'ai';
import type { LanguageModelV2 } from '@ai-sdk/provider';
import { isOAuthProvider, type ApiProfile, type LLMProviderProfile, type ResolvedTaskRoute } from './config-schema';
import { oauthErrors, oauthTransport } from './oauth-client';
import { profileApiKey } from './model-api-key';
import { createCliModel, type CliHooks } from './cli-model';
import { LLMConfigError, LLMProviderError } from './errors';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type LanguageModelFactory = (modelId: string, timeoutMs: number, hooks?: CliHooks) => LanguageModelV2;

// ---------------------------------------------------------------------------
// Provider instance cache (keyed by profile name)
// ---------------------------------------------------------------------------

const factoryCache = new Map<string, { profile: LLMProviderProfile; factory: LanguageModelFactory }>();

export function resetProviderFactoryCache(): void {
  factoryCache.clear();
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Create (or retrieve cached) LanguageModel for a resolved task route. */
export function getLanguageModel(route: ResolvedTaskRoute, hooks?: CliHooks): LanguageModelV2 {
  if (isOAuthProvider(route.provider.provider) && ['embedding', 'ingest:image', 'ingest:image-check'].includes(route.task)) {
    throw new LLMProviderError('模型 OAuth 连接仅支持文本任务。');
  }
  const factory = getOrCreateFactory(route.profileName, route.provider);
  return factory(route.model, route.timeoutMs, hooks);
}

/**
 * 取 embedding 模型。仅 OpenAI 家族（openai / openai-compatible / ollama）支持；
 * 其余 provider 抛错（embedding 应配到这些 profile）。
 */
export function getEmbeddingModel(route: ResolvedTaskRoute): Exclude<EmbeddingModel<string>, string> {
  const profile = route.provider;
  switch (profile.provider) {
    case 'openai': {
      const p = createOpenAI({
        apiKey: requireApiKey(route.profileName, profile),
        baseURL: sdkBaseURL(profile),
      });
      return p.textEmbeddingModel(route.model);
    }
    case 'ollama': {
      const p = createOpenAICompatible({
        name: 'ollama',
        apiKey: profileApiKey(route.profileName, profile) ?? 'ollama',
        baseURL: ensureV1(profile.baseURL),
      });
      return p.textEmbeddingModel(route.model);
    }
    case 'openai-compatible': {
      const p = createOpenAICompatible({
        name: profile.name,
        apiKey: profileApiKey(route.profileName, profile),
        baseURL: profile.baseURL,
        headers: profile.headers,
      });
      return p.textEmbeddingModel(route.model);
    }
    default:
      throw new LLMProviderError(
        `Provider "${profile.provider}" does not support embeddings; configure tasks.embedding to an openai / openai-compatible / ollama profile`,
      );
  }
}

/** 支持 `generateImage` 路径的 provider（Gemini image 走 generateText 老路径，不在此列）。 */
export const IMAGE_MODEL_PROVIDERS = ['openai', 'google', 'xai', 'openai-compatible'] as const;

/**
 * 取图片生成模型（`generateImage` 路径）。openai / openai-compatible → `/images/generations`
 * （带 gpt-image 剥 `response_format` 的 fetch 补丁）；google → Imagen predict 接口；
 * xai → grok image。其余 provider 抛错并列出四家。
 * 不走 factoryCache：缓存里存的是 LanguageModel 工厂，图片模型与之形状不同，且只有
 * 一个调用点，无需复用。
 */
export function getImageModel(route: ResolvedTaskRoute): Exclude<ImageModel, string> {
  const profile = route.provider;
  switch (profile.provider) {
    case 'openai': {
      const p = createOpenAI({
        apiKey: requireApiKey(route.profileName, profile),
        baseURL: sdkBaseURL(profile),
        fetch: createOpenAIImageCompatFetch(),
      });
      return p.image(route.model);
    }
    case 'google': {
      const p = createGoogleGenerativeAI({
        apiKey: requireApiKey(route.profileName, profile),
        baseURL: profile.baseURL,
      });
      return p.image(route.model);
    }
    case 'xai': {
      const p = createXai({
        apiKey: requireApiKey(route.profileName, profile),
        baseURL: profile.baseURL,
      });
      return p.image(route.model);
    }
    case 'openai-compatible': {
      const p = createOpenAICompatible({
        name: profile.name,
        apiKey: profileApiKey(route.profileName, profile),
        baseURL: profile.baseURL,
        headers: profile.headers,
        fetch: createOpenAIImageCompatFetch(),
      });
      return p.imageModel(route.model);
    }
    default:
      throw new LLMProviderError(
        `Provider "${profile.provider}" (profile "${route.profileName}") does not support image generation; ` +
          `configure tasks["ingest:image"] to one of: ${IMAGE_MODEL_PROVIDERS.join(', ')}`,
      );
  }
}

// ---------------------------------------------------------------------------
// Factory creation
// ---------------------------------------------------------------------------

function getOrCreateFactory(
  profileName: string,
  profile: LLMProviderProfile,
): LanguageModelFactory {
  // 页面密钥的解密文件可独立于配置变化，不能让 SDK 工厂长期持有旧明文。
  if ('apiConnection' in profile && profile.apiConnection?.encryptedKey) {
    return buildFactory(profileName, profile);
  }
  const cached = factoryCache.get(profileName);
  if (cached?.profile === profile) return cached.factory;

  const factory = buildFactory(profileName, profile);
  factoryCache.set(profileName, { profile, factory });
  return factory;
}

function buildFactory(
  profileName: string,
  profile: LLMProviderProfile,
): LanguageModelFactory {
  try {
    switch (profile.provider) {
      case 'google-cloud-oauth':
      case 'openrouter-oauth':
      case 'huggingface-oauth': {
        const p = createOpenAICompatible({
          name: profile.provider,
          includeUsage: true,
          supportsStructuredOutputs: true,
          ...oauthTransport(profile.provider),
        });
        return (id) => wrapLanguageModel({ model: p.chatModel(id), middleware: oauthErrors });
      }

      case 'codex-cli':
      case 'antigravity-cli':
      case 'github-copilot-cli':
      case 'pi-cli':
      case 'qwen-code':
      case 'opencode-cli':
      case 'claude-code':
        return (id, timeoutMs, hooks) => createCliModel(
          profile.provider, id, timeoutMs, hooks, profile.provider === 'codex-cli' ? profile.auth : undefined,
        );

      case 'anthropic': {
        const p = createAnthropic({
          apiKey: requireApiKey(profileName, profile),
          baseURL: sdkBaseURL(profile),
          // 兼容代理（如 packyapi / taluna）的 Anthropic 端点：请求侧补显式
          // stream:false（非流式调用缺失该字段会被中转拒绝），响应侧给缺
          // signature 的 thinking 块补占位值（否则被 @ai-sdk/anthropic 响应
          // schema 拒绝）。
          fetch: createAnthropicCompatRepairFetch(),
        });
        return (id) => p(id);
      }

      case 'openai': {
        const p = createOpenAI({
          apiKey: requireApiKey(profileName, profile),
          baseURL: sdkBaseURL(profile),
        });
        return (id) => p(id);
      }

      case 'google': {
        const p = createGoogleGenerativeAI({
          apiKey: requireApiKey(profileName, profile),
          baseURL: profile.baseURL,
        });
        return (id) => p(id);
      }

      case 'deepseek': {
        const p = createDeepSeek({
          apiKey: requireApiKey(profileName, profile),
          baseURL: profile.baseURL,
        });
        return (id) => p(id);
      }

      case 'mistral': {
        const p = createMistral({
          apiKey: requireApiKey(profileName, profile),
          baseURL: profile.baseURL,
        });
        return (id) => p(id);
      }

      case 'xai': {
        const p = createXai({
          apiKey: requireApiKey(profileName, profile),
          baseURL: profile.baseURL,
        });
        return (id) => p(id);
      }

      case 'ollama': {
        const p = createOpenAICompatible({
          name: 'ollama',
          apiKey: profileApiKey(profileName, profile) ?? 'ollama',
          baseURL: ensureV1(profile.baseURL),
        });
        return (id) => p.chatModel(id);
      }

      case 'openai-compatible': {
        const p = createOpenAICompatible({
          name: profile.name,
          apiKey: profileApiKey(profileName, profile),
          baseURL: profile.baseURL,
          headers: profile.headers,
        });
        return (id) => p.chatModel(id);
      }

      default: {
        const _exhaustive: never = profile;
        throw new LLMProviderError(
          `Unsupported provider: ${JSON.stringify(_exhaustive)}`,
        );
      }
    }
  } catch (err) {
    if (err instanceof LLMConfigError || err instanceof LLMProviderError) {
      throw err;
    }
    throw new LLMProviderError(
      `Failed to initialize provider profile "${profileName}" (${profile.provider}). ` +
        `Check your llm-config.json and .env settings.`,
      err,
    );
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * 修复 Anthropic 兼容代理（如 packyapi）的非流式响应：其 `thinking` 内容块缺少
 * `signature` 字段，而 @ai-sdk/anthropic 的响应 schema 要求 `signature` 为必填 string，
 * 否则整个响应在 SDK 校验层被拒（AI_APICallError: Invalid JSON response），工具调用
 * 也随之失败。这里给缺失 signature 的 thinking 块补占位空串使响应过校验；仅在缺失时
 * 改写（真 Anthropic 自带 signature → no-op）。流式响应（text/event-stream）原样透传。
 */
function createAnthropicCompatRepairFetch(baseFetch: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    // 请求侧：非流式 messages 请求缺 stream 字段时补显式 stream:false
    //（taluna 中转硬性要求；官方 API 对多余的 stream:false 无感知，安全）。
    if (init && typeof init.body === 'string') {
      const patched = ensureExplicitStreamFlag(init.body);
      if (patched !== null) init = { ...init, body: patched };
    }
    const res = await baseFetch(input, init);
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) return res; // SSE 流式透传

    // 读副本探测，原 res 不消费——绝大多数响应（无 thinking 块）原样透传，零开销/零回归。
    const raw = await res.clone().text();
    if (!raw.includes('"thinking"')) return res;
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return res;
    }
    if (!injectMissingThinkingSignatures(body)) return res;
    return rebuildJsonResponse(JSON.stringify(body), res);
  };
}

/**
 * OpenAI 图片端点兼容：@ai-sdk/openai 只对它内置清单里的 gpt-image-* 型号省略
 * `response_format`（该系列固定返回 b64_json，收到这个字段会报 Unknown parameter）；
 * 清单之外的新型号（如 gpt-image-2.5）SDK 仍会补 `response_format: "b64_json"`。
 * 这里在请求侧按型号前缀剥掉它；dall-e 系列需要该字段，原样透传。
 */
function createOpenAIImageCompatFetch(baseFetch: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    if (init && typeof init.body === 'string') {
      const patched = stripImageResponseFormat(init.body);
      if (patched !== null) init = { ...init, body: patched };
    }
    return baseFetch(input, init);
  };
}

/**
 * gpt-image-* 请求体带 `response_format` 时剥掉并返回改写后的 body 文本；
 * 其他型号、无该字段或 body 不是 JSON 对象时返回 null（不改写）。
 */
export function stripImageResponseFormat(bodyText: string): string | null {
  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return null;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const { model, response_format: responseFormat, ...rest } = body as Record<string, unknown>;
  if (typeof model !== 'string' || !model.startsWith('gpt-image-')) return null;
  if (responseFormat === undefined) return null;
  return JSON.stringify({ model, ...rest });
}

/**
 * 请求体缺失 `stream` 字段时补 `stream:false`，返回改写后的 body 文本；
 * 已显式携带 stream（true/false）或 body 不是 JSON 对象时返回 null（不改写）。
 * 背景：taluna 等中转要求非流式 messages 请求显式 stream:false，而 AI SDK
 * 的 generateObject/generateText 非流式调用不带该字段。
 */
export function ensureExplicitStreamFlag(bodyText: string): string | null {
  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return null;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  if ('stream' in body) return null;
  return JSON.stringify({ ...body, stream: false });
}

/** 给响应 body 里所有缺失 signature 的 thinking 块补空串；返回是否改动过。 */
export function injectMissingThinkingSignatures(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  const content = (body as { content?: unknown }).content;
  if (!Array.isArray(content)) return false;
  let mutated = false;
  for (const block of content) {
    if (
      block &&
      typeof block === 'object' &&
      (block as { type?: unknown }).type === 'thinking' &&
      typeof (block as { signature?: unknown }).signature !== 'string'
    ) {
      (block as { signature: string }).signature = '';
      mutated = true;
    }
  }
  return mutated;
}

/** 用改写后的 body 文本重建 Response，保留状态码，去掉失真的 content-length。 */
function rebuildJsonResponse(bodyText: string, original: Response): Response {
  const headers = new Headers(original.headers);
  headers.delete('content-length');
  return new Response(bodyText, {
    status: original.status,
    statusText: original.statusText,
    headers,
  });
}

// 这两个 SDK 会在地址缺省时读取进程环境。页面的空地址固定代表对应的官方端点，
// 仅手写连接沿用 SDK 的环境变量约定。显式地址始终优先。
function sdkBaseURL(profile: ApiProfile) {
  if (profile.apiConnection && !profile.baseURL) {
    if (profile.provider === 'openai') return 'https://api.openai.com/v1';
    if (profile.provider === 'anthropic') return 'https://api.anthropic.com/v1';
  }
  return profile.baseURL;
}

function requireApiKey(profileName: string, profile: ApiProfile): string {
  const value = profileApiKey(profileName, profile);
  if (value) return value;
  if (profile.apiConnection) throw new LLMConfigError('请在模型连接中填写 API Key。');
  const envName = profile.apiKeyEnv;
  if (!envName) {
    throw new LLMConfigError(
      `Provider profile "${profileName}" requires "apiKeyEnv" but none was configured in llm-config.json.`,
    );
  }
  throw new LLMConfigError(
    `Missing credentials for provider profile "${profileName}". ` +
      `Environment variable "${envName}" is not set.\n` +
      `Fix: Add ${envName}=your_api_key to your .env file and restart.`,
  );
}

function ensureV1(baseURL: string): string {
  const normalized = baseURL.replace(/\/+$/, '');
  return normalized.endsWith('/v1') ? normalized : `${normalized}/v1`;
}
