import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import type { Job, TaskPage, TaskOverview } from '@/lib/contracts';

let path: string, first: string, second: string;
let get: typeof import('../route').GET;
let db: ReturnType<typeof import('@/server/db/client').getRawDb>;

beforeEach(async () => {
  path = mkdtempSync(join(tmpdir(), 'task-center-'));
  vi.stubEnv('DATABASE_PATH', join(path, 'wiki.db'));
  vi.stubEnv('VAULT_PATH', join(path, 'vault'));
  vi.stubEnv('WIKI_API_KEY', '');
  vi.resetModules();
  const subjects = await import('@/server/db/repos/subjects-repo');
  db = (await import('@/server/db/client')).getRawDb();
  first = subjects.getBySlug('general')!.id;
  second = subjects.create({ slug: 'notes', name: '笔记' }).id;
  get = (await import('../route')).GET;
});

afterEach(() => {
  db.close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(path, { recursive: true, force: true });
});

function job(
  id: string,
  status: Job['status'],
  subjectId: string | null = first,
  params: object = { filename: id + '.md' },
  result: object | null = null,
  type: Job['type'] = 'ingest',
) {
  db.prepare(
    'insert into jobs (id,type,subject_id,status,params_json,result_json,created_at) values (?,?,?,?,?,?,?)',
  ).run(
    id,
    type,
    subjectId,
    status,
    JSON.stringify(params),
    JSON.stringify(result),
    '2026-12-17T10:10:10.000Z',
  );
}
function read(path: string) {
  return get(
    new NextRequest('http://localhost/api/jobs?' + path, { headers: { cookie: 'wiki_subject=general' } }),
  );
}
const page = async (filter = '') => (await read('view=center' + filter)).json() as Promise<TaskPage>;
const overview = async () => (await read('view=overview')).json() as Promise<TaskOverview>;

describe('任务中心摘要与列表', () => {
  it('沿用鉴权，原有列表响应仍可供采集和体检使用，新视图禁止缓存', async () => {
    job('a', 'pending');
    vi.stubEnv('WIKI_API_KEY', 'test-only');
    expect((await read('view=overview')).status).toBe(401);
    expect((await read('view=center')).status).toBe(401);
    vi.stubEnv('WIKI_API_KEY', '');
    expect((await read('view=center')).headers.get('Cache-Control')).toContain('no-store');
    expect((await read('status=pending')).status).toBe(200);
    expect((await (await read('status=pending')).json())[0]).toMatchObject({
      id: 'a',
      checkpointProgress: null,
    });
  });
  it('摘要覆盖全部主题的在途、近期终态与旧授权需求，既不返回任务输入也不逐个读检查点', async () => {
    job(
      'aaa',
      'failed',
      second,
      { url: 'https://example.org/a?hidden-value=1', prompt: 'not-visible' },
      { error: { code: 'url-auth-required', stack: 'no-log' } },
    );
    job('aab', 'failed', first, {}, { cancelled: true, error: { code: 'url-auth-required' } });
    for (let i = 0; i < 90; i++)
      job(
        'done-' + i,
        'completed',
        second,
        { filename: 'done.md', body: 'not-visible' },
        { private: 'no-log' },
      );
    job('current', 'running', second, { topic: '神经网络', brief: 'not-visible' });
    job('waiting', 'pending', null, { prompt: 'not-visible' }, null, 'lint');
    const cp = vi.spyOn(await import('@/server/db/repos/checkpoints-repo'), 'getProgress');
    const data = await overview();
    expect(data.active.map((t) => t.id).sort()).toEqual(['current', 'waiting']);
    expect(data.active.find((t) => t.id === 'current')).toMatchObject({
      subjectSlug: 'notes',
      subjectName: '笔记',
      label: '神经网络',
    });
    expect(data.recent.length).toBe(8);
    expect(data.attention.map((item) => item.id)).toEqual(['aaa']);
    expect(data.attention[0]).toMatchObject({
      status: 'failed',
      requiresAuth: true,
      label: 'https://example.org/a',
    });
    expect(JSON.stringify(data)).not.toMatch(/paramsJson|resultJson|hidden-value|not-visible|no-log/);
    expect(cp).not.toHaveBeenCalled();
  });
  it('状态过滤区分取消、失败、运行、排队，并兼容损坏的旧结果', async () => {
    job('one', 'failed', first, {}, { cancelled: true });
    job('two', 'failed', second);
    job('three', 'running');
    job('four', 'pending');
    job('five', 'completed');
    db.prepare('update jobs set result_json=?,params_json=? where id=?').run('{', '{', 'two');
    expect((await page('&status=active')).items.map((t) => t.status).sort()).toEqual(['pending', 'running']);
    expect((await page('&status=cancelled')).items.map((t) => t.id)).toEqual(['one']);
    expect((await page('&status=failed')).items.map((t) => t.id)).toEqual(['two']);
    expect((await page('&status=completed')).items.map((t) => t.id)).toEqual(['five']);
    expect((await page('&subjectId=' + second)).items.map((t) => t.id)).toEqual(['two']);
    expect((await read('view=center&status=bogus')).status).toBe(400);
    expect((await read('view=center&subjectId=missing')).status).toBe(404);
  });
  it('全文搜索只匹配标题、主题、类型和编号。翻页按时间和编号稳定续读，同毫秒不漏，支持定位旧任务', async () => {
    for (let i = 0; i < 57; i++)
      job(String(i).padStart(3, '0'), 'completed', i === 0 ? second : first, {
        filename: i === 0 ? '课堂 100%.MD' : 'book',
        text: 'other',
      });
    const a = await page();
    expect(a.items).toHaveLength(40);
    expect(a.items[0].id).toBe('056');
    expect(a.next).toBe('017');
    job('new', 'running');
    const b = await page('&before=' + a.next);
    expect(b.items).toHaveLength(17);
    expect(b.next).toBeNull();
    expect(new Set([...a.items, ...b.items].map((item) => item.id)).size).toBe(57);
    expect((await page('&selected=000')).selected?.id).toBe('000');
    expect((await page('&selected=000&subjectId=' + first)).selected).toBeNull();
    expect((await page('&q=other')).items).toHaveLength(0);
    expect((await page('&q=100%25.md')).items.map((t) => t.id)).toEqual(['000']);
    expect((await page('&q=' + encodeURIComponent('笔记'))).items.map((t) => t.id)).toEqual(['000']);
    expect((await page('&q=NOTES')).items.map((t) => t.id)).toEqual(['000']);
    expect((await page('&q=052')).items.map((t) => t.id)).toEqual(['052']);
    expect((await read('view=center&q=' + 'x'.repeat(257))).status).toBe(400);
  });
});

