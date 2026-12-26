import { createHash } from 'node:crypto';
import type { LanguageModelV2StreamPart } from '@ai-sdk/provider';
import { APICallError, type LanguageModelMiddleware } from 'ai';
import { z } from 'zod';
import type { ModelOAuthProvider, ModelOAuthStatus } from '@/lib/contracts';
import { readCredential, refreshCredential, UnreadableCredential, type OAuthCredential } from './oauth-store';
import { LLMProviderError } from './errors';

const cloudScope = 'https://www.googleapis.com/auth/cloud-platform';
const predict = 'aiplatform.endpoints.predict';
const secret = z.string().min(1).max(16384).regex(/^\S+$/);
const tokenSchema = z.object({
  access_token: secret,
  token_type: z.string().regex(/^bearer$/i),
  refresh_token: secret.optional(),
  expires_in: z.number().int().positive().optional(),
  scope: z.string().optional(),
});

function oauthConfig(provider: ModelOAuthProvider) {
  if (provider === 'openrouter-oauth') {
    return { binding: provider, baseURL: 'https://openrouter.ai/api/v1' };
  }
  const google = provider === 'google-cloud-oauth';
  const id = (google ? process.env.GOOGLE_OAUTH_CLIENT_ID : process.env.HF_OAUTH_CLIENT_ID)?.trim();
  const clientSecret = (google ? process.env.GOOGLE_OAUTH_CLIENT_SECRET : process.env.HF_OAUTH_CLIENT_SECRET)?.trim();
  const project = google ? process.env.GOOGLE_CLOUD_PROJECT?.trim() : undefined;
  if (!id || (google && (!clientSecret || !project || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(project)))) return;
  return {
    id, clientSecret, project,
    // 变更客户端或计费项目必须重新连接，不能把旧授权静默移到新项目。
    binding: JSON.stringify([provider, id, project]),
    baseURL: google
      ? 'https://aiplatform.googleapis.com/v1/projects/' + project + '/locations/global/endpoints/openapi'
      : 'https://router.huggingface.co/v1',
  };
}

// 读设置和保存路由共用本地判定。只有显式验证或换码时才联网检查授权。
export function oauthAvailability(provider: ModelOAuthProvider): Pick<ModelOAuthStatus, 'state' | 'stored'> {
  try {
    const config = oauthConfig(provider);
    const value = readCredential(provider);
    if (!config) return { state: 'unconfigured', stored: !!value };
    if (!value) return { state: 'signedOut', stored: false };
    const expired = !value.token || value.binding !== config.binding ||
      (value.expires && value.expires <= Date.now() && !value.refresh);
    return { state: expired ? 'expired' : 'saved', stored: true };
  } catch (error) {
    return { state: 'error', stored: error instanceof UnreadableCredential };
  }
}

type Config = NonNullable<ReturnType<typeof oauthConfig>>;

function configured(provider: ModelOAuthProvider) {
  const config = oauthConfig(provider);
  if (!config) throw new Error('unconfigured');
  return config;
}

export function authorizationUrl(provider: ModelOAuthProvider, callback: string, state: string, verifier: string) {
  const config = configured(provider);
  const google = provider === 'google-cloud-oauth';
  const router = provider === 'openrouter-oauth';
  const url = new URL(router ? 'https://openrouter.ai/auth' : google
    ? 'https://accounts.google.com/o/oauth2/v2/auth' : 'https://huggingface.co/oauth/authorize');
  url.search = new URLSearchParams({
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    ...(router ? { callback_url: callback, key_label: 'Weftwise' } : {
      client_id: config.id!, redirect_uri: callback, response_type: 'code',
      scope: google ? cloudScope : 'openid inference-api',
      ...(google ? { access_type: 'offline', prompt: 'consent' } : {}),
    }),
  }).toString();
  return { url: url.href, binding: config.binding };
}

class InvalidGrant extends Error {}

