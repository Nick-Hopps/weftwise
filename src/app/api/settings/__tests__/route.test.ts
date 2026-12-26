import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';

let dir: string;
let prevDb: string | undefined;
let prevApiKey: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'settings-route-'));
  vi.spyOn(process, 'cwd').mockReturnValue(dir);
  prevDb = process.env.DATABASE_PATH;
  prevApiKey = process.env.WIKI_API_KEY;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  delete process.env.WIKI_API_KEY;
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  process.env.DATABASE_PATH = prevDb;
  process.env.WIKI_API_KEY = prevApiKey;
  rmSync(dir, { recursive: true, force: true });
});

describe('/api/settings bodyFontSize', () => {
  it('GET 缺省返回当前正文默认字号 18', async () => {
    const { GET } = await import('../route');
    const response = await GET(new NextRequest('http://localhost/api/settings'));

    expect(response.status).toBe(200);
    expect((await response.json()).bodyFontSize).toBe(18);
  });

  it('PUT 保存字号并返回完整设置', async () => {
    const { PUT } = await import('../route');
    const response = await PUT(new NextRequest('http://localhost/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ bodyFontSize: 20 }),
      headers: { 'content-type': 'application/json' },
    }));

    expect(response.status).toBe(200);
    expect((await response.json()).bodyFontSize).toBe(20);
  });

  it('PUT 拒绝越界字号', async () => {
    const { PUT } = await import('../route');
    const response = await PUT(new NextRequest('http://localhost/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ bodyFontSize: 23 }),
      headers: { 'content-type': 'application/json' },
    }));

    expect(response.status).toBe(400);
  });
});

it('字体缺省宋体，切换黑体和霞鹜文楷保留旧字号，非法字体拒写', async () => {
  const { GET, PUT } = await import('../route');
  const read = async () => (await GET(new NextRequest('http://localhost/api/settings'))).json();
  const patch = (body: object) => PUT(new NextRequest('http://localhost/api/settings', {
    method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
  }));
  expect(await read()).toMatchObject({ readingFont: 'serif', bodyFontSize: 18 });
  await patch({ bodyFontSize: 16 });
  expect((await patch({ readingFont: 'wenkai' })).status).toBe(200);
  expect(await read()).toMatchObject({ readingFont: 'wenkai', bodyFontSize: 16 });
  expect((await patch({ readingFont: 'sans' })).status).toBe(200);
  expect((await patch({ readingFont: 'custom', bodyFontSize: 22 })).status).toBe(400);
  expect(await read()).toMatchObject({ readingFont: 'sans', bodyFontSize: 16 });
});

describe('阅读版式', () => {
  async function patch(values: object) {
    const { PUT } = await import('../route');
    return PUT(
      new NextRequest('http://localhost/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values),
      }),
    );
  }

  it('旧库沿用 1.9 和 740，设置可跨请求读取，部分写入保留其它选项', async () => {
    const { GET } = await import('../route');
    const read = async () => (await GET(new NextRequest('http://localhost/api/settings'))).json();
    expect(await read()).toMatchObject({ readingLineHeight: 1.9, readingWidth: 740 });
    const res = await patch({ readingLineHeight: 1.5, readingWidth: 840, bodyFontSize: 14 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ readingLineHeight: 1.5, readingWidth: 840, bodyFontSize: 14 });
    await patch({ readingLineHeight: 2.2 });
    expect(await read()).toMatchObject({ readingLineHeight: 2.2, readingWidth: 840, bodyFontSize: 14 });
  });

  it.each([
    { readingLineHeight: 1.4 },
    { readingLineHeight: 2.3 },
    { readingLineHeight: 1.75 },
    { readingWidth: 599 },
    { readingWidth: 860 },
    { readingWidth: 635 },
    { readingWidth: '600' },
  ])('非法版式导致整份请求拒写 %o', async (bad) => {
    expect((await patch({ ...bad, wikiLanguage: 'Chinese' })).status).toBe(400);
    const { GET } = await import('../route');
    expect((await (await GET(new NextRequest('http://localhost/api/settings'))).json()).wikiLanguage).toBe(
      'English',
    );
  });
});

