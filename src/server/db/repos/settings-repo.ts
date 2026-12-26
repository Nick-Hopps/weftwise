import { eq } from 'drizzle-orm';
import { getDb, getRawDb } from '../client';
import { appSettings } from '../schema';
import {
  DEFAULT_WIKI_LANGUAGE,
  WikiLanguageSchema,
  BodyFontSizeSchema,
  ReadingFontSchema,
  DEFAULT_READING_FONT,
  type ReadingFont,
  DEFAULT_BODY_FONT_SIZE,
  DEFAULT_READING_WIDTH,
  DEFAULT_READING_LINE_HEIGHT,
  ReadingLineHeightSchema,
  ReadingWidthSchema,
  type ReadingPreferences,
  AgentMaxParallelSubAgentsSchema,
  AgentMaxStepsSchema,
  AgentMaxTokensPerJobSchema,
  AgentTaskRouterModeSchema,
  DEFAULT_AGENT_MAX_PARALLEL_SUB_AGENTS,
  DEFAULT_AGENT_MAX_STEPS,
  DEFAULT_AGENT_MAX_TOKENS_PER_JOB,
  DEFAULT_AGENT_TASK_ROUTER_MODE,
  AgentAutoCurateSchema,
  DEFAULT_AGENT_AUTO_CURATE,
  type AgentTaskRouterMode,
  DEFAULT_INGEST_CONCURRENCY,
  IngestConcurrencySchema,
  WebSearchProviderSchema,
  WebSearchApiKeySchema,
  WebSearchMaxResultsSchema,
  DEFAULT_WEB_SEARCH_PROVIDER,
  DEFAULT_WEB_SEARCH_API_KEY,
  DEFAULT_WEB_SEARCH_MAX_RESULTS,
  type WebSearchProvider,
} from '@/lib/contracts';

const KEY_WIKI_LANGUAGE = 'wikiLanguage';
const KEY_READING_FONT = 'readingFont';
const KEY_READING_WIDTH = 'readingWidth';
const KEY_READING_LINE_HEIGHT = 'readingLineHeight';
const KEY_BODY_FONT_SIZE = 'bodyFontSize';
const KEY_AGENT_MAX_STEPS = 'agentMaxSteps';
const KEY_AGENT_MAX_TOKENS_PER_JOB = 'agentMaxTokensPerJob';
const KEY_AGENT_MAX_PARALLEL_SUB_AGENTS = 'agentMaxParallelSubAgents';
const KEY_AGENT_TASK_ROUTER_MODE = 'agentTaskRouterMode';
const KEY_AGENT_AUTO_CURATE = 'agentAutoCurate';
const KEY_INGEST_CONCURRENCY = 'ingestConcurrency';

const KEY_WEB_SEARCH_PROVIDER = 'webSearchProvider';
const KEY_WEB_SEARCH_API_KEY = 'webSearchApiKey';
const KEY_WEB_SEARCH_MAX_RESULTS = 'webSearchMaxResults';

function readKey(key: string): string | undefined {
  const db = getDb();
  const row = db
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, key))
    .get();
  return row?.value;
}

function writeKey(key: string, value: string): void {
  const db = getDb();
  const now = new Date().toISOString();
  db.insert(appSettings)
    .values({ key, value, updatedAt: now })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value, updatedAt: now },
    })
    .run();
}

/**
 * Returns the configured wiki language. Falls back to DEFAULT_WIKI_LANGUAGE
 * when no row has been written yet. Reads the DB on every call so changes
 * made via the settings dialog take effect on the next LLM task without a
 * worker restart.
 */
export function getWikiLanguage(): string {
  return readKey(KEY_WIKI_LANGUAGE) ?? DEFAULT_WIKI_LANGUAGE;
}

/**
 * Persists a new wiki language. Validates via WikiLanguageSchema (throws on
 * empty / whitespace / over-long input). Returns the canonical (trimmed) value.
 */
export function setWikiLanguage(value: string): string {
  const validated = WikiLanguageSchema.parse(value);
  writeKey(KEY_WIKI_LANGUAGE, validated);
  return validated;
}

export function getReadingPreferences(): ReadingPreferences {
  return {
    bodyFontSize: getBodyFontSize(),
    readingFont: getReadingFont(),
    readingLineHeight: getReadingLineHeight(),
    readingWidth: getReadingWidth(),
  };
}

export function getReadingLineHeight(): number {
  const parsed = ReadingLineHeightSchema.safeParse(Number(readKey(KEY_READING_LINE_HEIGHT)));
  return parsed.success ? parsed.data : DEFAULT_READING_LINE_HEIGHT;
}

export function setReadingLineHeight(value: number) {
  writeKey(KEY_READING_LINE_HEIGHT, String(ReadingLineHeightSchema.parse(value)));
}

