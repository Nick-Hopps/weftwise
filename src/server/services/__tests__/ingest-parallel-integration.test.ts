import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const model = vi.hoisted(() => vi.fn());
vi.mock('../../worker-runtime', () => ({
  getRuntimeRegistries: () => ({
    toolRegistry: {},
    skillRegistry: { get: (id: string) => ({ id, version: 10, tools: [] }) },
  }),
}));
vi.mock('../../agents/runtime/agent-loop', async () => ({
  AgentCancelled: (await import('../../agents/runtime/errors')).AgentCancelled,
  runAgentLoop: model,
}));
vi.mock('../../search/web-search', () => ({ isWebSearchConfigured: () => false }));
vi.mock('../embedding-service', () => ({ enqueueEmbedIndex: vi.fn() }));
const summaries = vi.hoisted(() => vi.fn(async () => new Map()));
const sort = vi.hoisted(() => vi.fn(async ({ pages }: { pages: { slug: string }[] }) => ({
  order: pages.map(p => p.slug), warnings: [],
})));
vi.mock('../reading-path-service', () => ({ generatePathSummaries: summaries, computeReadingPath: sort }));

// 两次首次提交均已读到空元页后才放行，强制复现准备完成与取得跨进程锁之间的冲突。
const gate = vi.hoisted(() => {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { open, wait, arrivals: 0 };
});
vi.mock('../../agents/runtime/commit-pending', async importOriginal => {
  const actual = await importOriginal<typeof import('../../agents/runtime/commit-pending')>();
  return {
    commitPending: async (...args: Parameters<typeof actual.commitPending>) => {
      if (++gate.arrivals === 2) gate.open();
      await gate.wait;
      return actual.commitPending(...args);
    },
  };
});

let root: string;
let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  gate.open();
  vi.unstubAllEnvs();
  if (root) rmSync(root, { recursive: true, force: true });
  vi.resetModules();
});

it('两个同主题任务同时提交，Wiki、Git、清单和来源各自完整，重算元页不重复调用模型', async () => {
  root = mkdtempSync(join(tmpdir(), 'weftwise-ingest-'));
  const vault = join(root, 'vault');
  vi.stubEnv('VAULT_PATH', vault);
  vi.stubEnv('DATABASE_PATH', join(root, 'wiki.db'));
  vi.resetModules();
  const { ensureVaultRepo } = await import('../../git/git-service');
  const { getFallbackSubject } = await import('../../db/repos/subjects-repo');
  const { setIngestConcurrency, setAgentAutoCurate } = await import('../../db/repos/settings-repo');
  const { getRawDb } = await import('../../db/client');
  const { acquireSubjectWriteLease, persistSourceAndEnqueueIngest } = await import('../../sources/source-ingest-transaction');
  const { getJob, getJobEvents } = await import('../../db/repos/jobs-repo');
  const { startWorker, runningJobCount } = await import('../../jobs/worker');
  await import('../ingest-service');
  await ensureVaultRepo();
  const subject = getFallbackSubject()!;
  setIngestConcurrency(2);
  setAgentAutoCurate(false);
  const names = ['alpha', 'beta'];
  const queued = names.map(slug => persistSourceAndEnqueueIngest({
    subject, lease: acquireSubjectWriteLease(subject.id), filename: slug + '.txt', content: '原始内容 ' + slug,
  }));
  model.mockImplementation(async ({ skill, input }) => {
    if (skill.id === 'ingest-planner') {
      const { sourceId, filename } = input.sources[0];
      const slug = filename.split('.')[0];
      const sourceRefs = [{ sourceId, chunkIds: [input.chunkRefs[0].id] }];
      return { output: { plan: { pages: [{ slug, title: slug.toUpperCase(), summary: slug, sourceRefs }] } } };
    }
    if (skill.id === 'ingest-writer') return { output: '写作 ' + input.relevantChunks[0].text };
    if (skill.id === 'ingest-enricher') return { output: {
      action: 'create', path: input.slug, content: input.draftContent + '\n\n增强',
    } };
    if (skill.id === 'ingest-verifier') return { output: { edits: [] } };
    throw new Error('Unexpected skill ' + skill.id);
  });

  stop = startWorker(15);
  const jobs = () => queued.map(q => getJob(q.job.id)!);
  await vi.waitFor(() => {
    expect(jobs().every(job => ['completed', 'failed'].includes(job.status))).toBe(true);
    expect(runningJobCount()).toBe(0);
  }, { timeout: 6000, interval: 25 });
  stop();
  expect(jobs().map(j => j.status), JSON.stringify(jobs().map(j => j.resultJson))).toEqual(['completed', 'completed']);
  expect(gate.arrivals).toBe(3);
  expect(model).toHaveBeenCalledTimes(8);
  expect(summaries).toHaveBeenCalledTimes(2);
  expect(sort).toHaveBeenCalledTimes(2);
  const db = getRawDb();
  expect(db.prepare('SELECT status FROM operations').all()).toEqual([{ status: 'applied' }, { status: 'applied' }]);
  expect(db.prepare('SELECT job_id FROM ingest_checkpoints').all()).toEqual([]);
  const read = (file: string) => {
    const onDisk = readFileSync(join(vault, file), 'utf8');
    expect(execFileSync('git', ['show', 'HEAD:' + file], { cwd: vault, encoding: 'utf8' })).toBe(onDisk);
    return onDisk;
  };
  const base = 'wiki/' + subject.slug + '/';
  const index = read(base + 'index.md');
  const log = read(base + 'log.md');
  const order = JSON.parse(read('.llm-wiki/reading-path/' + subject.slug + '/order.json')).order;
  expect(order.sort()).toEqual(names);
  for (const [i, slug] of names.entries()) {
    expect(index).toContain('[[' + slug + '|' + slug.toUpperCase() + ']]');
    expect(log.split('"' + slug + '.txt"')).toHaveLength(2);
    const page = read(base + slug + '.md');
    expect(page).toContain('写作 原始内容 ' + slug);
    expect(page).toContain('增强');
    expect(db.prepare('SELECT source_id FROM page_sources WHERE subject_id=? AND page_slug=?')
      .all(subject.id, slug)).toEqual([{ source_id: queued[i].sourceId }]);
    expect(getJobEvents(queued[i].job.id).filter(e => e.type === 'job:completed')).toHaveLength(1);
  }
}, 12000);
