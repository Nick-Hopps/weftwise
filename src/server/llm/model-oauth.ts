import { randomBytes, randomUUID } from 'node:crypto';
import {
  MODEL_OAUTH_PROVIDERS, type ModelLoginState, type ModelOAuthConnections,
  type ModelOAuthProvider, type ModelOAuthStatus,
} from '@/lib/contracts';
import { authorizationUrl, exchangeCode, oauthAvailability } from './oauth-client';
import { connectCredential, disconnectCredential, readCredential } from './oauth-store';

interface Login {
  id: string;
  state: ModelLoginState;
  pending?: {
    browser: string;
    state: string;
    verifier: string;
    callback: string;
    binding: string;
    expires: number;
    exchanging: boolean;
  };
}

// 与 Codex 相同，单个 Web 实例仅保留每家最新的一笔，重启即失效。清理时释放 verifier。
const runtime = globalThis as typeof globalThis & { weftwiseOAuth?: Map<ModelOAuthProvider, Login> };
const logins = runtime.weftwiseOAuth ??= new Map<ModelOAuthProvider, Login>();
export const LOGIN_SECONDS = 600;
const random = () => randomBytes(32).toString('base64url');
const callbackUrl = (provider: ModelOAuthProvider, origin: string) =>
  origin + '/api/settings/models/oauth/' + provider;

function settle(login: Login, state: Exclude<ModelLoginState, 'pending'>) {
  if (login.pending) {
    delete login.pending;
    login.state = state;
  }
  return login.state;
}

function current(provider: ModelOAuthProvider) {
  const login = logins.get(provider);
  if (login?.pending && login.pending.expires <= Date.now()) settle(login, 'expired');
  return login;
}

export function oauthConnections(origin: string): ModelOAuthConnections {
  function describe(provider: ModelOAuthProvider): ModelOAuthStatus {
    const callback = callbackUrl(provider, origin);
    const login = current(provider);
    return { ...oauthAvailability(provider), callback, pending: login?.pending ? login.id : undefined };
  }
  return Object.fromEntries(MODEL_OAUTH_PROVIDERS.map(p => [p, describe(p)])) as ModelOAuthConnections;
}

export function startOAuth(provider: ModelOAuthProvider, origin: string) {
  if (current(provider)?.pending || readCredential(provider)) throw new Error('busy');
  const state = random();
  const browser = random();
  const verifier = random();
  const callback = callbackUrl(provider, origin);
  const { url, binding } = authorizationUrl(provider, callback, state, verifier);
  const id = randomUUID();
  const expires = Date.now() + LOGIN_SECONDS * 1000;
  const login: Login = {
    id, state: 'pending',
    pending: { state, browser, callback, verifier, binding, expires, exchanging: false },
  };
  logins.set(provider, login);
  setTimeout(() => settle(login, 'expired'), LOGIN_SECONDS * 1000).unref();
  return { id, url, browser };
}

export function pollOAuth(provider: ModelOAuthProvider, id: string, cancel = false): ModelLoginState {
  const login = current(provider);
  if (login?.id !== id) return 'expired';
  return cancel ? settle(login, 'cancelled') : login.state;
}

export async function finishOAuth(
  provider: ModelOAuthProvider, origin: string, browser: string | undefined, state: string, code: string | null,
) {
  const login = current(provider);
  const pending = login?.pending;
  if (!login || !pending || pending.exchanging || pending.browser !== browser ||
      pending.state !== state || pending.callback !== callbackUrl(provider, origin)) throw new Error('expired');
  if (!code) return settle(login, 'cancelled');
  pending.exchanging = true;
  try {
    const value = await exchangeCode(provider, pending.binding, pending.callback, code, pending.verifier);
    // 换码和验证期间可以取消或超时。最后一次检查到同步写入之间不让出事件循环。
    if (current(provider) !== login || !login.pending) return login.state;
    connectCredential(provider, value);
    return settle(login, 'connected');
  } catch {
    return settle(login, 'failed');
  }
}

export function disconnectOAuth(provider: ModelOAuthProvider) {
  if (current(provider)?.pending) throw new Error('busy');
  try { disconnectCredential(provider); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'SQLITE_BUSY') throw new Error('busy');
    throw error;
  }
  logins.delete(provider);
}
