import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
const web = vi.hoisted(() => ({
  enabled: false, search: vi.fn(), extract: vi.fn(async () => []),
}));
vi.mock('../../search/web-search', () => ({
  isWebSearchConfigured: () => web.enabled,
  createWebSearchClient: () => ({ provider: 'tavily', search: web.search }),
  extractContent: web.extract,
}));
vi.mock('../embedding-service', () => ({ enqueueEmbedIndex: vi.fn() }));
const summaries = vi.hoisted(() => vi.fn(async () => new Map()));
const sort = vi.hoisted(() => vi.fn(async ({ pages }: { pages: { slug: string }[] }) => ({
  order: pages.map(p => p.slug), warnings: [],
})));
vi.mock('../reading-path-service', () => ({ generatePathSummaries: summaries, computeReadingPath: sort, SUMMARY_CONCURRENCY: 4 }));

const beforeCommit = vi.fn<() => Promise<void>>();

let root: string;
let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  beforeCommit.mockReset();
  vi.restoreAllMocks();
  model.mockReset();
  web.enabled = false;
  web.search.mockReset();
  web.extract.mockClear();
  summaries.mockClear();
  sort.mockClear();
  vi.unstubAllEnvs();
  if (root) rmSync(root, { recursive: true, force: true });
  vi.resetModules();
});

async function setup(names: string[], parallel = 2, kind: 'raw' | 'url' | 'prompt' = 'raw') {
  root = mkdtempSync(join(tmpdir(), 'weftwise-ingest-'));
  const vault = join(root, 'vault');
  vi.stubEnv('VAULT_PATH', vault);
  vi.stubEnv('DATABASE_PATH', join(root, 'wiki.db'));
  vi.resetModules();
  const { ensureVaultRepo } = await import('../../git/git-service');
  const { getFallbackSubject } = await import('../../db/repos/subjects-repo');
  const { setIngestConcurrency, setAgentMaxParallelSubAgents, setAgentAutoCurate } = await import('../../db/repos/settings-repo');
  const { getRawDb } = await import('../../db/client');
  const { acquireSubjectWriteLease, persistSourceAndEnqueueIngest } = await import('../../sources/source-ingest-transaction');
  const { getJob, getJobEvents } = await import('../../db/repos/jobs-repo');
  const { startWorker, runningJobCount } = await import('../../jobs/worker');
  const pending = await import('../../agents/runtime/commit-pending');
  const commit = pending.commitPending;
  vi.spyOn(pending, 'commitPending').mockImplementation(async (...args) => {
    await beforeCommit();
    return commit(...args);
  });
  await import('../ingest-service');
  await ensureVaultRepo();
  const subject = getFallbackSubject()!;
  setIngestConcurrency(names.length);
  setAgentMaxParallelSubAgents(parallel);
  setAgentAutoCurate(false);
  const queued = names.map(slug => persistSourceAndEnqueueIngest({
    subject, lease: acquireSubjectWriteLease(subject.id),
    ...(kind === 'prompt'
      ? { kind: 'prompt' as const, prompt: slug, topic: '服饰史' }
      : kind === 'url'
        ? { kind: 'url' as const, url: 'https://example.org/' + slug }
        : { filename: slug + '.txt', content: '原始内容 ' + slug }),
  }));
  const jobs = () => queued.map(q => getJob(q.job.id)!);
  const run = async () => {
    stop = startWorker(15);
    await vi.waitFor(() => {
      expect(jobs().every(job => ['completed', 'failed'].includes(job.status))).toBe(true);
      expect(runningJobCount()).toBe(0);
    }, { timeout: 6000, interval: 25 });
    stop();
    return jobs();
  };
  return { subject, queued, vault, run, getJobEvents, db: getRawDb() };
}

it.each(['提交', '回滚'])('采集工具只能读取另一任务%s后的版本，保留本任务 overlay 的优先级', async mode => {
  const { subject, queued, db } = await setup(['alpha']);
  const { agentToolContext } = await import('../../agents/tools/tool-context');
  const { createOverlayVault } = await import('../../agents/runtime/overlay-vault');
  const { createChangeset, applyChangeset } = await import('../../wiki/wiki-transaction');
  const git = await import('../../git/git-service');
  const makeEntry = (slug: string, title: string) => ({
    path: 'wiki/' + subject.slug + '/' + slug + '.md', action: 'create' as const,
    content: '---\ntitle: ' + title + '\nsummary: 示例\n---\n\n' + title + '的正文',
  });
  const overlay = createOverlayVault({ subjectSlug: subject.slug });
  overlay.putEntries([makeEntry('local', '本任务可见')]);
  const tools = agentToolContext({
    job: queued[0].job, subject, overlay: overlay.snapshot(), emit: vi.fn(),
  } as unknown as import('../../agents/types').AgentContext);
  const consult = () => Promise.all([
    tools.readPage('shared'), tools.search('示例', 10), tools.readPage('local'), tools.listPages(),
  ]);
  let reads!: ReturnType<typeof consult>;
  const failed = new Error('publish blocked');
  const commit = git.commitVaultChanges;
  vi.spyOn(git, 'commitVaultChanges').mockImplementationOnce(async (...args) => {
    expect(db.prepare("SELECT status FROM operations WHERE job_id = 'other'").pluck().get()).toBe('pending');
    reads = consult();
    await new Promise(resolve => setImmediate(resolve));
    if (mode === '回滚') throw failed;
    return commit(...args);
  });
  const cs = createChangeset('other', subject, [makeEntry('shared', '另一任务的文章'), makeEntry('local', '磁盘版本')]);
  const result = applyChangeset(cs);
  if (mode === '回滚') await expect(result).rejects.toBe(failed);
  else await expect(result).resolves.toMatchObject({ status: 'applied' });
  const [page, hits, local, list] = await reads;
  expect(list.pages.map(p => p.slug).sort()).toEqual(mode === '回滚' ? [] : ['local', 'shared']);
  expect(await tools.readPage('./local')).toBeNull();
  expect(local?.title).toBe('本任务可见');
  expect.soft(hits.map(hit => hit.title)).toEqual(mode === '回滚' ? ['本任务可见'] : ['本任务可见', '另一任务的文章']);
  if (mode === '回滚') expect(page).toBeNull();
  else expect(page?.markdown).toContain('另一任务的文章的正文');
});

