import Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { z } from 'zod';
import { MODEL_OAUTH_PROVIDERS, ModelApiEditSchema, ModelIdSchema, type ModelEdit, type ModelProfileView, type ModelRouteView, type ModelSettings } from '@/lib/contracts';
import { apiView, missingApiKey, prepareApiProfile } from './model-api-settings';
import { sealApiKey } from './model-api-key';
import { hasEmbeddingModel, taskOptions } from './route-options';
import { getLLMConfigPath } from './config-loader';
import { oauthAvailability } from './oauth-client';
import { isOAuthProvider, LLMConfigFileSchema, type LLMConfigFile, type LLMProviderProfile, type LLMRouteOverride } from './config-schema';

const locked = ['embedding', 'ingest:image', 'ingest:image-check'];
const tasks = [
  'query', 'lint', 'merge', 'split', 'curate', 'fix',
  'ingest:planner', 'ingest:chunk-summarizer', 'ingest:writer', 'ingest:writer-outline',
  'ingest:writer-section', 'ingest:enricher', 'ingest:verifier', 'ingest:verifier-triage',
  'ingest:verifier-apply', 'research:brief', 'research:queries', 'research:triage',
  'explain:card', 'reenrich:supplement', 'reading-path:summary', 'reading-path:order',
  'eval:rubric', ...locked,
];
const managedProfiles: [string, LLMProviderProfile][] = [
  ['weftwise-codex', { provider: 'codex-cli', auth: 'weftwise' }],
  ['local-codex', { provider: 'codex-cli' }],
  ['local-claude', { provider: 'claude-code' }],
  ['local-agy', { provider: 'antigravity-cli' }],
  ['local-copilot', { provider: 'github-copilot-cli' }],
  ['local-pi', { provider: 'pi-cli' }],
  ['local-qwen', { provider: 'qwen-code' }],
  ['local-opencode', { provider: 'opencode-cli' }],
  ...MODEL_OAUTH_PROVIDERS.map((provider): [string, LLMProviderProfile] => [provider, { provider }]),
];

const editSchema = z.object({
  revision: z.string(),
  task: z.string(),
  selection: z.object({
    profile: z.string().min(1),
    model: ModelIdSchema,
  }).strict().nullable(),
}).strict().or(ModelApiEditSchema);

function read() {
  const file = getLLMConfigPath();
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new Error('invalid_config');
  const text = stat ? fs.readFileSync(file, 'utf8') : null;
  const revision = createHash('sha256').update(text ?? '').digest('hex');
  // 用 schema 验证，编辑原始对象，避免剥掉扩展字段或把 Zod 默认值写回。
  const raw: LLMConfigFile = text === null ? {
    version: 1, providers: {}, defaults: { profile: '', model: 'default' }, tasks: {},
  } : JSON.parse(text);
  if (text !== null) LLMConfigFileSchema.parse(raw);
  raw.tasks ??= {};
  const available = new Map(Object.entries(raw.providers));
  for (const [id, profile] of managedProfiles) {
    if ([...available.values()].some(p => managed(p) === managed(profile))) continue;
    let name = id;
    for (let i = 2; available.has(name); i++) name = id + '-' + i;
    available.set(name, profile);
  }
  return { revision, raw, available, exists: !!stat };
}

function connection(p: LLMProviderProfile): ModelProfileView['connection'] {
  if (p.provider === 'claude-code') return 'claude';
  if (p.provider === 'antigravity-cli') return 'agy';
  if (p.provider === 'github-copilot-cli') return 'copilot';
  if (p.provider === 'pi-cli') return 'pi';
  if (p.provider === 'qwen-code') return 'qwen';
  if (p.provider === 'opencode-cli') return 'opencode';
  if (p.provider === 'codex-cli') return p.auth === 'weftwise' ? 'dedicated' : 'personal';
}

function managed(p: LLMProviderProfile) {
  return isOAuthProvider(p.provider) ? p.provider : connection(p);
}

