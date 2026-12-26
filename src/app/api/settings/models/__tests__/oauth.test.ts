import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { generateText, stepCountIs, streamObject, streamText, tool } from 'ai';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { MODEL_OAUTH_PROVIDERS, type ModelOAuthProvider } from '@/lib/contracts';
import { modelOAuthHome } from '@/server/config/codex-home';
import { connectCredential, readCredential } from '@/server/llm/oauth-store';
import { LLMProviderProfileSchema } from '@/server/llm/config-schema';
import { checkedTextStream, collectStreamObject, collectStreamText } from '@/server/llm/stream-aggregate';
import { getLanguageModel } from '@/server/llm/provider-factory';
import { resolveTask } from '@/server/llm/task-router';
import { resetLLMConfigCache } from '@/server/llm/config-loader';
import { GET, POST, PUT } from '../route';
import { GET as callbackPage } from '../oauth/[provider]/route';

const [google, router, hf] = MODEL_OAUTH_PROVIDERS;
const origin = 'http://127.0.0.1:3321';
const fetchMock = vi.fn<typeof fetch>();
let dir: string;
const token = 'secret-test-token';
const bearer = { access_token: token, token_type: 'Bearer', expires_in: 3600, refresh_token: 'private-refresh' };
const config = {
  version: 1, defaults: { profile: 'old', model: 'model' }, providers: { old: { provider: 'google' } },
  tasks: { query: { headers: { 'x-private': 'old-key' }, providerOptions: { google: { private: 'old-key' } } } },
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ww-oauth-'));
  vi.spyOn(process, 'cwd').mockReturnValue(dir);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubEnv('DATABASE_PATH', join(dir, 'wiki.db'));
  vi.stubEnv('VAULT_PATH', join(dir, 'vault'));
  vi.stubEnv('WIKI_API_KEY', '');
  vi.stubEnv('GOOGLE_CLOUD_PROJECT', 'test-project');
  vi.stubEnv('GOOGLE_OAUTH_CLIENT_ID', 'google-id');
  vi.stubEnv('GOOGLE_OAUTH_CLIENT_SECRET', 'private-client');
  vi.stubEnv('HF_OAUTH_CLIENT_ID', 'hf-id');
  vi.stubEnv('HF_OAUTH_CLIENT_SECRET', '');
  vi.stubGlobal('fetch', fetchMock.mockReset());
  writeFileSync(join(dir, 'llm-config.json'), JSON.stringify(config));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetLLMConfigCache();
  rmSync(dir, { recursive: true, force: true });
});

function request(body?: object, cookie = '', host = origin, method = 'POST', query = '') {
  return new NextRequest(host + '/api/settings/models' + query, {
    method: body ? method : 'GET', body: body && JSON.stringify(body),
    headers: { host: new URL(host).host, origin: host, 'content-type': 'application/json', cookie },
  });
}
const status = () => GET(request(undefined, '', origin, 'GET', '?view=oauth')).json();
const post = (action: string, provider: ModelOAuthProvider, fields = {}) => POST(request({ action, provider, ...fields }));
async function start(provider: ModelOAuthProvider) {
  const response = await post('oauthStart', provider);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  const header = response.headers.get('set-cookie')!;
  expect(header).toMatch(/HttpOnly/i);
  expect(header).toMatch(/SameSite=strict/i);
  const cookie = header.split(';')[0];
  const data = await response.json();
  expect(JSON.stringify(data)).not.toMatch(/private|verifier|browser/);
  const url = new URL(data.url);
  const state = url.searchParams.get('state');
  expect(state).toHaveLength(43);
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  const body = { action: 'oauthFinish', provider, state, code: 'private-code' };
  return { url, body, cookie, id: data.id, finish: () => POST(request(body, cookie)) };
}