it('Worker 重试前先排除未提交的页面，复用有效断点且不重新请求规划和写作', async () => {
  const { subject, db, queued, run, vault } = await setup(['alpha']);
  const { putCheckpoint } = await import('../../db/repos/checkpoints-repo');
  const { getVaultHead, getVaultGit } = await import('../../git/git-service');
  const { id } = queued[0].job;
  const target = 'wiki/' + subject.slug + '/alpha.md';
  const content = '---\ntitle: Alpha\n---\n\n已保存的首稿';
  putCheckpoint(id, 'plan', '', { plan: { pages: [{ slug: 'alpha', title: 'Alpha', sourceRefs: [] }] } });
  putCheckpoint(id, 'page-state', 'alpha', { attempt: 1, base: null });
  putCheckpoint(id, 'writer-page', 'alpha', { action: 'create', path: target, content });
  db.prepare('UPDATE jobs SET attempt_count = 1 WHERE id = ?').run(id);
  db.prepare(`INSERT INTO operations(id,job_id,subject_id,pre_head,changeset_json,status)
    VALUES('temporary', 'other', ?, ?, ?, 'pending')`).run(subject.id, await getVaultHead(),
    JSON.stringify([{ action: 'create', path: target, content: '未完成的稿件' }]));
  mkdirSync(join(vault, 'wiki', subject.slug), { recursive: true });
  writeFileSync(join(vault, target), '未完成的稿件');
  await getVaultGit().add(target);
  model.mockImplementation(async ({ skill, input }) => {
    if (skill.id === 'ingest-enricher') return { output: { action: 'create', path: target, content: input.draftContent } };
    if (skill.id === 'ingest-verifier') return { output: { edits: [] } };
    throw new Error('Unexpected skill ' + skill.id);
  });
  const [job] = await run();
  expect(job, job.resultJson ?? '').toMatchObject({ status: 'completed', attemptCount: 2 });
  expect(model.mock.calls.map(([args]) => args.skill.id)).toEqual(['ingest-enricher', 'ingest-verifier']);
  expect(readFileSync(join(vault, target), 'utf8')).toContain('已保存的首稿');
  expect(db.prepare("SELECT status FROM operations WHERE id='temporary'").pluck().get()).toBe('rolled-back');
});

it.each([false, true])('真实 Worker 写作保留研究简报，核查不能以简报作为出处，启用搜索 %s', async online => {
  const brief = '请核实“首次记载于14世纪”这一说法。';
  const { subject, run, vault } = await setup([brief], 2, 'prompt');
  const { setAugmentationLevel } = await import('../../db/repos/subjects-repo');
  setAugmentationLevel(subject.id, 'standard');
  const path = 'wiki/' + subject.slug + '/costume.md';
  const draft = '该服饰首次记载于17世纪。';
  web.enabled = online;
  model.mockImplementation(async ({ skill, input }) => {
    if (skill.id === 'ingest-planner') return { output: { plan: { pages: [{
      slug: 'costume', title: '服饰史', sourceRefs: [{ sourceId: input.sources[0].sourceId, chunkIds: [input.chunkRefs[0].id] }],
    }] } } };
    if (skill.id === 'ingest-writer') return { output: draft };
    if (skill.id === 'ingest-enricher') return { output: { action: 'create', path, content: input.draftContent } };
    if (skill.id === (online ? 'ingest-verifier-triage' : 'ingest-verifier')) return { output: {
      edits: [{ kind: 'source', before: '17世纪', after: '14世纪', quote: '14世纪' }], doubtfulClaims: [],
    } };
    throw new Error('Unexpected skill ' + skill.id);
  });
  const [job] = await run();
  expect(job, job.resultJson ?? '').toMatchObject({ status: 'completed' });
  const article = readFileSync(join(vault, path), 'utf8');
  expect(article).toContain(draft);
  expect(article).not.toContain('14世纪');
  const inputFor = (id: string) => model.mock.calls.find(([call]) => call.skill.id === id)?.[0].input;
  expect(inputFor('ingest-writer').relevantChunks[0].text).toContain(brief);
  expect(inputFor(online ? 'ingest-verifier-triage' : 'ingest-verifier').relevantChunks).toEqual([]);
  expect(web.search).not.toHaveBeenCalled();
  expect(execFileSync('git', ['show', 'HEAD:' + path], { cwd: vault, encoding: 'utf8' })).toBe(article);
});

