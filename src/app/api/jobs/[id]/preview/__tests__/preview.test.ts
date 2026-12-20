import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import type { Subject } from '@/lib/contracts';
let dir: string, subject: Subject, id: string;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'studio-'));
  vi.stubEnv('VAULT_PATH', dir);
  vi.stubEnv('DATABASE_PATH', join(dir, 'db'));
  vi.stubEnv('WIKI_API_KEY', '');
  vi.resetModules();
  subject = (await import('@/server/db/repos/subjects-repo')).getBySlug('general')!;
  const jobs = await import('@/server/db/repos/jobs-repo');
  id = jobs.enqueueJob('ingest', { subjectId: subject.id, sourceId: 's', secret: 'forbidden' }, subject.id).id;
  jobs.claimNextJob('ingest');
  jobs.appendJobEvent(id, 'ingest:planning', 'planned', { augment: true });
  const ck = await import('@/server/db/repos/checkpoints-repo');
  ck.putCheckpoint(id, 'plan', '', {
    plan: {
      pages: [
        { slug: 'a', title: 'A', summary: 'summary', sourceRefs: [{ sourceId: 's', chunkIds: ['c1'] }] },
        { slug: 'b', title: 'B' },
      ],
    },
  });
  ck.putCheckpoint(id, 'writer-outline', 'a', {
    lead: 'Lead',
    sections: [{ heading: 'First' }, { heading: 'Next' }, { heading: 'Later' }],
  });
  ck.putCheckpoint(id, 'writer-section', '0::a', { body: 'saved' });
  ck.putCheckpoint(id, 'writer-section', '2::a', { body: 'forbidden' });
  ck.putCheckpoint(id, 'writer-page', 'b', { path: 'wiki/general/b.md', content: 'forbidden' });
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
async function get(query = '', job = id, sid = subject.id) {
  const { GET } = await import('../route');
  return GET(new NextRequest('http://localhost/api/jobs/' + job + '/preview?subjectId=' + sid + query), {
    params: Promise.resolve({ id: job }),
  });
}
it('逐节只读连续前缀，目录不夹带正文，清理后切换整页，后台计数使用已保存初稿', async () => {
  const r = await get('&slug=a');
  expect(r.headers.get('cache-control')).toContain('no-store');
  const data = await r.json();
  expect(data.body).toContain('saved');
  expect(JSON.stringify(data)).not.toContain('forbidden');
  expect(data.pages).toMatchObject([
    { slug: 'a', saved: 1, total: 3, stage: 'sections' },
    { slug: 'b', stage: 'draft' },
  ]);
  const overview = (await import('@/server/db/repos/task-center-repo')).taskOverview();
  expect(overview.active[0].ingestProgress).toEqual({ written: 1, total: 2 });
  const { putCheckpoint } = await import('@/server/db/repos/checkpoints-repo');
  putCheckpoint(id, 'writer-page', 'a', {
    path: 'wiki/general/a.md',
    content: '---\ntitle: A\n---\n## ready\nbody',
  });
  expect((await (await get()).json()).body).toBe('## ready\nbody');
});
it('附件仅向所属任务、主题、计划页提供，取消立即失效', async () => {
  const jobs = await import('@/server/db/repos/jobs-repo');
  const { putCheckpoint } = await import('@/server/db/repos/checkpoints-repo');
  const bytes = Buffer.from('RIFF0000WEBPtest');
  const asset = {
    path: 'assets/general/x.webp',
    assetFor: 'a',
    auxiliaryKind: 'asset',
    contentEncoding: 'base64',
    content: bytes.toString('base64'),
  };
  putCheckpoint(id, 'writer-page', 'a', { path: 'wiki/general/a.md', content: 'draft' });
  putCheckpoint(id, 'figure-page', 'a', {
    draftHash: (await import('node:crypto')).createHash('sha256').update('draft').digest('hex'),
    content: '![fig](/api/assets/general/x.webp)',
    attachments: [asset],
  });
  const q = '&slug=a&asset=x.webp';
  expect((await get(q)).headers.get('content-type')).toBe('image/webp');
  expect(JSON.stringify(await (await get()).json())).not.toContain(asset.content);
  expect((await get('&slug=b&asset=x.webp')).status).toBe(404);
  expect((await get(q, id, 'invalid')).status).toBe(404);
  expect((await get('', jobs.enqueueJob('lint', {}, subject.id).id)).status).toBe(404);
  jobs.requestCancel(id);
  expect((await get(q)).status).toBe(404);
});
it('仅展示同主题已保存的对应原文，完成后从结果和目录还原成稿与关联', async () => {
  const { upsertSource } = await import('@/server/db/repos/sources-repo');
  upsertSource({
    id: 's',
    subjectId: subject.id,
    filename: 'test.md',
    contentHash: 'abc',
    metadataJson: '{}',
    parsedAt: null,
  });
  const meta = join(dir, '.llm-wiki/sources/general');
  mkdirSync(meta, { recursive: true });
  writeFileSync(
    join(meta, 's.json'),
    JSON.stringify({
      subjectId: subject.id,
      chunks: [
        { id: 'c0', text: 'wrong' },
        { id: 'c1', text: 'right' },
      ],
    }),
  );
  const data = await (await get('&sources=1')).json();
  expect(data.sources[0].text).toBe('right');
  const pages = await import('@/server/db/repos/pages-repo');
  mkdirSync(join(dir, 'wiki/general'), { recursive: true });
  for (const slug of ['a', 'b', 'index']) {
    pages.upsertPage({
      slug,
      title: slug,
      path: 'wiki/general/' + slug + '.md',
      summary: '',
      contentHash: '1',
      tags: slug === 'index' ? ['meta'] : [],
      createdAt: 'now',
      updatedAt: 'now',
      subjectId: subject.id,
    });
    writeFileSync(join(dir, 'wiki/general', slug + '.md'), '## title\nfinal');
  }
  pages.setLinksForPage(subject.id, 'a', [{ targetSubjectId: subject.id, targetSlug: 'b', context: '' }]);
  (await import('@/server/db/repos/jobs-repo')).completeJob(id, {
    pagesCreated: ['a', 'index', 'gone'],
    pagesUpdated: ['b'],
  });
  const result = await (await get('&slug=a')).json();
  expect(result.pages).toMatchObject([
    { slug: 'a', stage: 'published' },
    { slug: 'b', update: true },
  ]);
  expect(result.body).toContain('final');
  expect(result.links).toMatchObject([{ slug: 'b' }]);
});
it('完成通知查目录不带正文，也不能用历史 slug 强制读取文件', async () => {
  const { upsertPage } = await import('@/server/db/repos/pages-repo');
  upsertPage({
    slug: 'a',
    title: 'Title',
    path: 'wiki/general/a.md',
    summary: 'hidden',
    contentHash: '1',
    tags: [],
    createdAt: 'now',
    updatedAt: 'now',
    subjectId: subject.id,
  });
  (await import('@/server/db/repos/jobs-repo')).completeJob(id, { pagesCreated: ['a', '../b'] });
  const result = await (await get('&directory=1')).json();
  expect(result).toEqual({ status: 'completed', pages: [{ slug: 'a' }] });
});
it('临时链接没有保存文本时只显示来源入口，不把元数据或其他主题的资料当正文', async () => {
  const { upsertSource } = await import('@/server/db/repos/sources-repo');
  upsertSource({
    id: 's',
    subjectId: subject.id,
    filename: 'web.md',
    contentHash: 'abc',
    metadataJson: JSON.stringify({ originUrl: 'https://example.org/coffee', body: 'private' }),
    parsedAt: null,
  });
  const result = await (await get('&sources=1')).json();
  expect(result.sources).toEqual([
    { name: 'web.md', matched: false, text: '', url: 'https://example.org/coffee' },
  ]);
});