it('一并保存复杂配置时，后一个字段写入失败不能留下半份设置', async () => {
  const { GET, PUT } = await import('../route');
  const { getRawDb } = await import('@/server/db/client');
  getRawDb()
    .exec(`CREATE TRIGGER fail_update BEFORE INSERT ON app_settings WHEN NEW.key='agentMaxParallelSubAgents'
    BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;`);
  const request = new NextRequest('http://localhost/api/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agentMaxSteps: 99, agentMaxParallelSubAgents: 8 }),
  });
  await expect(PUT(request)).rejects.toThrow(/simulated failure/);
  expect(await (await GET(new NextRequest('http://localhost/api/settings'))).json()).toMatchObject({
    agentMaxSteps: 25,
    agentMaxParallelSubAgents: 3,
  });
});

it('工作台只需知道联网是否已配置。读写均不回显已存值，无关修改保留原配置，清空必须显式提交', async () => {
  const { GET, PUT } = await import('../route');
  const repo = await import('@/server/db/repos/settings-repo');
  const path = 'http://localhost/api/settings?view=workspace';
  const read = () => GET(new NextRequest(path));
  const put = (data: object) =>
    PUT(
      new NextRequest(path, {
        method: 'PUT',
        body: JSON.stringify(data),
        headers: { 'content-type': 'application/json' },
      }),
    );
  const check = async (response: Response, configured: boolean) => {
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toMatchObject({ webSearchConfigured: configured, bodyFontSize: 18 });
    expect(data).not.toHaveProperty('webSearchApiKey');
    expect(JSON.stringify(data)).not.toContain('test-value-only');
    expect(response.headers.get('cache-control')).toContain('no-store');
  };
  await check(await read(), false);
  await check(await put({ webSearchApiKey: 'test-value-only' }), true);
  await check(await put({ readingWidth: 680 }), true);
  expect(repo.getWebSearchApiKey()).toBe('test-value-only');
  await check(await read(), true);
  await check(await put({ webSearchApiKey: '' }), false);
  expect(repo.getWebSearchApiKey()).toBe('');
});

it('旧密钥只属于 Tavily，切换、替换、清空和过期页签写入都不会影响别家', async () => {
  const { GET, PUT } = await import('../route');
  const { getRawDb } = await import('@/server/db/client');
  const { getWebSearchConfig } = await import('@/server/db/repos/settings-repo');
  const { isWebSearchConfigured, webSearch } = await import('@/server/search/web-search');
  const path = 'http://localhost/api/settings?view=workspace';
  const patch = async (body: Record<string, string | number>) => {
    const view = await (await GET(new NextRequest(path))).json();
    return PUT(new NextRequest(path, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, webSearchAccountRevision: view.webSearchAccountRevisions[body.webSearchProvider] }),
    }));
  };
  const check = async (response: Response, provider: string, configured: string[]) => {
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toMatchObject({
      webSearchProvider: provider,
      webSearchConfigured: configured.includes(provider),
      webSearchConfiguredProviders: configured,
    });
    expect(data).not.toHaveProperty('webSearchApiKey');
    expect(JSON.stringify(data)).not.toContain('secret-');
  };
  getRawDb().prepare('INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)')
    .run('webSearchApiKey', 'secret-legacy', new Date().toISOString());
  await check(await GET(new NextRequest(path)), 'tavily', ['tavily']);
  await check(await patch({ webSearchProvider: 'deepseek' }), 'deepseek', ['tavily']);
  expect(isWebSearchConfigured()).toBe(false);
  expect(getWebSearchConfig().apiKey).toBe('');
  await expect(webSearch('q')).rejects.toThrow(/configured/);
  const both = ['tavily', 'deepseek'];
  await check(await patch({ webSearchProvider: 'deepseek', webSearchApiKey: ' secret-ds ' }), 'deepseek', both);
  expect(isWebSearchConfigured()).toBe(true);
  expect(getWebSearchConfig().apiKey).toBe('secret-ds');
  expect((await patch({ webSearchApiKey: 'secret-stale', webSearchMaxResults: 2 })).status).toBe(409);
  expect((await patch({ webSearchProvider: 'invalid', webSearchApiKey: 'secret-wrong' })).status).toBe(400);
  expect(getWebSearchConfig()).toEqual({ provider: 'deepseek', apiKey: 'secret-ds', maxResults: 5 });
  await check(await patch({ webSearchProvider: 'tavily' }), 'tavily', both);
  expect(getWebSearchConfig().apiKey).toBe('secret-legacy');
  await check(await patch({ webSearchProvider: 'deepseek' }), 'deepseek', both);
  expect(getWebSearchConfig().apiKey).toBe('secret-ds');
  await check(await patch({ webSearchProvider: 'deepseek', webSearchApiKey: 'secret-new' }), 'deepseek', both);
  expect(getWebSearchConfig().apiKey).toBe('secret-new');
  await check(await patch({ webSearchProvider: 'deepseek', webSearchApiKey: '' }), 'deepseek', ['tavily']);
  expect(isWebSearchConfigured()).toBe(false);
  await check(await patch({ webSearchProvider: 'tavily' }), 'tavily', ['tavily']);
  expect(getWebSearchConfig().apiKey).toBe('secret-legacy');
});