it.each(['off', 'standard'] as const)('真实 Worker 增量更新恢复已有图片，按 %s 核查后提交正文和来源', async level => {
  const quote = '在开发集上另选学习率';
  const { subject, db, run, vault } = await setup([quote]);
  const { setAugmentationLevel } = await import('../../db/repos/subjects-repo');
  const { createChangeset, applyChangeset } = await import('../../wiki/wiki-transaction');
  const { matchesIndexedPageContent } = await import('../../wiki/indexer');
  const { loadSkillsFromDir } = await import('../../agents/skills/loader');
  const { skills } = await loadSkillsFromDir(join(process.cwd(), 'examples', 'skills'));
  const { default: sharp } = await import('sharp');
  const { parseFrontmatter } = await import('../../wiki/frontmatter');
  const { countRasterImages } = await import('../../wiki/figure-slot');
  setAugmentationLevel(subject.id, level);
  const path = 'wiki/' + subject.slug + '/study.md';
  const asset = 'assets/' + subject.slug + '/study.webp';
  const bytes = await sharp({ create: { width: 10, height: 10, channels: 3, background: 'blue' } }).webp().toBuffer();
  const before = '沿用相同的学习率';
  const caption = '第一版的插图';
  const pic = '> ![' + caption + '](/api/' + asset + ')';
  const base = '已有正文。\n\n> [!diagram] 实验图\n' + pic;
  const draft = base.replace(pic, '> [/api/' + asset + ']') + '\n\n' + before + '。';
  await applyChangeset(createChangeset('old-version', subject, [
    { action: 'create', path, content: '---\ntitle: 既有标题\nsources: []\n---\n\n' + base },
    { action: 'create', path: asset, auxiliary: true, auxiliaryKind: 'asset', assetFor: 'study',
      content: bytes.toString('base64'), contentEncoding: 'base64' },
  ]));
  const hit = { url: 'https://example.org/study', title: '版本更正', snippet: '该插图首次出现在第二版。' };
  web.enabled = true;
  web.search.mockResolvedValue([hit]);
  const checked = (id: string, value: unknown) => ({
    output: skills.find(s => s.id === id)!.outputSchema!.parse(value),
  });
  model.mockImplementation(async ({ skill, input }) => {
    if (skill.id === 'ingest-planner') return { output: { plan: { pages: [{
      slug: 'study', title: '实验', sourceRefs: [{ sourceId: input.sources[0].sourceId, chunkIds: [input.chunkRefs[0].id] }],
    }] } } };
    if (skill.id === 'ingest-writer') {
      expect(input.existingPageContent).toContain(pic);
      return { output: draft };
    }
    if (skill.id === 'ingest-enricher') {
      expect(input.draftContent).toContain(pic);
      return { output: { action: 'update', path, content: input.draftContent } };
    }
    if (skill.id === 'ingest-verifier-triage') return checked(skill.id, {
      edits: [{ kind: 'source', before, after: quote, quote }],
      doubtfulClaims: [{ excerpt: caption, query: '插图最早版本', reason: '图注出现时间' }],
    });
    if (skill.id === 'ingest-verifier-apply') {
      expect(input.content).toContain(quote);
      return checked(skill.id, { edits: [{
        before: caption, after: '第二版的插图', citations: [{ url: hit.url, quote: '首次出现在第二版' }],
      }] });
    }
    throw new Error('Unexpected skill ' + skill.id);
  });
  const [job] = await run();
  expect(job, job.resultJson ?? '').toMatchObject({ status: 'completed' });
  const article = readFileSync(join(vault, path), 'utf8');
  expect(execFileSync('git', ['show', 'HEAD:' + path], { cwd: vault, encoding: 'utf8' })).toBe(article);
  expect(readFileSync(join(vault, asset))).toEqual(bytes);
  expect(execFileSync('git', ['show', 'HEAD:' + asset], { cwd: vault })).toEqual(bytes);
  const indexed = db.prepare("SELECT content_hash FROM pages WHERE slug = 'study'").pluck().get() as string;
  expect(matchesIndexedPageContent(article, indexed)).toBe(true);
  const verified = level !== 'off';
  const { body, data } = parseFrontmatter(article);
  expect(data.title).toBe('既有标题');
  expect(data.sources).toEqual(verified ? [hit.url] : []);
  expect(countRasterImages(body)).toBe(1);
  expect(body.trim()).toBe(verified ? base.replace(caption, '第二版的插图') + '\n\n' + quote + '。' : base + '\n\n' + before + '。');
  expect(db.prepare("SELECT COUNT(*) FROM page_sources WHERE page_slug = 'study'").pluck().get()).toBe(verified ? 2 : 1);
  expect(web.search).toHaveBeenCalledTimes(verified ? 1 : 0);
  expect(model).toHaveBeenCalledTimes(verified ? 5 : 2);
});

it('网页全文为空时，同址的两条已用摘录在断点和提交后的来源文件中都完整保留', async () => {
  const { subject, db, run, vault } = await setup(['study']);
  const url = 'https://example.org/study';
  const quotes = ['样本数\n\n甲组共10人。', '样本数\n\n乙组共20人。'];
  const excerpts = ['甲组共9人', '乙组共19人'];
  web.enabled = true;
  web.search.mockImplementation(async query => [
    { url, title: '样本报告', snippet: '同址但未采用的段落' },
    { url, title: '样本报告', snippet: quotes[excerpts.indexOf(query)] },
  ]);
  model.mockImplementation(async ({ skill, input }) => {
    if (skill.id === 'ingest-planner') return { output: { plan: {
      pages: [{ slug: 'study', title: '样本', sourceRefs: [] }],
    } } };
    if (skill.id === 'ingest-writer') return { output: excerpts.join('，') + '。' };
    if (skill.id === 'ingest-enricher') return { output: { action: 'create', path: input.slug, content: input.draftContent } };
    if (skill.id === 'ingest-verifier-triage') return { output: { edits: [],
      doubtfulClaims: excerpts.map(excerpt => ({ excerpt, query: excerpt, reason: '核对人数' })),
    } };
    if (skill.id === 'ingest-verifier-apply') return { output: {
      edits: excerpts.map((before, i) => ({
        before, after: quotes[i].split('\n\n')[1].slice(0, -1), citations: [{ url, quote: quotes[i] }],
      })),
    } };
    throw new Error('Unexpected skill ' + skill.id);
  });
  const expected = quotes.join('\n\n');
  beforeCommit.mockImplementationOnce(async () => {
    const data = db.prepare("SELECT data_json FROM ingest_checkpoints WHERE kind = 'cited-sources'").pluck().get();
    expect(JSON.parse(String(data)).list).toEqual([expect.objectContaining({ url, fallbackContent: expected })]);
  });
  const [job] = await run();
  expect(job, job.resultJson ?? '').toMatchObject({ status: 'completed' });
  expect(beforeCommit).toHaveBeenCalledOnce();
  expect(web.extract.mock.calls).toEqual([[[url]]]);
  const names = db.prepare("SELECT filename FROM sources WHERE filename LIKE 'web-%'").pluck().all();
  expect(names).toHaveLength(1);
  const path = 'raw/' + subject.slug + '/' + names[0];
  const snapshot = readFileSync(join(vault, path), 'utf8');
  expect(snapshot).toBe('# 样本报告\n\nSource: ' + url + '\n\n' + expected);
  expect(execFileSync('git', ['show', 'HEAD:' + path], { cwd: vault, encoding: 'utf8' })).toBe(snapshot);
  expect(readFileSync(join(vault, 'wiki', subject.slug, 'study.md'), 'utf8')).toContain('甲组共10人，乙组共20人。');
});