async function request(url: string, init: RequestInit): Promise<unknown> {
  const response = await fetch(url, {
    ...init, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    if (response.status === 400 && init.body instanceof URLSearchParams && init.body.get('grant_type') === 'refresh_token') {
      const result = await response.json().catch(() => null);
      if (result?.error === 'invalid_grant') throw new InvalidGrant();
    }
    throw new Error('verification');
  }
  return response.json();
}

async function tokens(config: Config, grant: Record<string, string>): Promise<OAuthCredential> {
  const google = !!config.project;
  const body = new URLSearchParams({ ...grant, client_id: config.id! });
  const headers = new Headers();
  if (google) body.set('client_secret', config.clientSecret!);
  else if (config.clientSecret) {
    headers.set('Authorization', 'Basic ' + Buffer.from(config.id + ':' + config.clientSecret).toString('base64'));
  }
  const result = tokenSchema.parse(await request(google
    ? 'https://oauth2.googleapis.com/token' : 'https://huggingface.co/oauth/token', { method: 'POST', body, headers }));
  // OAuth 只在实际授权范围与请求一致时允许省略 scope。
  if (result.scope !== undefined && !result.scope.split(/\s+/).includes(google ? cloudScope : 'inference-api')) {
    throw new Error('scope');
  }
  return {
    binding: config.binding,
    token: result.access_token,
    refresh: result.refresh_token ?? grant.refresh_token,
    expires: result.expires_in ? Date.now() + result.expires_in * 1000 : undefined,
  };
}

async function verify(provider: ModelOAuthProvider, config: Config, token: string) {
  const headers = { Authorization: 'Bearer ' + token };
  if (provider === 'google-cloud-oauth') {
    const result = await request('https://cloudresourcemanager.googleapis.com/v1/projects/' + config.project + ':testIamPermissions', {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ permissions: [predict] }),
    });
    if (!z.object({ permissions: z.array(z.string()) }).parse(result).permissions.includes(predict)) throw new Error('scope');
  } else if (provider === 'huggingface-oauth') {
    z.object({ sub: z.string().min(1) }).parse(await request('https://huggingface.co/oauth/userinfo', { headers }));
  } else {
    const { data } = z.object({ data: z.object({
      label: z.string().min(1), expires_at: z.string().nullish(),
    }) }).parse(await request(config.baseURL + '/key', { headers }));
    if (data.expires_at) {
      const expiry = Date.parse(data.expires_at);
      if (!(expiry > Date.now())) throw new Error('expired');
      return expiry;
    }
  }
}

export async function exchangeCode(
  provider: ModelOAuthProvider, binding: string, callback: string, code: string, verifier: string,
): Promise<OAuthCredential> {
  const config = configured(provider);
  if (binding !== config.binding) throw new Error('expired');
  if (provider === 'openrouter-oauth') {
    const { key } = z.object({ key: secret }).parse(await request(config.baseURL + '/auth/keys', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
    }));
    return { binding, token: key, expires: await verify(provider, config, key) };
  }
  const value = await tokens(config, {
    grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: callback,
  });
  await verify(provider, config, value.token);
  return value;
}

async function accessToken(provider: ModelOAuthProvider, config: Config) {
  const current = readCredential(provider);
  if (!current || current.binding !== config.binding) throw new Error('signedOut');
  const valid = (v: OAuthCredential) => !!v.token && (!v.expires || v.expires > Date.now() + (v.refresh ? 60_000 : 0));
  if (valid(current)) return current.token;
  if (!current.refresh) throw new Error('expired');
  const next = await refreshCredential(provider, async latest => {
    if (latest.binding !== config.binding) throw new Error('signedOut');
    if (valid(latest)) return latest;
    if (!latest.refresh) throw new Error('expired');
    try {
      return await tokens(config, { grant_type: 'refresh_token', refresh_token: latest.refresh });
    } catch (error) {
      if (!(error instanceof InvalidGrant)) throw error;
      // 仅在服务商确认授权失效后清掉令牌，保留过期记录供用户断开。
      return { binding: latest.binding, token: '', expires: Date.now() };
    }
  });
  if (!next.token) throw new Error('expired');
  return next.token;
}

export async function verifyOAuth(provider: ModelOAuthProvider) {
  const config = configured(provider);
  await verify(provider, config, await accessToken(provider, config));
}

// 供应商可能在 HTTP 200 中发送错误，SDK 解析异常也可能包含原文。
// 保留本地授权提示、中止语义和 SDK 重试判断，不带上游的消息、载荷或 cause。
function safeModelError(error: unknown) {
  if (error instanceof LLMProviderError) return error;
  if (error instanceof Error && error.name === 'AbortError') return new DOMException('Aborted', 'AbortError');
  const message = 'OAuth model request failed';
  if (!APICallError.isInstance(error)) return new LLMProviderError(message);
  const statusCode = error.statusCode && error.statusCode >= 400 ? error.statusCode : undefined;
  return new APICallError({
    message: statusCode ? message + ' (HTTP ' + statusCode + ')' : message,
    statusCode, isRetryable: error.isRetryable, url: '', requestBodyValues: undefined,
  });
}

