import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import { discoverModelClis } from '@/server/llm/model-discovery';
import { readModels, updateModels } from '@/server/llm/model-settings';
import { cancelLogin, disconnectCodex, getConnections, loginState, startLogin } from '@/server/llm/model-auth';

export const runtime = 'nodejs';

const actionSchema = z.union([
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
  if (['busy', 'expired', 'cancelled', 'conflict'].includes(code)) return json({ error: code }, 409);
  if (code === 'keyFile') return json({ error: code }, 500);
  if (['headers', 'invalid', 'baseURL', 'duplicate', 'keyRequired'].includes(code) || error instanceof SyntaxError) {
    return json({ error: error instanceof SyntaxError ? 'invalid' : code }, 400);
  }
  return json({ error: 'failed' }, 500);
}

export function GET(request: NextRequest) {
  const denied = guard(request);
  if (denied) return denied;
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
    switch (op.action) {
      case 'discover': return json(await discoverModelClis());
      case 'status': return json(await getConnections());
      case 'start': return json(await startLogin());
      case 'poll': return json({ state: loginState(op.id) });
      case 'cancel': return json({ state: await cancelLogin(op.id) });
      case 'logout': await disconnectCodex(); return json({ ok: true });
    }
  } catch (error) { return failure(error); }
}
