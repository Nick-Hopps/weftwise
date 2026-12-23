import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ModelConnection, ModelConnections, ModelLogin, ModelLoginState } from '@/lib/contracts';
import { clientEnv, CODEX_FILE_STORE, signalCli, useCliProcessGroup } from './cli-process';

const scratch = () => mkdtempSync(join(tmpdir(), 'weftwise-login-'));

async function command(target: keyof ModelConnections, logout = false, timeoutMs = 10000): Promise<ModelConnection> {
  const agy = target === 'agy';
  const claude = target === 'claude';
  const dedicated = target === 'dedicated';
  const args = agy ? ['login', '--status'] : claude ? ['--safe-mode', '--setting-sources', 'user', 'auth', 'status']
    : [...(logout ? ['logout'] : ['login', 'status']), ...(dedicated ? CODEX_FILE_STORE : [])];
  const dir = scratch();
  try {
    const env = clientEnv(agy ? 'antigravity-cli' : claude ? 'claude-code' : 'codex-cli', dedicated ? 'weftwise' : undefined);
    return await new Promise<ModelConnection>((resolve) => {
      const child = spawn(agy ? 'agy' : claude ? 'claude' : 'codex', args, {
        env, cwd: dir, detached: useCliProcessGroup, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      });
      let done = false;
      let stdout = '';
      let stderr = '';
      let bytes = 0;
      const timer = setTimeout(() => stop('error'), timeoutMs);
      function stop(result: ModelConnection) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signalCli(child, 'SIGKILL');
        child.stdout.destroy();
        child.stderr.destroy();
        resolve(result);
      }
      for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding('utf8');
        stream.on('data', (chunk: string) => {
          bytes += Buffer.byteLength(chunk);
          if (bytes > 65536) return stop('error');
          if (stream === child.stdout) stdout += chunk;
          else stderr += chunk;
        });
        stream.on('error', () => stop('error'));
      }
      child.once('error', (err: NodeJS.ErrnoException) => stop(err.code === 'ENOENT' ? 'missing' : 'error'));
      child.once('close', code => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (logout) return resolve(code === 0 ? 'signedOut' : 'error');
        if (code !== 0 && code !== 1) return resolve('error');
        if (agy) return resolve(code === 0 ? 'connected' : 'signedOut');
        if (claude) {
          try {
            const result = JSON.parse(stdout);
            if (result.loggedIn === false) return resolve('signedOut');
            if (code || result.loggedIn !== true) return resolve('error');
            if (result.authMethod === 'third_party' || env.ANTHROPIC_BASE_URL) return resolve('external');
            if (result.authMethod === 'claude.ai') return resolve('subscription');
            if (['api_key', 'api_key_helper'].includes(result.authMethod)) return resolve('api');
            return resolve('connected');
          } catch { return resolve('error'); }
        }
        const text = stderr + stdout;
        if (code) return resolve(/not logged in/i.test(text) ? 'signedOut' : 'error');
        if (/logged in using chatgpt/i.test(text)) return resolve('subscription');
        resolve(/api key/i.test(text) ? 'api' : 'connected');
      });
    });
  } catch { return 'error'; }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

export async function getConnections(): Promise<ModelConnections & { pending?: string }> {
  const [personal, dedicated, claude, agy] = await Promise.all([
    command('personal'), command('dedicated'), command('claude'), command('agy'),
  ]);
  const current = runtime.weftwiseLogin;
  return { personal, dedicated, claude, agy, pending: current?.state === 'pending' ? current.id : undefined };
}

// 登录回调由同一 Web 实例中的官方 app-server 接收。只保留最近一次状态，链接不入缓存。
interface Session {
  id: string;
  state: ModelLoginState;
  cancel?: () => Promise<ModelLoginState>;
}
const runtime = globalThis as typeof globalThis & { weftwiseLogin?: Session; weftwiseLoggingOut?: boolean };

function requireIdle() {
  if (runtime.weftwiseLogin?.state === 'pending' || runtime.weftwiseLoggingOut) throw new Error('busy');
}

export function loginState(id: string): ModelLoginState {
  const session = runtime.weftwiseLogin;
  return session?.id === id ? session.state : 'expired';
}

export async function disconnectCodex(timeoutMs = 10000) {
  requireIdle();
  runtime.weftwiseLoggingOut = true;
  try {
    if (await command('dedicated', true, timeoutMs) !== 'signedOut') throw new Error('logout_failed');
  } finally { runtime.weftwiseLoggingOut = false; }
}

export async function cancelLogin(id: string): Promise<ModelLoginState> {
  const session = runtime.weftwiseLogin;
  if (session?.id !== id) throw new Error('expired');
  return session.cancel ? session.cancel() : session.state;
}

function officialUrl(raw: string) {
  const url = new URL(raw);
  if (!['https://auth.openai.com', 'https://chatgpt.com'].includes(url.origin)
    || url.username || url.password) throw new Error('login_failed');
  return url.href;
}

