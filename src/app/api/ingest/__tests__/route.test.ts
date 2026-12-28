import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  resolveSubject: vi.fn(),
  fetchUrl: vi.fn(),
}));

vi.mock('@/server/middleware/auth', () => ({
  requireAuth: () => null,
  requireCsrf: () => null,
}));
vi.mock('@/server/middleware/subject', () => ({
  resolveSubjectFromRequest: (...args: unknown[]) => mocks.resolveSubject(...args),
}));
vi.mock('@/server/sources/url-fetcher', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/sources/url-fetcher')>();
  return {
    ...original,
    fetchUrlSource: (...args: unknown[]) => mocks.fetchUrl(...args),
  };
});
vi.mock('@/server/git/git-service', () => ({
  commitVaultChanges: vi.fn().mockResolvedValue('sha'),
}));

let dir: string;
let previousDatabasePath: string | undefined;
let previousVaultPath: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ingest-route-'));
  previousDatabasePath = process.env.DATABASE_PATH;
  previousVaultPath = process.env.VAULT_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  process.env.VAULT_PATH = join(dir, 'vault');
  vi.resetModules();
  vi.clearAllMocks();
});

afterEach(() => {
  process.env.DATABASE_PATH = previousDatabasePath;
  process.env.VAULT_PATH = previousVaultPath;
  rmSync(dir, { recursive: true, force: true });
});