function route(config: LLMConfigFile, task: string): ModelRouteView {
  const entry = config.tasks[task];
  const off = task === 'embedding' ? !hasEmbeddingModel(config)
    : !entry && task === 'ingest:image-check';
  const value = taskOptions(config, task);
  const source = task === 'defaults' ? 'default' : off ? 'off'
    : entry?.profile && entry?.model ? 'custom' : entry?.profile || entry?.model ? 'partial' : 'inherit';
  return {
    task, source, locked: locked.includes(task),
    profile: off ? '' : value?.profile ?? config.defaults.profile,
    model: off ? '' : value?.model ?? config.defaults.model,
  };
}

export function readModels(): ModelSettings {
  const { raw, available, revision, exists } = read();
  const routes = (exists ? ['defaults', ...new Set([...tasks, ...Object.keys(raw.tasks)])] : ['defaults'])
    .map(task => route(raw, task));
  const profiles: ModelProfileView[] = Array.from(available, ([id, p]) => {
    const models = routes.filter(r => r.profile === id && !r.locked).map(r => r.model);
    const cli = connection(p);
    const oauth = isOAuthProvider(p.provider) ? p.provider : undefined;
    const api = apiView(p);
    if (api) models.unshift(api.model);
    const missingKey = !cli && !oauth && missingApiKey(id, p);
    return { id, provider: p.provider, connection: cli, oauth, missingKey, models: [...new Set(models)], api };
  });
  return { revision, exists, profiles, routes };
}