it('两页共用网址时，引用先落盘但核查稿中断的页面重做后，不发布其弃用摘录', async () => {
  const { subject, db, run, vault } = await setup(['shared'], 1);
  const { requeueJob } = await import('../../db/repos/jobs-repo');
  const checkpoints = await import('../../db/repos/checkpoints-repo');
  const put = checkpoints.putCheckpoint;
  let interrupt = true;
  vi.spyOn(checkpoints, 'putCheckpoint').mockImplementation((job, kind, key, data) => {
    if (interrupt && kind === 'verifier-page' && key === 'beta') throw new Error('interrupted beta');
    return put(job, kind, key, data);
  });
  const url = 'https://example.org/shared';
  const quote = (slug: string) => slug + ' 的专有摘录';
  web.enabled = true;
  web.search.mockImplementation(async slug => [{ url, title: '共享网页', snippet: quote(slug) }]);
  model.mockImplementation(async ({ skill, input }) => {
    if (skill.id === 'ingest-planner') return { output: { plan: {
      pages: ['alpha', 'beta'].map(slug => ({ slug, title: slug, sourceRefs: [] })),
    } } };
    const text = input.slug + ' 的正文';
    if (skill.id === 'ingest-writer') return { output: text };
    if (skill.id === 'ingest-enricher') return { output: { action: 'create', path: input.slug, content: input.draftContent } };
    if (skill.id === 'ingest-verifier-triage') return { output: { edits: [], doubtfulClaims: interrupt
      ? [{ excerpt: text, query: input.slug, reason: '核对' }] : [] } };
    if (skill.id === 'ingest-verifier-apply') return { output: { edits: [{
      before: text, after: text, citations: [{ url, quote: quote(input.slug) }],
    }] } };
    throw new Error('Unexpected skill ' + skill.id);
  });
  const [failed] = await run();
  expect(failed.resultJson).toContain('interrupted beta');
  const data = db.prepare("SELECT data_json FROM ingest_checkpoints WHERE kind = 'cited-sources'").pluck().get();
  expect(JSON.parse(String(data)).list).toEqual([expect.objectContaining({
    url, citedBy: ['alpha', 'beta'], fallbackContent: quote('alpha') + '\n\n' + quote('beta'),
  })]);
  interrupt = false;
  expect(requeueJob(failed.id)).toBe(true);
  model.mockClear();
  const [job] = await run();
  expect(job, job.resultJson ?? '').toMatchObject({ status: 'completed', attemptCount: 2 });
  expect(model.mock.calls.map(([{ input }]) => input.slug)).toEqual(['beta']);
  const file = db.prepare("SELECT filename FROM sources WHERE filename LIKE 'web-%'").pluck().get();
  const path = 'raw/' + subject.slug + '/' + file;
  const snapshot = readFileSync(join(vault, path), 'utf8');
  expect(snapshot).toBe('# 共享网页\n\nSource: ' + url + '\n\n' + quote('alpha'));
  expect(execFileSync('git', ['show', 'HEAD:' + path], { cwd: vault, encoding: 'utf8' })).toBe(snapshot);
});

it.each(['off', 'standard'] as const)('快页先核查、慢页写作失败，续传增强设为 %s 只导入采用稿的来源', async level => {
  const { subject, db, run, vault } = await setup(['shared']);
  const { setAugmentationLevel } = await import('../../db/repos/subjects-repo');
  const { requeueJob } = await import('../../db/repos/jobs-repo');
  const url = 'https://example.org/verified';
  web.enabled = true;
  web.search.mockResolvedValue([{ url, title: '网页证据', snippet: '证据摘录' }]);
  let interrupt = true;
  model.mockImplementation(async ({ skill, input }) => {
    if (skill.id === 'ingest-planner') return { output: { plan: {
      pages: ['fast', 'slow'].map(slug => ({ slug, title: slug, sourceRefs: [] })),
    } } };
    if (skill.id === 'ingest-writer') {
      if (input.slug === 'slow' && interrupt) {
        await vi.waitFor(() => expect(db.prepare(
          "SELECT 1 FROM ingest_checkpoints WHERE kind = 'verifier-page' AND key = 'fast'",
        ).pluck().get()).toBe(1));
        throw new Error('slow page failed');
      }
      return { output: input.slug + ' 初稿' };
    }
    if (skill.id === 'ingest-enricher') return { output: { action: 'create', path: input.slug, content: input.draftContent } };
    if (skill.id === 'ingest-verifier-triage') return { output: {
      doubtfulClaims: input.slug === 'fast' ? [{ excerpt: '初稿', reason: '验证', query: '资料' }] : [],
    } };
    if (skill.id === 'ingest-verifier-apply') return { output: { content: input.content + '\n\n[证据](' + url + ')' } };
    throw new Error('Unexpected skill ' + skill.id);
  });
  const [failed] = await run();
  expect(failed.status).toBe('failed');
  expect(failed.resultJson).toContain('slow page failed');
  expect(db.prepare("SELECT data_json FROM ingest_checkpoints WHERE kind = 'cited-sources'").pluck().get()).toContain(url);
  expect(web.extract).not.toHaveBeenCalled();
  interrupt = false;
  setAugmentationLevel(subject.id, level);
  expect(requeueJob(failed.id)).toBe(true);
  model.mockClear();
  const [job] = await run();
  expect(job, job.resultJson ?? '').toMatchObject({ status: 'completed', attemptCount: 2 });
  expect(model.mock.calls.map(([{ input }]) => input.slug)).not.toContain('fast');
  const verified = level !== 'off';
  const article = readFileSync(join(vault, 'wiki', subject.slug, 'fast.md'), 'utf8');
  expect(article).toContain('fast 初稿');
  expect(article.includes(url)).toBe(verified);
  expect(web.search).toHaveBeenCalledOnce();
  const sourceCount = db.prepare('SELECT COUNT(*) FROM sources').pluck().get();
  const links = db.prepare('SELECT COUNT(*) FROM page_sources WHERE page_slug = ?').pluck();
  expect({ requests: web.extract.mock.calls, sourceCount, fast: links.get('fast'), slow: links.get('slow') })
    .toEqual(verified
      ? { requests: [[[url]]], sourceCount: 2, fast: 2, slow: 1 }
      : { requests: [], sourceCount: 1, fast: 1, slow: 1 });
});

