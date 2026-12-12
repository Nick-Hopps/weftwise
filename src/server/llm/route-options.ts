import type { LLMConfigFile, LLMProviderProfile, LLMRouteOverride } from './config-schema';

export function routeLabel(provider: LLMProviderProfile, model: string) {
  return (provider.provider === 'openai-compatible' ? provider.name : provider.provider) + ':' + model;
}

export function hasEmbeddingModel(config: LLMConfigFile): boolean {
  return !!config.tasks?.embedding?.model;
}

export function taskOptions(config: LLMConfigFile, task: string): LLMRouteOverride {
  return config.tasks?.[task] ?? {};
}
