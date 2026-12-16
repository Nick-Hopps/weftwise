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

it('字体缺省宋体，切换黑体保留旧字号，非法字体拒写', async () => {
  const { GET, PUT } = await import('../route');
  const read = async () => (await GET(new NextRequest('http://localhost/api/settings'))).json();
  const patch = (body: object) => PUT(new NextRequest('http://localhost/api/settings', {
    method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
  }));
  expect(await read()).toMatchObject({ readingFont: 'serif', bodyFontSize: 18 });
  await patch({ bodyFontSize: 16 });
  expect((await patch({ readingFont: 'sans' })).status).toBe(200);
  expect((await patch({ readingFont: 'custom', bodyFontSize: 22 })).status).toBe(400);
  expect(await read()).toMatchObject({ readingFont: 'sans', bodyFontSize: 16 });
});
