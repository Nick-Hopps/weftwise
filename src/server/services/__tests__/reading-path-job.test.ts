import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Job } from '@/lib/contracts';

const git = vi.hoisted(() => ({
  commit: vi.fn(async () => 'sha-after'),
  head: vi.fn(async () => 'sha-before'),
}));
vi.mock('@/server/git/git-service', () => ({
  getVaultHead: () => git.head(),
  commitVaultChanges: (...args: unknown[]) => git.commit(...(args as [])),
  restoreToHead: vi.fn(async () => {}),
  cleanUntrackedPaths: vi.fn(async () => {}),
  ensureVaultRuntimeExcludes: vi.fn(),
}));

const llm = vi.hoisted(() => ({
  generatePathSummaries: vi.fn(),
  computeReadingPath: vi.fn(),
}));
vi.mock('@/server/services/reading-path-service', () => llm);

const handlers = vi.hoisted(() => new Map<string, (job: Job, emit: unknown) => Promise<unknown>>());
vi.mock('@/server/jobs/worker', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  registerHandler: (type: string, h: (job: Job, emit: unknown) => Promise<unknown>) => { handlers.set(type, h); },
}));

let dir: string;
let previousDatabasePath: string | undefined;
let previousVaultPath: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'reading-path-job-'));
  previousDatabasePath = process.env.DATABASE_PATH;
  previousVaultPath = process.env.VAULT_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  process.env.VAULT_PATH = join(dir, 'vault');
  vi.resetModules();
  handlers.clear();
  git.commit.mockClear();
  git.head.mockReset().mockResolvedValue('sha-before');
  llm.generatePathSummaries.mockReset().mockResolvedValue(new Map());
  llm.computeReadingPath.mockReset();
});

afterEach(() => {
  process.env.DATABASE_PATH = previousDatabasePath;
  process.env.VAULT_PATH = previousVaultPath;
  rmSync(dir, { recursive: true, force: true });
});

const page = (title: string, extra = '') => [
  '---',
  `title: ${title}`,
  "created: '2026-01-01T00:00:00.000Z'",
  "updated: '2026-01-01T00:00:00.000Z'",
  'tags: []',
  'sources: []',
  `summary: ${title} 摘要`,
  ...(extra ? [extra] : []),
  '---',
  '',
  `${title} 正文`,
  '',
].join('\n');

async function seed(slug = 'music') {
  const subjectsRepo = await import('@/server/db/repos/subjects-repo');
  const { indexTouchedPages } = await import('@/server/wiki/indexer');
  const subject = subjectsRepo.create({ slug, name: '基础乐理' });
  const wikiDir = join(dir, 'vault', 'wiki', slug);
  mkdirSync(wikiDir, { recursive: true });
  writeFileSync(join(wikiDir, 'pitch.md'), page('音名', 'pathSummary: 已有摘要'));
  writeFileSync(join(wikiDir, 'intervals.md'), page('音程'));
  writeFileSync(join(wikiDir, 'index.md'), page('基础乐理 — 索引').replace('tags: []', 'tags: [meta]'));
  indexTouchedPages(subject.id, ['pitch', 'intervals', 'index']);
  return { subject, wikiDir };
}

function makeJob(subjectId: string): Job {
  return {
    id: 'rp-job-1', type: 'reading-path', status: 'running', subjectId,
    paramsJson: JSON.stringify({ subjectId }), resultJson: null,
    createdAt: '', startedAt: null, completedAt: null,
    leaseExpiresAt: null, heartbeatAt: null, attemptCount: 0,
  } as Job;
}

describe('enqueueReadingPath', () => {
  it('同 subject 已有 pending 同类 job 时不重复入队；running 时可再入队', async () => {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const { enqueueReadingPath } = await import('../reading-path-enqueue');
    const { getRawDb } = await import('@/server/db/client');
    const subject = subjectsRepo.create({ slug: 'dedupe', name: 'Dedupe' });

    const first = enqueueReadingPath(subject.id);
    const second = enqueueReadingPath(subject.id);
    expect(second.id).toBe(first.id);

    getRawDb().prepare(`UPDATE jobs SET status = 'running' WHERE id = ?`).run(first.id);
    const third = enqueueReadingPath(subject.id);
    expect(third.id).not.toBe(first.id);
    expect(third.type).toBe('reading-path');
  });

  it('可在外层 IMMEDIATE 事务内调用（审批 finalizer 场景）', async () => {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const { enqueueReadingPath } = await import('../reading-path-enqueue');
    const { getRawDb } = await import('@/server/db/client');
    const subject = subjectsRepo.create({ slug: 'nested', name: 'Nested' });
    const tx = getRawDb().transaction(() => enqueueReadingPath(subject.id));
    expect(tx.immediate().type).toBe('reading-path');
  });
});