export function getReadingWidth(): number {
  const parsed = ReadingWidthSchema.safeParse(Number(readKey(KEY_READING_WIDTH)));
  return parsed.success ? parsed.data : DEFAULT_READING_WIDTH;
}

export function setReadingWidth(value: number) {
  writeKey(KEY_READING_WIDTH, String(ReadingWidthSchema.parse(value)));
}

export function getReadingFont(): ReadingFont {
  const value = ReadingFontSchema.safeParse(readKey(KEY_READING_FONT));
  return value.success ? value.data : DEFAULT_READING_FONT;
}

export function setReadingFont(value: ReadingFont): void {
  writeKey(KEY_READING_FONT, ReadingFontSchema.parse(value));
}

/** 缺失或无效时用默认字号，保留历史设置。 */
export function getBodyFontSize(): number {
  const raw = readKey(KEY_BODY_FONT_SIZE);
  if (raw === undefined) return DEFAULT_BODY_FONT_SIZE;
  const parsed = BodyFontSizeSchema.safeParse(Number(raw));
  return parsed.success ? parsed.data : DEFAULT_BODY_FONT_SIZE;
}

/** 持久化 14–22 的整数正文字号。 */
export function setBodyFontSize(value: number): number {
  const validated = BodyFontSizeSchema.parse(value);
  writeKey(KEY_BODY_FONT_SIZE, String(validated));
  return validated;
}

// ─────────────────────────────────────────────────────────────────
// Agent Runtime Configuration Keys (5 new settings)
// ─────────────────────────────────────────────────────────────────

