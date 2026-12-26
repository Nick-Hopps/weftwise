import type { JSONValue } from '@ai-sdk/provider';
import { z } from 'zod';
import { MODEL_API_PROVIDERS, ModelIdSchema, MODEL_OAUTH_PROVIDERS, type ModelOAuthProvider } from '@/lib/contracts';

export function isOAuthProvider(kind: string): kind is ModelOAuthProvider {
  return MODEL_OAUTH_PROVIDERS.some(provider => provider === kind);
}

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

const BUILTIN_LLM_TASKS = ['query', 'lint', 'merge', 'split', 'embedding', 'curate', 'fix'] as const;
// 多阶段流水线的某一阶段用 `<pipeline>:<stage>` 形式的 task key（如 `ingest:planner`），
// 由 agent-loop 从 skill id（`ingest-planner`）派生（见 skillTaskKey）。开放命名空间。
export const LLMTaskSchema = z.string().refine(
  (s) => (BUILTIN_LLM_TASKS as readonly string[]).includes(s) || /^[a-z0-9][a-z0-9-]*:[a-z0-9][a-z0-9-]*$/.test(s),
  { message: "Task must be 'query', 'lint', 'merge', 'split', 'curate', 'fix', 'embedding', or a pipeline stage '<pipeline>:<stage>' (e.g. 'ingest:planner')" },
);

export const CLI_PROVIDER_KINDS = ['codex-cli', 'claude-code', 'antigravity-cli', 'github-copilot-cli', 'pi-cli', 'qwen-code', 'opencode-cli'] as const;
export type CliProvider = typeof CLI_PROVIDER_KINDS[number];

export const LLMProviderKindSchema = z.enum([...MODEL_API_PROVIDERS, ...CLI_PROVIDER_KINDS, ...MODEL_OAUTH_PROVIDERS]);

// ---------------------------------------------------------------------------
// Provider profile schemas (discriminated union on `provider`)
// ---------------------------------------------------------------------------

const BaseProviderProfileSchema = z.object({
  apiConnection: z.object({
    model: ModelIdSchema,
    encryptedKey: z.string().min(1).optional(),
  }).strict().optional(),
  apiKeyEnv: z.string().min(1).optional(),
  baseURL: z.string().url().optional(),
});

export const AnthropicProfileSchema = BaseProviderProfileSchema.extend({
  provider: z.literal('anthropic'),
});

export const OpenAIProfileSchema = BaseProviderProfileSchema.extend({
  provider: z.literal('openai'),
});

export const GoogleProfileSchema = BaseProviderProfileSchema.extend({
  provider: z.literal('google'),
});

export const DeepSeekProfileSchema = BaseProviderProfileSchema.extend({
  provider: z.literal('deepseek'),
});

export const MistralProfileSchema = BaseProviderProfileSchema.extend({
  provider: z.literal('mistral'),
});

export const XAIProfileSchema = BaseProviderProfileSchema.extend({
  provider: z.literal('xai'),
});

export const OllamaProfileSchema = BaseProviderProfileSchema.extend({
  provider: z.literal('ollama'),
  baseURL: z.string().url().default('http://localhost:11434'),
});

export const OpenAICompatibleProfileSchema = BaseProviderProfileSchema.extend({
  provider: z.literal('openai-compatible'),
  name: z.string().min(1),
  baseURL: z.string().url(),
  headers: z.record(z.string(), z.string()).optional(),
});

// CLI 只认固定可执行文件，只允许选择预定义的登录目录，不开放命令、环境变量和请求头。
export const CodexCliProfileSchema = z.object({
  provider: z.literal('codex-cli'),
  auth: z.literal('weftwise').optional(),
}).strict();
export const ClaudeCodeProfileSchema = z.object({ provider: z.literal('claude-code') }).strict();

export const AntigravityProfileSchema = z.object({ provider: z.literal('antigravity-cli') }).strict();
export const CopilotProfileSchema = z.object({ provider: z.literal('github-copilot-cli') }).strict();

export const LLMProviderProfileSchema = z.discriminatedUnion('provider', [
  z.object({ provider: z.enum(MODEL_OAUTH_PROVIDERS) }).strict(),
  AnthropicProfileSchema,
  OpenAIProfileSchema,
  GoogleProfileSchema,
  DeepSeekProfileSchema,
  MistralProfileSchema,
  XAIProfileSchema,
  OllamaProfileSchema,
  OpenAICompatibleProfileSchema,
  CodexCliProfileSchema,
  ClaudeCodeProfileSchema,
  AntigravityProfileSchema,
  CopilotProfileSchema,
  z.object({ provider: z.literal('pi-cli') }).strict(),
  z.object({ provider: z.literal('qwen-code') }).strict(),
  z.object({ provider: z.literal('opencode-cli') }).strict(),
]).refine(p => !('apiConnection' in p && p.apiConnection && p.apiKeyEnv),
  '页面管理的连接不能同时引用环境变量');

// ---------------------------------------------------------------------------
// Shared JSON value schema (for providerOptions)
// ---------------------------------------------------------------------------

