import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm, lstat, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { existsSync, lstatSync, mkdirSync, realpathSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { getConfig } from '../config/env';
import { assertCredentialsOutsideVault, dedicatedHomePath } from '../config/codex-home';
import { LLMProviderError } from './errors';
import type { CliProvider } from './config-schema';

export type { CliProvider } from './config-schema';

const MAX_STDOUT = 16 * 1024 * 1024;

export const useCliProcessGroup = process.platform !== 'win32';

/** 仅用于以 useCliProcessGroup 启动的客户端。启动器退出后，后代仍可能持有管道。 */
export function signalCli(child: ChildProcess, signal: NodeJS.Signals) {
  if (!child.pid) return;
  try {
    if (useCliProcessGroup) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    // 进程已退出时等待管道关闭。
  }
}

// 登录、检测、退出和推理使用相同存储，专用身份不查询终端钥匙串。
export const CODEX_FILE_STORE = ['-c', 'cli_auth_credentials_store="file"'] as const;

function codexHome() {
  assertCredentialsOutsideVault(getConfig().vaultPath, 'codex');
  const home = dedicatedHomePath();
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const stat = lstatSync(home);
  const terminal = process.env.CODEX_HOME || join(process.env.HOME ?? '', '.codex');
  if (!stat.isDirectory() || realpathSync(home) !== join(realpathSync(process.cwd()), 'data', 'codex-home')
    || (existsSync(terminal) && realpathSync(terminal) === realpathSync(home))) {
    throw new LLMProviderError('Codex 专用目录与本机配置冲突');
  }
  if (stat.mode & 0o077) chmodSync(home, 0o700);
  return home;
}

// 不继承整个 Web/Worker 环境，特别是项目 .env 中的 API key、数据库地址与登录密钥。
// CLI 从自己的用户目录加载凭据。Claude 的网关和模型别名也可能由用户的 shell 提供。
export function clientEnv(provider: CliProvider, auth?: 'weftwise'): NodeJS.ProcessEnv {
  const names = [
    'PATH', 'HOME', 'USER', 'LOGNAME', 'USERPROFILE', 'SystemRoot', 'TMPDIR', 'TEMP', 'TMP',
    'LANG', 'LC_ALL', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
    'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE',
  ];
  if (provider === 'pi-cli') {
    names.push('PI_CODING_AGENT_DIR');
  } else if (provider === 'codex-cli') {
    names.push('CODEX_HOME');
  } else if (provider === 'github-copilot-cli') {
    // 不继承项目 CI 的通用 GitHub 令牌或自动批准开关。
    names.push('COPILOT_HOME', 'COPILOT_GITHUB_TOKEN', 'COPILOT_GH_HOST');
  } else if (provider === 'claude-code') {
    names.push('CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL',
      'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_MODEL',
      ...Object.keys(process.env).filter(k => /^ANTHROPIC_DEFAULT_[A-Z]+_MODEL(_NAME)?$/.test(k)));
  }
  const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV ?? 'production' };
  for (const name of names) if (process.env[name] !== undefined) env[name] = process.env[name];
  if (provider === 'codex-cli' && auth === 'weftwise') env.CODEX_HOME = codexHome();
  if (provider === 'opencode-cli') {
    // 保留客户端的模型选择，使用本次进程专属的主代理。显式标题避免额外生成标题。
    const permission = { '*': 'deny' };
    env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
      permission, share: 'disabled', snapshot: false, compaction: { auto: false },
      agent: { weftwise: { mode: 'primary', permission }, title: { disable: true }, summary: { disable: true } },
    });
    env.OPENCODE_DISABLE_AUTOUPDATE = '1';
    env.OPENCODE_DISABLE_MODELS_FETCH = '1';
    env.OPENCODE_DISABLE_PROJECT_CONFIG = '1';
    env.OPENCODE_DISABLE_CLAUDE_CODE = '1';
    env.OPENCODE_DISABLE_EXTERNAL_SKILLS = '1';
    env.OPENCODE_DISABLE_DEFAULT_PLUGINS = '1';
  }
  if (provider === 'antigravity-cli') env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';
  if (provider === 'github-copilot-cli') {
    env.COPILOT_AUTO_UPDATE = 'false';
    env.COPILOT_DISABLE_LOGIN_SHELL_ENV = '1';
    env.COPILOT_PLUGIN_DIR_ONLY = 'true';
  }
  return env;
}

// Qwen Code 0.31 的安全模式会忽略 --core-tools，--exclude-tools 不展开通配符。
// 同时限制工具调用数为零，并校验 init，发现新增的工具就拒绝此次响应。
const qwenExcludedTools = [
  'web_fetch', 'get_goal', 'update_goal', 'tool_call', 'tool_search', 'skill', 'grep_search', 'glob',
  'report_findings', 'enter_worktree', 'exit_worktree', 'record_artifact', 'cron_create', 'cron_list',
  'cron_delete', 'loop_wakeup', 'read_mcp_resource', 'prune_tool_result', 'agent', 'list_agents',
  'task_stop', 'send_message', 'read_file', 'manage_memory', 'search_memory', 'zoom_image',
  'write_file', 'edit', 'run_shell_command', 'list_directory', 'web_search', 'todo_write', 'ask_user_question',
];