function readNumber(key: string, fallback: number): number {
  const raw = readKey(key);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Returns the max agentic loop steps (1-200). Falls back to DEFAULT_AGENT_MAX_STEPS (25).
 * Reads DB on every call so changes take effect without worker restart.
 */
export function getAgentMaxSteps(): number {
  return readNumber(KEY_AGENT_MAX_STEPS, DEFAULT_AGENT_MAX_STEPS);
}

/**
 * Persists max agentic loop steps. Validates via AgentMaxStepsSchema (1-200).
 * Returns the validated value.
 */
export function setAgentMaxSteps(value: number): number {
  const v = AgentMaxStepsSchema.parse(value);
  writeKey(KEY_AGENT_MAX_STEPS, String(v));
  return v;
}

/**
 * Returns the max tokens per job (10k-5M). Falls back to DEFAULT_AGENT_MAX_TOKENS_PER_JOB (1.2M).
 * Reads DB on every call so changes take effect without worker restart.
 */
export function getAgentMaxTokensPerJob(): number {
  return readNumber(KEY_AGENT_MAX_TOKENS_PER_JOB, DEFAULT_AGENT_MAX_TOKENS_PER_JOB);
}

/**
 * Persists max tokens per job. Validates via AgentMaxTokensPerJobSchema (10k-5M).
 * Returns the validated value.
 */
export function setAgentMaxTokensPerJob(value: number): number {
  const v = AgentMaxTokensPerJobSchema.parse(value);
  writeKey(KEY_AGENT_MAX_TOKENS_PER_JOB, String(v));
  return v;
}

/**
 * Returns max parallel sub-agents (1-10). Falls back to DEFAULT_AGENT_MAX_PARALLEL_SUB_AGENTS (3).
 * Reads DB on every call so changes take effect without worker restart.
 */
export function getAgentMaxParallelSubAgents(): number {
  return readNumber(KEY_AGENT_MAX_PARALLEL_SUB_AGENTS, DEFAULT_AGENT_MAX_PARALLEL_SUB_AGENTS);
}

/**
 * Persists max parallel sub-agents. Validates via AgentMaxParallelSubAgentsSchema (1-10).
 * Returns the validated value.
 */
export function setAgentMaxParallelSubAgents(value: number): number {
  const v = AgentMaxParallelSubAgentsSchema.parse(value);
  writeKey(KEY_AGENT_MAX_PARALLEL_SUB_AGENTS, String(v));
  return v;
}

/**
 * Returns task router mode ('task-router-only' | 'frontmatter-override').
 * Falls back to DEFAULT_AGENT_TASK_ROUTER_MODE ('frontmatter-override').
 * Reads DB on every call so changes take effect without worker restart.
 */
export function getAgentTaskRouterMode(): AgentTaskRouterMode {
  const raw = readKey(KEY_AGENT_TASK_ROUTER_MODE);
  if (raw === undefined) return DEFAULT_AGENT_TASK_ROUTER_MODE;
  const parsed = AgentTaskRouterModeSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_AGENT_TASK_ROUTER_MODE;
}

/**
 * Persists task router mode. Validates via AgentTaskRouterModeSchema.
 * Returns the validated value.
 */
export function setAgentTaskRouterMode(value: AgentTaskRouterMode): AgentTaskRouterMode {
  const v = AgentTaskRouterModeSchema.parse(value);
  writeKey(KEY_AGENT_TASK_ROUTER_MODE, v);
  return v;
}

/**
 * Returns whether ingest auto-triggers a curation pass on success. Falls back to
 * DEFAULT_AGENT_AUTO_CURATE (true). Stored as 'true'/'false' string in app_settings.
 * Reads DB on every call so the toggle takes effect without a worker restart.
 */
export function getAgentAutoCurate(): boolean {
  const raw = readKey(KEY_AGENT_AUTO_CURATE);
  if (raw === undefined) return DEFAULT_AGENT_AUTO_CURATE;
  return raw === 'true';
}

/**
 * Persists the auto-curate toggle. Validates via AgentAutoCurateSchema.
 * Returns the validated value.
 */
export function setAgentAutoCurate(value: boolean): boolean {
  const v = AgentAutoCurateSchema.parse(value);
  writeKey(KEY_AGENT_AUTO_CURATE, String(v));
  return v;
}

/**
 * Returns ingest worker concurrency (1-4). Falls back to DEFAULT_INGEST_CONCURRENCY (2).
 * Reads DB on every call so changes take effect without worker restart.
 */
export function getIngestConcurrency(): number {
  return readNumber(KEY_INGEST_CONCURRENCY, DEFAULT_INGEST_CONCURRENCY);
}

/** Persists ingest concurrency. Validates via IngestConcurrencySchema (1-4). */
export function setIngestConcurrency(value: number): number {
  const v = IngestConcurrencySchema.parse(value);
  writeKey(KEY_INGEST_CONCURRENCY, String(v));
  return v;
}

// ─────────────────────────────────────────────────────────────────
// Web Search Backend Configuration (⑨ verifier 联网核查)
// 全 app 单实例配置；服务层每次实时读，UI 改即时生效、无需重启 worker。
// ─────────────────────────────────────────────────────────────────

export function getWebSearchProvider(): WebSearchProvider {
  const raw = readKey(KEY_WEB_SEARCH_PROVIDER);
  if (raw === undefined) return DEFAULT_WEB_SEARCH_PROVIDER;
  const parsed = WebSearchProviderSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_WEB_SEARCH_PROVIDER;
}

export function setWebSearchProvider(value: WebSearchProvider): WebSearchProvider {
  const v = WebSearchProviderSchema.parse(value);
  writeKey(KEY_WEB_SEARCH_PROVIDER, v);
  return v;
}

// 旧库只有 Tavily，原键只属于它。新服务无配置时绝不借用原键。
function webSearchKey(provider: WebSearchProvider): string {
  return provider === 'tavily' ? KEY_WEB_SEARCH_API_KEY : `${KEY_WEB_SEARCH_API_KEY}:${provider}`;
}

export function getWebSearchApiKey(provider = getWebSearchProvider()): string {
  return readKey(webSearchKey(provider)) ?? DEFAULT_WEB_SEARCH_API_KEY;
}

export function setWebSearchApiKey(value: string, provider = getWebSearchProvider()): string {
  const v = WebSearchApiKeySchema.parse(value);
  writeKey(webSearchKey(provider), v);
  return v;
}

/** 仅记录手选的模型连接名。空串表示没有绑定，模型密钥从不写入设置表。 */
export function getWebSearchModelProfile(provider: WebSearchProvider): string | undefined {
  return readKey(`webSearchModelProfile:${provider}`) || undefined;
}

export function setWebSearchModelProfile(provider: WebSearchProvider, profile: string | null): void {
  writeKey(`webSearchModelProfile:${provider}`, profile ?? '');
}

export function getWebSearchMaxResults(): number {
  const parsed = WebSearchMaxResultsSchema.safeParse(readNumber(KEY_WEB_SEARCH_MAX_RESULTS, DEFAULT_WEB_SEARCH_MAX_RESULTS));
  return parsed.success ? parsed.data : DEFAULT_WEB_SEARCH_MAX_RESULTS;
}

export function setWebSearchMaxResults(value: number): number {
  const v = WebSearchMaxResultsSchema.parse(value);
  writeKey(KEY_WEB_SEARCH_MAX_RESULTS, String(v));
  return v;
}

/** 在同一快照读取所选服务、独立密钥和模型引用，调用侧再解析实际凭据。 */
export function getWebSearchConfig(): {
  provider: WebSearchProvider;
  apiKey: string;
  modelProfile?: string;
  maxResults: number;
} {
  return getRawDb().transaction(() => {
    const provider = getWebSearchProvider();
    return {
      provider, apiKey: getWebSearchApiKey(provider),
      modelProfile: getWebSearchModelProfile(provider), maxResults: getWebSearchMaxResults(),
    };
  })();
}