it('旧任务损坏的结果按空目录降级，失败时保留可读的检查点', async () => {
  const db = (await import('@/server/db/client')).getRawDb();
  db.prepare("UPDATE jobs SET status='failed',result_json='{' WHERE id=?").run(id);
  expect((await (await get()).json()).body).toContain('saved');
  db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(id);
  expect((await (await get()).json()).pages).toEqual([]);
});
it('要求登录时拒绝无凭据访问，其他有效主题也不能查此任务', async () => {
  const other = (await import('@/server/db/repos/subjects-repo')).create({ name: 'Other', slug: 'other' });
  expect((await get('', id, other.id)).status).toBe(404);
  vi.stubEnv('WIKI_API_KEY', 'local-test');
  expect((await get()).status).toBe(401);
});

it('关闭增强后重试只可读取本轮初稿，不能获取上次核查稿和图片', async () => {
  const jobs = await import('@/server/db/repos/jobs-repo');
  const { putCheckpoint } = await import('@/server/db/repos/checkpoints-repo');
  const path = 'wiki/general/a.md';
  putCheckpoint(id, 'writer-page', 'a', { path, content: 'draft' });
  putCheckpoint(id, 'verifier-page', 'a', {
    path,
    content: 'old ![x](/api/assets/general/x.webp)',
    attachments: [
      {
        path: 'assets/general/x.webp',
        assetFor: 'a',
        contentEncoding: 'base64',
        auxiliaryKind: 'asset',
        content: Buffer.from('RIFF0000WEBPtest').toString('base64'),
      },
    ],
  });
  jobs.appendJobEvent(id, 'ingest:planning', 'first', { augment: true });
  expect((await (await get()).json()).body).toContain('old');
  jobs.appendJobEvent(id, 'job:retrying', 'retry', { manual: true });
  jobs.appendJobEvent(id, 'ingest:start', 'second', { sourceKind: 'raw' });
  jobs.appendJobEvent(id, 'ingest:planning', 'second', { augment: false });
  expect((await (await get()).json()).body).toBe('draft');
  expect((await (await get()).json()).pages[0].stage).toBe('draft');
  expect((await get('&slug=a&asset=x.webp')).status).toBe(404);
});
it('URL 再抓取期间不把旧检查点作为新一轮预览', async () => {
  const jobs = await import('@/server/db/repos/jobs-repo');
  jobs.appendJobEvent(id, 'ingest:start', 'second', { sourceKind: 'url' });
  expect((await (await get()).json()).pages).toEqual([]);
});
it('无路线清单时按标题排序，和阅读页一致', async () => {
  const { upsertPage } = await import('@/server/db/repos/pages-repo');
  for (const slug of ['a', 'b'])
    upsertPage({
      slug,
      title: slug,
      path: 'wiki/general/' + slug + '.md',
      summary: '',
      contentHash: '1',
      tags: [],
      createdAt: 'now',
      updatedAt: 'now',
      subjectId: subject.id,
    });
  (await import('@/server/db/repos/jobs-repo')).completeJob(id, { pagesCreated: ['b', 'a'] });
  expect((await (await get()).json()).selected).toBe('a');
});
it('超大来源不全量读取，允许打开原始来源', async () => {
  const { upsertSource } = await import('@/server/db/repos/sources-repo');
  upsertSource({
    id: 's',
    subjectId: subject.id,
    filename: 'book.pdf',
    contentHash: 'abc',
    metadataJson: '{}',
    parsedAt: null,
  });
  const meta = join(dir, '.llm-wiki/sources/general');
  mkdirSync(meta, { recursive: true });
  const file = join(meta, 's.json');
  writeFileSync(
    file,
    JSON.stringify({ subjectId: subject.id, chunks: [{ id: 'c1', text: 'x'.repeat(2 * 1024 * 1024) }] }),
  );
  const fs = (await import('node:fs')).default;
  const read = vi.spyOn(fs, 'readFileSync');
  try {
    const result = await (await get('&sources=1')).json();
    expect(read.mock.calls.some(([path]) => path === file)).toBe(false);
    expect(result.sources[0].url).toBe('/sources/s?s=general');
  } finally {
    read.mockRestore();
  }
});
it('抓取未完成时旧网页摘录和匹配结果不可见', async () => {
  const { upsertSource } = await import('@/server/db/repos/sources-repo');
  upsertSource({
    id: 's',
    subjectId: subject.id,
    filename: 'url.md',
    contentHash: '123',
    metadataJson: JSON.stringify({ originUrl: 'https://example.org/coffee' }),
    parsedAt: null,
  });
  const meta = join(dir, '.llm-wiki/sources/general');
  mkdirSync(meta, { recursive: true });
  writeFileSync(
    join(meta, 's.json'),
    JSON.stringify({ subjectId: subject.id, chunks: [{ id: 'c1', text: 'prior' }] }),
  );
  const jobs = await import('@/server/db/repos/jobs-repo');
  jobs.appendJobEvent(id, 'ingest:start', 'again', { sourceKind: 'url' });
  expect(JSON.stringify((await (await get('&sources=1')).json()).sources)).not.toContain('prior');
});

