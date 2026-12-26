import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getLLMConfig } from '../../llm/config-loader';
import type { LLMProviderProfile } from '../../llm/config-schema';
import { readSearchAccounts, resolveSearchCredentials } from '../web-search-accounts';

vi.mock('../../llm/config-loader', () => ({ getLLMConfig: vi.fn() }));
const env = 'SEARCH_TEST_KEY';
const deep = { provider: 'deepseek' as const, apiKeyEnv: env };
const compatible = { provider: 'openai-compatible' as const, name: 'DeepSeek', apiKeyEnv: env };
function configure(providers: Record<string, LLMProviderProfile>) {
  vi.mocked(getLLMConfig).mockReturnValue({
    version: 1, providers, defaults: { profile: 'deepseek', model: 'm' }, tasks: {},
  });
}
beforeEach(() => { vi.stubEnv(env, 'test-key'); });
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

it('原生默认和官方兼容接口按明确服务匹配，同一密钥有别名时保留手选连接', () => {
  configure({
    deepseek: deep,
    alias: { ...compatible, baseURL: 'https://api.deepseek.com/v1' },
    anthropic: { provider: 'anthropic', baseURL: 'https://api.deepseek.com/anthropic', apiKeyEnv: env },
    z: { ...compatible, baseURL: 'https://open.bigmodel.cn/api/paas/v4/' },
  });
  const accounts = readSearchAccounts();
  expect([...accounts.deepseek.keys()]).toEqual(['deepseek', 'alias', 'anthropic']);
  expect([...accounts.zhipu.keys()]).toEqual(['z']);
  expect(resolveSearchCredentials({ provider: 'deepseek', apiKey: '', modelProfile: 'alias' }, accounts))
    .toEqual({ profiles: ['alias'], selected: 'alias', apiKey: 'test-key', missing: false, hasIndependentKey: false });
});

it('代理、订阅、相似域名、额外参数及错误的协议不参与复用，不从名称或请求头推测账号', () => {
  configure({
    deepseek: { ...deep, baseURL: 'https://api.deepseek.com.example.org' },
    private: { ...deep, baseURL: 'https://proxy.example.org/v1' },
    port: { ...deep, baseURL: 'https://api.deepseek.com:8080' },
    params: { ...deep, baseURL: 'https://api.deepseek.com/?x=1' },
    userinfo: { ...deep, baseURL: 'https://proxy@api.deepseek.com' },
    insecure: { ...deep, baseURL: 'http://api.deepseek.com' },
    empty: { provider: 'deepseek' },
    wrong: { ...deep, baseURL: 'https://open.bigmodel.cn/api/paas/v4' },
    header: { ...compatible, apiKeyEnv: undefined, baseURL: 'https://api.deepseek.com', headers: { Authorization: 'fake' } },
    zhipu: { ...compatible, baseURL: 'https://open.bigmodel.cn/api/coding/paas/v4' },
    cli: { provider: 'codex-cli' },
  });
  expect(readSearchAccounts()).toEqual({ deepseek: new Map(), zhipu: new Map() });
});

it('无关服务不读模型。读取失败时独立密钥仍可用，手选账号不会暗中回退', () => {
  vi.mocked(getLLMConfig).mockImplementation(() => { throw Error('bad file'); });
  expect(resolveSearchCredentials({ provider: 'brave', apiKey: 'brave' }).apiKey).toBe('brave');
  expect(getLLMConfig).not.toHaveBeenCalled();
  const cfg = { provider: 'deepseek' as const, apiKey: 'saved' };
  expect(resolveSearchCredentials(cfg).apiKey).toBe('saved');
  expect(resolveSearchCredentials({ ...cfg, modelProfile: 'gone' })).toMatchObject({ missing: true, apiKey: '' });
});