/** 只处理授权相关的 JSON-RPC 消息。拒绝透传任何进程报错、身份字段或令牌。 */
export async function startLogin(timeoutMs = 5 * 60_000): Promise<ModelLogin> {
  requireIdle();
  const env = clientEnv('codex-cli', 'weftwise');
  const dir = scratch();
  const child = spawn('codex', ['app-server', '--stdio', ...CODEX_FILE_STORE], {
    cwd: dir, env, detached: useCliProcessGroup, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
  });
  return new Promise<ModelLogin>((resolve, reject) => {
    let loginId: string | undefined;
    let phase: 'init' | 'read' | 'login' | 'waiting' | 'verify' | 'cancel' = 'init';
    let timer = setTimeout(() => finish('failed'), 12000);
    let terminal: Exclude<ModelLoginState, 'pending'> | undefined;
    let resolveClosed!: (state: ModelLoginState) => void;
    const closed = new Promise<ModelLoginState>(done => { resolveClosed = done; });
    const session: Session = {
      id: randomUUID(),
      state: 'pending',
      cancel: () => {
        // 链接发出前可直接终止。收到成功通知后只能等复核结果，不能代用户注销。
        if (!terminal && !loginId) finish('cancelled');
        else if (!terminal && phase === 'waiting') {
          phase = 'cancel';
          clearTimeout(timer);
          timer = setTimeout(() => finish('failed'), 3000);
          send('account/login/cancel', 5, { loginId });
        }
        return closed;
      },
    };
    runtime.weftwiseLogin = session;

    function finish(state: Exclude<ModelLoginState, 'pending'>) {
      if (terminal) return;
      terminal = state;
      clearTimeout(timer);
      child.stdin.end();
      signalCli(child, 'SIGTERM');
      timer = setTimeout(() => {
        signalCli(child, 'SIGKILL');
        // 即使有其他进程继承了管道，也不让下一次授权永久等待 close。
        child.stdin.destroy();
        child.stdout.destroy();
        settle();
      }, 1000);
      timer.unref();
    }
    function send(method: string, id?: number, params?: object) {
      child.stdin.write(JSON.stringify({ method, id, params }) + '\n');
    }
    function verifyAccount() {
      phase = 'verify';
      clearTimeout(timer);
      timer = setTimeout(() => finish('failed'), 10000);
      send('account/read', 4, { refreshToken: false });
    }
    function handle(line: string) {
      if (terminal || !line.trim()) return;
      const { id, method, params, result, error } = JSON.parse(line);
      if (phase === 'verify' && id === 5) return;
      if (error) return finish('failed');
      if (phase === 'init' && id === 1 && result) {
        phase = 'read';
        send('initialized');
        send('account/read', 2, { refreshToken: false });
      } else if (phase === 'read' && id === 2) {
        // 不覆盖已经存在的专用身份，须先由用户主动断开。
        if (result?.account !== null) return finish('failed');
        phase = 'login';
        send('account/login/start', 3, { type: 'chatgpt' });
      } else if (phase === 'login' && id === 3) {
        if (result?.type !== 'chatgpt' || !result.loginId || typeof result.loginId !== 'string') return finish('failed');
        const url = officialUrl(result.authUrl);
        loginId = result.loginId;
        phase = 'waiting';
        clearTimeout(timer);
        timer = setTimeout(() => finish('expired'), timeoutMs);
        resolve({ id: session.id, url });
      } else if ((phase === 'waiting' || phase === 'cancel') && method === 'account/login/completed' && params?.loginId === loginId) {
        if (params.success === true) verifyAccount();
        else if (phase === 'waiting') finish('failed');
      } else if (phase === 'verify' && id === 4) {
        finish(result?.account?.type === 'chatgpt' ? 'connected' : 'failed');
      } else if (phase === 'cancel' && id === 5) {
        if (result?.status === 'notFound') verifyAccount();
        else finish(result?.status === 'canceled' ? 'cancelled' : 'failed');
      }
    }
    let buffer = '';
    let bytes = 0;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > 1024 * 1024) return finish('failed');
      const lines = (buffer + chunk).split('\n');
      buffer = lines.pop()!;
      try { for (const line of lines) handle(line); }
      catch { finish('failed'); }
    });
    child.on('error', () => finish('failed'));
    child.stdin.on('error', () => finish('failed'));
    child.stdout.on('error', () => finish('failed'));
    function settle() {
      if (session.state !== 'pending') return;
      clearTimeout(timer);
      terminal ??= 'failed';
      session.state = terminal;
      delete session.cancel;
      if (!loginId) reject(new Error(terminal === 'cancelled' ? 'cancelled' : 'login_failed'));
      resolveClosed(terminal);
      rmSync(dir, { recursive: true, force: true });
    }
    child.once('close', settle);
    send('initialize', 1, { clientInfo: { name: 'weftwise', title: 'Weftwise', version: '1.0.0' } });
  });
}