it('两个同主题任务同时提交，Wiki、Git、清单和来源各自完整，重算元页不重复调用模型', async () => {
  const names = ['alpha', 'beta'];
  const { subject, queued, vault, run, getJobEvents, db } = await setup(names);
  // 两次首次提交均已读到空元页后才放行，强制复现准备完成与取得跨进程锁之间的冲突。
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  beforeCommit.mockImplementationOnce(() => wait).mockImplementationOnce(async () => open());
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

  const jobs = await run();
  expect(jobs.map(j => j.status), JSON.stringify(jobs.map(j => j.resultJson))).toEqual(['completed', 'completed']);
  expect(beforeCommit).toHaveBeenCalledTimes(3);
  expect(model).toHaveBeenCalledTimes(8);
  expect(summaries).toHaveBeenCalledTimes(2);
  expect(sort).toHaveBeenCalledTimes(2);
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

it.each(['临时路线摘要回滚', '只改正文', '只改路线摘要', '持锁前改路线摘要'])('排序期间%s，只用已提交的旧页并保留最新相对顺序', async change => {
  const { run, subject, vault, db } = await setup(['alpha']);
  const { indexTouchedPages } = await import('../../wiki/indexer');
  const { buildReadingPathEntry } = await import('../../reading-path/store');
  const { commitVaultChanges } = await import('../../git/git-service');
  const pages = ['a', 'b'];
  const file = (slug: string) => 'wiki/' + subject.slug + '/' + slug + '.md';
  const content = (slug: string, note: string, body: string) =>
    '---\ntitle: ' + slug + '\nsummary: 摘要\npathSummary: ' + note + '\n---\n\n' + body;
  mkdirSync(join(vault, 'wiki', subject.slug), { recursive: true });
  for (const slug of pages) writeFileSync(join(vault, file(slug)), content(slug, '已提交', '正文'));
  indexTouchedPages(subject.id, pages);
  const order = buildReadingPathEntry(subject.slug, pages, false);
  mkdirSync(join(vault, '.llm-wiki/reading-path', subject.slug), { recursive: true });
  writeFileSync(join(vault, order.path), order.content!);
  const head = await commitVaultChanges('seed', [...pages.map(file), order.path]);
  const update = async () => {
    const raw = change === '只改正文' ? content('a', '已提交', '新正文') : content('a', '新路线摘要', '正文');
    writeFileSync(join(vault, file('a')), raw);
    indexTouchedPages(subject.id, ['a']);
    await commitVaultChanges('update', [file('a')]);
  };
  if (change === '临时路线摘要回滚') summaries.mockImplementationOnce(async () => {
    const entry = { action: 'update', path: file('a'), content: content('a', '临时稿', '正文') };
    db.prepare(`INSERT INTO operations(id,job_id,subject_id,pre_head,changeset_json,status)
      VALUES('temporary','other',?,?,?,'pending')`).run(subject.id, head, JSON.stringify([entry]));
    writeFileSync(join(vault, entry.path), entry.content);
    return new Map();
  });
  if (change === '持锁前改路线摘要') beforeCommit.mockImplementationOnce(update);
  sort.mockImplementationOnce(async () => {
    if (change === '只改正文' || change === '只改路线摘要') await update();
    return { order: ['b', 'alpha', 'a'], mode: 'full', warnings: [] };
  });
  model.mockImplementation(async ({ skill, input }) => {
    if (skill.id === 'ingest-planner') return { output: { plan: { pages: [{ slug: 'alpha', title: 'Alpha', sourceRefs: [] }] } } };
    if (skill.id === 'ingest-writer') return { output: '新增正文' };
    if (skill.id === 'ingest-enricher') return { output: { action: 'create', path: file('alpha'), content: input.draftContent } };
    if (skill.id === 'ingest-verifier') return { output: { edits: [] } };
    throw new Error('Unexpected skill ' + skill.id);
  });
  const [job] = await run();
  expect(job.status, job.resultJson ?? '').toBe('completed');
  expect(sort).toHaveBeenCalledOnce();
  expect(sort.mock.calls[0][0].pages).toContainEqual(expect.objectContaining({ slug: 'a', pathSummary: '已提交' }));
  expect(model).toHaveBeenCalledTimes(4);
  const latest: string[] = JSON.parse(readFileSync(join(vault, order.path), 'utf8')).order;
  expect(latest).toHaveLength(3);
  expect(latest).toContain('alpha');
  if (change !== '临时路线摘要回滚') expect(latest.filter(slug => slug !== 'alpha')).toEqual(pages);
  if (change === '持锁前改路线摘要') expect(beforeCommit).toHaveBeenCalledTimes(2);
});

it.each(['标题', '摘要', '阅读顺序'])('写入目录前复查%s，混合快照只重算元页', async changed => {
  const { subject, vault, db, run } = await setup(['alpha']);
  const { indexTouchedPages } = await import('../../wiki/indexer');
  const { buildReadingPathEntry } = await import('../../reading-path/store');
  const dir = join(vault, 'wiki', subject.slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'prior.md'), '---\ntitle: 新标题\nsummary: 新摘要\n---\n\n已有正文');
  writeFileSync(join(dir, 'index.md'), '[[prior|新标题]] — 新摘要\n');
  indexTouchedPages(subject.id, ['prior', 'index']);
  const orderDir = join(vault, '.llm-wiki/reading-path', subject.slug);
  mkdirSync(orderDir, { recursive: true });
  const orderPath = join(orderDir, 'order.json');
  const writeOrder = (order: string[]) => writeFileSync(orderPath, buildReadingPathEntry(subject.slug, order, true).content!);
  writeOrder(['prior', 'alpha']);
  // 并发发布先更新文件、再完成索引。另一采集在两者之间读到新目录和旧数据库。
  if (changed === '标题') db.prepare("UPDATE pages SET title = '旧标题' WHERE slug = 'prior'").run();
  if (changed === '摘要') db.prepare("UPDATE pages SET summary = '旧摘要' WHERE slug = 'prior'").run();
  beforeCommit.mockImplementationOnce(async () => {
    if (changed === '阅读顺序') writeOrder(['prior']);
    else indexTouchedPages(subject.id, ['prior']);
  });
  model.mockImplementation(async ({ skill, input }) => {
    if (skill.id === 'ingest-planner') return { output: { plan: { pages: [{
      slug: 'alpha', title: '新页', sourceRefs: [{ sourceId: input.sources[0].sourceId, chunkIds: [input.chunkRefs[0].id] }],
    }] } } };
    if (skill.id === 'ingest-writer') return { output: '初稿' };
    if (skill.id === 'ingest-enricher') return { output: { action: 'create', path: input.slug, content: input.draftContent } };
    if (skill.id === 'ingest-verifier') return { output: { edits: [] } };
    throw new Error('Unexpected skill ' + skill.id);
  });
  const [job] = await run();
  expect(job.status, job.resultJson ?? '').toBe('completed');
  expect(readFileSync(join(dir, 'index.md'), 'utf8')).toContain('[[prior|新标题]] — 新摘要');
  expect(JSON.parse(readFileSync(orderPath, 'utf8')).order).toEqual(['prior', 'alpha']);
  expect(beforeCommit).toHaveBeenCalledTimes(2);
  expect(model).toHaveBeenCalledTimes(4);
  expect(sort).toHaveBeenCalledTimes(1);
  expect(db.prepare('SELECT status FROM operations').all()).toEqual([{ status: 'applied' }]);
});

it('三任务都先计划共享页，每任务只有一个名额时，其余两篇仍能先核查，后写者读取上次提交', async () => {
  const names = ['alpha', 'beta', 'gamma'];
  const { run, subject, vault, db, getJobEvents } = await setup(names, 1);
  const previous: (string | undefined)[] = [];
  const verified: string[] = [];
  const sources: string[] = [];
  let release!: () => void;
  const twoDone = new Promise<void>(resolve => { release = resolve; });
  model.mockImplementation(async ({ skill, input }) => {
    if (skill.id === 'ingest-planner') {
      const { filename, sourceId } = input.sources[0];
      const sourceRefs = [{ sourceId, chunkIds: [input.chunkRefs[0].id] }];
      return { output: { plan: { pages: ['shared', filename.split('.')[0]].map(slug => ({
        slug, title: slug === 'shared' ? '共享标题 ' + filename : slug, summary: slug + ' 摘要', sourceRefs,
      })) } } };
    }
    if (skill.id === 'ingest-writer') {
      const note = input.relevantChunks[0].text;
      if (input.slug !== 'shared') return { output: note };
      previous.push(input.existingPageContent);
      sources.push(note);
      if (previous.length === 1) await twoDone;
      return { output: (input.existingPageContent || '') + '\n\n' + note };
    }
    if (skill.id === 'ingest-enricher') return { output: {
      action: input.existingPages.some((p: { slug: string }) => p.slug === input.slug) ? 'update' : 'create',
      path: input.slug, content: input.draftContent + '\n\n增强',
    } };
    if (skill.id === 'ingest-verifier') {
      verified.push(input.slug);
      if (verified.length === 2) release();
      return { output: { edits: [] } };
    }
    throw new Error('Unexpected skill ' + skill.id);
  });
  const jobs = await run();
  expect(jobs.map(j => j.status), JSON.stringify(jobs.map(j => j.resultJson))).toEqual(names.map(() => 'completed'));
  expect(verified.slice(0, 2)).not.toContain('shared');
  expect(jobs.flatMap(j => getJobEvents(j.id)).filter(e => e.type === 'ingest:waiting-page')).toHaveLength(2);
  expect(previous).toHaveLength(3);
  expect(previous[0]).toBeUndefined();
  expect(previous[1]).toContain(sources[0]);
  expect(previous[2]).toContain(sources[0]);
  expect(previous[2]).toContain(sources[1]);
  const content = readFileSync(join(vault, 'wiki', subject.slug, 'shared.md'), 'utf8');
  for (const name of names) expect(content.split('原始内容 ' + name)).toHaveLength(2);
  // 后续两份计划都提出不同标题。实际采用的是第一份，目录和排序输入必须和最终稿一致。
  const { parseFrontmatter } = await import('../../wiki/frontmatter');
  const { title, summary } = parseFrontmatter(content).data;
  expect(title).toBe('共享标题 ' + sources[0].replace('原始内容 ', '') + '.txt');
  expect(summary).toBe('shared 摘要');
  const index = readFileSync(join(vault, 'wiki', subject.slug, 'index.md'), 'utf8');
  expect(index).toContain('[[shared|' + title + ']] — ' + summary);
  expect(sort).toHaveBeenCalledTimes(3);
  for (const [input] of sort.mock.calls) {
    expect(input.pages.find(page => page.slug === 'shared')).toMatchObject({ title, summary });
  }
  expect(db.prepare("SELECT * FROM page_sources WHERE page_slug='shared'").all()).toHaveLength(3);
  expect(db.prepare('SELECT * FROM ingest_checkpoints').all()).toEqual([]);
}, 12000);

it('按页衔接时旧版自检只返回 content，首稿与同页增补仍实际提交', async () => {
  const { run, subject, vault, db } = await setup(['first', 'second'], 2);
  model.mockImplementation(async ({ skill, input }) => {
    if (skill.id === 'ingest-planner') return { output: { plan: { pages: [{
      slug: 'shared', title: '共享页', sourceRefs: [{ sourceId: input.sources[0].sourceId, chunkIds: [input.chunkRefs[0].id] }],
    }] } } };
    if (skill.id === 'ingest-writer') return { output: (input.existingPageContent || '') + '\n\n' + input.relevantChunks[0].text };
    if (skill.id === 'ingest-enricher') return { output: {
      action: input.existingPages.length ? 'update' : 'create',
      path: input.slug, content: input.draftContent + '\n\n增强',
    } };
    if (skill.id === 'ingest-verifier') return { output: { content: input.content + '\n\n自检完成' } };
    throw new Error('Unexpected skill ' + skill.id);
  });
  const jobs = await run();
  expect(jobs.map(job => job.status)).toEqual(['completed', 'completed']);
  const results = jobs.map(job => JSON.parse(job.resultJson!));
  expect(results.flatMap(result => result.pagesCreated).filter(slug => slug === 'shared')).toHaveLength(1);
  expect(results.flatMap(result => result.pagesUpdated).filter(slug => slug === 'shared')).toHaveLength(1);
  const file = 'wiki/' + subject.slug + '/shared.md';
  const article = readFileSync(join(vault, file), 'utf8');
  expect(article).toContain('原始内容 first');
  expect(article).toContain('原始内容 second');
  expect(article.match(/自检完成/g)).toHaveLength(2);
  expect(execFileSync('git', ['show', 'HEAD:' + file], { cwd: vault, encoding: 'utf8' })).toBe(article);
  expect(db.prepare("SELECT source_id FROM page_sources WHERE page_slug='shared'").all()).toHaveLength(2);
}, 12000);

it.each(['url', 'raw'] as const)('长文 %s 规划失败后，仅可复用分块摘要时允许普通重试', async kind => {
  const { run, db, getJobEvents } = await setup(['long'], 2, kind);
  const loader = await import('../../sources/source-loader');
  const cleanText = Array.from({ length: 600 }, (_, i) => i + ' 分块内容' + '独立段落测试。'.repeat(14)).join('\n\n');
  const load = vi.spyOn(loader, 'loadSourceForIngest').mockResolvedValue({ kind, cleanText });
  let plans = 0;
  let summaries = 0;
  model.mockImplementation(async ({ skill }) => {
    if (skill.id === 'ingest-chunk-summarizer') {
      summaries++;
      return { output: { summary: '已完成的摘要' } };
    }
    if (skill.id === 'ingest-planner') return { output: { plan: { pages: ++plans === 1 ? [{ slug: 'log' }] : [] } } };
    throw new Error('Unexpected skill ' + skill.id);
  });
  const [job] = await run();
  expect(job.status, job.resultJson ?? '').toBe('failed');
  expect(plans).toBe(1);
  const initial = summaries;
  expect(initial).toBeGreaterThan(1);
  expect(getJobEvents(job.id).some(e => e.type === 'job:retrying')).toBe(false);
  const count = () => db.prepare("SELECT key FROM ingest_checkpoints WHERE job_id=? AND kind='chunk-summary'").all(job.id).length;
  expect(count()).toBe(initial);
  const { NextRequest } = await import('next/server');
  const { POST } = await import('@/app/api/jobs/[id]/retry/route');
  const retry = (allowRestart = false) => POST(new NextRequest('http://localhost/api/jobs/' + job.id + '/retry', {
    method: 'POST', body: JSON.stringify({ allowRestart }),
  }), { params: Promise.resolve({ id: job.id }) });
  const response = await retry();
  if (kind === 'url') {
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'restart-required' });
    expect(JSON.parse(job.resultJson!).error.code).toBe('ingest-invalid-plan');
    expect(load).toHaveBeenCalledTimes(1);
    expect(count()).toBe(initial);
    expect((await retry(true)).status).toBe(202);
    expect(count()).toBe(0);
  } else {
    expect(response.status).toBe(202);
    expect(count()).toBe(initial);
  }
  const [done] = await run();
  expect(done.status, done.resultJson ?? '').toBe('completed');
  expect(plans).toBe(2);
  expect(summaries).toBe(kind === 'url' ? 2 * initial : initial);
  expect(count()).toBe(0);
});