it('失败任务事件被清理后，旧增强稿、图片和网址抓取结果不会复活', async () => {
  const jobs = await import('@/server/db/repos/jobs-repo');
  const { putCheckpoint } = await import('@/server/db/repos/checkpoints-repo');
  putCheckpoint(id, 'verifier-page', 'b', { path: 'wiki/general/b.md', content: 'stale verified' });
  jobs.appendJobEvent(id, 'ingest:planning', 'current', { augment: false });
  jobs.failJob(id, new Error('stop'));
  jobs.pruneJobEvents('9999');
  expect(JSON.stringify(await (await get('&slug=b')).json())).not.toContain('stale verified');
  const { getRawDb } = await import('@/server/db/client');
  getRawDb()
    .prepare('UPDATE jobs SET params_json=? WHERE id=?')
    .run(JSON.stringify({ sourceId: 's', originUrl: 'https://example.org/a' }), id);
  expect((await (await get()).json()).pages).toEqual([]);
});

it('新 URL 任务排队和重新抓取时，旧摘录与上轮进度不可见', async () => {
  const { upsertSource } = await import('@/server/db/repos/sources-repo');
  upsertSource({
    id: 's',
    subjectId: subject.id,
    filename: 'url.md',
    contentHash: '123',
    metadataJson: JSON.stringify({ originUrl: 'https://example.org/a' }),
    parsedAt: null,
  });
  const meta = join(dir, '.llm-wiki/sources/general');
  mkdirSync(meta, { recursive: true });
  writeFileSync(
    join(meta, 's.json'),
    JSON.stringify({ subjectId: subject.id, chunks: [{ id: 'c1', text: 'old content' }] }),
  );
  const jobs = await import('@/server/db/repos/jobs-repo');
  const pending = jobs.enqueueJob('ingest', { sourceId: 's', originUrl: 'https://example.org/a' }, subject.id);
  jobs.appendJobEvent(id, 'ingest:start', 'reclaim', { sourceKind: 'url' });
  const { taskOverview } = await import('@/server/db/repos/task-center-repo');
  expect.soft(taskOverview().active.find((t) => t.id === id)?.ingestProgress).toBeUndefined();
  expect(JSON.stringify((await (await get('&sources=1', pending.id)).json()).sources)).not.toContain(
    'old content',
  );
});

