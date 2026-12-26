import type { ModelApiEdit, ModelProfileView } from '@/lib/contracts';
import { isModelApiURL, requiresModelApiKey } from '@/lib/contracts';
import type { ApiProfile, LLMConfigFile, LLMProviderProfile } from './config-schema';
import { profileApiKey } from './model-api-key';

export function apiView(profile: LLMProviderProfile): ModelProfileView['api'] {
  if (!('apiConnection' in profile) || !profile.apiConnection) return;
  const baseURL = profile.baseURL ?? '';
  // 不向页面投影手写地址、私有请求头或环境变量名。
  if (!isModelApiURL(profile.provider, baseURL) || profile.apiKeyEnv) return;
  return {
    provider: profile.provider, baseURL, model: profile.apiConnection.model,
    hasKey: !!profile.apiConnection.encryptedKey,
  };
}

export function missingApiKey(id: string, profile: LLMProviderProfile) {
  if ('apiConnection' in profile && profile.apiConnection) {
    try {
      return !profileApiKey(id, profile) && requiresModelApiKey(profile.provider);
    } catch {
      return true;
    }
  }
  if ('apiKeyEnv' in profile && profile.apiKeyEnv) return !process.env[profile.apiKeyEnv];
  return requiresModelApiKey(profile.provider);
}

function checkEndpointChange(config: LLMConfigFile, id: string, current: ApiProfile) {
  if ('headers' in current && Object.keys(current.headers ?? {}).length) throw new Error('headers');
  for (const entry of [config.defaults, ...Object.values(config.tasks)]) {
    if ((entry.profile ?? config.defaults.profile) !== id) continue;
    const headers = entry.headers ?? config.defaults.headers;
    if (Object.keys(headers ?? {}).length) throw new Error('headers');
  }
}

/** 按白名单构建配置。密钥另在通过路由校验并取得写锁后加密。 */
export function prepareApiProfile(
  config: LLMConfigFile, available: Map<string, LLMProviderProfile>, edit: ModelApiEdit,
): ApiProfile {
  const { id, provider, model, apiKey } = edit;
  if (!isModelApiURL(provider, edit.baseURL)) throw new Error('baseURL');
  const baseURL = edit.baseURL || (provider === 'ollama' ? 'http://localhost:11434' : undefined);
  const current = available.get(id);
  if (edit.action === 'createApi') {
    if (current) throw new Error('duplicate');
  } else if (!current || !apiView(current) || current.provider !== provider) {
    throw new Error('invalid');
  }
  if (current && 'apiConnection' in current && current.apiConnection) {
    if (current.baseURL !== baseURL) {
      checkEndpointChange(config, id, current);
      if (current.apiConnection.encryptedKey && !apiKey) throw new Error('keyRequired');
    }
    if (!apiKey && missingApiKey(id, current)) throw new Error('keyRequired');
    return { ...current, baseURL, apiConnection: { ...current.apiConnection, model } } as ApiProfile;
  }
  if (!apiKey && requiresModelApiKey(provider)) throw new Error('keyRequired');
  const apiConnection = { model };
  if (provider === 'openai-compatible') return { provider, name: id, baseURL: edit.baseURL, apiConnection };
  if (provider === 'ollama') return { provider, baseURL: baseURL!, apiConnection };
  return { provider, baseURL, apiConnection };
}