// OpenRouter 的错误帧可同时包含 choices。兼容 SDK 按普通增量解析时会丢弃 error，
// 并把 finish_reason=error 归为 unknown。只在适配层检查原始帧，不向调用方转发。
function completionState(body: unknown) {
  if (!body || typeof body !== 'object') return;
  if ('error' in body && body.error != null) return 'error';
  if (!('choices' in body) || !Array.isArray(body.choices)) return;
  // 用量尾帧可能重复结束原因，不能用尾帧的 stop 覆盖此前的截断或过滤。
  let tools = false;
  for (const choice of body.choices) {
    const reason = choice?.finish_reason;
    if (reason === 'tool_calls' || reason === 'function_call') tools = true;
    else if (reason != null && reason !== 'stop') return 'error';
  }
  if (tools) return 'tools';
}

function completed(reason: string, parts: ReadonlyArray<{ type: string }>, expectsTools: boolean) {
  if (reason !== 'stop' && reason !== 'tool-calls') return false;
  // 旧式 function_call 可能只被映射为工具终态，却没有生成任何可执行调用。
  return (reason === 'stop' && !expectsTools) || parts.some(part => part.type === 'tool-call');
}

// 数次增量即可凑出合法的工具参数，但 SDK 可能在后续帧才收到报错。
// 等正常终态再交付工具，避免失败步执行工具甚至触发下一次计费调用。
function checkedCompletionStream(stream: ReadableStream<LanguageModelV2StreamPart>) {
  const reader = stream.getReader();
  const tools: LanguageModelV2StreamPart[] = [];
  let failed = false;
  let expectsTools = false;
  return new ReadableStream<LanguageModelV2StreamPart>({
    async pull(controller) {
      const fail = (cause?: unknown) => {
        if (!failed) controller.enqueue({ type: 'error', error: safeModelError(cause) });
        failed = true;
        tools.length = 0;
      };
      try {
        // 过滤原始帧时继续读，直到有可交付的事件。
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            fail();
            return controller.close();
          }
          if (value.type === 'finish') {
            // 未收到终帧时兼容 SDK 会在 EOF 合成 unknown，不能保存半截结果。
            if (!completed(value.finishReason, tools, expectsTools)) fail();
            for (const part of tools) controller.enqueue(part);
            controller.enqueue(failed ? { ...value, finishReason: 'error' } : value);
            controller.close();
            reader.releaseLock();
            return;
          }
          if (failed) continue;
          if (value.type === 'error') return fail(value.error);
          if (value.type === 'raw') {
            const state = completionState(value.rawValue);
            if (state === 'error') return fail();
            if (state === 'tools') expectsTools = true;
            continue;
          }
          if (value.type.startsWith('tool-')) {
            tools.push(value);
            continue;
          }
          return controller.enqueue(value);
        }
      } catch (error) { controller.error(safeModelError(error)); }
    },
    cancel: reason => reader.cancel(reason),
  });
}

export const oauthErrors: LanguageModelMiddleware = {
  async transformParams({ type, params }) {
    return type === 'stream' ? { ...params, includeRawChunks: true } : params;
  },
  async wrapGenerate({ doGenerate }) {
    try {
      const result = await doGenerate();
      const state = completionState(result.response?.body);
      if (state === 'error' || !completed(result.finishReason, result.content, state === 'tools')) {
        throw new LLMProviderError('OAuth model request failed');
      }
      return result;
    } catch (error) { throw safeModelError(error); }
  },
  async wrapStream({ doStream }) {
    try {
      const result = await doStream();
      return { ...result, stream: checkedCompletionStream(result.stream) };
    } catch (error) { throw safeModelError(error); }
  },
};

/** SDK 可缓存工厂，凭据必须按请求获取。只向固定文本端点发送自建请求头。 */
export function oauthTransport(provider: ModelOAuthProvider) {
  const baseURL = oauthConfig(provider)?.baseURL;
  if (!baseURL) throw new LLMProviderError('请先配置模型 OAuth 客户端。');
  const send: typeof fetch = async (input, init) => {
    const config = oauthConfig(provider);
    if (!config || baseURL !== config.baseURL || String(input) !== baseURL + '/chat/completions' || init?.method !== 'POST') {
      throw new LLMProviderError('OAuth 模型端点不匹配。');
    }
    let token: string;
    try { token = await accessToken(provider, config); }
    catch { throw new LLMProviderError('模型授权不可用，请在「模型连接」中验证或重新连接。'); }
    const response = await fetch(input, {
      method: 'POST', body: init.body, signal: init.signal, redirect: 'error', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    });
    // 失败响应可能包含供应商返回的账号、密钥片段等信息。
    if (!response.ok) {
      await response.body?.cancel();
      return Response.json({ error: { message: 'OAuth model request failed (HTTP ' + response.status + ')' } },
        { status: response.status });
    }
    return response;
  };
  return { baseURL, fetch: send };
}
