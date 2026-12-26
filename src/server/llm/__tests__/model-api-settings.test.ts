import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { embed, experimental_generateImage as generateImage, generateText } from 'ai';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MODEL_API_PROVIDERS, type ModelApiEdit } from '@/lib/contracts';
import { resetLLMConfigCache } from '../config-loader';
import { getEmbeddingModel, getImageModel, getLanguageModel, resetProviderFactoryCache } from '../provider-factory';
import { profileApiKey } from '../model-api-key';
import { readModels, updateModels } from '../model-settings';
import { resolveTask } from '../task-router';
import { assertModelKeyOutsideVault } from '../../config/private-paths';

const initial = {
  version: 1, custom: 123,
  defaults: { profile: 'old', model: 'original', maxTokens: 777 },
  tasks: { lint: { profile: 'old', model: 'specific' }, embedding: { model: 'vector' } },
  providers: { old: { provider: 'openai', baseURL: 'https://internal.test', apiKeyEnv: 'PRIVATE_API' } },
};
let dir: string;
let file: string;
let master: string;
const raw = () => JSON.parse(readFileSync(file, 'utf8'));
const secret = 'fictional-test-secret';
const edit = (patch: Partial<ModelApiEdit> = {}): ModelApiEdit => ({
  revision: readModels().revision, action: 'createApi', id: 'work', provider: 'openai-compatible',
  baseURL: 'https://example.test/v1', model: 'text', apiKey: secret, makeDefault: false, ...patch,
});
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'model-api-'));
  file = join(dir, 'llm-config.json');
  master = join(dir, 'data', '.model-api-key');
  vi.spyOn(process, 'cwd').mockReturnValue(dir);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubEnv('DATABASE_PATH', join(dir, 'data', 'wiki.db'));
  vi.stubEnv('VAULT_PATH', join(dir, 'data', 'vault'));
  vi.stubEnv('PRIVATE_API', 'env-secret');
  writeFileSync(file, JSON.stringify(initial));
});
afterEach(() => {
  resetLLMConfigCache();
  resetProviderFactoryCache();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

it('只保存连接，不动任务与环境变量，随后用于单项任务', () => {
  const request = edit();
  const view = updateModels(request);
  const saved = raw();
  expect(saved).toMatchObject(initial);
  expect(saved.defaults).toEqual(initial.defaults);
  expect(saved.tasks).toEqual(initial.tasks);
  expect(saved.providers.old).toEqual(initial.providers.old);
  expect(JSON.stringify(saved)).not.toContain(secret);
  expect(statSync(master).mode & 0o777).toBe(0o600);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(JSON.stringify(view)).not.toMatch(/secret|PRIVATE_API|internal.test|encryptedKey|apiKeyEnv/);
  expect(view.profiles.find(p => p.id === 'work')).toMatchObject({
    models: ['text'], api: { hasKey: true, model: 'text', baseURL: request.baseURL }, missingKey: false,
  });
  expect(() => updateModels(request)).toThrow('conflict');
  updateModels({ revision: view.revision, task: 'query', selection: { profile: 'work', model: 'chosen' } });
  expect(resolveTask('query')).toMatchObject({ profileName: 'work', model: 'chosen' });
  expect(profileApiKey('old', saved.providers.old)).toBe('env-secret');
  expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain(secret);
});

it.each(MODEL_API_PROVIDERS)('首次配置 %s，必须明确设为默认且运行时能创建模型', provider => {
  rmSync(file);
  const input = edit({ provider, baseURL: provider === 'openai-compatible' ? 'https://example.test/v1' : '' });
  expect(() => updateModels(input)).toThrow('invalid');
  expect(existsSync(file)).toBe(false);
  expect(existsSync(master)).toBe(false);
  updateModels({ ...input, makeDefault: true });
  const route = resolveTask('query');
  expect(route.profileName).toBe('work');
  expect(profileApiKey('work', raw().providers.work)).toBe(secret);
  expect(getLanguageModel(route)).toBeTruthy();
});

it('设为默认保护专用任务，留空保留密钥，换密钥后下次调用生效', async () => {
  const fetch = vi.fn(async (_url, init) => {
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer ' + expectedKey);
    return Response.json({
      id: 'id', created: 1, model: 'text', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    });
  });
  vi.stubGlobal('fetch', fetch);
  let expectedKey = secret;
  updateModels(edit({ makeDefault: true }));
  const ask = async () => generateText({ model: getLanguageModel(resolveTask('query')), prompt: 'test', maxRetries: 0 });
  expect((await ask()).text).toBe('ok');
  expect(resolveTask('ingest:image').profileName).toBe('old');
  expect(resolveTask('embedding').profileName).toBe('old');
  expect(resolveTask('lint').model).toBe('specific');
  expect(raw().defaults.maxTokens).toBe(777);
  const cipher = raw().providers.work.apiConnection.encryptedKey;
  updateModels(edit({ action: 'editApi', model: 'new', apiKey: undefined }));
  expect(raw().providers.work.apiConnection.encryptedKey).toBe(cipher);
  expect(resolveTask('query').model).toBe('text');
  expect(readModels().profiles.find(p => p.id === 'work')?.models).toEqual(['new', 'text']);
  expectedKey = 'replaced';
  updateModels(edit({ action: 'editApi', apiKey: expectedKey }));
  expect((await ask()).text).toBe('ok');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('只允许 HTTP 模型，拒绝手写、CLI、重复、危险名称和非法地址，不创建密钥', () => {
  const invalid = [
    { id: 'old' }, { id: 'local-pi' }, { id: 'constructor' }, { id: '__proto__' }, { id: 'a/b' },
    { action: 'editApi', id: 'old', provider: 'openai' }, { action: 'editApi', id: 'local-pi' },
    { provider: 'codex-cli' }, { model: '--help' }, { apiKeyEnv: 'PRIVATE_API' }, { apiKey: 'a\nb' },
    { provider: 'openai', apiKey: undefined }, { headers: { token: 'test' } },
    ...['', 'https://a:b@example.org', 'http://remote.test', 'file:///x', 'https://host/v1?a=b', 'https://host/#key']
      .map(baseURL => ({ baseURL })),
  ];
  for (const patch of invalid) expect(() => updateModels({ ...edit(), ...patch })).toThrow();
  expect(raw()).toEqual(initial);
  expect(existsSync(master)).toBe(false);
});

it('本机兼容接口允许无密钥，不能借用其他环境变量', () => {
  vi.stubEnv('OPENAI_API_KEY', 'not-for-local');
  const view = updateModels(edit({ baseURL: 'http://localhost:8080/v1', apiKey: undefined }));
  expect(view.profiles.find(p => p.id === 'work')).toMatchObject({ api: { hasKey: false }, missingKey: false });
  expect(profileApiKey('work', raw().providers.work)).toBeUndefined();
  expect(existsSync(master)).toBe(false);
});

it('Ollama 清空默认地址不更换密钥，改到不同地址时仍须重填', () => {
  updateModels(edit({ provider: 'ollama', baseURL: 'http://localhost:11434' }));
  const before = raw().providers.work;
  const change = edit({ action: 'editApi', provider: 'ollama', baseURL: '', apiKey: undefined });
  updateModels(change);
  expect(raw().providers.work).toEqual(before);
  expect(() => updateModels({ ...change, revision: readModels().revision, baseURL: 'http://localhost:11435' }))
    .toThrow('keyRequired');
});

it('地址变化须重填密钥，不能迁移旧凭据或私有头', () => {
  updateModels(edit({ makeDefault: true }));
  const profile = raw().providers.work;
  const change = { action: 'editApi', baseURL: 'https://other.test/v1' } as const;
  expect(() => updateModels(edit({ ...change, apiKey: undefined }))).toThrow('keyRequired');
  expect(() => updateModels(edit({ action: 'editApi', provider: 'openai' }))).toThrow('invalid');
  expect(() => profileApiKey('other', profile)).toThrow();
  expect(() => profileApiKey('work', { ...profile, baseURL: change.baseURL })).toThrow();
  const before = raw();
  for (const patch of [
    { ...before, defaults: { ...before.defaults, headers: { key: 'private' } } },
    { ...before, tasks: { ...before.tasks, query: { headers: { key: 'private' } } } },
    { ...before, providers: { ...before.providers, work: { ...profile, headers: { key: 'private' } } } },
  ]) {
    writeFileSync(file, JSON.stringify(patch));
    expect(() => updateModels(edit(change))).toThrow('headers');
    expect(raw()).toEqual(patch);
  }
  writeFileSync(file, JSON.stringify(before));
  updateModels(edit({ ...change, apiKey: 'new-secret' }));
  expect(profileApiKey('work', raw().providers.work)).toBe('new-secret');
});

it.each(['model', 'key', 'baseURL', 'headers'])('临时切到 CLI 后变更 %s，只有候选模型不影响私有头归属', field => {
  updateModels(edit());
  const config = raw();
  const query = { profile: 'work', model: 'original', headers: { key: 'private' } };
  config.tasks.query = query;
  writeFileSync(file, JSON.stringify(config));
  const select = (profile: string) => updateModels({
    revision: readModels().revision, task: 'query', selection: { profile, model: 'original' },
  });
  select('local-codex');
  if (field === 'headers') {
    const changed = raw();
    changed.tasks.query.headers.key = 'changed';
    writeFileSync(file, JSON.stringify(changed));
  } else {
    updateModels(edit({
      action: 'editApi', model: 'new', apiKey: field === 'model' ? undefined : 'new-secret',
      baseURL: field === 'baseURL' ? 'https://other.test/v1' : 'https://example.test/v1',
    }));
  }
  if (field === 'model') {
    select('work');
    expect(raw().tasks.query).toEqual(query);
  } else {
    expect(() => select('work')).toThrow('headers');
    expect(raw().tasks.query.profile).toBe('local-codex');
  }
});

it('CLI 期间同时更换密钥并恢复默认连接，仍需检查私有头归属', () => {
  updateModels(edit({ makeDefault: true }));
  const config = raw();
  config.defaults.headers = { key: 'private' };
  writeFileSync(file, JSON.stringify(config));
  updateModels({ revision: readModels().revision, task: 'defaults', selection: { profile: 'local-codex', model: 'default' } });
  const before = raw();
  expect(() => updateModels(edit({ action: 'editApi', apiKey: 'new-secret', makeDefault: true }))).toThrow('headers');
  expect(raw()).toEqual(before);
});

it('切换默认不能泄露原请求头，原子失败不写配置和密钥', () => {
  const config = { ...initial, defaults: { ...initial.defaults, headers: { Authorization: 'private' } } };
  writeFileSync(file, JSON.stringify(config));
  expect(() => updateModels(edit({ makeDefault: true }))).toThrow('headers');
  expect(raw()).toEqual(config);
  expect(existsSync(master)).toBe(false);
});

it('本机密钥丢失时不重新生成、不回退或匿名调用，重填可恢复', () => {
  updateModels(edit({ makeDefault: true }));
  // 先建立 SDK 工厂，再改变独立的解密文件，模拟长期运行的 Web 和 Worker。
  expect(getLanguageModel(resolveTask('query'))).toBeTruthy();
  rmSync(master);
  expect(readModels().profiles.find(p => p.id === 'work')?.missingKey).toBe(true);
  expect(() => getLanguageModel(resolveTask('query'))).toThrow(/密钥/);
  expect(() => updateModels(edit({ action: 'editApi', apiKey: undefined }))).toThrow('keyRequired');
  expect(existsSync(master)).toBe(false);
  updateModels(edit({ action: 'editApi', apiKey: 'rotated' }));
  expect(getLanguageModel(resolveTask('query'))).toBeTruthy();
});

it.skipIf(process.platform === 'win32')('使用过密钥后，文件权限放宽也会阻止再次调用', () => {
  updateModels(edit({ makeDefault: true }));
  expect(getLanguageModel(resolveTask('query'))).toBeTruthy();
  chmodSync(master, 0o644);
  expect(() => getLanguageModel(resolveTask('query'))).toThrow(/密钥/);
  chmodSync(master, 0o600);
  expect(getLanguageModel(resolveTask('query'))).toBeTruthy();
});

it('拒绝软链接、vault 内写密钥和后续将含密钥的目录当作 vault', () => {
  mkdirSync(join(dir, 'data'));
  symlinkSync(join(dir, 'data'), join(dir, 'alias'), 'dir');
  vi.stubEnv('VAULT_PATH', join(dir, 'alias'));
  expect(() => updateModels(edit())).toThrow('keyFile');
  expect(existsSync(master)).toBe(false);
  vi.stubEnv('VAULT_PATH', join(dir, 'data/vault'));
  symlinkSync(file, master);
  expect(() => updateModels(edit())).toThrow('keyFile');
  expect(raw()).toEqual(initial);
  rmSync(master);
  updateModels(edit());
  expect(() => assertModelKeyOutsideVault(join(dir, 'alias'), 'vault')).toThrow(/vault/);
});

it.each(['openai', 'anthropic'] as const)('%s 页面留空使用官方地址，手写连接仍可跟随 SDK 环境变量', async provider => {
  const envURL = 'https://env.test/v1';
  vi.stubEnv(provider === 'openai' ? 'OPENAI_BASE_URL' : 'ANTHROPIC_BASE_URL', envURL);
  const urls: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    urls.push(String(url));
    return Response.json({ error: { message: 'mock' } }, { status: 400 });
  });
  const ask = () => generateText({ model: getLanguageModel(resolveTask('query')), prompt: 'test', maxRetries: 0 });
  writeFileSync(file, JSON.stringify({ ...initial, providers: { old: { provider, apiKeyEnv: 'PRIVATE_API' } } }));
  await expect(ask()).rejects.toThrow();
  expect(urls.shift()).toMatch(/^https:\/\/env\.test\/v1\//);

  updateModels(edit({ provider, baseURL: '', makeDefault: true }));
  await expect(ask()).rejects.toThrow();
  if (provider === 'openai') {
    const route = resolveTask('query');
    await expect(embed({ model: getEmbeddingModel(route), value: 'test', maxRetries: 0 })).rejects.toThrow();
    await expect(generateImage({ model: getImageModel(route), prompt: 'test', maxRetries: 0 })).rejects.toThrow();
  }
  expect(urls).toEqual(provider === 'openai'
    ? ['https://api.openai.com/v1/responses', 'https://api.openai.com/v1/embeddings', 'https://api.openai.com/v1/images/generations']
    : ['https://api.anthropic.com/v1/messages']);
  urls.length = 0;
  updateModels(edit({ action: 'editApi', provider, baseURL: 'https://chosen.test/v1' }));
  await expect(ask()).rejects.toThrow();
  expect(urls.shift()).toMatch(/^https:\/\/chosen\.test\/v1\//);
});
