// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createI18n } from '@/lib/i18n/translator';
import type { ModelCli } from '@/lib/contracts';
import { SettingsModels } from '../settings-models';
import { OAuthActions } from '../settings-model-oauth';

vi.mock('@/components/i18n-provider', () => ({ useI18n: () => createI18n('en') }));
const send = vi.fn();
vi.mock('@/lib/api-fetch', () => ({ useApiFetch: () => send }));
const defaultRoute = { task:'defaults', profile:'api', model:'m', source:'default' };
const data = {
  exists:true, revision:'rev',
  profiles:[
    { id:'api',provider:'google',models:['m'] },
    { id:'local-codex',provider:'codex-cli',connection:'personal',models:[] },
    { id:'weftwise-codex',provider:'codex-cli',connection:'dedicated',models:[] },
  ],
  routes:[defaultRoute, { ...defaultRoute,task:'query',source:'inherit' }, { ...defaultRoute,task:'embedding',source:'partial',locked:true }],
};
const cloud = 'google-cloud-oauth';
const router = 'openrouter-oauth';
const status = (state = 'signedOut', pending?: string) => Response.json({
  [cloud]: { state: 'unconfigured', stored: false, callback: 'http://localhost:3000/api/settings/models/oauth/' + cloud },
  [router]: { state, pending, stored: state === 'saved', callback: 'http://localhost:3000/api/settings/models/oauth/' + router },
});
const changes: object[] = [];
const tab = (name: string) => fireEvent.click(screen.getByRole('tab', { name }));
function mount(installed: ModelCli[] = ['codex', 'claude']) {
  const client = new QueryClient();
  render(<QueryClientProvider client={client}>
    <SettingsModels discovery={{ installed }} unavailable={false} report={vi.fn()} write={vi.fn()} />
  </QueryClientProvider>);
  return client;
}
beforeEach(() => {
  changes.length = 0;
  send.mockClear();
  vi.spyOn(window,'open').mockImplementation(() => null);
  send.mockImplementation(async (_url, init) => {
    if (_url === '/api/settings/models?view=oauth') return status();
    if (!init?.body) return Response.json(data);
    const body = JSON.parse(init.body);
    changes.push(body);
    if (init.method === 'PUT') return Response.json({ error:'conflict' },{status:409});
    switch (body.action) {
      case 'status': return Response.json({personal:'subscription',dedicated:'signedOut',claude:'external'});
      case 'start': return Response.json({id:'test',url:'https://auth.openai.com/oauth/authorize'});
      case 'cancel': return Response.json({state:'cancelled'});
      default: return Response.json({state:'pending'});
    }
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('只在点击后发起授权，提供可重开的官方链接和取消操作', async () => {
  mount();
  tab('Connections');
  const start = await screen.findByRole('button',{name:'Connect'});
  expect(changes).toEqual([{action:'status'}]);
  fireEvent.click(start);
  expect((await screen.findByRole('link',{name:'Continue in browser'})).getAttribute('href')).toBe('https://auth.openai.com/oauth/authorize');
  fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
  await waitFor(() => expect(changes).toContainEqual({action:'cancel',id:'test'}));
  expect(changes.some(c => 'selection' in c)).toBe(false);
});
it('挑选本地模型前不写文件，保存提交修订号，冲突保留草稿并提示重载', async () => {
  mount();
  tab('Task models');
  fireEvent.click(await screen.findByRole('button',{name:'Edit query'}));
  expect(screen.getByText(/skill.*override/i)).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Edit embedding'})).toBeNull();
  fireEvent.change(screen.getByLabelText('Provider'),{target:{value:'local-codex'}});
  const field = screen.getByLabelText('Model') as HTMLInputElement;
  expect(field.value).toBe('default');
  fireEvent.change(field,{target:{value:'demo'}});
  expect(changes.some(c => 'selection' in c)).toBe(false);
  fireEvent.click(screen.getByRole('button',{name:'Save'}));
  expect((await screen.findByRole('alert')).textContent).toContain('changed');
  expect(field.value).toBe('demo');
  expect(changes).toContainEqual({ task:'query',revision:'rev',selection:{profile:'local-codex',model:'demo'} });
});

it('取消晚于实际授权时提示已经连接，不能误报已取消', async () => {
  mount();
  tab('Connections');
  fireEvent.click(await screen.findByRole('button',{name:'Connect'}));
  const cancel = await screen.findByRole('button',{name:'Cancel'});
  send.mockResolvedValueOnce(Response.json({state:'connected'}))
    .mockResolvedValueOnce(Response.json({personal:'signedOut',dedicated:'subscription',claude:'external'}));
  fireEvent.click(cancel);
  await screen.findByRole('button',{name:'Disconnect'});
  expect(screen.getByRole('status').textContent).toMatch(/already connected/i);
});
it('占锁时保留草稿并允许重试，不提示重新加载', async () => {
  mount();
  tab('Task models');
  fireEvent.click(await screen.findByRole('button',{name:'Edit query'}));
  send.mockResolvedValueOnce(Response.json({error:'locked'},{status:423}));
  fireEvent.click(screen.getByRole('button',{name:'Save'}));
  expect((await screen.findByRole('alert')).textContent).toMatch(/being saved/i);
  expect(screen.queryByRole('button',{name:'Reload'})).toBeNull();
  expect(screen.getByRole('button',{name:'Save'})).toBeTruthy();
});

it('未安装工具时仍可使用云 OAuth，未配置时展示准确回调地址且不伪造登录', async () => {
  mount([]);
  expect(screen.getByRole('tab', { name: 'Connections' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.queryByRole('tab', { name: 'Local plans' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
  fireEvent.click(screen.getByText('Google Cloud'));
  expect((await screen.findByText(/Register a Google web app/)).textContent).toContain('GOOGLE_OAUTH_CLIENT_ID');
  expect(await screen.findByText('http://localhost:3000/api/settings/models/oauth/' + cloud)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Connect Google Cloud' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Connect OpenRouter' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Show all 18 providers' }));
  fireEvent.click(screen.getByText('DeepSeek'));
  expect(screen.getByText(/Add a deepseek profile/)).toBeTruthy();
  expect(changes).toEqual([]);
});

it('按实际工具筛选本地客户端和套餐，只有 Qwen 时不运行 Codex 授权检查', () => {
  mount(['qwen']);
  tab('Connections');
  tab('Local plans');
  expect(screen.getByText('Qwen Code')).toBeTruthy();
  expect(screen.getByText('Alibaba Cloud Coding Plan')).toBeTruthy();
  expect(screen.queryByText('Claude Code')).toBeNull();
  expect(screen.queryByText('GLM Coding Plan')).toBeNull();
  expect(changes).toEqual([]);
});

it('按场景和 ID 搜索，展开只读任务可查看用途而不能编辑', async () => {
  mount();
  tab('Task models');
  const filter = await screen.findByRole('searchbox');
  fireEvent.change(filter, {target:{value:'semantic retrieval'}});
  const embedding = screen.getByRole('button', { name: 'View embedding' });
  expect(embedding.textContent).toContain('Read only');
  expect(embedding.textContent).toContain('Partly inherited');
  fireEvent.click(embedding);
  expect(screen.getByText(/Find related pages/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  fireEvent.change(filter, {target:{value:'query'}});
  expect(screen.getByText('Wiki Q&A')).toBeTruthy();
  expect(screen.queryByText('Semantic embeddings')).toBeNull();
});

it('CLI 默认模型按实际连接区分，保留任务配置来源、名称搜索和原始编辑值', async () => {
  const local = { ...defaultRoute, profile: 'local-codex', model: 'default' };
  send.mockResolvedValueOnce(Response.json({
    ...data,
    profiles: [...data.profiles, { id: 'work', provider: 'claude-code', connection: 'claude', models: [] }],
    routes: [
      local,
      { ...local, task: 'query', source: 'inherit' },
      { ...local, task: 'explain:card', profile: 'weftwise-codex', source: 'custom' },
      { ...local, task: 'lint', profile: 'work', source: 'partial' },
    ],
  }));
  mount([]);
  tab('Task models');
  const terminal = /Codex · Terminal.*CLI default/;
  const defaults = await screen.findByRole('button', { name: 'Edit Default text model', description: terminal });
  const query = screen.getByRole('button', { name: 'Edit query', description: terminal });
  const explain = screen.getByRole('button', { name: 'Edit explain:card', description: /Codex · Weftwise.*CLI default/ });
  expect(defaults.textContent).toContain('Codex · Terminal');
  expect(query.textContent).toContain('Codex · Terminal');
  expect(explain.textContent).toContain('Codex · Weftwise');
  expect(explain.textContent).toContain('CLI default');
  expect(query.textContent).toContain('Uses default');
  expect(explain.textContent).toContain('Override');
  const search = screen.getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'claude code' } });
  const lint = screen.getByRole('button', { name: 'Edit lint' });
  expect(lint.textContent).toContain('Claude Code');
  expect(lint.textContent).toContain('Partly inherited');
  fireEvent.click(lint);
  expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe('default');
  expect(changes).toEqual([]);
});

it('非 CLI 的 default 和 CLI 指定的模型 ID 均按原值显示', async () => {
  send.mockResolvedValueOnce(Response.json({
    ...data,
    routes: [
      defaultRoute,
      { ...defaultRoute, task: 'query', model: 'default', source: 'custom' },
      { ...defaultRoute, task: 'explain:card', profile: 'local-codex', model: 'gpt-5-mini', source: 'custom' },
    ],
  }));
  mount([]);
  tab('Task models');
  const query = await screen.findByRole('button', { name: 'Edit query' });
  const explain = screen.getByRole('button', { name: 'Edit explain:card' });
  expect(within(query).getByText('default')).toBeTruthy();
  expect(within(explain).getByText('gpt-5-mini')).toBeTruthy();
  expect(screen.queryByText('CLI default')).toBeNull();
});

it('保存冲突后重载失败时显示错误，允许重试并更新旧配置', async () => {
  mount([]);
  tab('Task models');
  fireEvent.click(await screen.findByRole('button', { name: 'Edit query' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  const reload = await screen.findByRole('button', { name: 'Reload' });
  send.mockResolvedValueOnce(Response.json({ error: 'config' }, { status: 422 }));
  fireEvent.click(reload);
  expect((await screen.findByRole('alert')).textContent).toContain('llm-config.json');
  send.mockResolvedValueOnce(Response.json({
    ...data,
    revision: 'new-rev',
    routes: data.routes.map(row => row.task === 'query' ? { ...row, model: 'new-model' } : row),
  }));
  fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
  await screen.findByText('new-model');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('重试读取时自定义任务已被移除，保留编辑中的草稿和取消入口并阻止过期写入', async () => {
  send.mockResolvedValueOnce(Response.json({
    ...data,
    routes: [...data.routes, { ...defaultRoute, task: 'custom:test', source: 'custom' }],
  }));
  mount([]);
  tab('Task models');
  fireEvent.click(await screen.findByRole('button', { name: 'Edit query' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  const reload = await screen.findByRole('button', { name: 'Reload' });
  send.mockResolvedValueOnce(Response.json({ error: 'config' }, { status: 422 }));
  fireEvent.click(reload);
  await screen.findByText(/llm-config.json/);
  const filter = screen.getByRole('searchbox');
  fireEvent.change(filter, { target: { value: 'custom:test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Edit custom:test' }));
  fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'draft-model' } });
  send.mockResolvedValueOnce(Response.json({ ...data, revision: 'updated' }));
  fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
  await waitFor(() => expect(screen.queryByText(/llm-config.json/)).toBeNull());
  expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe('draft-model');
  expect(screen.getByRole('alert').textContent).toContain('changed');
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect((filter as HTMLInputElement).disabled).toBe(false);
  expect(screen.queryByRole('button', { name: 'Edit custom:test' })).toBeNull();
  expect(changes).toHaveLength(1);
});

it('切换服务商或输入模型 ID 时独立更新图标，未知名称不用于拼接资源路径', async () => {
  mount([]);
  tab('Task models');
  fireEvent.click(await screen.findByRole('button', { name: 'Edit query' }));
  const provider = screen.getByLabelText('Provider');
  const model = screen.getByLabelText('Model');
  const icon = (field: HTMLElement) => (field.nextElementSibling as HTMLElement).style.backgroundImage;
  expect(icon(provider)).toContain('/model-icons/google.svg');
  expect(icon(model)).toBe('');
  for (const [id, brand] of [
    ['deepseek-flash', 'deepseek'],
    ['Anthropic/CLAUDE-opus-4', 'claude'],
    ['qwen2.5:7b', 'qwen'],
    ['google/gemini-2.5-pro', 'gemini'],
    ['gpt-5-mini', 'openai'],
    ['meta-llama/Llama-3.1-8B', 'meta'],
  ]) {
    fireEvent.change(model, { target: { value: id } });
    expect(icon(model)).toContain('/model-icons/' + brand + '.svg');
    expect(icon(provider)).toContain('/model-icons/google.svg');
  }
  fireEvent.change(provider, { target: { value: 'local-codex' } });
  expect(icon(provider)).toContain('/model-icons/codex.svg');
  expect(icon(model)).toContain('/model-icons/codex.svg');
  fireEvent.change(model, { target: { value: 'private-gpt-test' } });
  expect(icon(model)).toBe('');
  expect(changes).toEqual([]);
});

it('默认模型使用兼容网关时仅按模型 ID 匹配品牌', async () => {
  send.mockResolvedValueOnce(Response.json({
    ...data,
    profiles: [{ id: 'deepseek', provider: 'openai-compatible', models: ['glm-4'] }],
    routes: [{ ...defaultRoute, profile: 'deepseek', model: 'glm-4' }],
  }));
  mount([]);
  tab('Task models');
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Default text model' }));
  const logos = document.querySelectorAll('form [style*="background-image"]');
  expect(logos).toHaveLength(1);
  expect((logos[0] as HTMLElement).style.backgroundImage).toContain('/model-icons/zhipu.svg');
});

it('Antigravity 与 Copilot 可直接分配，安装不等同于已登录', async () => {
  const profiles = [
    { id: 'local-agy', provider: 'antigravity-cli', connection: 'agy', models: [] },
    { id: 'local-copilot', provider: 'github-copilot-cli', connection: 'copilot', models: [] },
  ];
  send.mockResolvedValueOnce(Response.json({ ...data, profiles: [...data.profiles, ...profiles] }))
    .mockResolvedValueOnce(Response.json({ agy: 'signedOut' }));
  mount(['agy', 'copilot']);
  tab('Local plans');
  fireEvent.click(await screen.findByText('Antigravity CLI'));
  await screen.findByText('agy login');
  fireEvent.click(screen.getByText('GitHub Copilot CLI'));
  expect(screen.getByText(/Sign-in and model access are checked on use/)).toBeTruthy();
  expect(screen.queryByText(/cannot be assigned to tasks/i)).toBeNull();
  tab('Task models');
  fireEvent.click(screen.getByRole('button', { name: 'Edit query' }));
  const provider = screen.getByLabelText('Provider');
  fireEvent.change(provider, { target: { value: 'local-agy' } });
  expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe('default');
  expect(screen.getByText(/Check this connection/i)).toBeTruthy();
  fireEvent.change(provider, { target: { value: 'local-copilot' } });
  expect(screen.queryByText(/Check this connection/i)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(changes).toContainEqual({
    task: 'query', revision: 'rev', selection: { profile: 'local-copilot', model: 'default' },
  }));
});

it.each([
  ['pi', 'pi-cli', 'Pi'],
  ['qwen', 'qwen-code', 'Qwen Code'],
  ['opencode', 'opencode-cli', 'OpenCode'],
] as const)('%s 安装后有配置指引、可分配和识别图标，不探测授权', async (id, provider, name) => {
  const profile = 'local-' + id;
  send.mockResolvedValueOnce(Response.json({
    ...data, profiles: [...data.profiles, { id: profile, provider, connection: id, models: [] }],
  }));
  mount([id]);
  tab('Local plans');
  fireEvent.click(screen.getByText(name));
  expect(screen.getByText(/Open a text task in Task models/)).toBeTruthy();
  if (id === 'opencode') expect(screen.getByText(/MCP servers/)).toBeTruthy();
  expect(screen.queryByText(/cannot be assigned to tasks/i)).toBeNull();
  tab('Task models');
  fireEvent.click(await screen.findByRole('button', { name: 'Edit query' }));
  const field = screen.getByLabelText('Provider');
  fireEvent.change(field, { target: { value: profile } });
  const model = screen.getByLabelText('Model') as HTMLInputElement;
  expect(model.value).toBe('default');
  if (id === 'opencode') expect(within(model.closest('form')!).getByText(/MCP servers/)).toBeTruthy();
  for (const input of [field, model]) {
    expect((input.nextElementSibling as HTMLElement).style.backgroundImage).toContain('/model-icons/' + id + '.svg');
  }
  expect(changes).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(changes).toContainEqual({
    task: 'query', revision: 'rev', selection: { profile, model: 'default' },
  }));
});

const apiProfile = {
  id: 'my-api', provider: 'openai-compatible', models: ['model-a'],
  api: { provider: 'openai-compatible', model: 'model-a', hasKey: true, baseURL: 'https://custom.test/v1' },
};
const apiData = { ...data, revision: 'api-rev', profiles: [...data.profiles, apiProfile] };

it('OAuth 候选不计入配置文件 API，页面管理的 API 仍可编辑', async () => {
  send.mockResolvedValueOnce(Response.json({
    ...apiData, profiles: [...apiData.profiles, { id: router, provider: router, oauth: router, models: [] }],
  }));
  mount([]);
  expect(await screen.findByRole('button', { name: 'Edit connection my-api' })).toBeTruthy();
  expect(screen.getByText(/File connections/).textContent).toBe('File connections (1, read-only)');
  expect(screen.queryByText(/openrouter-oauth · openrouter-oauth/)).toBeNull();
});

const button = (name: string) => screen.getByRole('button', { name });
function setField(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
}

it('新建 API 默认只保存，切换页签保留草稿，任务模型立即可选且优先预填', async () => {
  const client = mount([]);
  client.setQueryData(['app-settings'], { webSearchConfigured: false });
  fireEvent.click(await screen.findByRole('button', { name: 'Add API' }));
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
  setField('Provider', 'openai-compatible');
  setField('Connection name', 'my-api');
  setField('Base URL', 'https://custom.test/v1');
  setField('API Key', 'synthetic');
  setField('Model ID', 'model-a');
  tab('Task models');
  tab('Connections');
  expect((screen.getByLabelText('API Key') as HTMLInputElement).type).toBe('password');
  expect(changes).toEqual([]);
  send.mockResolvedValueOnce(Response.json(apiData));
  fireEvent.click(button('Save'));
  await screen.findByText(/Connection saved/);
  const [url, request] = send.mock.calls.at(-1)!;
  expect(url).toBe('/api/settings/models');
  expect(request.method).toBe('PUT');
  expect(JSON.parse(request.body)).toEqual({
    revision: 'rev', action: 'createApi', id: 'my-api', provider: 'openai-compatible', model: 'model-a',
    baseURL: 'https://custom.test/v1', apiKey: 'synthetic', makeDefault: false,
  });
  expect(screen.queryByDisplayValue('synthetic')).toBeNull();
  expect(client.getQueryState(['app-settings'])?.isInvalidated).toBe(true);
  tab('Task models');
  fireEvent.click(button('Edit query'));
  setField('Provider', 'my-api');
  expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe('model-a');
});

it('只能编辑由页面管理的连接，留空不传密钥，勾选后请求设为默认，冲突保留草稿', async () => {
  send.mockResolvedValueOnce(Response.json(apiData));
  mount([]);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit connection my-api' }));
  expect(screen.queryByRole('button', { name: 'Edit connection api' })).toBeNull();
  expect((screen.getByLabelText('API Key') as HTMLInputElement).value).toBe('');
  expect((screen.getByLabelText('Provider') as HTMLSelectElement).disabled).toBe(true);
  setField('Base URL', 'https://other.test/v1');
  expect((screen.getByLabelText('API Key') as HTMLInputElement).required).toBe(true);
  setField('Base URL', 'https://custom.test/v1');
  setField('Model ID', 'model-b');
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(button('Save'));
  expect((await screen.findByRole('alert')).textContent).toMatch(/changed/);
  expect(screen.getByDisplayValue('model-b')).toBeTruthy();
  expect(changes).toEqual([{
    revision: 'api-rev', action: 'editApi', id: 'my-api', provider: 'openai-compatible', model: 'model-b',
    baseURL: 'https://custom.test/v1', makeDefault: true,
  }]);
  fireEvent.click(button('Cancel'));
  expect(screen.queryByDisplayValue('model-b')).toBeNull();
  expect(button('Edit connection my-api')).toBeTruthy();
});

it('Ollama 默认地址清空后仍保留密钥，实际改址才需要重填', async () => {
  const ollama = {
    ...apiProfile, provider: 'ollama',
    api: { ...apiProfile.api, provider: 'ollama', baseURL: 'http://localhost:11434' },
  };
  send.mockResolvedValueOnce(Response.json({ ...apiData, profiles: [ollama] }));
  mount([]);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit connection my-api' }));
  const key = screen.getByLabelText('API Key') as HTMLInputElement;
  setField('Base URL', 'http://localhost:11435');
  expect(key.required).toBe(true);
  setField('Base URL', '');
  expect(key.required).toBe(false);
  fireEvent.click(button('Save'));
  await waitFor(() => expect(changes).toEqual([{
    revision: 'api-rev', action: 'editApi', id: 'my-api', provider: 'ollama',
    model: 'model-a', baseURL: '', makeDefault: false,
  }]));
});

it('首份配置会明确设为默认，切换服务商清除不适用的密钥和地址，非法地址不发请求', async () => {
  send.mockResolvedValueOnce(Response.json({ ...data, exists: false, profiles: [] }));
  mount([]);
  fireEvent.click(await screen.findByRole('button', { name: 'Add API' }));
  const checkbox = screen.getByRole('checkbox') as HTMLInputElement;
  expect(checkbox.checked).toBe(true);
  expect(checkbox.disabled).toBe(true);
  expect(screen.getByText(/first connection/)).toBeTruthy();
  expect(screen.getByText(/background tasks.*charges/i)).toBeTruthy();
  setField('Base URL', 'https://custom.test/v1');
  setField('API Key', 'fictional');
  setField('Provider', 'openai-compatible');
  expect((screen.getByLabelText('API Key') as HTMLInputElement).value).toBe('');
  expect((screen.getByLabelText('Base URL') as HTMLInputElement).value).toBe('');
  setField('Base URL', 'https://custom.test/v1?token=example');
  setField('Model ID', 'model-a');
  fireEvent.click(button('Save'));
  expect((await screen.findByRole('alert')).textContent).toMatch(/Use HTTPS/);
  expect(changes).toEqual([]);
});

it('API 保存冲突后重载失败保留整份草稿，重试成功才切换到最新配置', async () => {
  mount([]);
  fireEvent.click(await screen.findByRole('button', { name: 'Add API' }));
  setField('Connection name', 'pending');
  setField('Base URL', 'https://draft.test/v1');
  setField('API Key', 'mock-key');
  setField('Model ID', 'pending-model');
  fireEvent.click(button('Save'));
  const reload = await screen.findByRole('button', { name: 'Reload' });
  send.mockResolvedValueOnce(Response.json({ error: 'config' }, { status: 422 }));
  fireEvent.click(reload);
  await screen.findByText(/llm-config.json/);
  for (const value of ['pending', 'https://draft.test/v1', 'mock-key', 'pending-model']) {
    expect(screen.getByDisplayValue(value)).toBeTruthy();
  }
  expect((button('Save') as HTMLButtonElement).disabled).toBe(true);
  send.mockResolvedValueOnce(Response.json(apiData));
  fireEvent.click(button('Reload'));
  await screen.findByRole('button', { name: 'Edit connection my-api' });
  expect(screen.queryByDisplayValue('mock-key')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(changes).toHaveLength(1);
});

it('云授权不需要 CLI，轮询完成后可手动复验，断开需确认且不修改路由', async () => {
  mount([]);
  const start = await screen.findByRole('button', { name: 'Connect OpenRouter' });
  const group = within(screen.getByRole('group', { name: 'OpenRouter' }));
  send.mockResolvedValueOnce(Response.json({ id: 'cloud', url: 'https://openrouter.ai/auth?state=x' }))
    .mockResolvedValueOnce(Response.json({ state: 'connected' })).mockResolvedValueOnce(status('saved'));
  fireEvent.click(start);
  expect((await group.findByRole('link')).getAttribute('href')).toBe('https://openrouter.ai/auth?state=x');
  expect(window.open).toHaveBeenCalledWith('https://openrouter.ai/auth?state=x', '_blank', 'noopener,noreferrer');
  const verify = await group.findByRole('button', { name: 'Verify access' }, { timeout: 3500 });
  expect(JSON.parse(send.mock.calls.find(([, init]) => init?.body?.includes('oauthPoll'))![1].body))
    .toEqual({ action: 'oauthPoll', provider: router, id: 'cloud' });
  send.mockResolvedValueOnce(Response.json({ ok: true })).mockResolvedValueOnce(status('saved'));
  fireEvent.click(verify);
  await group.findByText(/Authorization verified/);
  const disconnect = group.getByRole('button', { name: 'Disconnect' });
  vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  fireEvent.click(disconnect);
  expect(send.mock.calls.filter(([, init]) => init?.body?.includes('oauthDisconnect'))).toHaveLength(0);
  fireEvent.click(disconnect);
  await group.findByRole('button', { name: 'Connect OpenRouter' });
  expect(changes).toEqual([{ action: 'oauthDisconnect', provider: router }]);
  expect(send.mock.calls.every(([, init]) => init?.method !== 'PUT')).toBe(true);
});

it('本机工具发现完成时保留已发起的 OAuth 授权链接并继续轮询', async () => {
  const client = new QueryClient();
  const form = (installed?: ModelCli[]) => (
    <QueryClientProvider client={client}>
      <SettingsModels discovery={installed && { installed }} unavailable={false} report={vi.fn()} write={vi.fn()} />
    </QueryClientProvider>
  );
  const view = render(form());
  const start = await screen.findByRole('button', { name: 'Connect OpenRouter' });
  send.mockResolvedValueOnce(Response.json({ id: 'started', url: 'https://openrouter.ai/auth?state=x' }))
    .mockResolvedValueOnce(Response.json({ state: 'connected' })).mockResolvedValueOnce(status('saved'));
  fireEvent.click(start);
  const link = await screen.findByRole('link', { name: 'Continue in browser' });
  view.rerender(form(['pi']));
  expect(screen.getByRole('link', { name: 'Continue in browser' })).toBe(link);
  await screen.findByRole('button', { name: 'Verify access' }, { timeout: 3500 });
  expect(send.mock.calls.filter(([, init]) => init?.body?.includes('oauthPoll'))).toHaveLength(1);
});

it.each(['connected', 'expired'])('重开设置后轮询短暂失败仍能收到终态 %s，卸载后停止', async state => {
  vi.useFakeTimers();
  try {
    const refresh = vi.fn(async () => {});
    const saved = { state: 'signedOut' as const, stored: false, pending: 'same-id', callback: '' };
    send.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(Response.json({ state }));
    const view = render(<OAuthActions label="OpenRouter" provider={router} status={saved} refresh={refresh} />);
    await act(() => vi.advanceTimersByTimeAsync(1200));
    expect(send).toHaveBeenCalledOnce();
    await act(() => vi.advanceTimersByTimeAsync(3500));
    expect(send).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledOnce();
    view.unmount();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(send).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

it('丢失密钥时仅允许确认断开，之后可以重新连接', async () => {
  send.mockResolvedValueOnce(Response.json(data))
    .mockResolvedValueOnce(Response.json({ [router]: { state: 'error', stored: true } }));
  mount([]);
  const group = within(await screen.findByRole('group', { name: 'OpenRouter' }));
  expect(group.getByText(/Cannot decrypt/)).toBeTruthy();
  expect(group.queryByRole('button', { name: 'Verify access' })).toBeNull();
  const disconnect = group.getByRole('button', { name: 'Disconnect' });
  vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  fireEvent.click(disconnect);
  expect(changes).toEqual([]);
  fireEvent.click(disconnect);
  await group.findByRole('button', { name: 'Connect OpenRouter' });
  expect(changes).toEqual([{ action: 'oauthDisconnect', provider: router }]);
});

it('重开设置能取消等待中的云授权，未连接时禁止提交对应任务', async () => {
  send.mockResolvedValueOnce(Response.json({ ...data, profiles: [
    ...data.profiles, { id: router, provider: router, oauth: router, models: [] },
  ] })).mockResolvedValueOnce(status('signedOut', 'pending-id'));
  mount([]);
  const cancel = await screen.findByRole('button', { name: 'Cancel' });
  send.mockResolvedValueOnce(Response.json({ state: 'cancelled' }));
  fireEvent.click(cancel);
  await screen.findByText(/Sign-in cancelled/);
  expect(send.mock.calls.some(([, init]) => init?.body === JSON.stringify({
    action: 'oauthCancel', provider: router, id: 'pending-id',
  }))).toBe(true);
  tab('Task models');
  fireEvent.click(screen.getByRole('button', { name: 'Edit query' }));
  fireEvent.change(screen.getByLabelText('Provider'), { target: { value: router } });
  expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe('');
  fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'org/chat' } });
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/Check this connection/)).toBeTruthy();
});

it('默认 OAuth 失效后禁止取消单独配置，保留草稿且可继续使用其他服务', async () => {
  send.mockResolvedValueOnce(Response.json({
    ...data, profiles: [...data.profiles, { id: 'custom', provider: router, oauth: router, models: [] }],
    routes: [{ ...defaultRoute, profile: 'custom' }, { ...defaultRoute, task: 'query', source: 'custom' }],
  })).mockResolvedValueOnce(status('saved'));
  mount([]);
  await screen.findByRole('button', { name: 'Verify access' });
  tab('Task models');
  fireEvent.click(screen.getByRole('button', { name: 'Edit query' }));
  const field = screen.getByLabelText('Model') as HTMLInputElement;
  fireEvent.change(field, { target: { value: 'draft' } });
  const remove = screen.getByRole('button', { name: 'Remove override' }) as HTMLButtonElement;
  expect(remove.disabled).toBe(false);
  send.mockResolvedValueOnce(Response.json({ error: 'notReady' }, { status: 409 }));
  fireEvent.click(remove);
  expect((await screen.findByRole('alert')).textContent).toMatch(/default model connection/i);
  expect(remove.disabled).toBe(true);
  expect(field.value).toBe('draft');
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false);
  expect(send.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
});

it('云授权在保存前被断开，刷新状态并保留当前模型草稿', async () => {
  send.mockResolvedValueOnce(Response.json({ ...data, profiles: [
    ...data.profiles, { id: router, provider: router, oauth: router, models: [] },
  ] })).mockResolvedValueOnce(status('saved'));
  mount([]);
  await screen.findByRole('button', { name: 'Verify access' });
  tab('Task models');
  fireEvent.click(screen.getByRole('button', { name: 'Edit query' }));
  fireEvent.change(screen.getByLabelText('Provider'), { target: { value: router } });
  const field = screen.getByLabelText('Model') as HTMLInputElement;
  fireEvent.change(field, { target: { value: 'org/chat' } });
  const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
  expect(save.disabled).toBe(false);
  send.mockResolvedValueOnce(Response.json({ error: 'notReady' }, { status: 409 }));
  fireEvent.click(save);
  expect((await screen.findByRole('alert')).textContent).toMatch(/Check this connection/);
  await waitFor(() => expect(save.disabled).toBe(true));
  expect(field.value).toBe('org/chat');
  expect(send.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
});