const JSONValueSchema: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(JSONValueSchema),
    z.record(z.string(), JSONValueSchema),
  ]),
);

// ---------------------------------------------------------------------------
// Route config (per-task overrides + defaults)
// ---------------------------------------------------------------------------

export const LLMRouteConfigSchema = z.object({
  /** 暂用 CLI 或 OAuth 时，记录本行自定义请求头的原 API profile。仅供设置页还原。 */
  headersProfile: z.string().min(1).optional(),
  headersFingerprint: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  profile: z.string().min(1).optional(),
  model: z.string().min(1).optional(),

  // --- AI SDK CallSettings ---
  maxTokens: z.number().int().positive().optional(),
  temperature: z.number().min(0).max(2).optional(),
  topP: z.number().min(0).max(1).optional(),
  topK: z.number().int().positive().optional(),
  presencePenalty: z.number().min(-1).max(1).optional(),
  frequencyPenalty: z.number().min(-1).max(1).optional(),
  stopSequences: z.array(z.string()).optional(),
  seed: z.number().int().optional(),
  maxRetries: z.number().int().min(0).optional(),
  headers: z.record(z.string(), z.string()).optional(),

  // --- Provider-specific options (e.g. Anthropic thinking, OpenAI style) ---
  providerOptions: z.record(z.string(), z.record(z.string(), JSONValueSchema)).optional(),

  // --- App-level settings ---
  timeoutMs: z.number().int().positive().optional(),
  /** 模型输入上下文窗口（token）。AI SDK 不暴露该元数据，由配置声明；仅用于预算推算，不进 SDK 调用。 */
  contextWindow: z.number().int().positive().optional(),
  /** 学习路线整体重排的篇数质量上限（仅 `reading-path:order` 消费）。 */
  fullRerankLimit: z.number().int().positive().optional(),
});

export const LLMDefaultRouteConfigSchema = LLMRouteConfigSchema.extend({
  profile: z.string().min(1),
  model: z.string().min(1),
});

// ---------------------------------------------------------------------------
// Top-level config file schema
// ---------------------------------------------------------------------------

export const LLMConfigFileSchema = z
  .object({
    $schema: z.string().optional(),
    version: z.literal(1),
    defaults: LLMDefaultRouteConfigSchema,
    tasks: z.record(LLMTaskSchema, LLMRouteConfigSchema).default({}),
    providers: z.record(z.string().min(1), LLMProviderProfileSchema),
  })
  .superRefine((config, ctx) => {
    const checkProfileRef = (
      profileName: string | undefined,
      path: (string | number)[],
    ) => {
      if (!profileName) return;
      if (!config.providers[profileName]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Unknown provider profile "${profileName}". Available: ${Object.keys(config.providers).join(', ')}`,
          path,
        });
      }
    };

    checkProfileRef(config.defaults.profile, ['defaults', 'profile']);
    for (const [taskKey, taskConfig] of Object.entries(config.tasks ?? {})) {
      checkProfileRef(taskConfig?.profile, ['tasks', taskKey, 'profile']);
    }
  });

// ---------------------------------------------------------------------------
// Exported types
// ---------------------------------------------------------------------------

export type LLMTask = z.infer<typeof LLMTaskSchema>;
/** 本机 CLI 的上下文由客户端管理，按每次调用返回的实际用量记账。 */
export function isCliRoute(route: ResolvedTaskRoute): boolean {
  return isCliProvider(route.provider?.provider);
}

export function isCliProvider(kind: string): kind is CliProvider {
  return CLI_PROVIDER_KINDS.some(provider => provider === kind);
}

export type LLMProviderKind = z.infer<typeof LLMProviderKindSchema>;
export type LLMProviderProfile = z.infer<typeof LLMProviderProfileSchema>;
export type ApiProfile = Exclude<LLMProviderProfile, { provider: CliProvider | ModelOAuthProvider }>;
export type LLMRouteOverride = z.infer<typeof LLMRouteConfigSchema>;
export type LLMDefaultRouteConfig = z.infer<typeof LLMDefaultRouteConfigSchema>;
export type LLMConfigFile = z.infer<typeof LLMConfigFileSchema>;

/** Fully resolved route ready for provider instantiation. */
export interface ResolvedTaskRoute {
  task: LLMTask;
  profileName: string;
  provider: LLMProviderProfile;
  model: string;

  // AI SDK CallSettings
  maxTokens: number;
  temperature?: number;
  topP?: number;
  topK?: number;
  presencePenalty?: number;
  frequencyPenalty?: number;
  stopSequences?: string[];
  seed?: number;
  maxRetries?: number;
  headers?: Record<string, string>;

  // Provider-specific options
  providerOptions?: Record<string, Record<string, JSONValue>>;

  // App-level
  timeoutMs: number;
  contextWindow?: number;
  fullRerankLimit?: number;
  /** Human-readable label for logging, e.g. "anthropic:claude-sonnet-4-6" */
  logLabel: string;
}