describe('reading-path job handler', () => {
  it('为缺摘要的页补 pathSummary、写清单、按路线重渲染 index，一次 Saga 提交', async () => {
    const { subject, wikiDir } = await seed();
    llm.generatePathSummaries.mockResolvedValue(new Map([['intervals', '依赖半音，为和弦铺路']]));
    llm.computeReadingPath.mockResolvedValue({ order: ['pitch', 'intervals'], mode: 'full', warnings: [] });
    await import('../reading-path-job');

    const result = await handlers.get('reading-path')!(makeJob(subject.id), vi.fn());

    // 只为缺摘要的页生成
    expect(llm.generatePathSummaries.mock.calls[0][1]).toEqual([
      { slug: 'intervals', title: '音程', body: expect.stringContaining('音程 正文') },
    ]);
    expect(llm.computeReadingPath).toHaveBeenCalledWith(expect.objectContaining({
      previousOrder: [],
      pages: expect.arrayContaining([
        expect.objectContaining({ slug: 'pitch', pathSummary: '已有摘要' }),
        expect.objectContaining({ slug: 'intervals', pathSummary: '依赖半音，为和弦铺路' }),
      ]),
    }));
    expect(readFileSync(join(wikiDir, 'intervals.md'), 'utf8')).toContain('pathSummary: 依赖半音，为和弦铺路');
    expect(readFileSync(join(wikiDir, 'intervals.md'), 'utf8')).toContain("updated: '2026-01-01T00:00:00.000Z'");
    const order = JSON.parse(readFileSync(join(dir, 'vault', '.llm-wiki', 'reading-path', 'music', 'order.json'), 'utf8'));
    expect(order.order).toEqual(['pitch', 'intervals']);
    const index = readFileSync(join(wikiDir, 'index.md'), 'utf8');
    expect(index.indexOf('[[pitch|音名]]')).toBeLessThan(index.indexOf('[[intervals|音程]]'));
    expect(git.commit).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ mode: 'full', summarized: 1, changed: true });
  });

  it('无任何变化时零写入、零 commit', async () => {
    const { subject, wikiDir } = await seed();
    writeFileSync(join(wikiDir, 'intervals.md'), page('音程', 'pathSummary: 有了'));
    llm.computeReadingPath.mockResolvedValue({ order: ['pitch', 'intervals'], mode: 'none', warnings: [] });
    await import('../reading-path-job');
    // 首次运行建立清单与 index
    await handlers.get('reading-path')!(makeJob(subject.id), vi.fn());
    git.commit.mockClear();

    const result = await handlers.get('reading-path')!(makeJob(subject.id), vi.fn());
    expect(git.commit).not.toHaveBeenCalled();
    expect(result).toMatchObject({ changed: false });
    expect(llm.generatePathSummaries.mock.lastCall![1]).toEqual([]);
  });

  it('并发提交推进 HEAD 时只重做写入部分，不重复调 LLM', async () => {
    const { subject } = await seed();
    llm.computeReadingPath.mockResolvedValue({ order: ['intervals', 'pitch'], mode: 'full', warnings: [] });
    // captureHead 读到 sha-before，apply 锁内读到 sha-moved → 首次 stale，重试时一致
    git.head
      .mockResolvedValueOnce('sha-before')
      .mockResolvedValueOnce('sha-moved')
      .mockResolvedValue('sha-moved');
    await import('../reading-path-job');

    await handlers.get('reading-path')!(makeJob(subject.id), vi.fn());
    // 两轮「记 preHead + 锁内复核」= 4 次读 HEAD：证明首轮确实因 stale 被拒并重做
    expect(git.head).toHaveBeenCalledTimes(4);
    expect(llm.computeReadingPath).toHaveBeenCalledTimes(1);
    expect(git.commit).toHaveBeenCalledTimes(1);
    expect(existsSync(join(dir, 'vault', '.llm-wiki', 'reading-path', 'music', 'order.json'))).toBe(true);
  });

  it('排序失败时 job 失败可见（抛错）', async () => {
    const { subject } = await seed();
    llm.computeReadingPath.mockRejectedValue(new Error('order boom'));
    await import('../reading-path-job');
    await expect(handlers.get('reading-path')!(makeJob(subject.id), vi.fn())).rejects.toThrow('order boom');
    expect(git.commit).not.toHaveBeenCalled();
  });
});
