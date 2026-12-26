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
  getConfiguredWebSearchProviders,
  setWebSearchProvider,
  getWebSearchApiKey,
  setWebSearchApiKey,
  getWebSearchMaxResults,
  setWebSearchMaxResults,
} from '@/server/db/repos/settings-repo';
import { AppSettingsSchema, type AppSettings } from '@/lib/contracts';

export const runtime = 'nodejs';

function readSettings(): AppSettings {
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
    webSearchApiKey: getWebSearchApiKey(),
    webSearchMaxResults: getWebSearchMaxResults(),
  };
}

function settingsResponse(request: NextRequest) {
  const settings = readSettings();
  const headers = { 'Cache-Control': 'private, no-store' };
  if (request.nextUrl.searchParams.get('view') !== 'workspace') return NextResponse.json(settings, { headers });
  const { webSearchApiKey, ...visible } = settings;
  return NextResponse.json({
    ...visible,
    webSearchConfigured: !!webSearchApiKey.trim(),
    webSearchConfiguredProviders: getConfiguredWebSearchProviders(),
  }, { headers });
}

export async function GET(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;
  return getRawDb().transaction(() => settingsResponse(request))();
}

const PutBodySchema = AppSettingsSchema.partial();

export async function PUT(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = PutBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request body', details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  return getRawDb().transaction(() => {
    const d = parsed.data;
    // 旧工作台只认识 Tavily。别让过期页签里的无归属密钥覆盖另一家。
    if (d.webSearchApiKey !== undefined && !d.webSearchProvider && getWebSearchProvider() !== 'tavily') {
      return NextResponse.json({ error: 'Specify webSearchProvider when updating the key' }, { status: 409 });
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
    if (d.webSearchApiKey !== undefined) setWebSearchApiKey(d.webSearchApiKey, d.webSearchProvider ?? 'tavily');
    if (d.webSearchMaxResults !== undefined) setWebSearchMaxResults(d.webSearchMaxResults);

    return settingsResponse(request);
  }).immediate();
}
