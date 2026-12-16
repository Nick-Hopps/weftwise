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

function settingsResponse(request: NextRequest, settings: AppSettings) {
  const headers = { 'Cache-Control': 'private, no-store' };
  if (request.nextUrl.searchParams.get('view') !== 'workspace') return NextResponse.json(settings, { headers });
  const { webSearchApiKey, ...visible } = settings;
  return NextResponse.json({ ...visible, webSearchConfigured: !!webSearchApiKey.trim() }, { headers });
}

export async function GET(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;
  return settingsResponse(request, readSettings());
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

  const updated = getRawDb().transaction(() => {
    const d = parsed.data;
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
    if (d.webSearchApiKey !== undefined) setWebSearchApiKey(d.webSearchApiKey);
    if (d.webSearchMaxResults !== undefined) setWebSearchMaxResults(d.webSearchMaxResults);

    return readSettings();
  })();
  return settingsResponse(request, updated);
}
