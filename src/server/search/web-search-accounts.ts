import type { WebSearchProvider } from '@/lib/contracts';
import { getLLMConfig } from '../llm/config-loader';
import type { ApiProfile } from '../llm/config-schema';
import { profileApiKey } from '../llm/model-api-key';

type ModelService = 'deepseek' | 'zhipu';
type Accounts = Record<ModelService, Map<string, string>>;

// 连接名、模型名和环境变量名都不能证明密钥归属。只接受官方通用接口。
function officialService(profile: ApiProfile): ModelService | undefined {
  const kind = profile.provider;
  if (kind !== 'deepseek' && kind !== 'openai-compatible' && kind !== 'openai' && kind !== 'anthropic') return;
  if (!profile.baseURL) return kind === 'deepseek' ? 'deepseek' : undefined;
  const url = new URL(profile.baseURL);
  if (url.username || url.password || url.search || url.hash) return;
  const path = url.pathname.replace(/\/+$/, '');
  if (url.origin === 'https://api.deepseek.com') {
    if (kind === 'anthropic') return path === '/anthropic' ? 'deepseek' : undefined;
    if (path === '' || path === '/v1') return 'deepseek';
  }
  if (url.origin === 'https://open.bigmodel.cn' && path === '/api/paas/v4'
    && (kind === 'openai-compatible' || kind === 'openai')) return 'zhipu';
}

export function readSearchAccounts(only?: WebSearchProvider): Accounts {
  const accounts: Accounts = { deepseek: new Map(), zhipu: new Map() };
  if (only && only !== 'deepseek' && only !== 'zhipu') return accounts;
  let profiles;
  try {
    profiles = getLLMConfig().providers;
  } catch {
    // 模型未配置或暂时不可读时，独立搜索仍能使用。手选账号缺失由下方暂停。
    return accounts;
  }
  for (const [id, profile] of Object.entries(profiles)) {
    if (!('apiConnection' in profile || 'apiKeyEnv' in profile)) continue;
    const service = officialService(profile);
    if (!service || (only && service !== only)) continue;
    try {
      const key = profileApiKey(id, profile)?.trim();
      if (key) accounts[service].set(id, key);
    } catch {
      // 单个连接密钥不可读时，不影响其他服务。保留原手选绑定，由解析器提示失效。
      continue;
    }
  }
  return accounts;
}

type SearchCredentials = { provider: WebSearchProvider; apiKey: string; modelProfile?: string };

/** apiKey 只供服务端发请求。工作台只能取连接标识和状态。 */
export function resolveSearchCredentials(
  { provider, apiKey, modelProfile }: SearchCredentials,
  accounts = readSearchAccounts(provider),
) {
  const available = provider === 'deepseek' || provider === 'zhipu' ? accounts[provider] : new Map<string, string>();
  // 同一密钥的多个别名只展示一次，保留用户曾经手选的连接标识。
  const distinct = new Map<string, string>();
  for (const [id, key] of available) {
    if (!distinct.has(key) || id === modelProfile) distinct.set(key, id);
  }
  const profiles = Array.from(distinct.values());
  const missing = !!modelProfile && !available.has(modelProfile);
  const selected = missing ? undefined : modelProfile ?? (profiles.length === 1 ? profiles[0] : undefined);
  return {
    profiles, selected, missing, hasIndependentKey: !!apiKey.trim(),
    apiKey: selected ? available.get(selected)! : missing || profiles.length ? '' : apiKey.trim(),
  };
}