function commandFor(provider: CliProvider, model: string, auth?: 'weftwise') {
  if (model.startsWith('-') || /[\0\r\n]/.test(model)) throw new LLMProviderError('CLI 模型名无效');
  const selection = model === 'default' ? [] : ['--model', model];
  if (provider === 'pi-cli') {
    return {
      command: 'pi',
      args: [
        '--mode', 'json', '--print', '--no-session', '--no-tools', '--no-extensions', '--no-mcp',
        '--no-skills', '--no-prompt-templates', '--no-context-files', '--no-approve', '--offline', ...selection,
      ],
    };
  }
  if (provider === 'qwen-code') {
    return {
      command: 'qwen',
      args: [
        '--safe-mode', '--approval-mode', 'default', '--max-tool-calls', '0', '--exclude-tools', ...qwenExcludedTools,
        '--max-session-turns', '1', '--advisor', 'off', '--output-format', 'stream-json',
        '--include-partial-messages', ...selection,
      ],
    };
  }
  if (provider === 'opencode-cli') {
    return {
      command: 'opencode',
      args: ['run', '--format', 'json', '--pure', '--title', 'Weftwise', '--agent', 'weftwise', ...selection],
    };
  }
  if (provider === 'codex-cli') {
    return {
      command: 'codex',
      args: [
        'exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only',
        '--ignore-user-config', '-c', 'project_doc_max_bytes=0', '-c', 'web_search="disabled"',
        ...['shell_tool', 'apps', 'plugins', 'hooks', 'image_generation', 'multi_agent']
          .flatMap(feature => ['--disable', feature]),
        ...(auth === 'weftwise' ? CODEX_FILE_STORE : []),
        ...selection, '-',
      ],
    };
  }
  if (provider === 'antigravity-cli') {
    const settings = {
      agentMode: '', toolPermission: 'request-review', allowNonWorkspaceAccess: false,
      permissions: { deny: [
        'read_file(*)', 'write_file(*)', 'command(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)', 'mcp(*)',
      ] },
    };
    return {
      command: 'agy',
      args: [
        '--no-server', '--disable-slash-commands', '--sandbox', '--settings', JSON.stringify(settings),
        '--input-format', 'stream-json', '--output-format', 'stream-json', ...selection,
      ],
    };
  }
  if (provider === 'github-copilot-cli') {
    return {
      command: 'copilot',
      args: [
        '--no-auto-update', '--no-custom-instructions', '--disable-builtin-mcps', '--no-ask-user',
        // 空参数会恢复所有内置工具。仅允许一个未注册的保留名，使实际工具列表为空。
        '--available-tools', 'weftwise_no_tools', '--output-format', 'json', '--stream', 'on',
        '--sync-session=off', '--usage-output-file', 'usage.json', ...selection,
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
  auth?: 'weftwise';
  model: string;
  prompt: string;
  signal: AbortSignal;
  onEvent: (event: Record<string, unknown>) => void;
}

/** 每一步只启动一次。等 close 才认可成功，避免子进程先输出工具调用再异常退出。 */
export async function runCli({ provider, auth, model, prompt, signal, onEvent }: CliRequest) {
  signal.throwIfAborted();
  const { command, args } = commandFor(provider, model, auth);
  const dir = await mkdtemp(join(tmpdir(), 'weftwise-cli-'));
  try {
    signal.throwIfAborted();
    // Copilot 的 result 不含 Token 明细。等进程退出、独立用量文件写完后再交付终态。
    let copilotResult: Record<string, unknown> | undefined;
    let exitError: LLMProviderError | undefined;
    const streamError = await new Promise<Error | undefined>((resolve) => {
      const child = spawn(command, args, {
        env: clientEnv(provider, auth), cwd: dir, detached: useCliProcessGroup, windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      let failure: Error | undefined;
      let bytes = 0;
      let tail = '';
      const fail = (error: Error) => {
        if (failure) return;
        failure = error;
        signalCli(child, 'SIGKILL');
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
          if (provider === 'antigravity-cli') {
            if (typeof event?.event !== 'string') throw new Error();
            onEvent({ ...event, type: event.event });
            return;
          }
          if (!event || typeof event.type !== 'string' || copilotResult) throw new Error();
          if (provider === 'github-copilot-cli' && event.type === 'result') copilotResult = event;
          else onEvent(event);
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
        if (code !== 0) exitError = new LLMProviderError(
          provider + ' 异常退出 (' + (code ?? exitSignal) + ')，请检查 CLI 版本、登录和额度',
        );
        resolve(failure);
      });
      // 提示词的动态内容位于 JSON 中。转义 @，避免 CLI 把原文中的路径当成文件引用。
      const text = provider !== 'codex-cli' && provider !== 'claude-code'
        ? prompt.replaceAll('@', '\\u0040') : prompt;
      child.stdin.end(provider === 'antigravity-cli'
        ? JSON.stringify({ event: 'user', message: { content: text } }) + '\n' : text);
    });
    if (copilotResult) {
      const file = join(dir, 'usage.json');
      let metrics: unknown;
      try {
        const stat = await lstat(file);
        if (stat.isFile() && stat.size <= 1024 * 1024) {
          metrics = JSON.parse(await readFile(file, 'utf8'))?.modelMetrics;
        }
      } catch {
        // 用量不可用时不从诊断文本猜测，也不丢弃已经完成的回答。
      }
      // 首条终态之后即使取消或出现异常事件，已产生的用量仍应结算一次。
      try {
        onEvent({ ...copilotResult, metrics });
      } catch (error) {
        throw streamError ?? error;
      }
    }
    // 保留最初的失败原因，禁止上层据此轮结果交付工具请求。
    if (streamError) throw streamError;
    if (exitError) throw exitError;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