function authorize(provider: ModelOAuthProvider) {
  if (provider === router) {
    fetchMock.mockResolvedValueOnce(Response.json({ key: token }))
      .mockResolvedValueOnce(Response.json({ data: { label: 'private' } }));
  } else {
    fetchMock.mockResolvedValueOnce(Response.json(bearer)).mockResolvedValueOnce(Response.json(provider === google
      ? { permissions: ['aiplatform.endpoints.predict'] } : { sub: 'private' }));
  }
}

it.each([
  [google, 'https://accounts.google.com/o/oauth2/v2/auth', 'https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/endpoints/openapi'],
  [router, 'https://openrouter.ai/auth', 'https://openrouter.ai/api/v1'],
  [hf, 'https://huggingface.co/oauth/authorize', 'https://router.huggingface.co/v1'],
] as const)('%s 授权、校验、显式切换文本模型、真实 SDK 请求与断开', async (provider, auth, baseURL) => {
  const login = await start(provider);
  const params = login.url.searchParams;
  expect(login.url.href.split('?')[0]).toBe(auth);
  expect(params.get(provider === router ? 'callback_url' : 'redirect_uri')).toBe((await status())[provider].callback);
  expect((await status())[provider].pending).toBe(login.id);
  expect((await post('oauthStart', provider)).status).toBe(409);
  expect(fetchMock).not.toHaveBeenCalled();
  authorize(provider);
  expect(await (await login.finish()).json()).toEqual({ state: 'connected' });
  const [[exchange, init], [check, probe]] = fetchMock.mock.calls;
  const form = init?.body as URLSearchParams;
  const verifier = provider === router ? JSON.parse(String(form)).code_verifier : form.get('code_verifier');
  expect(createHash('sha256').update(verifier).digest('base64url')).toBe(params.get('code_challenge'));
  expect(init?.redirect).toBe('error');
  expect(new Headers(probe?.headers).get('authorization')).toBe('Bearer ' + token);
  if (provider === google) {
    expect(params.get('access_type')).toBe('offline');
    expect(form.get('client_secret')).toBe('private-client');
    expect(check).toBe('https://cloudresourcemanager.googleapis.com/v1/projects/test-project:testIamPermissions');
  } else if (provider === router) {
    expect(exchange).toBe(baseURL + '/auth/keys');
    expect(check).toBe(baseURL + '/key');
  } else {
    expect(params.get('scope')).toBe('openid inference-api');
    expect(form.get('client_id')).toBe('hf-id');
    expect(check).toBe('https://huggingface.co/oauth/userinfo');
  }
  expect((await login.finish()).status).toBe(409);
  expect((await post('oauthStart', provider)).status).toBe(409);
  expect((await status())[provider]).toMatchObject({ state: 'saved', stored: true });
  expect(JSON.stringify(await status())).not.toMatch(/private|secret/);
  expect(readFileSync(join(modelOAuthHome(), provider + '.db')).includes(token)).toBe(false);
  if (process.platform !== 'win32') expect(statSync(join(modelOAuthHome(), 'key')).mode & 0o777).toBe(0o600);
  const settings = await GET(request()).json();
  expect(settings.profiles.find((p: { id: string }) => p.id === provider)).toMatchObject({ oauth: provider, missingKey: false });
  expect(readFileSync(join(dir, 'llm-config.json'), 'utf8')).toBe(JSON.stringify(config));
  const selection = { profile: provider, model: 'org/chat' };
  const saved = await PUT(request({ task: 'query', selection, revision: settings.revision }, '', origin, 'PUT'));
  expect(saved.status).toBe(200);
  expect(await saved.text()).not.toMatch(/private|secret|old-key/);
  const route = resolveTask('query');
  expect(route.headers).toBeUndefined();
  expect(route.providerOptions).toBeUndefined();
  expect(resolveTask('lint').profileName).toBe('old');
  expect(() => getLanguageModel({ ...route, task: 'ingest:image-check' })).toThrow(/文本/);
  const model = getLanguageModel(route);
  fetchMock.mockResolvedValueOnce(Response.json({
    choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop', index: 0 }],
    usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
  }));
  const run = () => generateText({ model, prompt: 'test', headers: { 'x-private': 'old-key' }, maxRetries: 0 });
  expect((await run()).text).toBe('ok');
  const [endpoint, call] = fetchMock.mock.calls[2];
  expect(endpoint).toBe(baseURL + '/chat/completions');
  expect(call?.redirect).toBe('error');
  expect(JSON.parse(String(call?.body)).model).toBe('org/chat');
  expect(new Headers(call?.headers).get('authorization')).toBe('Bearer ' + token);
  expect(new Headers(call?.headers).has('x-private')).toBe(false);
  const chunk = { choices: [{ index: 0, delta: { content: '{"ok":true}' }, finish_reason: 'stop' }] };
  fetchMock.mockResolvedValueOnce(new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } }));
  const stream = streamObject({ model, schema: z.object({ ok: z.boolean() }), prompt: 'test', maxRetries: 0 });
  expect((await collectStreamObject(stream)).object).toEqual({ ok: true });
  expect(JSON.parse(String(fetchMock.mock.calls[3][1]?.body)).response_format.type).toBe('json_schema');
  fetchMock.mockResolvedValueOnce(Response.json({
    choices: [{ message: { role: 'assistant', content: null, tool_calls: [
      { type: 'function', id: 'call1', function: { name: 'lookup', arguments: '{"q":"ok"}' } },
    ] }, finish_reason: 'tool_calls', index: 0 }],
  }));
  const lookup = vi.fn(async () => 'answer');
  await generateText({ model, prompt: 'test', maxRetries: 0, tools: {
    lookup: tool({ inputSchema: z.object({ q: z.string() }), execute: lookup }),
  } });
  expect(lookup).toHaveBeenCalledOnce();
  expect((await post('oauthDisconnect', provider)).status).toBe(200);
  expect(readCredential(provider)).toBeUndefined();
  await expect(run()).rejects.toThrow(/模型授权不可用/);
  expect(fetchMock).toHaveBeenCalledTimes(5);
  expect(resolveTask('query').profileName).toBe(provider);
});