function fingerprint(config: LLMConfigFile, profile: string, entry: LLMRouteOverride) {
  // 候选模型只用于表单预填。密文、地址及其余连接字段仍须一致。
  const provider = config.providers[profile];
  const identity = 'apiConnection' in provider && provider.apiConnection
    ? { ...provider, apiConnection: { ...provider.apiConnection, model: undefined } }
    : provider;
  // JSON 格式化可能重排对象键。保留数组顺序，按相同的键序比较服务配置与头。
  const text = JSON.stringify([profile, identity, entry.headers], (_key, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  return createHash('sha256').update(text).digest('hex');
}

/** API 的头归当前服务。仅在 CLI 或 OAuth 暂存期间检查原服务和头是否仍与切换时相符。 */
function headerOwner(config: LLMConfigFile, profile: string, entry: LLMRouteOverride) {
  if (!managed(config.providers[profile])) return profile;
  const saved = entry.headersProfile;
  if (saved && config.providers[saved] && !managed(config.providers[saved])
    && entry.headersFingerprint === fingerprint(config, saved, entry)) return saved;
}

function protectHeaders(before: LLMConfigFile, after: LLMConfigFile, task: string, replacingKeyFor?: string) {
  const source = route(before, task);
  const dest = route(after, task);
  const from = source.profile || before.defaults.profile;
  if (!dest.profile || from === dest.profile) return;
  const entry = task === 'defaults' ? after.defaults : after.tasks[task];
  if (entry?.headers) {
    if (!Object.keys(entry.headers).length) return;
    // CLI 和 OAuth 不消费自定义 HTTP 头。只在离开 API 时记录归属，经过多个托管账号也不改变它。
    if (managed(after.providers[dest.profile])) {
      if (from && !managed(before.providers[from])) {
        entry.headersProfile = from;
        entry.headersFingerprint = fingerprint(before, from, entry);
      }
      return;
    }
    // 同一次保存若要换密钥，旧密文还在等写锁，不能据此恢复 CLI 暂存的头。
    if (!from || dest.profile === replacingKeyFor || headerOwner(before, from, entry) !== dest.profile) {
      throw new Error('headers');
    }
    delete entry.headersProfile;
    delete entry.headersFingerprint;
    return;
  }
  if (managed(after.providers[dest.profile]) || task === 'defaults') return;
  // 任务继承的私有请求头只能交给原有服务。
  const effective = taskOptions(after, task).headers ?? after.defaults.headers;
  if (!Object.keys(effective ?? {}).length) return;
  const owner = headerOwner(after, after.defaults.profile, after.defaults);
  if (dest.profile !== owner) throw new Error('headers');
}

function applyRoute(
  { raw, available, exists }: ReturnType<typeof read>,
  { task, selection }: Pick<ModelEdit, 'task' | 'selection'>,
  replacingKeyFor?: string,
) {
  const defaults = task === 'defaults';
  if (locked.includes(task) || (!defaults && (!exists || !(tasks.includes(task) || Object.hasOwn(raw.tasks, task))))) {
    throw new Error('invalid');
  }
  const before = structuredClone(raw);
  if (selection) {
    const profile = available.get(selection.profile);
    if (!profile) throw new Error('invalid');
    raw.providers[selection.profile] = profile;
    if (defaults) {
      // 部分覆盖的图片/向量任务要固定它们原先继承的字段。
      for (const key of locked) {
        if (exists && key === 'ingest:image' && !raw.tasks[key]
          && (selection.profile !== raw.defaults.profile || selection.model !== raw.defaults.model)) {
          raw.tasks[key] = { profile: raw.defaults.profile, model: raw.defaults.model };
        }
        const entry = raw.tasks[key];
        if (!entry) continue;
        if (!entry.profile && raw.defaults.profile !== selection.profile) entry.profile = raw.defaults.profile;
        if (!entry.model && raw.defaults.model !== selection.model && key !== 'embedding') entry.model = raw.defaults.model;
      }
      Object.assign(raw.defaults, selection);
    } else {
      raw.tasks[task] = { ...raw.tasks[task], ...selection };
    }
  } else {
    if (defaults || !raw.tasks[task]) throw new Error('invalid');
    delete raw.tasks[task].profile;
    delete raw.tasks[task].model;
    if (Object.keys(raw.tasks[task]).length === 0) delete raw.tasks[task];
  }
  // 断开授权不改变 revision。检查实际目标，覆盖手动选定和取消单独配置两条路径。
  const target = raw.providers[route(raw, task).profile]?.provider;
  if (target && isOAuthProvider(target) && oauthAvailability(target).state !== 'saved') {
    throw new Error('notReady');
  }
  // 默认配置变化会影响继承它的任务，也要检查此次取消覆盖的任务。
  const affected = new Set([task, 'defaults', ...Object.keys(raw.tasks)]);
  for (const key of affected) protectHeaders(before, raw, key, replacingKeyFor);
}

/** 一次只改一条路由或一份连接。设为默认与保存连接共用版本和写入边界。 */
export function updateModels(input: unknown): ModelSettings {
  const parsed = editSchema.safeParse(input);
  if (!parsed.success) throw new Error('invalid');
  const edit = parsed.data;
  const state = read();
  const { raw, available } = state;
  const { revision } = edit;
  if (state.revision !== revision) throw new Error('conflict');
  let seal: (() => void) | undefined;
  if ('action' in edit) {
    if (!state.exists && !edit.makeDefault) throw new Error('invalid');
    const profile = prepareApiProfile(raw, available, edit);
    const { id, model, apiKey } = edit;
    available.set(id, profile);
    raw.providers[id] = profile;
    if (edit.makeDefault) {
      applyRoute(state, { task: 'defaults', selection: { profile: id, model } }, apiKey ? id : undefined);
    }
    if (apiKey) seal = () => {
      profile.apiConnection!.encryptedKey = sealApiKey(id, profile, apiKey);
    };
  } else {
    applyRoute(state, edit);
  }
  LLMConfigFileSchema.parse(raw);
  const path = getLLMConfigPath();
  // 独立的空 SQLite 文件只提供跨进程互斥。连接关闭或进程退出后锁由系统释放。
  // 不占用 Wiki 数据库写锁，不在这里存储任何路由或凭据。
  const mutex = new Database(path + '.mutex.db', { timeout: 0 });
  try {
    mutex.transaction(() => {
      // 兼容升级前的暂存文件。保护刚开始的旧版写入，不删除或复用遗留内容。
      const legacy = fs.lstatSync(path + '.lock', { throwIfNoEntry: false });
      if (legacy && Date.now() - legacy.mtimeMs < 300_000) throw new Error('locked');
      if (read().revision !== revision) throw new Error('conflict');
      seal?.();
      const temp = path + '.' + randomUUID() + '.tmp';
      const fd = fs.openSync(temp, 'wx', 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify(raw, null, 2) + '\n');
        fs.fsyncSync(fd);
        if (read().revision !== revision) throw new Error('conflict');
        fs.renameSync(temp, path);
      } finally {
        fs.closeSync(fd);
        fs.rmSync(temp, { force: true });
      }
    }).immediate();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'SQLITE_BUSY') throw new Error('locked');
    throw error;
  } finally {
    mutex.close();
  }
  return readModels();
}