it('短任务落在八条历史之外仍可按跟踪 ID 批量找回结果，拒绝无界请求', async () => {
  job('gone', 'completed', second, { filename: 'ready.md', input: 'private' });
  job('waiting', 'pending');
  job('other', 'failed');
  const res = await read('view=tracked&id=gone&id=waiting&id=unknown');
  const list = await res.json();
  expect(list.map((t: Job) => t.id).sort()).toEqual(['gone', 'waiting']);
  expect(JSON.stringify(list)).not.toContain('private');
  expect((await read('view=tracked')).status).toBe(400);
  expect((await read('view=tracked' + '&id=one'.repeat(41))).status).toBe(400);
});

it('无文件名的任务按中英界面名称搜索，保留状态、主题过滤与定位约束', async () => {
  job('one', 'completed', first, {}, null, 'lint');
  job('two', 'running', second, {}, null, 'lint');
  job('other', 'completed', first, {}, null, 'fix');
  for (const q of ['健康检查', 'HeAlth check', '健康']) {
    const data = await page(
      '&q=' + encodeURIComponent(q) + '&status=completed&subjectId=' + first + '&selected=two',
    );
    expect(data.items.map((item) => item.id)).toEqual(['one']);
    expect(data.selected).toBeNull();
  }
  expect((await page('&q=REPair')).items.map((item) => item.id)).toEqual(['other']);
});

it('只检索列表可见的标题，文件名中问号后的片段可查，网址密钥、凭据和片段不可查', async () => {
  job('file', 'completed', first, { filename: '章节?chapter.pdf' });
  job('remote', 'completed', first, { url: 'https://user:secret@example.org/book#private' });
  job('bad', 'completed', first, { url: 'https://[bad-url' });
  const find = async (q: string) => (await page('&q=' + encodeURIComponent(q))).items.map((item) => item.id);
  expect(await find('secret')).toEqual([]);
  expect(await find('private')).toEqual([]);
  expect(await find('bad-url')).toEqual([]);
  expect(await find('chapter.pdf')).toEqual(['file']);
  expect(await find('example.org/book')).toEqual(['remote']);
});
