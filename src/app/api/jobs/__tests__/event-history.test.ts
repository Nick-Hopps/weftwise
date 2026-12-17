import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { NextRequest } from 'next/server';

let dir: string;
let db: Database.Database;
let get: typeof import('../[id]/events/route').GET;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'events-history-'));
  vi.stubEnv('DATABASE_PATH', join(dir, 'wiki.db'));
  vi.stubEnv('VAULT_PATH', join(dir, 'vault'));
  vi.stubEnv('WIKI_API_KEY', '');
  vi.resetModules();
  db = (await import('@/server/db/client')).getRawDb();
  db.prepare(
    "INSERT INTO jobs (id,type,status,params_json,result_json,created_at) VALUES ('one','ingest','completed','{}','{}','2026-12-17')",
  ).run();
  get = (await import('../[id]/events/route')).GET;
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function read(query = '', last?: string) {
  return get(
    new NextRequest(
      'http://localhost/api/jobs/one/events' + query,
      last ? { headers: { 'Last-Event-ID': last } } : {},
    ),
    { params: Promise.resolve({ id: 'one' }) },
  );
}
const appendSql =
  "INSERT INTO job_events (id,job_id,type,message,data_json,created_at) VALUES (?,'one',?,?,?,'2026-12-17')";
const frames = async (query: string, last?: string) =>
  (await (await read(query, last)).text())
    .trim()
    .split('\n\n')
    .map((chunk) => {
      const [id, type, raw] = chunk.split('\n');
      return { id: id.slice(4), type: type.slice(7), data: JSON.parse(raw.slice(6)) };
    });

it('详情按插入顺序分批回放所有类型和超过 1200 条的早期日志，最后一条真实 ID 负责断点', async () => {
  const insert = db.prepare(appendSql);
  const rows = Array.from({ length: 1237 }, (_, i) => ({
    id: 'r' + i,
    type: [
      'image-insert:start',
      'ingest:section',
      'reading-path:warn',
      'research-import:fetching',
      'custom:next',
    ][i % 5],
  }));
  db.transaction(() => {
    for (const row of rows) insert.run(row.id, row.type, 'Progress ' + row.id, '{"step":"start"}');
  })();
  const all = await frames('?format=history');
  expect(all.at(-1)).toMatchObject({ id: 'final', type: 'job:completed' });
  const batches = all.slice(0, -1);
  expect(batches.length).toBeGreaterThan(1);
  expect(batches.every((frame) => frame.type === 'job:history')).toBe(true);
  expect(
    batches.every((frame) => frame.data.events.length <= 100 && frame.data.events.at(-1).id === frame.id),
  ).toBe(true);
  const events = batches.flatMap((frame) => frame.data.events);
  expect(events.map(({ id, type }) => ({ id, type }))).toEqual(rows);
  expect(events[0].data).toMatchObject({ message: 'Progress r0', data: { step: 'start' } });
  const resumed = await frames('?format=history&lastEventId=r2', 'r1234');
  expect(resumed[0].data.events.map((e: { id: string }) => e.id)).toEqual(['r1235', 'r1236']);
  expect((await frames('?format=history&lastEventId=r1236')).map((frame) => frame.id)).toEqual(['final']);
});

it('旧命名事件协议兼容，仅授权用户可回放', async () => {
  db.prepare(appendSql).run('real', 'research-import:fetched', 'Retrieved', null);
  expect(await frames('')).toMatchObject([
    { id: 'real', type: 'research-import:fetched', data: { message: 'Retrieved' } },
    { id: 'final', type: 'job:completed' },
  ]);
  vi.stubEnv('WIKI_API_KEY', 'test-only');
  expect((await read('?format=history')).status).toBe(401);
});

it('另一连接在读取事件期间提交终态，最后一条事件不能被 final 截掉', async () => {
  db.prepare("UPDATE jobs SET status='running' WHERE id='one'").run();
  const worker = new Database(join(dir, 'wiki.db'));
  const prepare = db.prepare.bind(db);
  let injected = false;
  try {
    vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
      const stmt = prepare(sql);
      if (!injected && /FROM job_events/i.test(sql)) {
        const all = stmt.all.bind(stmt);
        vi.spyOn(stmt, 'all').mockImplementation((...args: unknown[]) => {
          const rows = all(...args);
          injected = true;
          worker.transaction(() => {
            worker.prepare(appendSql).run('end', 'job:completed', 'Saved', null);
            worker.prepare("UPDATE jobs SET status='completed' WHERE id='one'").run();
          })();
          return rows;
        });
      }
      return stmt;
    }) as typeof db.prepare);
    const result = await frames('');
    expect(injected).toBe(true);
    expect(result.map((frame) => frame.id)).toEqual(['end', 'final']);
  } finally {
    worker.close();
  }
});
