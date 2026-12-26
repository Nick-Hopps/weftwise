import { createHmac, randomBytes } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getRawDb } from '@/server/db/client';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import {
  getWikiLanguage,
  setWikiLanguage,
  getReadingPreferences,
  setReadingLineHeight,
  setReadingWidth,
  setReadingFont,
  setBodyFontSize,
  getAgentMaxSteps,
  setAgentMaxSteps,
  getAgentMaxTokensPerJob,
  setAgentMaxTokensPerJob,
  getAgentMaxParallelSubAgents,
  setAgentMaxParallelSubAgents,
  getAgentTaskRouterMode,
  setAgentTaskRouterMode,
  getAgentAutoCurate,
  setAgentAutoCurate,
  getIngestConcurrency,
  setIngestConcurrency,
  getWebSearchProvider,
  getWebSearchModelProfile,
  setWebSearchModelProfile,
  setWebSearchProvider,
  getWebSearchApiKey,
  setWebSearchApiKey,
  getWebSearchMaxResults,
  setWebSearchMaxResults,
} from '@/server/db/repos/settings-repo';
import {
  AppSettingsPatchSchema, WebSearchProviderSchema, type AppSettings, type AppSettingsPatch, type WebSearchProvider, type WorkspaceSettings,
} from '@/lib/contracts';
import { readSearchAccounts, resolveSearchCredentials } from '@/server/search/web-search-accounts';
import { isLocalModelRequest } from './local-model-request';

export const runtime = 'nodejs';

function readSettings(): Omit<AppSettings, 'webSearchApiKey'> {
  return {
    wikiLanguage: getWikiLanguage(),
    ...getReadingPreferences(),
    agentMaxSteps: getAgentMaxSteps(),
    agentMaxTokensPerJob: getAgentMaxTokensPerJob(),
    agentMaxParallelSubAgents: getAgentMaxParallelSubAgents(),
    agentTaskRouterMode: getAgentTaskRouterMode(),
    agentAutoCurate: getAgentAutoCurate(),
    ingestConcurrency: getIngestConcurrency(),
    webSearchProvider: getWebSearchProvider(),
    webSearchMaxResults: getWebSearchMaxResults(),
  };
}

type Accounts = ReturnType<typeof readSearchAccounts>;

function credentials(provider: WebSearchProvider, accounts: Accounts) {
  return resolveSearchCredentials({
    provider, apiKey: getWebSearchApiKey(provider), modelProfile: getWebSearchModelProfile(provider),
  }, accounts);
}

// 本机与非本机页面共用同一个不透明版本，不传出连接名或密钥。进程重启后旧窗口需刷新。
const revisionKey = randomBytes(32);
function accountRevision(provider: WebSearchProvider, accounts: Accounts) {
  if (provider !== 'deepseek' && provider !== 'zhipu') return undefined;
  // 即使账号名或密钥有无未变，轮换后的密钥也不能被旧窗口删除或覆盖。
  return createHmac('sha256', revisionKey)
    .update(JSON.stringify([
      provider, getWebSearchModelProfile(provider), getWebSearchApiKey(provider), [...accounts[provider]],
    ]))
    .digest('base64url');
}

// 生效的模型密钥永远不进入旧接口。工作台额外返回脱敏后的选择状态。
function settingsResponse(request: NextRequest, accounts?: Accounts) {
  const settings = readSettings();
  const headers = { 'Cache-Control': 'private, no-store' };
  if (!accounts) {
    return NextResponse.json({ ...settings, webSearchApiKey: getWebSearchApiKey(settings.webSearchProvider) }, { headers });
  }
  const local = isLocalModelRequest(request);
  const webSearchModelAccounts: NonNullable<WorkspaceSettings['webSearchModelAccounts']> = [];
  const webSearchConfiguredProviders: WebSearchProvider[] = [];
  const webSearchAccountRevisions: Partial<Record<WebSearchProvider, string>> = {};
  for (const provider of WebSearchProviderSchema.options) {
    const current = credentials(provider, accounts);
    const { apiKey, profiles, selected, missing, hasIndependentKey } = current;
    if (apiKey) webSearchConfiguredProviders.push(provider);
    const revision = accountRevision(provider, accounts);
    if (revision) webSearchAccountRevisions[provider] = revision;
    if (profiles.length || missing) {
      webSearchModelAccounts.push({
        provider, missing, hasIndependentKey, ...(local && { profiles, selected }),
        canRemoveIndependentKey: missing && !profiles.length && hasIndependentKey,
      });
    }
  }
  return NextResponse.json({
    ...settings, webSearchConfigured: webSearchConfiguredProviders.includes(settings.webSearchProvider),
    webSearchConfiguredProviders, webSearchModelAccounts, webSearchAccountRevisions,
  }, { headers });
}