it('HTTP 成功时也不透传流内错误、异常响应和解码失败的原文', async () => {
  const login = await start(router);
  authorize(router);
  await login.finish();
  const model = getLanguageModel({ ...resolveTask('query'), profileName: router, provider: { provider: router } });
  const upstream = { error: { message: 'private provider detail' } };
  const consume = async () => {
    const result = streamText({ model, prompt: 'test', maxRetries: 0, onError: () => {} });
    for await (const part of checkedTextStream(result.fullStream)) {
      expect(JSON.stringify(part)).not.toContain('private provider detail');
    }
  };
  for (const value of [JSON.stringify(upstream), 'private provider detail']) {
    fetchMock.mockResolvedValueOnce(new Response('data: ' + value + '\n\ndata: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } }));
    await expect(consume()).rejects.toThrow(/^OAuth model request failed$/);
  }
  fetchMock.mockResolvedValueOnce(Response.json(upstream));
  await expect(generateText({ model, prompt: 'test', maxRetries: 0 })).rejects.toThrow(/^OAuth model request failed$/);
  fetchMock.mockResolvedValueOnce(new Response('data: ' + JSON.stringify(upstream) + '\n\ndata: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } }));
  const onError = vi.fn();
  const stream = streamObject({ model, schema: z.object({ ok: z.boolean() }), prompt: 'test', maxRetries: 0, onError });
  await expect(collectStreamObject(stream)).rejects.toThrow(/^OAuth model request failed$/);
  expect(onError).toHaveBeenCalledWith({ error: expect.objectContaining({ message: 'OAuth model request failed' }) });
  fetchMock.mockResolvedValueOnce(Response.json(upstream, { status: 503 }));
  await expect(consume()).rejects.toThrow(/^OAuth model request failed \(HTTP 503\)$/);
});

it('OpenRouter 错误帧同时有 choices 时不得把空回答、半截文本或已有对象当作成功', async () => {
  const login = await start(router);
  authorize(router);
  await login.finish();
  const model = getLanguageModel({ ...resolveTask('query'), profileName: router, provider: { provider: router } });
  const frame = (content: string, reason: string | null = null) => ({
    choices: [{ index: 0, delta: { content }, finish_reason: reason }],
  });
  const failure = { ...frame('', 'error'), error: { code: 502, message: 'private provider detail' } };
  function reply(...events: object[]) {
    const data = events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join('') + 'data: [DONE]\n\n';
    fetchMock.mockResolvedValueOnce(new Response(data, { headers: { 'Content-Type': 'text/event-stream' } }));
  }
  const args = { model, prompt: 'test', maxRetries: 0, onError: vi.fn() };
  const consume = async () => {
    for await (const part of checkedTextStream(streamText(args).fullStream)) {
      expect(part.type).not.toBe('raw');
    }
  };
  reply(failure);
  await expect(consume()).rejects.toThrow(/^OAuth model request failed$/);
  reply(frame('part'), failure);
  await expect(collectStreamText(streamText(args))).rejects.toThrow(/^OAuth model request failed$/);
  reply(frame('{"ok":true}'), failure);
  await expect(collectStreamObject(streamObject({ ...args, schema: z.object({ ok: z.boolean() }) })))
    .rejects.toThrow(/^OAuth model request failed$/);
  reply(frame('part'), frame('', 'error'));
  await expect(consume()).rejects.toThrow(/^OAuth model request failed$/);
  fetchMock.mockResolvedValueOnce(Response.json({
    error: failure.error,
    choices: [{ index: 0, finish_reason: 'error', message: { role: 'assistant', content: 'part' } }],
  }));
  await expect(generateText({ model, prompt: 'test', maxRetries: 0 })).rejects.toThrow(/^OAuth model request failed$/);
  reply(frame('answer'), frame('', 'stop'), { ...frame('', 'stop'),
    usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } });
  const result = await collectStreamText(streamText(args));
  expect(result.text).toBe('answer');
  expect(result.usage.totalTokens).toBe(3);
});

it('未收到明确结束原因时，普通 JSON、提前断流和完整对象都必须报错', async () => {
  const login = await start(router);
  authorize(router);
  await login.finish();
  const model = getLanguageModel({ ...resolveTask('query'), profileName: router, provider: { provider: router } });
  const args = { model, prompt: 'test', maxRetries: 0, onError: vi.fn() };
  const early = (content: string) => new Response(
    'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] }) + '\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } },
  );
  const consume = async () => {
    for await (const part of checkedTextStream(streamText(args).fullStream)) {
      expect(part.type).not.toBe('finish');
    }
  };
  fetchMock.mockResolvedValueOnce(Response.json({ error: { message: 'private provider detail' } }));
  await expect(consume()).rejects.toThrow(/^OAuth model request failed$/);
  fetchMock.mockResolvedValueOnce(early('partial'));
  await expect(collectStreamText(streamText(args))).rejects.toThrow(/^OAuth model request failed$/);
  fetchMock.mockResolvedValueOnce(early('{"ok":true}'));
  await expect(collectStreamObject(streamObject({ ...args, schema: z.object({ ok: z.boolean() }) })))
    .rejects.toThrow(/^OAuth model request failed$/);
});

it.each(['tool_calls', 'function_call'])('工具终态 %s 缺少 SDK 可执行的调用时不能把预告当作成功', async reason => {
  const login = await start(router);
  authorize(router);
  await login.finish();
  const model = getLanguageModel({ ...resolveTask('query'), profileName: router, provider: { provider: router } });
  const message = { role: 'assistant', content: 'Checking…',
    ...(reason === 'function_call' ? { function_call: { name: 'lookup', arguments: '{}' } } : {}) };
  const choice = { index: 0, finish_reason: reason };
  const args = { model, prompt: 'test', maxRetries: 0 };
  fetchMock.mockResolvedValueOnce(Response.json({ choices: [{ ...choice, message }] }));
  await expect(generateText(args)).rejects.toThrow(/^OAuth model request failed$/);
  const chunk = { choices: [{ ...choice, delta: message }] };
  fetchMock.mockResolvedValueOnce(new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } }));
  await expect(collectStreamText(streamText({ ...args, onError: vi.fn() }))).rejects.toThrow(/^OAuth model request failed$/);
});