it('两次网页采集复用来源和块号，版本变更后不拿新正文冒充原文', async () => {
  const { upsertSource } = await import('@/server/db/repos/sources-repo');
  upsertSource({
    id: 's',
    subjectId: subject.id,
    filename: 'url.md',
    contentHash: '123',
    metadataJson: JSON.stringify({ originUrl: 'https://example.org/a' }),
    parsedAt: null,
  });
  const meta = join(dir, '.llm-wiki/sources/general');
  mkdirSync(meta, { recursive: true });
  const write = (text: string) =>
    writeFileSync(join(meta, 's.json'), JSON.stringify({ subjectId: subject.id, chunks: [{ id: 'c1', text }] }));
  write('old content');
  const jobs = await import('@/server/db/repos/jobs-repo');
  const { createHash } = await import('node:crypto');
  const hash = createHash('sha256')
    .update(JSON.stringify(['c1', 'old content']))
    .digest('hex');
  jobs.appendJobEvent(id, 'ingest:chunking', 'parsed', { sourceVersions: { s: hash } });
  jobs.appendJobEvent(id, 'ingest:planning', 'planned', { augment: true });
  const first = (await (await get('&sources=1')).json()).sources[0];
  expect(first).toMatchObject({ text: 'old content', matched: true });
  write('new content');
  expect((await (await get('&sources=1')).json()).sources[0]).toMatchObject({
    text: '',
    matched: false,
    url: 'https://example.org/a',
  });
});

it('数据库重建后大块 metadata_json 不送进 JS 解析，成稿对照限制为 12 个来源', async () => {
  const repo = await import('@/server/db/repos/sources-repo');
  const { upsertPage } = await import('@/server/db/repos/pages-repo');
  upsertPage({
    slug: 'a',
    title: 'A',
    path: 'wiki/general/a.md',
    summary: '',
    contentHash: '1',
    tags: [],
    createdAt: 'now',
    updatedAt: 'now',
    subjectId: subject.id,
  });
  for (let i = 0; i < 14; i++) {
    const sid = i === 0 ? 's' : 'x' + i;
    repo.upsertSource({
      id: sid,
      subjectId: subject.id,
      filename: 'book' + i + '.pdf',
      contentHash: String(i),
      metadataJson: i === 0 ? JSON.stringify({ chunks: [{ text: '读'.repeat(300000) }] }) : '{}',
      parsedAt: null,
    });
    repo.linkPageSource(subject.id, 'a', sid);
  }
  await get();
  const spy = vi.spyOn(JSON, 'parse');
  const legacy = vi.spyOn(repo, 'getSourcesForPage');
  try {
    await get('&sources=1');
    (await import('@/server/db/repos/jobs-repo')).completeJob(id, { pagesCreated: ['a'] });
    const r = await (await get('&sources=1')).json();
    expect(r.sources).toHaveLength(12);
    expect.soft(legacy).not.toHaveBeenCalled();
    expect(spy.mock.calls.some(([json]) => json.length >= 300000)).toBe(false);
  } finally {
    spy.mockRestore();
    legacy.mockRestore();
  }
});

