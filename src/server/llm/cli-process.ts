import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LLMProviderError } from './errors';

export type CliProvider = 'codex-cli' | 'claude-code';

const MAX_STDOUT = 16 * 1024 * 1024;

// 不继承整个 Web/Worker 环境，特别是项目 .env 中的 API key、数据库地址与登录密钥。
// CLI 从自己的用户目录加载凭据。Claude 的网关和模型别名也可能由用户的 shell 提供。
function clientEnv(provider: CliProvider): NodeJS.ProcessEnv {
  const names = [
    'PATH', 'HOME', 'USER', 'LOGNAME', 'USERPROFILE', 'SystemRoot', 'TMPDIR', 'TEMP', 'TMP',
    'LANG', 'LC_ALL', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
    'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE',
  ];
  if (provider === 'codex-cli') {
    names.push('CODEX_HOME');
  } else {
    names.push('CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL',
      'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_MODEL',
      ...Object.keys(process.env).filter(k => /^ANTHROPIC_DEFAULT_[A-Z]+_MODEL(_NAME)?$/.test(k)));
  }
  const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV ?? 'production' };
  for (const name of names) if (process.env[name] !== undefined) env[name] = process.env[name];
  return env;
}

function commandFor(provider: CliProvider, model: string) {
  if (model.startsWith('-') || /[\0\r\n]/.test(model)) throw new LLMProviderError('CLI 模型名无效');
  const selection = model === 'default' ? [] : ['--model', model];
  if (provider === 'codex-cli') {
    return {
      command: 'codex',
      args: [
        'exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only',
        '--ignore-user-config', '-c', 'project_doc_max_bytes=0', '-c', 'web_search="disabled"',
        ...['shell_tool', 'apps', 'plugins', 'hooks', 'image_generation', 'multi_agent']
          .flatMap(feature => ['--disable', feature]),
        ...selection, '-',
      ],
    };
  }
  return {
    command: 'claude',
    args: [
      '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--safe-mode', '--setting-sources', 'user', '--tools', '', '--strict-mcp-config',
      '--no-session-persistence', ...selection,
    ],
  };
}

export interface CliRequest {
  provider: CliProvider;
  model: string;
  prompt: string;
  signal: AbortSignal;
  onEvent: (event: Record<string, unknown>) => void;
}

/** 每一步只启动一次。等 close 才认可成功，避免子进程先输出工具调用再异常退出。 */
export async function runCli({ provider, model, prompt, signal, onEvent }: CliRequest) {
  signal.throwIfAborted();
  const { command, args } = commandFor(provider, model);
  const dir = await mkdtemp(join(tmpdir(), 'weftwise-cli-'));
  try {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const group = process.platform !== 'win32';
      const child = spawn(command, args, {
        env: clientEnv(provider), cwd: dir, detached: group, windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      let failure: Error | undefined;
      let bytes = 0;
      let tail = '';
      const fail = (error: Error) => {
        if (failure) return;
        failure = error;
        if (child.pid) {
          try {
            if (group) process.kill(-child.pid, 'SIGKILL');
            else child.kill('SIGKILL');
          } catch {
            // 已经退出时等待 close 排空管道。
          }
        }
      };
      const abort = () => fail(signal.reason instanceof Error ? signal.reason : new Error('CLI 已取消'));
      signal.addEventListener('abort', abort, { once: true });
      child.on('error', () => fail(new LLMProviderError(provider + ' 无法启动，请检查安装和 PATH')));
      child.stdin.on('error', () => fail(new LLMProviderError(provider + ' 输入中断')));
      child.stdout.on('error', () => fail(new LLMProviderError(provider + ' 输出中断')));
      const parse = (line: string) => {
        if (failure || !line.trim()) return;
        try {
          const event = JSON.parse(line);
          if (!event || typeof event.type !== 'string') throw new Error();
          onEvent(event);
        } catch (err) {
          fail(err instanceof LLMProviderError ? err : new LLMProviderError(provider + ' 返回无效的 JSONL 事件'));
        }
      };
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        if (failure) return;
        bytes += Buffer.byteLength(chunk);
        if (bytes > MAX_STDOUT) return fail(new LLMProviderError(provider + ' 输出超出大小限制'));
        const lines = chunk.split('\n');
        if (lines.length === 1) {
          tail += chunk;
          return;
        }
        lines[0] = tail + lines[0];
        tail = lines.pop()!;
        for (const line of lines) parse(line);
      });
      child.once('close', (code, exitSignal) => {
        signal.removeEventListener('abort', abort);
        parse(tail);
        if (failure) reject(failure);
        else if (code !== 0) reject(new LLMProviderError(
          provider + ' 异常退出 (' + (code ?? exitSignal) + ')，请检查 CLI 版本、登录和额度',
        ));
        else resolve();
      });
      child.stdin.end(prompt);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