function jsonRequest(body: unknown) {
  return new NextRequest('http://localhost/api/ingest', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/ingest', () => {
  it('粘贴 HTML 采用实际存储的 UTF-8，不能再次按原网页编码读取', async () => {
    const subjects = await import('@/server/db/repos/subjects-repo');
    const sources = await import('@/server/db/repos/sources-repo');
    const { loadSourceForIngest } = await import('@/server/sources/source-loader');
    const { getRawSourceBuffer, getRawSourceContent } = await import('@/server/sources/source-store');
    const { POST } = await import('../route');
    const subject = subjects.getBySlug('general')!;
    mocks.resolveSubject.mockReturnValue({ subject, error: null });
    const text = '<meta charset="gbk"><p>中文数据对照</p>';
    const result = await POST(jsonRequest({ filename: 'page.html', text }));
    const source = sources.getSource((await result.json()).sourceId)!;
    expect((await loadSourceForIngest(source, subject.slug)).cleanText).toBe('中文数据对照');
    expect(getRawSourceBuffer(subject.slug, source.filename)).toEqual(Buffer.from(text));
    expect(getRawSourceContent(subject.slug, source.filename, source.metadataJson)).toBe(text);
  });

  it('multipart 显式字符集随原件保存，完全相同的字节但不同的编码声明不能误用同一任务', async () => {
    const subjects = await import('@/server/db/repos/subjects-repo');
    const sources = await import('@/server/db/repos/sources-repo');
    const { loadSourceForIngest } = await import('@/server/sources/source-loader');
    const { readSourceDocuments } = await import('@/server/sources/source-reader');
    const { POST } = await import('../route');
    const subject = subjects.getBySlug('general')!;
    mocks.resolveSubject.mockReturnValue({ subject, error: null });
    async function upload(type: string) {
      const form = new FormData();
      form.set('file', new File([Buffer.from('d6d0cec4', 'hex')], 'same.txt', { type }));
      const result = await POST(new NextRequest('http://localhost/api/ingest', { method: 'POST', body: form }));
      return sources.getSource((await result.json()).sourceId)!;
    }
    const declared = await upload('text/plain; charset=gbk');
    const again = await upload('text/plain; charset=gb2312');
    expect(again.id).toBe(declared.id);
    expect(readSourceDocuments(subject, [declared])[0].text).toBe('中文');
    expect((await loadSourceForIngest(declared, subject.slug, { expectedContentHash: declared.contentHash })).cleanText).toBe('中文');
    const unknown = await upload('text/plain');
    expect(unknown.id).not.toBe(declared.id);
    await expect(loadSourceForIngest(unknown, subject.slug)).rejects.toThrow(/UTF-8/);
  });

  it('拒绝非法 JSON 字节、截断的粘贴字符和含 NUL 的简报，不创建任务', async () => {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const { getRawDb } = await import('@/server/db/client');
    const { POST } = await import('../route');
    mocks.resolveSubject.mockReturnValue({ subject: subjectsRepo.getBySlug('general')!, error: null });
    const damaged = new NextRequest('http://localhost/api/ingest', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: Buffer.concat([Buffer.from('{"filename":"x.txt","text":"a'), Buffer.from([0x80]), Buffer.from('"}')]),
    });
    for (const req of [
      damaged, jsonRequest({ filename: 'x.txt', text: '数值 2\ud800' }),
      jsonRequest({ prompt: '用户\0简报', topic: '研究' }),
    ]) {
      const response = await POST(req);
      expect(response.status).toBe(400);
      expect((await response.json()).error).toContain('UTF-8');
    }
    expect(getRawDb().prepare('SELECT id FROM jobs').all()).toHaveLength(0);
    expect(getRawDb().prepare('SELECT id FROM sources').all()).toHaveLength(0);
  });

  it('text source 与 ingest job 原子落地，且忽略客户端伪造 provenance', async () => {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const { getRawDb } = await import('@/server/db/client');
    const subject = subjectsRepo.getBySlug('general')!;
    mocks.resolveSubject.mockReturnValue({ subject, error: null });
    const { POST } = await import('../route');

    const response = await POST(jsonRequest({
      text: '# Hello',
      filename: 'hello.md',
      subjectId: subject.id,
      researchProvenance: { runId: 'attacker-run' },
    }));

    expect(response.status).toBe(202);
    const body = await response.json() as { jobId: string; sourceId: string };
    const job = getRawDb().prepare(`SELECT params_json FROM jobs WHERE id = ?`).get(body.jobId) as {
      params_json: string;
    };
    expect(JSON.parse(job.params_json)).toEqual({
      sourceId: body.sourceId,
      filename: 'hello.md',
      subjectId: subject.id,
    });
  });

  it('按用户确认的简报原文落盘和读回，保留首行缩进、末尾换行和类似文件头的指令', async () => {
    const subjects = await import('@/server/db/repos/subjects-repo');
    const { getSource } = await import('@/server/db/repos/sources-repo');
    const { getRawSourceBuffer } = await import('@/server/sources/source-store');
    const { loadSourceForIngest } = await import('@/server/sources/source-loader');
    const { POST } = await import('../route');
    const subject = subjects.getBySlug('general')!;
    mocks.resolveSubject.mockReturnValue({ subject, error: null });
    for (const prompt of ['    x = 10**-3\n    print(x)\n', '---\ntitle: 只研究 2021 年\n---\n目标 28.3 分\n']) {
      const response = await POST(jsonRequest({ prompt, topic: '实验' }));
      const source = getSource((await response.json()).sourceId)!;
      expect(getRawSourceBuffer(subject.slug, source.filename)).toEqual(Buffer.from(prompt));
      expect((await loadSourceForIngest(source, subject.slug)).cleanText).toBe(prompt);
    }
  });

  it('prompt 分支：缺 topic → 400；正常 → prompt source + 单源 ingest job，忽略客户端 provenance', async () => {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const { getRawDb } = await import('@/server/db/client');
    const subject = subjectsRepo.getBySlug('general')!;
    mocks.resolveSubject.mockReturnValue({ subject, error: null });
    const { POST } = await import('../route');

    expect((await POST(jsonRequest({ prompt: '讲调度模型', subjectId: subject.id }))).status).toBe(400);
    expect((await POST(jsonRequest({ prompt: '   ', topic: 'Rust', subjectId: subject.id }))).status).toBe(400);
    expect((await POST(jsonRequest({ prompt: 'x', topic: 'Rust', text: 'y', filename: 'y.md' }))).status).toBe(400);
    // 主题上限 500（与客户端 Input 的 maxLength 同源 MAX_PROMPT_TOPIC_LENGTH）
    expect((await POST(jsonRequest({ prompt: 'x', topic: 'r'.repeat(501), subjectId: subject.id }))).status).toBe(400);

    const response = await POST(jsonRequest({
      prompt: '重点讲 Tokio 调度模型。',
      topic: 'Rust async runtimes',
      subjectId: subject.id,
      researchProvenance: { runId: 'attacker-run' },
    }));
    expect(response.status).toBe(202);
    const body = await response.json() as { jobId: string; sourceId: string };
    const source = getRawDb().prepare(`SELECT metadata_json FROM sources WHERE id = ?`).get(body.sourceId) as {
      metadata_json: string;
    };
    expect(JSON.parse(source.metadata_json)).toMatchObject({ kind: 'prompt', topic: 'Rust async runtimes' });
    const job = getRawDb().prepare(`SELECT params_json FROM jobs WHERE id = ?`).get(body.jobId) as {
      params_json: string;
    };
    expect(JSON.parse(job.params_json)).toEqual(expect.objectContaining({
      sourceId: body.sourceId,
      subjectId: subject.id,
    }));
    expect(JSON.parse(job.params_json)).not.toHaveProperty('researchProvenance');
  });

  it('prompt 分支带 findingIds + lintJobId：服务端规范化 remediationContext 进 job params；lint 快照过期 → 409', async () => {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const queue = await import('@/server/jobs/queue');
    const { getRawDb } = await import('@/server/db/client');
    const subject = subjectsRepo.getBySlug('general')!;
    mocks.resolveSubject.mockReturnValue({ subject, error: null });
    const { POST } = await import('../route');
    const findingId = 'b'.repeat(64);
    const lint = queue.enqueue('lint', { subjectId: subject.id }, subject.id);
    getRawDb().prepare(`UPDATE jobs SET status = 'completed', completed_at = ?, result_json = ? WHERE id = ?`).run(
      '2026-09-07T00:00:30.000Z',
      JSON.stringify({ findings: [] }),
      lint.id,
    );

    const stale = await POST(jsonRequest({
      prompt: '简报', topic: 'gRPC streaming', subjectId: subject.id, findingIds: [findingId], lintJobId: 'lint-old',
    }));
    expect(stale.status).toBe(409);

    const response = await POST(jsonRequest({
      prompt: '简报', topic: 'gRPC streaming', subjectId: subject.id, findingIds: [findingId], lintJobId: lint.id,
    }));
    expect(response.status).toBe(202);
    const body = await response.json() as { jobId: string };
    const job = getRawDb().prepare(`SELECT params_json FROM jobs WHERE id = ?`).get(body.jobId) as { params_json: string };
    expect(JSON.parse(job.params_json)).toMatchObject({
      remediationContext: { lintJobId: lint.id, findingIds: [findingId], action: 'research' },
    });
  });

  it('URL Source 只保存链接并入队，不在 Route 抓取或写 raw HTML', async () => {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const { getRawDb } = await import('@/server/db/client');
    const subject = subjectsRepo.getBySlug('general')!;
    mocks.resolveSubject.mockReturnValue({ subject, error: null });
    const { POST } = await import('../route');
    const response = await POST(jsonRequest({
      urls: ['https://example.com/article'],
      subjectId: subject.id,
    }));

    expect(response.status).toBe(202);
    expect(mocks.fetchUrl).not.toHaveBeenCalled();
    const body = await response.json() as {
      results: Array<{ sourceId: string; jobId: string }>;
    };
    const source = getRawDb().prepare(`SELECT filename, metadata_json FROM sources WHERE id = ?`)
      .get(body.results[0]!.sourceId) as { filename: string; metadata_json: string };
    expect(JSON.parse(source.metadata_json)).toMatchObject({
      kind: 'url',
      originUrl: 'https://example.com/article',
    });
    expect(existsSync(join(dir, 'vault', 'raw', 'general', source.filename))).toBe(false);
  });

  it('source+job 先原子落地后，真实 reset 被 active-job guard 阻止', async () => {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const { getRawDb } = await import('@/server/db/client');
    const subject = subjectsRepo.getBySlug('general')!;
    mocks.resolveSubject.mockReturnValue({ subject, error: null });
    const { POST } = await import('../route');
    const { POST: reset } = await import('../../reset/route');
    const ingestResponse = await POST(jsonRequest({
      text: '# Keep',
      filename: 'keep.md',
      subjectId: subject.id,
    }));
    expect(ingestResponse.status).toBe(202);

    const resetResponse = await reset(new NextRequest('http://localhost/api/reset', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ subjectId: subject.id }),
    }));

    expect(resetResponse.status).toBe(409);
    expect((getRawDb().prepare(`SELECT COUNT(*) AS count FROM sources`).get() as { count: number }).count).toBe(1);
    expect((getRawDb().prepare(`SELECT COUNT(*) AS count FROM jobs WHERE status = 'pending'`).get() as { count: number }).count).toBe(1);
    expect(existsSync(join(dir, 'vault', 'raw', 'general', 'keep.md'))).toBe(true);
  });

});

