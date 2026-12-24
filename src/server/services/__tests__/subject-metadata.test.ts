import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';

const generate = vi.hoisted(() => vi.fn());
vi.mock('@/server/llm/provider-registry', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../llm/provider-registry')>(),
  generateStructuredOutput: generate,
}));
vi.mock('@/server/middleware/auth', () => ({ requireAuth: () => null, requireCsrf: () => null }));
vi.mock('@/server/jobs/worker', () => ({ registerHandler: vi.fn(), COMPLETED_IN_TRANSACTION: Symbol() }));

let dir: string;
beforeEach(() => {
  vi.resetModules();
  generate.mockReset();
  dir = mkdtempSync(join(tmpdir(), 'subject-metadata-'));
  vi.stubEnv('VAULT_PATH', dir);
  vi.stubEnv('DATABASE_PATH', join(dir, 'test.db'));
});
afterEach(async () => {
  const { getRawDb } = await import('../../db/client');
  getRawDb().close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function post(body: object) {
  const { POST } = await import('@/app/api/subjects/route');
  const response = await POST(new NextRequest('http://localhost/api/subjects', {
    method: 'POST', body: JSON.stringify(body),
  }));
  return { status: response.status, data: await response.json() };
}

it('中文和英文创建只发送名称，重名加后缀且不重复生成，手动 slug 保留冲突语义', async () => {
  generate.mockResolvedValue({ slug: 'machine-learning' });
  const first = await post({ name: ' 机器学习 ' });
  expect(first).toMatchObject({ status: 201, data: { slug: 'machine-learning', description: '' } });
  expect(generate).toHaveBeenCalledWith('subject:slug', expect.anything(), expect.any(String),
    JSON.stringify({ name: '机器学习' }), { maxRetries: 0 }, expect.objectContaining({ useDefaultRoute: true }));
  const results = await Promise.all(['Machine learning', '机器学习'].map(name => post({ name, description: 'private' })));
  expect(results.map(r => r.data.slug).sort()).toEqual(['machine-learning-2', 'machine-learning-3']);
  expect(results[0].data.description).toBe('private');
  expect(generate.mock.calls[1][3]).not.toContain('private');
  expect((await post({ name: 'manual', slug: 'machine-learning' })).status).toBe(409);
  expect((await post({ name: 'manual', slug: 'mine' })).status).toBe(201);
  expect((await post({ name: '   ' })).status).toBe(400);
  expect(generate).toHaveBeenCalledTimes(3);
});

it('自动重名后缀仍在 60 字符之内', async () => {
  const slug = 'a'.repeat(60);
  generate.mockResolvedValue({ slug });
  await post({ name: 'A', slug });
  expect((await post({ name: 'A' })).data.slug).toBe('a'.repeat(58) + '-2');
});

it('模型错误或非法 slug 不写入、不泄露错误，重试可以成功', async () => {
  const repo = await import('../../db/repos/subjects-repo');
  const before = repo.listSubjects();
  generate.mockRejectedValueOnce(new Error('secret timeout')).mockResolvedValueOnce({ slug: '../bad' });
  for (let i = 0; i < 2; i++) {
    const result = await post({ name: '中文' });
    expect(result).toMatchObject({ status: 502, data: { code: 'slug-generation-failed' } });
    expect(result.data.error).not.toContain('secret');
  }
  expect(repo.listSubjects()).toEqual(before);
  generate.mockResolvedValueOnce({ slug: 'chinese' });
  expect((await post({ name: '中文' })).status).toBe(201);
});

async function setup() {
  const repo = await import('../../db/repos/subjects-repo');
  const pages = await import('../../db/repos/pages-repo');
  const queue = await import('../../jobs/queue');
  const { runSubjectDescriptionJob: run } = await import('../subject-description-job');
  const { enqueueMissingSubjectDescriptions: scan, tryEnqueueSubjectDescription: enqueue } =
    await import('../subject-description-enqueue');
  const subject = repo.create({ slug: 'books', name: '文学' });
  const page = (subjectId: string, slug: string, tags: string[] = []) => pages.upsertPage({
    subjectId, slug, title: slug, tags, summary: '解读' + slug, contentHash: slug,
    path: 'wiki/' + subjectId + '/' + slug + '.md', createdAt: '', updatedAt: '',
  });
  const claim = () => queue.claim('subject-description')!;
  return { repo, queue, run, scan, enqueue, id: subject.id, page, claim };
}

it('存量回填排除空主题、索引、日志、meta 和非空描述，执行中去重且只发送本主题资料', async () => {
  const { repo, queue, run, scan, enqueue, id, page, claim } = await setup();
  const other = repo.create({ slug: 'other', name: '其他', description: '手写' });
  page(other.id, 'other-secret');
  page(id, 'index');
  page(id, 'log');
  page(id, 'hidden', ['meta']);
  scan();
  expect(claim()).toBeNull();
  page(id, 'poetry');
  scan();
  enqueue(id);
  const job = claim();
  expect(job.subjectId).toBe(id);
  scan();
  expect(claim()).toBeNull();
  const { setWikiLanguage } = await import('../../db/repos/settings-repo');
  setWikiLanguage('简体中文');
  generate.mockResolvedValue({ description: '  唐诗\n赏析  ' });
  expect(await run(job)).toEqual({ updated: true });
  expect(generate).toHaveBeenCalledWith('subject:description', expect.anything(), expect.stringContaining('简体中文'),
    JSON.stringify({ name: '文学', pages: [{ title: 'poetry', summary: '解读poetry' }] }),
    { maxRetries: 0 }, expect.objectContaining({ useDefaultRoute: true, usageSubjectId: id }));
  expect(repo.getById(id)?.description).toBe('唐诗 赏析');
  expect(queue.get(job.id)?.status).toBe('completed');
  scan();
  expect(claim()).toBeNull();
  expect(generate).toHaveBeenCalledTimes(1);
});

it('排队和生成期间手填都优先，模型返回前取消任务也不能写入', async () => {
  const { repo, queue, run, enqueue, id, page, claim } = await setup();
  page(id, 'poetry');
  enqueue(id);
  const first = claim();
  repo.rename(id, { description: '手写' });
  expect(await run(first)).toEqual({ updated: false });
  expect(generate).not.toHaveBeenCalled();
  queue.complete(first.id, {}, first.attemptCount);
  repo.rename(id, { description: '' });
  enqueue(id);
  const next = claim();
  generate.mockImplementationOnce(() => {
    repo.rename(id, { description: '手写优先' });
    return { description: '模型写入' };
  });
  expect(await run(next)).toEqual({ updated: false });
  expect(repo.getById(id)?.description).toBe('手写优先');
  queue.complete(next.id, {}, next.attemptCount);
  repo.rename(id, { description: '' });
  enqueue(id);
  const last = claim();
  generate.mockImplementationOnce(() => {
    queue.requestCancel(last.id);
    return { description: '取消后返回' };
  });
  await expect(run(last)).rejects.toMatchObject({ name: 'AgentCancelled' });
  expect(repo.getById(id)?.description).toBe('');
});

it('内容变化时丢弃过期描述重新排队，生成失败不填占位内容', async () => {
  const { repo, queue, run, enqueue, id, page, claim } = await setup();
  page(id, 'poetry');
  enqueue(id);
  const job = claim();
  generate.mockImplementationOnce(() => {
    page(id, 'prose');
    return { description: '已过期' };
  });
  expect(await run(job)).toEqual({ updated: false });
  queue.complete(job.id, {}, job.attemptCount);
  generate.mockResolvedValueOnce({ description: '  ' });
  await expect(run(claim())).rejects.toThrow('Could not generate');
  expect(repo.getById(id)?.description).toBe('');
  expect(claim()).toBeNull();
});

it('清空有正文的主题描述时排队，浏览列表不触发模型或重复入队', async () => {
  const { repo, page, id, claim } = await setup();
  repo.rename(id, { description: '手写' });
  page(id, 'poetry');
  const { PATCH } = await import('@/app/api/subjects/[id]/route');
  const { GET } = await import('@/app/api/subjects/route');
  const response = await PATCH(new NextRequest('http://localhost/api/subjects/' + id, {
    method: 'PATCH', body: JSON.stringify({ description: '  ' }),
  }), { params: Promise.resolve({ id }) });
  expect(response.status).toBe(200);
  expect(claim()?.subjectId).toBe(id);
  await GET(new NextRequest('http://localhost/api/subjects'));
  expect(claim()).toBeNull();
  expect(generate).not.toHaveBeenCalled();
});

it('生成来源只跟随自动描述，其他字段修改保留标记，手填恢复为读者背景', async () => {
  const { id, page, enqueue, claim, run, repo } = await setup();
  page(id, 'poetry');
  enqueue(id);
  generate.mockResolvedValue({ description: '唐诗概述' });
  await run(claim());
  expect(repo.getById(id)).toMatchObject({ description: '唐诗概述', descriptionGenerated: true });
  expect(repo.rename(id, { name: '诗集' })).toMatchObject({ descriptionGenerated: true });
  expect(repo.getBySlug('books')?.descriptionGenerated).toBe(true);
  expect(repo.listSubjects().find(s => s.id === id)?.descriptionGenerated).toBe(true);
  repo.rename(id, { description: '读者自述' });
  expect(repo.getById(id)?.descriptionGenerated).toBeFalsy();
  expect(repo.getById(id)?.description).toBe('读者自述');
});

it('描述写回时完成事件和终态已经对独立连接可见，迟到取消被拒绝', async () => {
  const { id, page, enqueue, claim, run, queue } = await setup();
  page(id, 'poetry');
  enqueue(id);
  const job = claim();
  generate.mockResolvedValue({ description: '唐诗概述' });
  await run(job);
  const Database = (await import('better-sqlite3')).default;
  const reader = new Database(join(dir, 'test.db'), { readonly: true });
  try {
    const row = reader.prepare(`
      SELECT s.description, j.status, (SELECT COUNT(*) FROM job_events e
        WHERE e.job_id=j.id AND e.type='job:completed') AS completions
      FROM jobs j JOIN subjects s ON j.subject_id=s.id WHERE j.id=?
    `).get(job.id);
    expect(row).toEqual({ description: '唐诗概述', status: 'completed', completions: 1 });
    expect(queue.requestCancel(job.id)).toBe('already-terminal');
  } finally {
    reader.close();
  }
});

it('完成事件落库失败时回滚描述、自动来源及任务终态', async () => {
  const { id, page, enqueue, claim, run, queue, repo } = await setup();
  page(id, 'poetry');
  enqueue(id);
  const job = claim();
  const { getRawDb } = await import('../../db/client');
  getRawDb().exec(`CREATE TRIGGER reject_completion BEFORE INSERT ON job_events
    WHEN NEW.type='job:completed' BEGIN SELECT RAISE(ABORT, 'injected failure'); END;`);
  generate.mockResolvedValue({ description: '唐诗概述' });
  await expect(run(job)).rejects.toThrow('injected failure');
  expect(queue.get(job.id)?.status).toBe('running');
  expect(repo.getById(id)?.description).toBe('');
  expect(repo.getById(id)?.descriptionGenerated).toBeFalsy();
});