export async function GET(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const accounts = request.nextUrl.searchParams.get('view') === 'workspace' ? readSearchAccounts() : undefined;
  return getRawDb().transaction(() => settingsResponse(request, accounts))();
}

/** 旧窗口不能改写被模型接管的独立密钥或解除暂停。 */
function searchConflict(provider: WebSearchProvider, patch: AppSettingsPatch, accounts: Accounts, workspace: boolean) {
  const { webSearchModelProfile: profile, webSearchApiKey: key, webSearchAccountRevision: expected } = patch;
  // 工作台写入模型服务必须携带版本，旧设置接口保留兼容行为。
  if ((workspace || expected !== undefined) && expected !== accountRevision(provider, accounts)) return true;
  const current = credentials(provider, accounts);
  if (profile === null) {
    const usableKey = key === undefined ? current.hasIndependentKey : !!key;
    return !current.missing || current.profiles.length > 0 || !usableKey;
  }
  if (profile !== undefined) {
    // 单账号自动复用时不创建手选绑定。失效后的显式重选除外。
    return key !== undefined || !current.profiles.includes(profile)
      || (!current.missing && current.profiles.length === 1 && !getWebSearchModelProfile(provider));
  }
  // 无可用账号时可以清掉旧独立密钥，失效的绑定仍然保留。
  if (key !== undefined && current.missing) return key !== '' || current.profiles.length > 0 || !current.hasIndependentKey;
  if (key !== undefined && current.profiles.length > 0) return true;
  return provider !== getWebSearchProvider() && current.profiles.length > 0 && !current.selected;
}

export async function PUT(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request, isLocalModelRequest(request) ? { matchHostHeader: true } : undefined);
  if (csrfError) return csrfError;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = AppSettingsPatchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request body', details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const d = parsed.data;
  const { webSearchProvider: provider, webSearchModelProfile: profile, webSearchAccountRevision: expected } = d;
  if (expected !== undefined && !provider) {
    return NextResponse.json({ error: 'Specify webSearchProvider when checking the account' }, { status: 400 });
  }
  if (profile !== undefined && (!provider || !isLocalModelRequest(request))) {
    return NextResponse.json({ error: 'Choose a model account locally with its provider' }, { status: 403 });
  }
  const workspace = request.nextUrl.searchParams.get('view') === 'workspace';
  const accounts = workspace || provider ? readSearchAccounts() : undefined;
  return getRawDb().transaction(() => {
    // 旧工作台只认识 Tavily。别让过期页签里的无归属密钥覆盖另一家。
    if (d.webSearchApiKey !== undefined && !d.webSearchProvider && getWebSearchProvider() !== 'tavily') {
      return NextResponse.json({ error: 'Specify webSearchProvider when updating the key' }, { status: 409 });
    }
    if (provider && accounts && searchConflict(provider, d, accounts, workspace)) {
      return NextResponse.json({ error: 'Refresh web search accounts and confirm your selection' }, { status: 409 });
    }
    if (d.readingWidth !== undefined) setReadingWidth(d.readingWidth);
    if (d.readingLineHeight !== undefined) setReadingLineHeight(d.readingLineHeight);
    if (d.wikiLanguage !== undefined) setWikiLanguage(d.wikiLanguage);
    if (d.readingFont !== undefined) setReadingFont(d.readingFont);
    if (d.bodyFontSize !== undefined) setBodyFontSize(d.bodyFontSize);
    if (d.agentMaxSteps !== undefined) setAgentMaxSteps(d.agentMaxSteps);
    if (d.agentMaxTokensPerJob !== undefined) setAgentMaxTokensPerJob(d.agentMaxTokensPerJob);
    if (d.agentMaxParallelSubAgents !== undefined) setAgentMaxParallelSubAgents(d.agentMaxParallelSubAgents);
    if (d.agentTaskRouterMode !== undefined) setAgentTaskRouterMode(d.agentTaskRouterMode);
    if (d.agentAutoCurate !== undefined) setAgentAutoCurate(d.agentAutoCurate);
    if (d.ingestConcurrency !== undefined) setIngestConcurrency(d.ingestConcurrency);
    if (d.webSearchProvider !== undefined) setWebSearchProvider(d.webSearchProvider);
    if (provider && profile !== undefined) setWebSearchModelProfile(provider, profile);
    if (d.webSearchApiKey !== undefined) setWebSearchApiKey(d.webSearchApiKey, d.webSearchProvider ?? 'tavily');
    if (d.webSearchMaxResults !== undefined) setWebSearchMaxResults(d.webSearchMaxResults);

    return settingsResponse(request, workspace ? accounts : undefined);
  }).immediate();
}