it.each([['"', '%22'], ['\n', '%0A'], ['\r', '%0d']])(
  'multipart 解码后同名的文件按选择顺序占用原名和版本名 %#', async (literal, escape) => {
    const subject = (await import('@/server/db/repos/subjects-repo')).getBySlug('general')!;
    mocks.resolveSubject.mockReturnValue({ subject, error: null });
    const { uploadSelectedFiles } = await import('@/lib/ingest-files');
    const { POST } = await import('../route');
    const names = ['a' + literal + 'b.md', 'a' + escape + 'b.md', 'other.md'];
    const files = names.map((name, index) => new File([String(index)], name));
    let release!: () => void;
    const slow = new Promise<void>(resolve => { release = resolve; });
    const started: string[] = [];
    const uploads = uploadSelectedFiles(files, async file => {
      started.push(file.name);
      if (file === files[0]) await slow;
      const form = new FormData();
      form.append('file', file);
      const response = await POST(new NextRequest('http://localhost/api/ingest', { method: 'POST', body: form }));
      expect(response.status).toBe(202);
      return (await response.json()).filename;
    });
    const firstWave = [...started];
    release();
    const results = await uploads;
    expect(results.map(r => r.status === 'fulfilled' ? r.value : r.reason))
      .toEqual([names[0], 'a' + literal + 'b-v2.md', 'other.md']);
    expect(firstWave).toEqual([names[0], 'other.md']);
  },
);