describe('搜索使用本地模型账号', () => {
  const deep = { provider: 'deepseek', apiKeyEnv: 'TEST_SEARCH_A' };
  const second = { ...deep, apiKeyEnv: 'TEST_SEARCH_B', baseURL: 'https://api.deepseek.com/v1/' };
  const glm = {
    provider: 'openai-compatible', name: 'other', apiKeyEnv: 'TEST_SEARCH_GLM',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4/',
  };
  const config = (providers: Record<string, object>) => writeFileSync(join(dir, 'llm-config.json'), JSON.stringify({
    version: 1, providers, defaults: { model: 'text', profile: Object.keys(providers)[0] },
  }));
  const request = (body?: object, host = 'localhost', legacy = false) => new NextRequest(
    'http://' + host + '/api/settings' + (legacy ? '' : '?view=workspace'),
    {
      method: body ? 'PUT' : 'GET', headers: { host, origin: 'http://' + host, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    },
  );
  // 模拟刚读完工作台的正常保存。过期窗口测试单独持有读到的版本。
  const saveCurrent = async (body: Record<string, unknown> & { webSearchProvider: string }, host = 'localhost') => {
    const { GET, PUT } = await import('../route');
    const view = await (await GET(request(undefined, host))).json();
    return PUT(request({ ...body, webSearchAccountRevision: view.webSearchAccountRevisions[body.webSearchProvider] }, host));
  };
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubEnv('TEST_SEARCH_A', 'model-secret-a');
    vi.stubEnv('TEST_SEARCH_B', 'model-secret-b');
    vi.stubEnv('TEST_SEARCH_GLM', 'model-secret-glm');
    fetchMock.mockReset().mockImplementation(async () => Response.json({ results: [], search_result: [] }));
    vi.stubGlobal('fetch', fetchMock);
  });

  it('官方模型覆盖独立值，模型密钥不进设置响应或数据库。每批核查固定凭据，新请求读取轮换后的值', async () => {
    const { GET } = await import('../route');
    const repo = await import('@/server/db/repos/settings-repo');
    const { getRawDb } = await import('@/server/db/client');
    const { isWebSearchConfigured, createWebSearchClient, webSearch } = await import('@/server/search/web-search');
    repo.setWebSearchApiKey('standalone', 'deepseek');
    config({ work: deep, alias: second, glm });
    vi.stubEnv('TEST_SEARCH_B', 'model-secret-a');
    const result = await (await saveCurrent({ webSearchProvider: 'deepseek' })).json();
    expect(result).toMatchObject({
      webSearchConfigured: true, webSearchConfiguredProviders: ['deepseek', 'zhipu'],
      webSearchModelAccounts: [
        { provider: 'deepseek', profiles: ['work'], selected: 'work', hasIndependentKey: true },
        { provider: 'zhipu', profiles: ['glm'], selected: 'glm', hasIndependentKey: false },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/model-secret|standalone|TEST_SEARCH|apiKeyEnv/);
    expect(await (await GET(request())).text()).not.toContain('model-secret');
    const legacy = await (await GET(request(undefined, 'localhost', true))).json();
    expect(legacy.webSearchApiKey).toBe('standalone');
    expect(JSON.stringify(legacy)).not.toContain('model-secret');
    expect(JSON.stringify(getRawDb().prepare('SELECT * FROM app_settings').all())).not.toContain('model-secret');
    expect(isWebSearchConfigured()).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    const batch = createWebSearchClient();
    config({ work: deep, glm });
    vi.stubEnv('TEST_SEARCH_A', 'rotated');
    await batch.search('first');
    await webSearch('second');
    await saveCurrent({ webSearchProvider: 'zhipu' });
    await webSearch('third');
    expect(fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get('Authorization')))
      .toEqual(['Bearer model-secret-a', 'Bearer rotated', 'Bearer model-secret-glm']);
    expect(repo.getWebSearchApiKey('deepseek')).toBe('standalone');
    expect(repo.getWebSearchApiKey('zhipu')).toBe('');
  });

  it('直接使用模型连接页加密保存的密钥。更新后立即生效，读取失败时暂停手选账号', async () => {
    vi.stubEnv('VAULT_PATH', join(dir, 'vault'));
    const { readModels, updateModels } = await import('@/server/llm/model-settings');
    const { GET } = await import('../route');
    const { isWebSearchConfigured, webSearch } = await import('@/server/search/web-search');
    const { getWebSearchApiKey } = await import('@/server/db/repos/settings-repo');
    config({ other: glm });
    const edit = {
      provider: 'deepseek', id: 'account', baseURL: '', model: 'text', makeDefault: false,
    };
    const created = updateModels({
      ...edit, revision: readModels().revision, action: 'createApi', apiKey: 'encrypted-secret',
    });
    const response = await (await saveCurrent({ webSearchProvider: 'deepseek' })).json();
    expect(response.webSearchConfigured).toBe(true);
    expect(response.webSearchModelAccounts[0].selected).toBe('account');
    expect(JSON.stringify(response)).not.toMatch(/encrypted-secret|encryptedKey|apiConnection/);
    expect(getWebSearchApiKey()).toBe('');
    await webSearch('q');
    const updated = updateModels({
      ...edit, revision: created.revision, action: 'editApi', apiKey: 'rotated-secret',
    });
    await webSearch('q');
    expect(fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get('Authorization')))
      .toEqual(['Bearer encrypted-secret', 'Bearer rotated-secret']);
    updateModels({
      ...edit, id: 'another', revision: updated.revision, action: 'createApi', apiKey: 'separate-secret',
    });
    expect(isWebSearchConfigured()).toBe(false);
    const choose = { webSearchProvider: 'deepseek', webSearchModelProfile: 'account' };
    expect((await saveCurrent(choose)).status).toBe(200);
    expect(isWebSearchConfigured()).toBe(true);
    rmSync(join(dir, '.model-api-key'));
    expect(isWebSearchConfigured()).toBe(false);
    const state = await (await GET(request())).json();
    expect(state.webSearchConfiguredProviders).toEqual(['zhipu']);
    expect(state.webSearchModelAccounts[0]).toMatchObject({ profiles: [], missing: true });
    await expect(webSearch('q')).rejects.toThrow(/configured/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('多账号必须手选。限制本机读取和修改，拒绝跨服务及过期写入，切换后保留绑定', async () => {
    const { GET, PUT } = await import('../route');
    const repo = await import('@/server/db/repos/settings-repo');
    const { webSearch, isWebSearchConfigured } = await import('@/server/search/web-search');
    repo.setWebSearchProvider('deepseek');
    repo.setWebSearchApiKey('saved');
    config({ personal: deep, team: second, glm });
    expect(isWebSearchConfigured()).toBe(false);
    await expect(webSearch('q')).rejects.toThrow(/configured/);
    expect(fetchMock).not.toHaveBeenCalled();
    const selection = { webSearchProvider: 'deepseek', webSearchModelProfile: 'team' };
    const remote = await (await GET(request(undefined, 'example.org'))).text();
    expect(remote).not.toMatch(/personal|team|model-secret|TEST_SEARCH/);
    expect((await PUT(request(selection, 'example.org'))).status).toBe(403);
    expect((await PUT(request({ webSearchModelProfile: 'team' }))).ok).toBe(false);
    for (const patch of [
      { ...selection, webSearchProvider: 'zhipu' }, { ...selection, webSearchApiKey: 'ignore' },
      { ...selection, webSearchModelProfile: 'gone' }, { webSearchProvider: 'deepseek', webSearchApiKey: '' },
    ]) {
      expect((await saveCurrent({ ...patch, webSearchMaxResults: 2 })).status).toBe(409);
    }
    expect(repo.getWebSearchMaxResults()).toBe(5);
    expect(repo.getWebSearchApiKey()).toBe('saved');
    expect((await saveCurrent(selection)).status).toBe(200);
    await PUT(request({ webSearchProvider: 'tavily' }));
    const restored = await (await saveCurrent({ webSearchProvider: 'deepseek' })).json();
    expect(restored.webSearchModelAccounts[0]).toMatchObject({ profiles: ['personal', 'team'], selected: 'team' });
    expect(isWebSearchConfigured()).toBe(true);
    fetchMock.mockResolvedValueOnce(new Response('', { status: 401 }));
    await expect(webSearch('q')).rejects.toThrow(/401/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('Authorization')).toBe('Bearer model-secret-b');
  });

  it('切换服务时只校验展示的账号，不把自动复用变成手选或接受过期账号', async () => {
    const { GET, PUT } = await import('../route');
    const repo = await import('@/server/db/repos/settings-repo');
    const provider = 'deepseek';
    config({ home: deep });
    const readRevision = async () => (await (await GET(request())).json()).webSearchAccountRevisions.deepseek;
    const single = { webSearchProvider: provider, webSearchAccountRevision: await readRevision() };
    expect(single.webSearchAccountRevision).toEqual(expect.any(String));
    expect((await PUT(request(single))).status).toBe(200);
    expect(repo.getWebSearchModelProfile(provider)).toBeUndefined();
    expect((await PUT(request({ webSearchProvider: provider, webSearchModelProfile: 'home' }, 'example.org'))).status).toBe(403);
    expect((await PUT(request({ ...single, webSearchAccountRevision: 'home' }, 'example.org'))).status).toBe(409);
    expect((await PUT(request({ webSearchAccountRevision: single.webSearchAccountRevision }))).status).toBe(400);
    expect((await PUT(request({ ...single, webSearchModelProfile: 'home' }))).status).toBe(409);
    repo.setWebSearchApiKey('standalone', provider);
    config({ home: deep, team: second });
    const choose = (webSearchModelProfile: string) => saveCurrent({ webSearchProvider: provider, webSearchModelProfile });
    await choose('home');
    await PUT(request({ webSearchProvider: 'tavily' }));
    const before = await (await GET(request())).json();
    expect(before.webSearchModelAccounts[0].selected).toBe('home');
    await choose('team');
    await PUT(request({ webSearchProvider: 'tavily' }));
    const stale = { ...single, webSearchAccountRevision: before.webSearchAccountRevisions.deepseek, webSearchMaxResults: 9 };
    expect((await PUT(request(stale))).status).toBe(409);
    expect(repo.getWebSearchModelProfile(provider)).toBe('team');
    repo.setWebSearchModelProfile(provider, null);
    config({ home: deep });
    const auto = { ...stale, webSearchAccountRevision: await readRevision() };
    config({ team: second });
    expect((await PUT(request(auto))).status).toBe(409);
    config({ other: glm });
    expect((await PUT(request(auto))).status).toBe(409);
    const standalone = { ...stale, webSearchAccountRevision: await readRevision() };
    config({ team: second });
    expect((await PUT(request(standalone))).status).toBe(409);
    expect(repo.getWebSearchProvider()).toBe('tavily');
    expect(repo.getWebSearchMaxResults()).toBe(5);
    expect(repo.getWebSearchApiKey(provider)).toBe('standalone');
  });

  it.each(['localhost', 'example.org'])('未配置、独立密钥、自动账号之间的过期切换整批拒绝，%s', async host => {
    const { GET, PUT } = await import('../route');
    const repo = await import('@/server/db/repos/settings-repo');
    const view = async () => (await GET(request(undefined, host))).json();
    const select = (revision: string) => PUT(request({
      webSearchProvider: 'deepseek', webSearchAccountRevision: revision, webSearchMaxResults: 9,
    }, host));
    const empty = await view();
    repo.setWebSearchApiKey('standalone', 'deepseek');
    expect((await select(empty.webSearchAccountRevisions.deepseek)).status).toBe(409);
    const independent = await view();
    config({ personal: deep });
    expect((await select(independent.webSearchAccountRevisions.deepseek)).status).toBe(409);
    const one = await view();
    if (host !== 'localhost') expect(JSON.stringify(one)).not.toMatch(/personal|standalone|model-secret|TEST_SEARCH/);
    config({ team: second });
    expect((await select(one.webSearchAccountRevisions.deepseek)).status).toBe(409);
    config({ other: glm });
    expect((await select(one.webSearchAccountRevisions.deepseek)).status).toBe(409);
    expect(repo.getWebSearchProvider()).toBe('tavily');
    expect(repo.getWebSearchMaxResults()).toBe(5);
    expect((await select((await view()).webSearchAccountRevisions.deepseek)).status).toBe(200);
    expect(repo.getWebSearchProvider()).toBe('deepseek');
  });

  it.each(['localhost', 'example.org'])('升级前的工作台缺少版本不得启用模型或写入条数，保留旧接口 %s', async host => {
    const { GET, PUT } = await import('../route');
    const repo = await import('@/server/db/repos/settings-repo');
    config({ personal: deep, glm });
    for (const webSearchProvider of ['deepseek', 'zhipu']) {
      const patch = { webSearchProvider, webSearchMaxResults: 9 };
      expect((await PUT(request(patch, host))).status).toBe(409);
      expect(repo.getWebSearchProvider()).toBe('tavily');
      expect(repo.getWebSearchMaxResults()).toBe(5);
    }
    expect((await PUT(request({ webSearchProvider: 'deepseek' }, host, true))).status).toBe(200);
    expect((await (await GET(request(undefined, host))).json()).webSearchConfigured).toBe(true);
  });

  it.each(['localhost', 'example.org'])('暂停期间勾选的清除不能删除其他窗口恢复或替换的新密钥 %s', async host => {
    const { GET, PUT } = await import('../route');
    const repo = await import('@/server/db/repos/settings-repo');
    const provider = 'deepseek';
    repo.setWebSearchProvider(provider);
    repo.setWebSearchApiKey('old-key');
    repo.setWebSearchModelProfile(provider, 'deleted-profile');
    const revision = async () => (await (await GET(request(undefined, host))).json()).webSearchAccountRevisions.deepseek;
    const paused = await revision();
    const restore = { webSearchProvider: provider, webSearchApiKey: 'new-key', webSearchModelProfile: null };
    expect((await PUT(request(restore, 'localhost', true))).status).toBe(200);
    const clear = { webSearchProvider: provider, webSearchApiKey: '', webSearchMaxResults: 9 };
    expect((await PUT(request(clear, host))).status).toBe(409);
    expect((await PUT(request({ ...clear, webSearchAccountRevision: paused }, host))).status).toBe(409);
    expect(repo.getWebSearchApiKey()).toBe('new-key');
    const active = await revision();
    repo.setWebSearchApiKey('replacement');
    expect((await PUT(request({ ...clear, webSearchAccountRevision: active }, host))).status).toBe(409);
    expect(repo.getWebSearchApiKey()).toBe('replacement');
    expect(repo.getWebSearchMaxResults()).toBe(5);
    expect((await PUT(request({ ...clear, webSearchAccountRevision: await revision() }, host))).status).toBe(200);
    expect(repo.getWebSearchApiKey()).toBe('');
  });

  it('非本机清除独立密钥不泄露连接名、不改手选绑定', async () => {
    const { GET } = await import('../route');
    const repo = await import('@/server/db/repos/settings-repo');
    const host = 'example.org';
    repo.setWebSearchProvider('deepseek');
    repo.setWebSearchApiKey('standalone');
    repo.setWebSearchModelProfile('deepseek', 'private-account');
    const view = async () => (await GET(request(undefined, host))).json();
    config({ other: glm });
    const before = await view();
    expect(before.webSearchModelAccounts[0].canRemoveIndependentKey).toBe(true);
    expect(JSON.stringify(before)).not.toMatch(/private-account|standalone|model-secret|TEST_SEARCH/);
    const clear = { webSearchProvider: 'deepseek', webSearchApiKey: '' };
    expect((await saveCurrent({ ...clear, webSearchModelProfile: null }, host)).status).toBe(403);
    expect((await saveCurrent(clear, host)).status).toBe(200);
    expect(repo.getWebSearchApiKey()).toBe('');
    expect(repo.getWebSearchModelProfile('deepseek')).toBe('private-account');
    expect((await view()).webSearchConfigured).toBe(false);
    repo.setWebSearchApiKey('replacement');
    config({ team: second });
    expect((await view()).webSearchModelAccounts[0].canRemoveIndependentKey).not.toBe(true);
    expect((await saveCurrent(clear, host)).status).toBe(409);
  });

  it('暂停时只删除独立密钥，保留失效的手选账号和暂停状态', async () => {
    const { GET } = await import('../route');
    const repo = await import('@/server/db/repos/settings-repo');
    const { isWebSearchConfigured, webSearch } = await import('@/server/search/web-search');
    const provider = 'deepseek';
    repo.setWebSearchApiKey('saved', provider);
    config({ home: deep, team: second });
    expect((await saveCurrent({ webSearchProvider: provider, webSearchModelProfile: 'team' })).status).toBe(200);
    const clear = { webSearchProvider: provider, webSearchApiKey: '' };
    config({ home: deep });
    expect((await saveCurrent(clear)).status).toBe(409);
    expect(repo.getWebSearchApiKey(provider)).toBe('saved');
    config({ other: glm });
    const response = await saveCurrent(clear);
    expect(response.status).toBe(200);
    expect((await response.json()).webSearchModelAccounts[0]).toMatchObject({
      provider, missing: true, profiles: [], hasIndependentKey: false,
    });
    expect(repo.getWebSearchApiKey(provider)).toBe('');
    expect(repo.getWebSearchModelProfile(provider)).toBe('team');
    expect((await saveCurrent({ ...clear, webSearchModelProfile: null })).status).toBe(409);
    config({ home: deep });
    expect(isWebSearchConfigured()).toBe(false);
    expect((await (await GET(request())).json()).webSearchConfigured).toBe(false);
    await expect(webSearch('q')).rejects.toThrow(/configured/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([true, false])('手选账号失效后不改用另一账号或独立密钥，需重选或明确恢复，已有独立值 %s', async saved => {
    const { GET, PUT } = await import('../route');
    const repo = await import('@/server/db/repos/settings-repo');
    const { webSearch, isWebSearchConfigured } = await import('@/server/search/web-search');
    const choose = (id: string | null) => ({ webSearchProvider: 'deepseek', webSearchModelProfile: id });
    if (saved) repo.setWebSearchApiKey('saved', 'deepseek');
    config({ personal: deep, team: second });
    expect((await saveCurrent(choose('team'))).status).toBe(200);
    config({ personal: deep });
    expect((await (await GET(request())).json()).webSearchModelAccounts[0]).toMatchObject({
      profiles: ['personal'], missing: true, hasIndependentKey: saved,
    });
    expect(isWebSearchConfigured()).toBe(false);
    expect((await saveCurrent(choose(null))).status).toBe(409);
    expect((await saveCurrent(choose('personal'))).status).toBe(200);
    expect(isWebSearchConfigured()).toBe(true);
    vi.stubEnv('TEST_SEARCH_A', '   ');
    await PUT(request({ webSearchMaxResults: 7 }));
    await expect(webSearch('q')).rejects.toThrow(/configured/);
    expect(fetchMock).not.toHaveBeenCalled();
    if (!saved) expect((await saveCurrent(choose(null))).status).toBe(409);
    const patch = saved ? choose(null) : { ...choose(null), webSearchApiKey: 'new' };
    expect((await saveCurrent(patch)).status).toBe(200);
    expect(repo.getWebSearchModelProfile('deepseek')).toBeUndefined();
    await webSearch('q');
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('Authorization')).toBe(saved ? 'Bearer saved' : 'Bearer new');
  });
});
