import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';

let dir: string;
let prevDb: string | undefined;
let prevApiKey: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'settings-route-'));
  prevDb = process.env.DATABASE_PATH;
  prevApiKey = process.env.WIKI_API_KEY;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  delete process.env.WIKI_API_KEY;
  vi.resetModules();
});

afterEach(() => {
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
  const patch = (body: object) => PUT(new NextRequest(path, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }));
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
