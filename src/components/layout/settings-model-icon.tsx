import { Box, Server } from 'lucide-react';
import { cn } from '@/lib/cn';

// 服务商只认配置类型，兼容网关的自定义名称不能证明归属。
const providers = new Map([
  ['openai', 'openai'],
  ['anthropic', 'anthropic'],
  ['google', 'google'],
  ['google-cloud-oauth', 'google'],
  ['deepseek', 'deepseek'],
  ['mistral', 'mistral'],
  ['xai', 'xai'],
  ['ollama', 'ollama'],
  ['codex-cli', 'codex'],
  ['claude-code', 'claude'],
  ['antigravity-cli', 'antigravity'],
  ['github-copilot-cli', 'githubcopilot'],
  ['pi-cli', 'pi'],
  ['qwen-code', 'qwen'],
  ['opencode-cli', 'opencode'],
]);

const families: [RegExp, string][] = [
  [/^(?:gpt|chatgpt|o[1-9]|text-embedding|dall-e|whisper)\b/, 'openai'],
  [/^codex\b/, 'codex'],
  [/^(?:claude|sonnet|opus|haiku)\b/, 'claude'],
  [/^(?:gemini|imagen|veo)\b/, 'gemini'],
  [/^gemma\d*\b/, 'gemma'],
  [/^deepseek\b/, 'deepseek'],
  [/^(?:mistral|mixtral|codestral|pixtral|ministral|devstral|magistral)\b/, 'mistral'],
  [/^grok\b/, 'grok'],
  [/^qwen\d*\b/, 'qwen'],
  [/^(?:chat)?glm\d*\b/, 'zhipu'],
  [/^(?:kimi|moonshot)\b/, 'kimi'],
  [/^minimax\b/, 'minimax'],
  [/^(?:doubao|seedance|seedream)\b/, 'doubao'],
  [/^hunyuan\b/, 'hunyuan'],
  [/^(?:ernie|wenxin)\b/, 'wenxin'],
  [/^(?:command|cohere)\b/, 'cohere'],
  [/^sonar\b/, 'perplexity'],
  [/^(?:meta-)?llama\d*\b/, 'meta'],
];

function modelBrand(model: string, provider: string) {
  // 接受带命名空间的模型 ID 和 Ollama 标签，只匹配末段的模型族。
  const id = model.trim().toLowerCase().split('/').pop()!.replaceAll('_', '-');
  if (id === 'default' && (provider.endsWith('-cli') || provider === 'claude-code' || provider === 'qwen-code')) {
    return providers.get(provider);
  }
  return families.find(([pattern]) => pattern.test(id))?.[1];
}

const monochrome = new Set(['openai', 'anthropic', 'xai', 'grok', 'ollama', 'kimi', 'githubcopilot', 'pi', 'opencode']);

export function ModelFieldIcon({ provider = '', model }: { provider?: string; model?: string }) {
  const brand = model === undefined ? providers.get(provider) : modelBrand(model, provider);
  const fallback = model === undefined ? <Server size={16} /> : <Box size={16} />;
  return (
    <span
      aria-hidden
      className={cn(
        'pointer-events-none absolute left-3 top-1/2 grid size-[18px] -translate-y-1/2 place-items-center bg-contain bg-center bg-no-repeat text-foreground-tertiary',
        brand && monochrome.has(brand) && 'dark:invert dark:hue-rotate-180',
      )}
      style={brand ? { backgroundImage: `url(/model-icons/${brand}.svg)` } : undefined}
    >
      {!brand && fallback}
    </span>
  );
}