it('同名相同内容在途复用，显式重新采集仅跳过已完成结果', async () => {
  const subject = (await import('@/server/db/repos/subjects-repo')).getBySlug('general')!;
  mocks.resolveSubject.mockReturnValue({ subject, error: null });
  const { getRawDb } = await import('@/server/db/client');
  const { POST } = await import('../route');
  const body = { filename: 'same.md', text: 'abc' };
  const first = await (await POST(jsonRequest(body))).json();
  const revised = await (await POST(jsonRequest({ ...body, text: 'def' }))).json();
  expect(revised.filename).toBe('same-v2.md');
  const retry = await (await POST(jsonRequest({ ...body, force: true }))).json();
  expect(retry).toMatchObject({ jobId: first.jobId, reused: 'active' });
  const db = getRawDb();
  db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(first.jobId);
  db.prepare(`INSERT INTO pages(subject_id,slug,title,path,summary,content_hash,tags,created_at,updated_at)
    VALUES(?,'kb','kb','kb.md','','hash','[]','now','now')`).run(subject.id);
  (await import('@/server/db/repos/sources-repo')).linkPageSource(subject.id,'kb',first.sourceId);
  const reuse = await POST(jsonRequest(body));
  expect(reuse.status).toBe(200);
  expect(await reuse.json()).toMatchObject({ jobId: first.jobId, reused:'completed' });
  const form = new FormData();
  form.append('file', new File([body.text], body.filename));
  form.append('force', 'true');
  const forced = await POST(new NextRequest('http://localhost/api/ingest', { method:'POST', body:form }));
  expect(forced.status).toBe(202);
  expect((await forced.json()).jobId).not.toBe(first.jobId);
});