it('流式工具仅在收到正常结束帧后执行，提前断流和明确错误均不执行', async () => {
  const login = await start(router);
  authorize(router);
  await login.finish();
  const model = getLanguageModel({ ...resolveTask('query'), profileName: router, provider: { provider: router } });
  const lookup = vi.fn(async () => 'answer');
  const run = (reason?: string) => {
    fetchMock.mockClear();
    const call = { index: 0, id: 'call1', type: 'function', function: { name: 'lookup', arguments: '{"q":"ok"}' } };
    const first = { choices: [{ index: 0, delta: { tool_calls: [call] }, finish_reason: null }] };
    const last = { choices: [{ index: 0, delta: {}, finish_reason: reason }],
      ...(reason === 'error' ? { error: { message: 'private provider detail' } } : {}) };
    const usage = { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { total_tokens: 3 } };
    const tail = reason === 'length' || reason === 'content_filter' ? 'data: ' + JSON.stringify(usage) + '\n\n' : '';
    const data = 'data: ' + JSON.stringify(first) + '\n\n' +
      (reason ? 'data: ' + JSON.stringify(last) + '\n\n' + tail + 'data: [DONE]\n\n' : '');
    fetchMock.mockResolvedValueOnce(new Response(data, { headers: { 'Content-Type': 'text/event-stream' } }));
    const stop = { choices: [{ index: 0, delta: { content: 'answer' }, finish_reason: 'stop' }] };
    fetchMock.mockImplementation(async () => new Response('data: ' + JSON.stringify(stop) + '\n\ndata: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } }));
    return collectStreamText(streamText({ model, prompt: 'test', onError: vi.fn(), maxRetries: 0, stopWhen: stepCountIs(3),
      tools: { lookup: tool({ inputSchema: z.object({ q: z.string() }), execute: lookup }) } }));
  };
  await expect(run('error')).rejects.toThrow(/^OAuth model request failed$/);
  expect(lookup).not.toHaveBeenCalled();
  expect(fetchMock).toHaveBeenCalledOnce();
  await expect(run()).rejects.toThrow(/^OAuth model request failed$/);
  expect(lookup).not.toHaveBeenCalled();
  expect(fetchMock).toHaveBeenCalledOnce();
  for (const reason of ['length', 'content_filter']) {
    await expect(run(reason)).rejects.toThrow(/^OAuth model request failed$/);
    expect(lookup).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();
  }
  expect((await run('tool_calls')).text).toBe('answer');
  expect(lookup).toHaveBeenCalledOnce();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('回调只接收同一浏览器、来源、供应商和 state，取消时不接受迟到的验证', async () => {
  const { body, cookie, id, finish } = await start(router);
  for (const invalid of [
    request(body), request({ ...body, state: '0'.repeat(43) }, cookie),
    request({ ...body, provider: hf }, cookie), request(body, cookie, 'http://localhost:3321'),
  ]) expect((await POST(invalid)).status).toBe(409);
  vi.stubEnv('WIKI_API_KEY', 'required');
  expect((await finish()).status).toBe(401);
  vi.stubEnv('WIKI_API_KEY', '');
  expect(fetchMock).not.toHaveBeenCalled();
  let release!: (value: Response) => void;
  fetchMock.mockResolvedValueOnce(Response.json({ key: token }))
    .mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const pending = finish();
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect((await finish()).status).toBe(409);
  expect(await (await post('oauthCancel', router, { id })).json()).toEqual({ state: 'cancelled' });
  release(Response.json({ data: { label: 'private' } }));
  expect(await (await pending).json()).toEqual({ state: 'cancelled' });
  expect(readCredential(router)).toBeUndefined();
});

it('拒绝、旧会话和过期回调不写入，登录页不回显授权码', async () => {
  vi.useFakeTimers();
  const { body, cookie, finish } = await start(hf);
  expect(await (await POST(request({ ...body, code: null }, cookie))).json()).toEqual({ state: 'cancelled' });
  const next = await start(hf);
  expect((await finish()).status).toBe(409);
  await vi.advanceTimersByTimeAsync(601000);
  expect((await next.finish()).status).toBe(409);
  expect(await (await post('oauthPoll', hf, { id: next.id })).json()).toEqual({ state: 'expired' });
  const page = await callbackPage(new Request(origin + '/?code=private'), { params: Promise.resolve({ provider: hf }) });
  expect(page.headers.get('referrer-policy')).toBe('no-referrer');
  expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  expect(await page.text()).not.toContain('private');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('缺少配置、非法服务名、额外字段和自定义地址全部拒绝', async () => {
  vi.stubEnv('GOOGLE_OAUTH_CLIENT_ID', '');
  vi.stubEnv('HF_OAUTH_CLIENT_ID', '');
  const view = await status();
  expect(view[google].state).toBe('unconfigured');
  expect(view[hf].state).toBe('unconfigured');
  expect(view[router].state).toBe('signedOut');
  expect((await post('oauthStart', google)).ok).toBe(false);
  expect((await post('oauthStart', router, { callback: 'https://example.com' })).status).toBe(400);
  expect((await post('oauthStart', router, { provider: 'unknown' })).status).toBe(400);
  for (const provider of MODEL_OAUTH_PROVIDERS) {
    expect(LLMProviderProfileSchema.safeParse({ provider, baseURL: 'https://example.com' }).success).toBe(false);
  }
  expect(existsSync(modelOAuthHome())).toBe(false);
});

it('权限不足和远端错误均不保存凭据，错误不透传', async () => {
  for (const provider of MODEL_OAUTH_PROVIDERS) {
    const login = await start(provider);
    if (provider === hf) fetchMock.mockResolvedValueOnce(Response.json({ ...bearer, scope: 'openid' }));
    if (provider === google) fetchMock.mockResolvedValueOnce(Response.json(bearer))
      .mockResolvedValueOnce(Response.json({ permissions: [] }));
    if (provider === router) fetchMock.mockResolvedValueOnce(new Response('private', { status: 401 }));
    expect(await (await login.finish()).json()).toEqual({ state: 'failed' });
    expect(readCredential(provider)).toBeUndefined();
  }
});

it.each([google, hf])('%s 并发验证只刷新一次，保留旧 refresh_token 或接收轮换值', async provider => {
  const login = await start(provider);
  const verified = () => Response.json(provider === google ? { permissions: ['aiplatform.endpoints.predict'] } : { sub: 'id' });
  fetchMock.mockResolvedValueOnce(Response.json({ ...bearer, expires_in: 10 })).mockResolvedValueOnce(verified());
  expect(await (await login.finish()).json()).toEqual({ state: 'connected' });
  let release!: (response: Response) => void;
  fetchMock.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
    .mockResolvedValueOnce(verified()).mockResolvedValueOnce(verified());
  const first = post('oauthVerify', provider);
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  const second = post('oauthVerify', provider);
  expect((await post('oauthDisconnect', provider)).status).toBe(409);
  const rotated = provider === hf ? 'rotated' : undefined;
  release(Response.json({ ...bearer, access_token: 'new', refresh_token: rotated }));
  for (const response of await Promise.all([first, second])) expect(await response.json()).toEqual({ ok: true });
  expect(fetchMock).toHaveBeenCalledTimes(5);
  const form = fetchMock.mock.calls[2][1]?.body as URLSearchParams;
  expect(form.get('grant_type')).toBe('refresh_token');
  expect(form.get('refresh_token')).toBe(bearer.refresh_token);
  for (const [, init] of fetchMock.mock.calls.slice(3)) expect(new Headers(init?.headers).get('authorization')).toBe('Bearer new');
  expect(readCredential(provider)?.refresh).toBe(rotated ?? bearer.refresh_token);
  vi.stubEnv(provider === google ? 'GOOGLE_CLOUD_PROJECT' : 'HF_OAUTH_CLIENT_ID', 'changed');
  expect((await status())[provider].state).toBe('expired');
  expect((await post('oauthVerify', provider)).ok).toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(5);
});

it('临时刷新失败可重试，明确 invalid_grant 后提示重连并阻止新分配', async () => {
  const login = await start(hf);
  fetchMock.mockResolvedValueOnce(Response.json({ ...bearer, expires_in: 10 }))
    .mockResolvedValueOnce(Response.json({ sub: 'id' }));
  await login.finish();
  const { revision } = await GET(request()).json();
  fetchMock.mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }));
  expect((await post('oauthVerify', hf)).ok).toBe(false);
  expect((await status())[hf].state).toBe('saved');
  expect((await post('oauthVerify', hf)).ok).toBe(false);
  expect((await status())[hf]).toMatchObject({ state: 'expired', stored: true });
  expect((await post('oauthVerify', hf)).ok).toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(4);
  const selection = { profile: hf, model: 'org/chat' };
  expect((await PUT(request({ task: 'query', selection, revision }, '', origin, 'PUT'))).status).toBe(409);
  expect(readFileSync(join(dir, 'llm-config.json'), 'utf8')).toBe(JSON.stringify(config));
});

it('轮换令牌后另一连接短暂持有读锁，同一事务等待提交且不重复刷新', async () => {
  const login = await start(hf);
  fetchMock.mockResolvedValueOnce(Response.json({ ...bearer, expires_in: 10 }))
    .mockResolvedValueOnce(Response.json({ sub: 'id' }));
  await login.finish();
  const reader = new Database(join(modelOAuthHome(), hf + '.db'), { readonly: true });
  let release: ReturnType<typeof setTimeout> | undefined;
  try {
    fetchMock.mockImplementationOnce(async () => {
      reader.exec('BEGIN; SELECT value FROM account');
      release = setTimeout(() => reader.exec('COMMIT'), 30);
      return Response.json({ ...bearer, refresh_token: 'rotated' });
    }).mockResolvedValueOnce(Response.json({ sub: 'id' }));
    expect((await post('oauthVerify', hf)).status).toBe(200);
    expect(readCredential(hf)?.refresh).toBe('rotated');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  } finally {
    clearTimeout(release);
    reader.close();
  }
});

it('仅丢失本地密钥时可确认断开，再重新连接', async () => {
  const login = await start(router);
  authorize(router);
  await login.finish();
  rmSync(join(modelOAuthHome(), 'key'));
  expect((await status())[router]).toMatchObject({ state: 'error', stored: true });
  expect((await post('oauthStart', router)).ok).toBe(false);
  expect((await post('oauthDisconnect', router)).ok).toBe(true);
  const retry = await start(router);
  authorize(router);
  expect(await (await retry.finish()).json()).toEqual({ state: 'connected' });
});

it.each(['absolute', 'empty'])('读写均拒绝与 vault 重叠，配置中不出现凭据和回调参数 %s', async input => {
  vi.stubEnv('VAULT_PATH', input === 'empty' ? '' : dir);
  expect((await status())[router]).toMatchObject({ state: 'error', stored: false });
  expect((await post('oauthStart', router)).ok).toBe(false);
  expect(() => connectCredential(router, { binding: router, token })).toThrow(/vault/);
  expect(existsSync(modelOAuthHome())).toBe(false);
  expect(fetchMock).not.toHaveBeenCalled();
});

it('页面 API 与 OAuth 同时使用时独立保存，切换与断开不覆盖默认 API 密钥', async () => {
  const save = (body: object) => PUT(request(body, '', origin, 'PUT'));
  const create = async () => save({
    action: 'createApi', revision: (await GET(request()).json()).revision, provider: 'openai', id: 'managed', makeDefault: true,
    baseURL: '', model: 'text-model', apiKey: 'synthetic-api-key',
  });
  // 旧任务带私有请求头时，保留现有的跨服务写入保护。
  expect(await (await create()).json()).toEqual({ error: 'headers' });
  writeFileSync(join(dir, 'llm-config.json'), JSON.stringify({ ...config, tasks: {} }));
  const created = await create();
  expect(created.status).toBe(200);
  const data = await created.json();
  const login = await start(router);
  authorize(router);
  await login.finish();
  expect((await save({ revision: data.revision, task: 'query', selection: { profile: router, model: 'org/chat' } })).ok)
    .toBe(true);
  await post('oauthDisconnect', router);
  const after = await GET(request()).json();
  expect(after.profiles).toContainEqual(expect.objectContaining({
    id: 'managed', missingKey: false, api: expect.objectContaining({ hasKey: true }),
  }));
  expect(JSON.stringify(after)).not.toMatch(/synthetic-api-key|secret-test-token/);
  expect(readFileSync(join(dir, 'llm-config.json'), 'utf8')).not.toMatch(/synthetic-api-key|secret-test-token/);
  expect(resolveTask('lint').profileName).toBe('managed');
  expect(resolveTask('query').profileName).toBe(router);
  expect((await save({ revision: after.revision, task: 'query', selection: null })).ok).toBe(true);
  expect(resolveTask('query').profileName).toBe('managed');
});

it('另一窗口断开后，旧任务草稿不能写入已断开的服务', async () => {
  const login = await start(router);
  authorize(router);
  expect(await (await login.finish()).json()).toEqual({ state: 'connected' });
  const { revision } = await GET(request()).json();
  await post('oauthDisconnect', router);
  const selection = { profile: router, model: 'org/chat' };
  const result = await PUT(request({ task: 'query', selection, revision }, '', origin, 'PUT'));
  expect(result.status).toBe(409);
  expect(await result.json()).toEqual({ error: 'notReady' });
  expect(readFileSync(join(dir, 'llm-config.json'), 'utf8')).toBe(JSON.stringify(config));
});

it('取消单独配置前检查默认 OAuth，若已断开则完整保留原路由', async () => {
  const login = await start(router);
  authorize(router);
  await login.finish();
  const before = JSON.stringify({
    ...config, providers: { ...config.providers, custom: { provider: router } },
    defaults: { profile: 'custom', model: 'org/chat' },
    tasks: { query: { profile: 'old', model: 'my-model' } },
  });
  const file = join(dir, 'llm-config.json');
  writeFileSync(file, before);
  const { revision } = await GET(request()).json();
  await post('oauthDisconnect', router);
  const remove = () => PUT(request({ task: 'query', selection: null, revision }, '', origin, 'PUT'));
  const result = await remove();
  expect(result.status).toBe(409);
  expect(await result.json()).toEqual({ error: 'notReady' });
  expect(readFileSync(file, 'utf8')).toBe(before);
  const retry = await start(router);
  authorize(router);
  await retry.finish();
  expect((await remove()).status).toBe(200);
  expect(resolveTask('query').profileName).toBe('custom');
});

it('设置改用云服务作为默认值后，图片、向量和核查仍使用原配置', async () => {
  const login = await start(hf);
  authorize(hf);
  await login.finish();
  const tasks = { ...config.tasks, 'ingest:image-check': { model: 'vision' }, embedding: { model: 'vector' } };
  writeFileSync(join(dir, 'llm-config.json'), JSON.stringify({ ...config, tasks }));
  const { revision } = await GET(request()).json();
  const selection = { profile: hf, model: 'org/chat' };
  const result = await PUT(request({ task: 'defaults', selection, revision }, '', origin, 'PUT'));
  expect(result.status).toBe(200);
  expect(resolveTask('query').profileName).toBe(hf);
  expect(resolveTask('query').headers).toBeUndefined();
  for (const key of ['embedding', 'ingest:image', 'ingest:image-check']) expect(resolveTask(key).profileName).toBe('old');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