it.each([['log'], ['index'], ['Apple_II'], ['duplicate', 'duplicate'], ['a'.repeat(253)], ['长'.repeat(86) + '/page']])(
  '无效计划 %s 不存断点、不自动重试，明确从头采集后可以重新规划', async (...slugs) => {
    const { run, db, getJobEvents } = await setup(['alpha']);
    model.mockImplementationOnce(async () => ({ output: { plan: { pages: slugs.map(slug => ({ slug })) } } }));
    const [job] = await run();
    expect(job).toMatchObject({ status: 'failed', attemptCount: 1 });
    expect(db.prepare('SELECT kind FROM ingest_checkpoints').all()).toEqual([]);
    expect(JSON.parse(job.resultJson!).error.code).toBe('ingest-invalid-plan');
    expect(getJobEvents(job.id).some(e => e.type === 'job:retrying')).toBe(false);
    expect(model).toHaveBeenCalledTimes(1);
    const { NextRequest } = await import('next/server');
    const { POST } = await import('@/app/api/jobs/[id]/retry/route');
    const retry = (allowRestart: boolean) => POST(new NextRequest('http://localhost/api/jobs/' + job.id + '/retry', {
      method: 'POST', body: JSON.stringify({ allowRestart }),
    }), { params: Promise.resolve({ id: job.id }) });
    expect((await retry(false)).status).toBe(409);
    expect((await retry(true)).status).toBe(202);
    model.mockImplementation(async ({ skill, input }) => {
      if (skill.id === 'ingest-planner') return { output: { plan: { pages: [{
        slug: 'valid', title: '有效计划', sourceRefs: [{ sourceId: input.sources[0].sourceId, chunkIds: [input.chunkRefs[0].id] }],
      }] } } };
      if (skill.id === 'ingest-writer') return { output: '新稿' };
      if (skill.id === 'ingest-enricher') return { output: { action: 'create', path: input.slug, content: input.draftContent } };
      if (skill.id === 'ingest-verifier') return { output: { edits: [] } };
      throw new Error('Unexpected skill ' + skill.id);
    });
    expect((await run())[0]).toMatchObject({ status: 'completed', attemptCount: 2 });
    expect(model.mock.calls.filter(([call]) => call.skill.id === 'ingest-planner')).toHaveLength(2);
  },
);