describe('GET /api/ingest', () => {
  it('只发目标主题的最近六条摘要，另保留旧活跃、待验证和可续传任务', async () => {
    const { getRawDb } = await import('@/server/db/client');
    const subjects = await import('@/server/db/repos/subjects-repo');
    const subject = subjects.getBySlug('general')!;
    const other = subjects.create({ name: 'Other', slug: 'other' });
    mocks.resolveSubject.mockReturnValue({ subject, error: null });
    const insert = getRawDb()
      .prepare(`INSERT INTO jobs(id,type,subject_id,status,params_json,result_json,created_at)
    VALUES(?,?,?,?,?,?,?)`);
    for (let i = 0; i < 13; i++) {
      const status = i === 0 ? 'pending' : i === 1 ? 'running' : i <= 3 || i === 9 ? 'failed' : 'completed';
      insert.run(
        'id-' + i,
        i === 12 ? 'lint' : 'ingest',
        i === 11 ? other.id : subject.id,
        status,
        JSON.stringify({ filename: 'article-' + i + '.md', prompt: 'private draft' }),
        i === 2 ? '{"error":{"code":"url-auth-required"}}' : '{}',
        new Date(1700000000000 + i * 1000).toISOString(),
      );
    }
    const { GET } = await import('../route');
    const res = await GET(new NextRequest('http://localhost/api/ingest?subjectId=' + subject.id));
    expect(res.status).toBe(200);
    const rows = await res.json();
    expect(rows.map((s: { id: string }) => s.id)).toEqual([10, 9, 8, 7, 6, 5, 2, 1, 0].map((i) => 'id-' + i));
    expect(rows[0]).toMatchObject({
      subjectId: subject.id,
      sourceName: 'article-10.md',
      queueStatus: 'completed',
    });
    expect(JSON.stringify(rows)).not.toContain('private draft');
    expect(rows[0]).not.toHaveProperty('resultJson');
  });
});

it('旧失败记录不逐条查询进度，保留有断点和待授权的旧任务，忽略已取消与损坏结果', async () => {
  const subjects = await import('@/server/db/repos/subjects-repo');
  const { getRawDb } = await import('@/server/db/client');
  const checkpoints = await import('@/server/db/repos/checkpoints-repo');
  const spy = vi.spyOn(checkpoints, 'getProgress');
  const subject = subjects.getBySlug('general')!;
  mocks.resolveSubject.mockReturnValue({ subject, error: null });
  const insert = getRawDb()
    .prepare(`INSERT INTO jobs(id,type,subject_id,status,created_at,result_json,params_json)
    VALUES(?,'ingest',?,'failed',?,?,'{}')`);
  for (let i = 0; i < 160; i++) {
    const result =
      i === 0
        ? '{"cancelled":true,"error":{"code":"url-auth-required"}}'
        : i === 1
          ? 'invalid'
          : i === 2
            ? '{"error":{"code":"url-auth-required"}}'
            : '{}';
    insert.run('old-' + i, subject.id, new Date(1700000000000 + i * 1000).toISOString(), result);
  }
  checkpoints.putCheckpoint('old-3', 'chunk-summary', '0', {});
  const { GET } = await import('../route');
  const response = await GET(new NextRequest('http://localhost/api/ingest?subjectId=' + subject.id));
  const rows = await response.json();
  expect(rows.map((s: { id: string }) => s.id)).toEqual(
    [159, 158, 157, 156, 155, 154, 3, 2].map((i) => 'old-' + i),
  );
  expect(rows[6].checkpointProgress.chunkSummaries).toBe(1);
  expect(spy.mock.calls.length).toBeLessThanOrEqual(8);
});
