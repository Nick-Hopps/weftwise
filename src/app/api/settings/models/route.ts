import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { MODEL_OAUTH_PROVIDERS } from '@/lib/contracts';
import {
  disconnectOAuth, finishOAuth, LOGIN_SECONDS, oauthConnections, pollOAuth, startOAuth,
} from '@/server/llm/model-oauth';
import { verifyOAuth } from '@/server/llm/oauth-client';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import { discoverModelClis } from '@/server/llm/model-discovery';
import { readModels, updateModels } from '@/server/llm/model-settings';
import { cancelLogin, disconnectCodex, getConnections, loginState, startLogin } from '@/server/llm/model-auth';

export const runtime = 'nodejs';

const provider = z.enum(MODEL_OAUTH_PROVIDERS);
const actionSchema = z.union([
  z.object({ action: z.enum(['oauthStart', 'oauthVerify', 'oauthDisconnect']), provider }).strict(),
  z.object({ action: z.enum(['oauthPoll', 'oauthCancel']), provider, id: z.string().uuid() }).strict(),
  z.object({
    action: z.literal('oauthFinish'), provider, state: z.string().length(43),
    code: z.string().min(1).max(8192).nullable(),
  }).strict(),
  z.object({ action: z.enum(['start', 'logout', 'status', 'discover']) }).strict(),
  z.object({ action: z.enum(['poll', 'cancel']), id: z.string().uuid() }).strict(),
]);

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store, private' } });
}

// 面向单机使用。即使开发环境没有 WIKI_API_KEY，写请求也要来自本地同源页面。
function guard(request: NextRequest) {
  const denied = requireAuth(request) ?? requireCsrf(request, { matchHostHeader: true });
  if (denied) return denied;
  const host = request.headers.get('host');
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  if (!host || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)
    || (site && site !== 'same-origin')
    || (origin && origin !== request.nextUrl.protocol + '//' + host)
    || (request.method !== 'GET' && (!origin || request.headers.get('content-type')?.split(';')[0] !== 'application/json'))) {
    return json({ error: 'local' }, 403);
  }
  return null;
}

function failure(error: unknown) {
  const code = error instanceof Error ? error.message : '';
  if (code === 'locked') return json({ error: code }, 423);
  if (['busy', 'expired', 'cancelled', 'conflict', 'notReady'].includes(code)) return json({ error: code }, 409);
  if (code === 'keyFile') return json({ error: code }, 500);
  if (['headers', 'invalid', 'baseURL', 'duplicate', 'keyRequired', 'unconfigured'].includes(code) || error instanceof SyntaxError) {
    return json({ error: error instanceof SyntaxError ? 'invalid' : code }, 400);
  }
  return json({ error: 'failed' }, 500);
}

export function GET(request: NextRequest) {
  const denied = guard(request);
  if (denied) return denied;
  if (request.nextUrl.searchParams.get('view') === 'oauth') {
    return json(oauthConnections(request.nextUrl.protocol + '//' + request.headers.get('host')));
  }
  try { return json(readModels()); }
  catch { return json({ error: 'config' }, 422); }
}

export async function PUT(request: NextRequest) {
  const denied = guard(request);
  if (denied) return denied;
  try { return json(updateModels(await request.json())); }
  catch (error) { return failure(error); }
}

export async function POST(request: NextRequest) {
  const denied = guard(request);
  if (denied) return denied;
  try {
    const parsed = actionSchema.safeParse(await request.json());
    if (!parsed.success) return json({ error: 'invalid' }, 400);
    const op = parsed.data;
    const origin = request.headers.get('origin')!;
    switch (op.action) {
      case 'oauthStart': {
        const { id, url, browser } = startOAuth(op.provider, origin);
        const response = json({ id, url });
        response.cookies.set('ww-' + op.provider, browser, {
          httpOnly: true, sameSite: 'strict', secure: origin.startsWith('https:'),
          path: '/api/settings/models', maxAge: LOGIN_SECONDS,
        });
        return response;
      }
      case 'oauthFinish': {
        const browser = request.cookies.get('ww-' + op.provider)?.value;
        return json({ state: await finishOAuth(op.provider, origin, browser, op.state, op.code) });
      }
      case 'oauthPoll':
      case 'oauthCancel': return json({ state: pollOAuth(op.provider, op.id, op.action === 'oauthCancel') });
      case 'oauthVerify': await verifyOAuth(op.provider); return json({ ok: true });
      case 'oauthDisconnect': disconnectOAuth(op.provider); return json({ ok: true });
      case 'discover': return json(await discoverModelClis());
      case 'status': return json(await getConnections());
      case 'start': return json(await startLogin());
      case 'poll': return json({ state: loginState(op.id) });
      case 'cancel': return json({ state: await cancelLogin(op.id) });
      case 'logout': await disconnectCodex(); return json({ ok: true });
    }
  } catch (error) { return failure(error); }
}
