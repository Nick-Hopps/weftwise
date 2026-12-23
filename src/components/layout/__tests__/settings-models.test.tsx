// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createI18n } from '@/lib/i18n/translator';
import type { ModelCli } from '@/lib/contracts';
import { SettingsModels } from '../settings-models';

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
const changes: object[] = [];
const tab = (name: string) => fireEvent.click(screen.getByRole('tab', { name }));
function mount(installed: ModelCli[] = ['codex', 'claude']) {
  render(<QueryClientProvider client={new QueryClient()}>
    <SettingsModels discovery={{ installed }} unavailable={false} report={vi.fn()} write={vi.fn()} />
  </QueryClientProvider>);
}
beforeEach(() => {
  changes.length = 0;
  vi.spyOn(window,'open').mockImplementation(() => null);
  send.mockImplementation(async (_url, init) => {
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

it('未安装工具时只显示 OAuth 和按量 API，连接指引不伪造登录', async () => {
  mount([]);
  expect(screen.getByRole('tab', { name: 'Connections' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.queryByRole('tab', { name: 'Local plans' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
  fireEvent.click(screen.getByText('Google Cloud'));
  expect(screen.getByText(/OAuth sign-in for this provider is unavailable/)).toBeTruthy();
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