it.each(['写作前', '排序前', '保存来源前'])('%s遇到待回滚的临时稿，既不交给模型也不误报冲突', async stage => {
  const { run, subject, vault, db } = await setup(['alpha']);
  const { getVaultHead } = await import('../../git/git-service');
  const target = 'wiki/' + subject.slug + '/alpha.md';
  const head = await getVaultHead();
  function interrupt() {
    const entries = [{ action: 'create', path: target, content: '未提交的临时稿' }];
    db.prepare(`INSERT INTO operations(id,job_id,subject_id,pre_head,changeset_json,status)
      VALUES('temporary', 'other', ?, ?, ?, 'pending')`).run(subject.id, head, JSON.stringify(entries));
    mkdirSync(join(vault, 'wiki', subject.slug), { recursive: true });
    writeFileSync(join(vault, target), entries[0].content);
  }
  if (stage === '保存来源前') sort.mockImplementationOnce(async ({ pages }) => {
    interrupt();
    return { order: pages.map(p => p.slug), warnings: [] };
  });
  model.mockImplementation(async ({ skill, input, ctx }) => {
    if (skill.id === 'ingest-planner') {
      if (stage === '写作前') interrupt();
      return { output: { plan: { pages: [{ slug: 'alpha', title: 'Alpha', sourceRefs: [] }] } } };
    }
    if (skill.id === 'ingest-writer') return { output: '目标正文' };
    if (skill.id === 'ingest-enricher') return { output: { action: 'create', path: target, content: input.draftContent } };
    if (skill.id === 'ingest-verifier') {
      if (stage === '排序前') interrupt();
      const url = 'https://example.org/reference';
      if (stage === '保存来源前') ctx.citedSources.set(url, {
        url, title: 'Example', fallbackContent: 'source text', citedBy: ['alpha'], provider: 'brave',
      });
      return { output: { edits: [] } };
    }
    throw new Error('Unexpected skill ' + skill.id);
  });
  const [job] = await run();
  const writer = model.mock.calls.find(([args]) => args.skill.id === 'ingest-writer');
  expect(writer?.[0].input.existingPageContent).toBeUndefined();
  expect(job, job.resultJson ?? '').toMatchObject({ status: 'completed', attemptCount: 1 });
  expect(model).toHaveBeenCalledTimes(4);
  expect(db.prepare("SELECT status FROM operations WHERE id='temporary'").pluck().get()).toBe('rolled-back');
  expect(readFileSync(join(vault, target), 'utf8')).toContain('目标正文');
  if (stage === '保存来源前') expect(db.prepare("SELECT 1 FROM page_sources WHERE page_slug = 'alpha'").all()).toHaveLength(2);
});

