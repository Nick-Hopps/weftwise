import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getLLMConfig, resetLLMConfigCache } from '../config-loader';
import { readModels, updateModels } from '../model-settings';
import { resolveTask } from '../task-router';

function fixture() {
  return {
    version: 1, customTop: 'private',
    providers: {
      a: { provider: 'openai', apiKeyEnv: 'PRIVATE_KEY', baseURL: 'https://private.test' },
      b: { provider: 'google', apiKeyEnv: 'PRIVATE_KEY' },
      'local-codex': { provider: 'codex-cli' },
    },
    defaults: { profile: 'a', model: 'text', maxTokens: 512 },
    tasks: {
      'custom:test': { temperature: 0, custom: 'private' },
      lint: { profile: 'local-codex', model: 'default' },
      'ingest:image': { model: 'gpt-image' },
      'ingest:image-check': { profile: 'b', model: 'vision' },
      query: { headers: { Authorization: 'private' }, providerOptions: { a: { token: 'private' } } },
    },
  };
}
let dir: string;
let file: string;
const raw = () => JSON.parse(readFileSync(file, 'utf8'));
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'model-routes-'));
  file = join(dir, 'llm-config.json');
  vi.spyOn(process, 'cwd').mockReturnValue(dir);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubEnv('PRIVATE_KEY','private');
  writeFileSync(file, JSON.stringify(fixture()));
});
afterEach(() => {
  resetLLMConfigCache();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('白名单投影，展示真实继承、本机入口和未启用任务，不隐式写入', () => {
  const view = readModels();
  expect(JSON.stringify(view)).not.toMatch(/private|header|providerOptions|apiKeyEnv|baseURL/i);
  expect(view.routes.find(r => r.task === 'lint')).toMatchObject({ profile:'local-codex', model:'default', source:'custom' });
  expect(view.routes.find(r => r.task === 'embedding')).toMatchObject({ source:'off', locked:true });
  expect(view.routes.find(r => r.task === 'custom:test')?.source).toBe('inherit');
  expect(view.profiles.map(p => p.id)).toEqual(expect.arrayContaining(['a','local-codex','local-claude','weftwise-codex']));
  expect(raw()).toEqual(fixture());
});
it('仅按需增加 CLI profile，保留参数，支持还原继承并热加载', () => {
  expect(resolveTask('custom:test').model).toBe('text');
  const selection = { profile:'weftwise-codex', model:'default' };
  const updated = updateModels({ task:'custom:test', selection, revision:readModels().revision });
  expect(resolveTask('custom:test')).toMatchObject({ provider: { provider:'codex-cli',auth:'weftwise' },model:'default' });
  const before = fixture();
  const providers = { ...before.providers, 'weftwise-codex': { provider:'codex-cli', auth:'weftwise' } };
  expect(raw()).toEqual({ ...before, providers, tasks:{ ...before.tasks, 'custom:test':{ ...before.tasks['custom:test'], ...selection } } });
  updateModels({ task:'custom:test', selection:null, revision:updated.revision });
  expect(raw()).toEqual({ ...before, providers });
  expect(resolveTask('custom:test').model).toBe('text');
  writeFileSync(file, JSON.stringify({ ...before, defaults:{profile:'a',model:'other'} }));
  expect(getLLMConfig().defaults.model).toBe('other');
});
it('换默认模型保护图片与向量路由，既有覆盖不变', () => {
  updateModels({ task:'defaults', selection:{ profile:'local-claude', model:'default' }, revision:readModels().revision });
  expect(resolveTask('ingest:image').profileName).toBe('a');
  expect(resolveTask('ingest:image-check').model).toBe('vision');
  expect(resolveTask('lint').profileName).toBe('local-codex');
  expect(resolveTask('merge').profileName).toBe('local-claude');
  expect(raw().tasks.embedding).toBeUndefined();
});
it('拒绝旧版本、未知 profile、危险输入、跨接口转发请求头和特殊路由', () => {
  const edit = { task:'query', revision:readModels().revision, selection:{ profile:'b',model:'text' } };
  for (const patch of [
    {}, {revision:'stale'}, {task:'embedding'}, {task:'ingest:image'}, {task:'ingest:image-check'},
    {task:'__proto__'}, {task:'made:up'}, {task:'defaults',selection:null},
    {selection:{profile:'local-codex',model:'--help'}}, {selection:{profile:'toString',model:'x'}},
  ]) expect(() => updateModels({ ...edit,...patch })).toThrow();
  expect(raw()).toEqual(fixture());
});
it('找不到文件时可初始化，但不覆盖非法 JSON 或已变化的文件', () => {
  rmSync(file);
  const empty = readModels();
  expect(empty.exists).toBe(false);
  expect(existsSync(file)).toBe(false);
  const edit = {task:'defaults',selection:{ profile:'local-codex',model:'default' },revision:empty.revision};
  updateModels(edit);
  expect(getLLMConfig().defaults.profile).toBe('local-codex');
  expect(() => updateModels(edit)).toThrow('conflict');
  writeFileSync(file,'{broken');
  expect(() => updateModels(edit)).toThrow();
  expect(readFileSync(file,'utf8')).toBe('{broken');
});

it('未设置的文本任务不能把继承的私有请求头带到其他服务', () => {
  const config = fixture();
  writeFileSync(file, JSON.stringify({ ...config, defaults: { ...config.defaults, headers:{ authorization:'private' } } }));
  expect(() => updateModels({ task:'merge',selection:{profile:'b',model:'example'},revision:readModels().revision })).toThrow('headers');
  expect(raw().tasks.merge).toBeUndefined();
});

function save(task: string, selection: {profile: string; model: string} | null) {
  return updateModels({task, selection, revision:readModels().revision});
}

it('手改 API 后旧标记不能让新服务的头转交到原服务', () => {
  writeFileSync(file, JSON.stringify({...fixture(),defaults:{profile:'a',model:'one',headers:{key:'only-a'}},tasks:{}}));
  save('defaults',{profile:'local-codex',model:'default'});
  const cfg = raw();
  Object.assign(cfg.defaults,{profile:'b',model:'two',headers:{key:'only-b'}});
  writeFileSync(file,JSON.stringify(cfg));
  expect(() => save('query',{profile:'a',model:'one'})).toThrow('headers');
  expect(resolveTask('query')).toMatchObject({profileName:'b',headers:{key:'only-b'}});
});

it('仅调整 JSON 键顺序不改变私有头归属', () => {
  const defaults = {profile:'a',model:'m',headers:{z:'last',a:'first'}};
  writeFileSync(file,JSON.stringify({...fixture(),defaults,tasks:{}}));
  save('defaults',{profile:'local-codex',model:'default'});
  const cfg=raw();
  cfg.defaults.headers={a:'first',z:'last'};
  cfg.providers.a=Object.fromEntries(Object.entries(cfg.providers.a).reverse());
  writeFileSync(file,JSON.stringify(cfg));
  save('defaults',{profile:'a',model:'m'});
  expect(raw().defaults).toEqual(defaults);
});

it.each(['headers','provider'])('CLI 期间手改 %s 后不再信任之前保存的归属', field => {
  writeFileSync(file,JSON.stringify({...fixture(),defaults:{profile:'a',model:'one',headers:{key:'only-a'}},tasks:{}}));
  save('defaults',{profile:'local-codex',model:'default'});
  const cfg=raw();
  if (field==='headers') cfg.defaults.headers={key:'for-another-service'};
  else cfg.providers.a.baseURL='https://other.example.invalid';
  writeFileSync(file,JSON.stringify(cfg));
  expect(() => save('defaults',{profile:'a',model:'one'})).toThrow('headers');
  expect(() => save('query',{profile:'a',model:'one'})).toThrow('headers');
});

it('带私有头的默认服务可经多个 CLI 返回原服务，继承默认服务的任务也能恢复', () => {
  const defaults = {profile:'a',model:'m',headers:{key:'only-a'}};
  const query = {headers:{key:'query-only-a'}};
  writeFileSync(file,JSON.stringify({...fixture(),defaults,tasks:{query}}));
  save('defaults',{profile:'local-codex',model:'default'});
  save('defaults',{profile:'local-claude',model:'default'});
  resetLLMConfigCache();
  expect(() => save('defaults',{profile:'b',model:'other'})).toThrow('headers');
  save('defaults',{profile:'a',model:'m'});
  expect(raw().defaults).toEqual(defaults);
  expect(raw().tasks.query).toEqual(query);
  expect(resolveTask('query').headers).toEqual(query.headers);
});

it('单个任务的私有头经 CLI 只允许返回原服务，也支持安全取消覆盖', () => {
  const query = {headers:{key:'query-only-a'}};
  const lint = {profile:'b',model:'other',headers:{key:'lint-only-b'}};
  writeFileSync(file,JSON.stringify({...fixture(),tasks:{query,lint}}));
  save('query',{profile:'local-codex',model:'default'});
  save('lint',{profile:'local-claude',model:'default'});
  expect(() => save('query',{profile:'b',model:'other'})).toThrow('headers');
  expect(() => save('lint',null)).toThrow('headers');
  save('query',null);
  save('lint',{profile:'b',model:'other'});
  expect(raw().tasks).toEqual({query,lint});
});

it('没有可靠头归属的旧 CLI 路由不能转交私有头', () => {
  const query = {profile:'local-codex',model:'default',headers:{key:'unknown'}};
  writeFileSync(file,JSON.stringify({...fixture(),tasks:{query}}));
  expect(() => save('query',null)).toThrow('headers');
  expect(() => save('query',{profile:'b',model:'other'})).toThrow('headers');
});

it('保留显式空头和独立任务自己的预算，取消模型覆盖不改变其余参数', () => {
  const defaults = {profile:'a',model:'default',headers:{authorization:'only-a'}};
  const entry = {headers:{},maxTokens:99,temperature:0};
  writeFileSync(file,JSON.stringify({...fixture(),defaults,tasks:{'custom:task':entry}}));
  save('custom:task',{profile:'b',model:'alternate'});
  expect(resolveTask('custom:task')).toMatchObject({profileName:'b',headers:{},maxTokens:99,temperature:0});
  save('custom:task',null);
  expect(raw().tasks['custom:task']).toEqual(entry);
  expect(resolveTask('custom:task')).toMatchObject({profileName:'a',headers:{},maxTokens:99});
});
it('临时改走 CLI 允许还原到带默认请求头的原服务，禁止转交其他接口或转移任务私有头', () => {
  writeFileSync(file, JSON.stringify({...fixture(), defaults:{profile:'a',model:'m',headers:{authorization:'only-a'}},tasks:{}}));
  save('query',{profile:'weftwise-codex',model:'default'});
  expect(() => save('query',{profile:'b',model:'other'})).toThrow('headers');
  save('query',null);
  expect(resolveTask('query')).toMatchObject({profileName:'a',headers:{authorization:'only-a'}});
  writeFileSync(file,JSON.stringify({...fixture(), tasks:{query:{profile:'b',model:'b',headers:{authorization:'only-b'}}}}));
  expect(() => save('query',null)).toThrow('headers');
});

it('修改默认值时未显式配置的生图入口仍保留原模型，embedding 无 model 视作关闭', () => {
  writeFileSync(file,JSON.stringify({...fixture(),defaults:{profile:'a',model:'gpt-image-1'},tasks:{embedding:{profile:'b'}}}));
  const routes = readModels().routes;
  expect(routes.find(r=>r.task==='ingest:image')).toMatchObject({source:'inherit',profile:'a',model:'gpt-image-1'});
  expect(routes.find(r=>r.task==='embedding')).toMatchObject({source:'off',profile:'',model:''});
  save('defaults',{profile:'local-codex',model:'default'});
  expect(resolveTask('ingest:image')).toMatchObject({profileName:'a',model:'gpt-image-1'});
  expect(raw().tasks.embedding).toEqual({profile:'b'});
  expect(raw().tasks['ingest:image-check']).toBeUndefined();
});

it('只有 profile 的向量配置不会展示默认文本模型或被激活', () => {
  writeFileSync(file, JSON.stringify({...fixture(),tasks:{embedding:{profile:'a'}}}));
  expect(readModels().routes.find(r=>r.task==='embedding')).toMatchObject({source:'off',model:'',profile:''});
});

it('存量临时文件不再永久阻挡保存，活跃写锁不会被夺走', async () => {
  const {utimesSync}=await import('node:fs');
  const {default:Database}=await import('better-sqlite3');
  const legacy=file+'.lock';
  writeFileSync(legacy,'partial');
  utimesSync(legacy,1,1);
  save('query',{profile:'local-codex',model:'default'});
  expect(readFileSync(legacy,'utf8')).toBe('partial');
  const db = new Database(file+'.mutex.db');
  try {
    db.exec('BEGIN IMMEDIATE');
    expect(() => save('query',{profile:'local-codex',model:'busy'})).toThrow('locked');
    expect(raw().tasks.query.model).toBe('default');
  } finally { db.close(); }
  save('query',{profile:'local-codex',model:'free'});
  expect(raw().tasks.query.model).toBe('free');
});

it('遇到新创建的旧版暂存文件时单独提示占锁，保留该文件', () => {
  writeFileSync(file+'.lock','pending');
  expect(() => save('query',{profile:'local-codex',model:'default'})).toThrow('locked');
  expect(readFileSync(file+'.lock','utf8')).toBe('pending');
});

it('任务目录覆盖设置接口中的所有内置任务，历史配置仅按需出现，扩展键不借用内置说明', async () => {
  const { describeTask, modelTaskGroups } = await import('@/lib/model-tasks');
  const { createI18n } = await import('@/lib/i18n/translator');
  const { other, ...builtins } = modelTaskGroups;
  const routes = readModels().routes.slice(1);
  const ids = routes.map(row => row.task).filter(id => id !== 'custom:test');
  expect(Object.values(builtins).flat().sort()).toEqual(ids.sort());
  expect(routes.filter(row => row.locked).map(row => row.task).sort()).toEqual([...builtins.special].sort());
  expect(other.every(task => !ids.includes(task))).toBe(true);
  for (const locale of ['en', 'zh-CN'] as const) {
    const { t } = createI18n(locale);
    for (const task of [...ids, ...other]) {
      const info = describeTask(task, t);
      expect(info.label).not.toBe(task);
      expect(info.purpose.length).toBeGreaterThan(5);
      expect(info.example.length).toBeGreaterThan(5);
      expect(info.example).not.toBe(info.purpose);
    }
    expect(describeTask('custom:test', t)).toMatchObject({ label: 'custom:test', group: 'other' });
  }
});

it.each([
  ['local-agy', 'antigravity-cli', 'agy'],
  ['local-copilot', 'github-copilot-cli', 'copilot'],
  ['local-pi', 'pi-cli', 'pi'],
  ['local-qwen', 'qwen-code', 'qwen'],
  ['local-opencode', 'opencode-cli', 'opencode'],
])('%s 选用前不写，保存后可实际路由，恢复默认不污染专用任务', (profile, provider, connection) => {
  const view = readModels();
  expect(view.profiles).toContainEqual(expect.objectContaining({ id: profile, provider, connection, missingKey: false }));
  expect(raw().providers[profile]).toBeUndefined();
  const saved = updateModels({ task: 'custom:test', selection: { profile, model: 'default' }, revision: view.revision });
  expect(resolveTask('custom:test')).toMatchObject({ provider: { provider }, model: 'default' });
  expect(raw().providers[profile]).toEqual({ provider });
  updateModels({ task: 'custom:test', selection: null, revision: saved.revision });
  expect(resolveTask('custom:test').profileName).toBe('a');
  expect(raw().tasks['ingest:image']).toEqual(fixture().tasks['ingest:image']);
});

it('在多个 CLI 间切换，不向其他服务转发旧 API 的私有头', () => {
  save('query', { profile: 'local-agy', model: 'default' });
  save('query', { profile: 'local-copilot', model: 'default' });
  save('query', { profile: 'local-pi', model: 'default' });
  save('query', { profile: 'local-qwen', model: 'default' });
  save('query', { profile: 'local-opencode', model: 'default' });
  expect(() => save('query', { profile: 'b', model: 'other' })).toThrow('headers');
  save('query', { profile: 'a', model: 'text' });
  expect(raw().tasks.query.headers).toEqual(fixture().tasks.query.headers);
});