it('多源任务续跑保留旧稿时，只有整条复用链中未改变的资料能进行原文对照', async () => {
  const { createHash } = await import('node:crypto');
  const { upsertSource, linkPageSource } = await import('@/server/db/repos/sources-repo');
  const jobs = await import('@/server/db/repos/jobs-repo');
  const { getRawDb } = await import('@/server/db/client');
  const ids = ['old', 'same'];
  getRawDb()
    .prepare('UPDATE jobs SET params_json=? WHERE id=?')
    .run(JSON.stringify({ sources: ids.map((sourceId) => ({ sourceId, filename: sourceId + '.html' })) }), id);
  const { putCheckpoint } = await import('@/server/db/repos/checkpoints-repo');
  putCheckpoint(id, 'plan', '', {
    plan: {
      pages: [{ slug: 'b', title: 'B', sourceRefs: ids.map((sourceId) => ({ sourceId, chunkIds: ['c0'] })) }],
    },
  });
  const root = join(dir, '.llm-wiki/sources/general');
  mkdirSync(root, { recursive: true });
  for (const name of ids) {
    upsertSource({
      id: name,
      subjectId: subject.id,
      filename: name,
      contentHash: name,
      metadataJson: JSON.stringify({ kind: 'url', originUrl: 'https://example.org/' + name }),
      parsedAt: null,
    });
    linkPageSource(subject.id, 'b', name);
  }
  const write = (name: string, text: string) =>
    writeFileSync(
      join(root, name + '.json'),
      JSON.stringify({ subjectId: subject.id, chunks: [{ id: 'c0', text }] }),
    );
  const fingerprint = (text: string) =>
    createHash('sha256')
      .update(JSON.stringify(['c0', text]))
      .digest('hex');
  function attempt(text: string, resume: boolean) {
    jobs.appendJobEvent(id, 'ingest:start', 'start', { sourceKind: 'multi' });
    if (resume) jobs.appendJobEvent(id, 'ingest:resuming', 'resuming', {});
    write('old', text);
    write('same', 'stable');
    jobs.appendJobEvent(id, 'ingest:chunking', 'chunked', {
      reuseSources: resume,
      sourceVersions: { old: fingerprint(text), same: fingerprint('stable') },
    });
    jobs.appendJobEvent(id, 'ingest:planning', 'planning', { augment: true });
  }
  const excerpts = async () =>
    Object.fromEntries(
      (await (await get('&sources=1')).json()).sources.map((r: { name: string; text: string }) => [
        r.name,
        r.text,
      ]),
    );
  attempt('10', false);
  expect(await excerpts()).toEqual({ old: '10', same: 'stable' });
  attempt('120', true);
  expect.soft(await excerpts()).toEqual({ old: '', same: 'stable' });
  attempt('120', true);
  expect.soft(await excerpts()).toEqual({ old: '', same: 'stable' });
  const { upsertPage } = await import('@/server/db/repos/pages-repo');
  upsertPage({
    slug: 'b',
    title: 'B',
    path: 'wiki/general/b.md',
    summary: '',
    contentHash: '1',
    tags: [],
    createdAt: 'now',
    updatedAt: 'now',
    subjectId: subject.id,
  });
  jobs.completeJob(id, { pagesCreated: ['b'] });
  expect.soft(await excerpts()).toEqual({ old: '', same: 'stable' });
  jobs.pruneJobEvents('9999');
  attempt('120', true);
  expect(await excerpts()).toEqual({ old: '', same: '' });
});

it('租约重领尚无开始事件时不显示上轮进度，启动失败也不回显旧稿', async () => {
  const { getRawDb } = await import('@/server/db/client');
  const jobs = await import('@/server/db/repos/jobs-repo');
  const { taskOverview } = await import('@/server/db/repos/task-center-repo');
  jobs.appendJobEvent(id, 'ingest:planning', 'first', { attempt: 1, augment: true });
  getRawDb().prepare("UPDATE jobs SET lease_expires_at='2000' WHERE id=?").run(id);
  expect(jobs.claimNextJob('ingest')?.attemptCount).toBe(2);
  expect.soft((await (await get()).json()).pages).toEqual([]);
  expect.soft(taskOverview().active[0].ingestProgress).toBeUndefined();
  jobs.failJob(id, new Error('source missing'), 2);
  expect.soft((await (await get()).json()).pages).toEqual([]);
  jobs.requeueJob(id);
  const third = jobs.claimNextJob('ingest')!;
  jobs.appendJobEvent(id, 'ingest:planning', 'third', { attempt: third.attemptCount, augment: false });
  expect((await (await get()).json()).pages).toHaveLength(2);
});