it('取得发布锁前出现另一份正文时终止整个任务，重领旧断点也不调用模型', async () => {
  const { run, subject, vault, db, getJobEvents } = await setup(['alpha']);
  const slug = 'timeout-429';
  const path = join(vault, 'wiki', subject.slug);
  mkdirSync(path, { recursive: true });
  const page = join(path, slug + '.md');
  beforeCommit.mockImplementationOnce(async () => { writeFileSync(page, '另一任务的正文'); });
  model.mockImplementation(async ({ skill, input }) => {
    if (skill.id === 'ingest-planner') return { output: { plan: { pages: [{
      slug, title: '冲突', sourceRefs: [{ sourceId: input.sources[0].sourceId, chunkIds: [input.chunkRefs[0].id] }],
    }] } } };
    if (skill.id === 'ingest-writer') return { output: '不应发布的旧稿' };
    if (skill.id === 'ingest-enricher') return { output: { action: 'create', path: slug, content: input.draftContent } };
    if (skill.id === 'ingest-verifier') return { output: { edits: [] } };
    throw new Error('Unexpected skill ' + skill.id);
  });
  const [job] = await run();
  expect(job).toMatchObject({ status: 'failed', attemptCount: 1 });
  expect(JSON.parse(job.resultJson!).error).toMatchObject({ code: 'ingest-page-changed', message: expect.stringContaining('请重新采集') });
  expect(getJobEvents(job.id).some(e => e.type === 'job:retrying')).toBe(false);
  expect(db.prepare('SELECT * FROM operations').all()).toEqual([]);
  expect(db.prepare('SELECT * FROM page_sources').all()).toEqual([]);
  const { requeueJob } = await import('../../db/repos/jobs-repo');
  expect(requeueJob(job.id)).toBe(true);
  vi.clearAllMocks();
  expect((await run())[0]).toMatchObject({ status: 'failed', attemptCount: 2 });
  expect(model).not.toHaveBeenCalled();
  expect(summaries).not.toHaveBeenCalled();
  expect(sort).not.toHaveBeenCalled();
  expect(readFileSync(page, 'utf8')).toBe('另一任务的正文');
}, 12000);
