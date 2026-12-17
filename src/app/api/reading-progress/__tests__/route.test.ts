import { NextRequest, NextResponse } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const auth = vi.hoisted(() => ({ requireAuth: vi.fn(), requireCsrf: vi.fn() }));
vi.mock('@/server/middleware/auth', () => auth);
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'reading-route-'));
  vi.stubEnv('VAULT_PATH', join(dir, 'vault'));
  vi.stubEnv('DATABASE_PATH', join(dir, 'wiki.db'));
  vi.resetModules();
  vi.resetAllMocks();
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
const request = (query = '', input?: unknown) =>
  new NextRequest(
    'http://localhost/api/reading-progress' + query,
    input === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        },
  );
async function setup() {
  const { GET, POST } = await import('../route');
  const { getBySlug, create } = await import('@/server/db/repos/subjects-repo');
  const { writeVaultFiles } = await import('@/server/wiki/wiki-store');
  const { indexTouchedPages } = await import('@/server/wiki/indexer');
  const a = getBySlug('general')!,
    b = create({ slug: 'math', name: 'Math' });
  for (const s of [a, b]) {
    writeVaultFiles([{ path: 'wiki/' + s.slug + '/a/b.md', content: '## First\n\nHello\n' }]);
    indexTouchedPages(s.id, ['a/b']);
  }
  const initial = await (await GET(request('?s=general&slug=a%2Fb'))).json();
  return {
    GET,
    POST,
    a,
    b,
    body: {
      subjectId: a.id,
      write: {
        action: 'save',
        slug: 'a/b',
        bodyVersion: initial.bodyVersion,
        visibleMs: 3000,
        revision: null,
        location: { ratio: 0.34, headingId: 'first', block: null },
        peak: 34,
      },
    },
  };
}

it('鉴权、CSRF 与必选主题在读取或写入前生效', async () => {
  const { GET, POST, body } = await setup();
  auth.requireAuth.mockReturnValue(NextResponse.json({ error: 'auth' }, { status: 401 }));
  expect((await GET(request())).status).toBe(401);
  expect((await POST(request('', body))).status).toBe(401);
  expect(auth.requireCsrf).not.toHaveBeenCalled();
  auth.requireAuth.mockReturnValue(null);
  auth.requireCsrf.mockReturnValueOnce(NextResponse.json({ error: 'csrf' }, { status: 403 }));
  expect((await POST(request('', body))).status).toBe(403);
  expect((await POST(request('', { write: body.write }))).status).toBe(400);
  expect((await GET(request())).status).toBe(400);
  expect((await GET(request('?s=missing'))).status).toBe(404);
});

it('嵌套页面按主题读写，冲突返回最新记录，摘要不携带原文，差异按需取得', async () => {
  const { GET, POST, a, body } = await setup();
  const saved = await POST(request('', body));
  expect(saved.status).toBe(200);
  const current = await saved.json();
  expect(current.record.furthest).toBe(34);
  const stale = await POST(request('', body));
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ code: 'conflict', current });
  const list = await GET(request('?subjectId=' + a.id));
  expect(list.headers.get('Cache-Control')).toContain('no-store');
  const data = await list.json();
  expect(data.items).toHaveLength(1);
  expect(data.continuing).toEqual(data.items);
  expect(data.items[0]).not.toHaveProperty('location');
  expect(JSON.stringify(data)).not.toContain('Hello');
  expect((await (await GET(request('?s=math'))).json()).items).toEqual([]);
  expect(await (await GET(request('?slug=a/b&s=general&diff=1'))).json()).toMatchObject({
    diff: '',
    record: current.record,
  });
});

it('拒绝越界、混入正文、错误版本和不受支持的目标', async () => {
  const { GET, POST, body } = await setup();
  for (const patch of [
    { peak: 110 },
    { visibleMs: -1 },
    { location: { ...body.write.location, ratio: 1.5 } },
    { body: 'misleading' },
    { action: 'other' },
  ]) {
    expect((await POST(request('', { ...body, write: { ...body.write, ...patch } }))).status).toBe(400);
  }
  expect(
    (await POST(request('', { ...body, write: { ...body.write, bodyVersion: '0'.repeat(64) } }))).status,
  ).toBe(409);
  expect((await GET(request('?s=general&slug=..%2Fsecret'))).status).toBe(404);
  expect((await GET(request('?s=general&slug=missing'))).status).toBe(404);
  expect((await GET(request('?s=general&diff=1'))).status).toBe(400);
});
