import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Job } from '@/lib/contracts';
import { fetchedTextHash } from '../../sources/preview-version';

vi.mock('../../git/git-service', () => ({
  listTrackedVaultFiles: vi.fn(async () => []),
  commitVaultChanges: vi.fn(async () => 'sha'),
}));

let dir: string;
let previousDb: string | undefined;
let previousVault: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'research-import-service-'));
  previousDb = process.env.DATABASE_PATH;
  previousVault = process.env.VAULT_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  process.env.VAULT_PATH = join(dir, 'vault');
  vi.resetModules();
});

afterEach(() => {
  process.env.DATABASE_PATH = previousDb;
  process.env.VAULT_PATH = previousVault;
  rmSync(dir, { recursive: true, force: true });
});

/** findings 发起的 run：真实 research job + remediationContext，用于校验下游 job 的继承。 */
interface RemediationOriginOptions {
  lintJobId: string;
  findingIds?: string[];
}

async function setup(
  urls = ['https://example.com/a'],
  remediation?: RemediationOriginOptions,
) {
  const subjectsRepo = await import('../../db/repos/subjects-repo');
  const provenance = await import('../research-provenance');
  const repo = await import('../../db/repos/research-provenance-repo');
  const queue = await import('../../jobs/queue');
  const findingIdentity = await import('../finding-identity');
  const subject = subjectsRepo.getBySlug('general')!;
  const candidates = provenance.prepareResearchCandidates(urls.map((url, index) => ({
    url,
    title: `Candidate ${index + 1}`,
    snippet: `snippet ${index + 1}`,
    score: 3 as const,
    reason: null,
  })));
  const snapshot = {
    type: 'coverage-gap' as const,
    severity: 'warning' as const,
    pageSlug: 'coverage-gap-page',
    description: 'Needs sources',
    suggestedFix: null,
    subjectSlug: subject.slug,
  };
  const findingId = findingIdentity.findingId({ ...snapshot, subjectId: subject.id });
  const remediationContext = remediation
    ? {
        lintJobId: remediation.lintJobId,
        findingIds: remediation.findingIds ?? [findingId],
        action: 'research' as const,
      }
    : undefined;
  const researchJobId = remediationContext
    ? queue.enqueue('research', { subjectId: subject.id, remediationContext }, subject.id).id
    : 'research-job';
  const stored = repo.persistResearchRun({
    subjectId: subject.id,
    researchJobId,
    origin: remediationContext ? 'findings' : 'topic',
    lintJobId: remediation?.lintJobId ?? null,
    topic: remediationContext ? null : 'topic',
    topics: ['topic'],
    queries: ['query'],
    findings: remediationContext ? [{ findingId, snapshot }] : [],
    candidates,
  });
  const approved = repo.approveResearchRunAtomic({
    runId: stored.run.id,
    subjectId: subject.id,
    candidateIds: stored.candidates.map((candidate) => candidate.id),
    expectedVersion: 1,
    idempotencyKey: 'approve-import',
  });
  const coordinator = queue.claim('research-import')!;
  expect(coordinator.id).toBe(approved.coordinatorJobId);
  return {
    subject,
    repo,
    queue,
    stored: approved.stored,
    coordinator,
    researchJobId,
    findingId,
    ...(remediationContext ? { remediationContext } : {}),
  };
}

function htmlFetch(failUrls: string[] = []) {
  return vi.fn(async (url: string) => {
    if (failUrls.includes(url)) throw new Error('Fetch failed: HTTP 404');
    return {
      filename: 'candidate.html',
      content: `<title>Title of ${url}</title><meta name="description" content="Desc"><p>正文 ${url}</p>`,
    };
  });
}

function countIngestJobs(sqlite: { prepare: (sql: string) => { get: () => unknown } }): number {
  return (sqlite.prepare("SELECT count(*) AS count FROM jobs WHERE type = 'ingest'").get() as { count: number }).count;
}

describe('runResearchImportJob（取文阶段）', () => {
  it('长网页完整入库后才允许采集，阅读有界且保留末尾事实的来源', async () => {
    const { subject, coordinator } = await setup(['https://example.com/long']);
    const { runResearchImportJob } = await import('../research-import-service');
    const { readUrlSourceReaderContent, readUrlSourceIngestText, readSourceDocuments } = await import('../../sources/source-reader');
    const { getSource } = await import('../../db/repos/sources-repo');
    const prefix = 'evidence '.repeat(13_333) + '09';
    const text = prefix + '🧮 末行数值 0.00471';
    const result = await runResearchImportJob(coordinator, vi.fn(), {
      fetchUrlSource: async () => ({ filename: 'long.html', content: '<p>' + text + '</p>' }),
    });
    expect(result.deliveries[0].status).toBe('fetched');
    const id = result.deliveries[0].sourceId!;
    expect(readUrlSourceReaderContent(id)).toEqual({ text: prefix, truncated: true });
    expect(readUrlSourceIngestText(id)).toBe(text);
    const source = getSource(id)!;
    expect(source.metadataJson).not.toContain('末行数值');
    expect(readSourceDocuments(subject, [source])[0]).toMatchObject({ text: prefix, readerTextTruncated: true });
  });

  it('按采集并发限制抓取，慢网页不阻塞其余候选，全部完成后才开放确认', async () => {
    const urls = ['a', 'b', 'c', 'd'].map(slug => 'https://example.com/' + slug);
    const { subject, repo, stored, coordinator } = await setup(urls);
    const { setIngestConcurrency } = await import('../../db/repos/settings-repo');
    const { runResearchImportJob } = await import('../research-import-service');
    const { readUrlSourceReaderContent } = await import('../../sources/source-reader');
    setIngestConcurrency(2);
    let release!: () => void;
    const slow = new Promise<void>(resolve => { release = resolve; });
    let peak = 0;
    let active = 0;
    const started: string[] = [];
    const fetch = htmlFetch();
    const pending = runResearchImportJob(coordinator, vi.fn(), {
      fetchUrlSource: async url => {
        started.push(url);
        peak = Math.max(peak, ++active);
        if (started.length === 1) await slow;
        const result = await fetch(url);
        active--;
        return result;
      },
    });
    try {
      await vi.waitFor(() => expect(started).toHaveLength(4), { interval: 10, timeout: 1000 });
      expect(peak).toBe(2);
      expect(repo.findResearchRunById(stored.run.id, subject.id)!.run.status).toBe('importing');
    } finally {
      release();
      await pending;
    }
    const result = await pending;
    expect(result.deliveries.map(row => row.candidateId)).toEqual(stored.deliveries.map(row => row.candidateId));
    expect(repo.findResearchRunById(stored.run.id, subject.id)!.run.status).toBe('awaiting-ingest');
    result.deliveries.forEach((delivery, i) => {
      expect(readUrlSourceReaderContent(delivery.sourceId!).text).toContain(urls[i]);
    });
  });

  it('并行取文被取消后，迟到的成功或失败都不能更新原文，也不能继续领取', async () => {
    const { queue, subject, repo, stored, coordinator } = await setup(['a', 'b', 'c'].map(i => 'https://example.org/' + i));
    const { runResearchImportJob } = await import('../research-import-service');
    const { readUrlSourceReaderContent } = await import('../../sources/source-reader');
    const { AgentCancelled } = await import('../../agents/runtime/errors');
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    let count = 0;
    const result = runResearchImportJob(coordinator, vi.fn(), { fetchUrlSource: async url => {
      const n = ++count;
      await wait;
      if (n === 1) throw new Error('late error');
      return htmlFetch()(url);
    } });
    await new Promise(resolve => setImmediate(resolve));
    queue.requestCancel(coordinator.id);
    release();
    await expect(result).rejects.toThrow(AgentCancelled);
    expect(count).toBe(2);
    const rows = repo.findResearchRunById(stored.run.id, subject.id)!.deliveries;
    expect(rows.filter(row => row.status === 'pending')).toHaveLength(1);
    expect(rows.filter(row => row.status === 'fetching')).toHaveLength(2);
    for (const row of rows) {
      if (row.sourceId) expect(readUrlSourceReaderContent(row.sourceId).text).toBeFalsy();
    }
  });

  it('抓取失败前候选租约已被接管，旧请求不删除接管者所依赖的原件', async () => {
    const { subject, repo, stored, coordinator } = await setup();
    const { getRawDb } = await import('../../db/client');
    const { getSource } = await import('../../db/repos/sources-repo');
    const { runResearchImportJob } = await import('../research-import-service');
    const { approvalId, candidateId } = stored.deliveries[0];
    let replacement: string | null = null;
    const emit = vi.fn();
    await runResearchImportJob(coordinator, emit, { fetchUrlSource: async () => {
      getRawDb().prepare("UPDATE research_candidate_ingests SET lease_expires_at='2000' WHERE candidate_id=?").run(candidateId);
      replacement = repo.claimResearchDelivery({ approvalId, candidateId })!.claimToken;
      throw new Error('late error');
    } });
    const delivery = repo.findResearchRunById(stored.run.id, subject.id)!.deliveries[0];
    expect(replacement).toBeTruthy();
    expect(delivery).toMatchObject({ status: 'fetching', claimToken: replacement });
    expect(getSource(delivery.sourceId!)).toBeTruthy();
    expect(emit).toHaveBeenCalledWith('research-import:claim-lost', expect.any(String), { candidateId });
  });

  it('同批重取多个需登录候选，授权只送给绑定的来源，其他候选使用各自的请求', async () => {
    const { subject, repo, queue, stored, coordinator } = await setup(['https://a.example.org/doc', 'https://b.example.org/doc']);
    const { runResearchImportJob } = await import('../research-import-service');
    const { UrlAuthenticationRequiredError } = await import('../../sources/url-fetcher');
    const { createSourceAuthGrant } = await import('../../sources/source-auth-grant');
    const { randomUUID } = await import('node:crypto');
    await runResearchImportJob(coordinator, vi.fn(), { fetchUrlSource: async url => {
      throw new UrlAuthenticationRequiredError(401, new URL(url).origin);
    } });
    const run = repo.findResearchRunById(stored.run.id, subject.id)!;
    const bound = run.deliveries[0];
    const jobId = randomUUID();
    const origin = new URL(bound.normalizedUrl).origin;
    const grant = createSourceAuthGrant({ jobId, sourceId: bound.sourceId!, authOrigin: origin, cookie: 'test=1' });
    repo.refetchResearchDeliveriesAtomic({
      runId: stored.run.id, subjectId: subject.id, expectedVersion: run.run.version,
      candidateIds: run.deliveries.map(d => d.candidateId), coordinatorJobId: jobId, sourceAuthGrantId: grant.id,
    });
    const requests = new Map<string, string | undefined>();
    const result = await runResearchImportJob(queue.claim('research-import')!, vi.fn(), {
      fetchUrlSource: async (url, options) => {
        requests.set(url, options?.credentials?.cookie);
        return htmlFetch()(url);
      },
    });
    expect(result.deliveries.map(d => d.status)).toEqual(['fetched', 'fetched']);
    expect(requests).toEqual(new Map([[bound.normalizedUrl, 'test=1'], [run.deliveries[1].normalizedUrl, undefined]]));
  });

  it('候选续租后到删除前再次换手，原子删除仍拒绝旧 token', async () => {
    const { subject, repo, stored, coordinator } = await setup();
    const { getRawDb } = await import('../../db/client');
    const { deleteUnusedSourceAtomic, getSource } = await import('../../db/repos/sources-repo');
    const { runResearchImportJob } = await import('../research-import-service');
    let removed: boolean | undefined;
    await runResearchImportJob(coordinator, vi.fn(), { fetchUrlSource: async url => {
      const current = repo.findResearchRunById(stored.run.id, subject.id)!.deliveries[0];
      getRawDb().prepare("UPDATE research_candidate_ingests SET lease_expires_at='2000' WHERE candidate_id=?").run(current.candidateId);
      repo.claimResearchDelivery(current);
      removed = deleteUnusedSourceAtomic({
        sourceId: current.sourceId!, subjectId: subject.id, exceptJobId: coordinator.id,
        attempt: coordinator.attemptCount, researchClaimToken: current.claimToken!,
      });
      return htmlFetch()(url);
    } });
    expect(removed).toBe(false);
    const row = repo.findResearchRunById(stored.run.id, subject.id)!.deliveries[0];
    expect(getSource(row.sourceId!)).toBeTruthy();
  });

  it('删除来源后在等锁清理期间取消，失败候选可重取，已取回的候选不变', async () => {
    const urls = ['https://example.com/good', 'https://example.com/bad'];
    const { subject, repo, queue, stored, coordinator } = await setup(urls);
    const { getSource } = await import('../../db/repos/sources-repo');
    const { acquireVaultLock } = await import('../../wiki/vault-mutex');
    const { runResearchImportJob } = await import('../research-import-service');
    const { reconcileResearchRun } = await import('../research-provenance-reconciler');
    const { AgentCancelled } = await import('../../agents/runtime/errors');
    const current = () => repo.findResearchRunById(stored.run.id, subject.id)!;
    let removedId: string | null = null;
    const release = await acquireVaultLock();
    const pending = runResearchImportJob(coordinator, vi.fn(), {
      fetchUrlSource: async url => {
        if (url === urls[0]) return htmlFetch()(url);
        removedId = current().deliveries[1].sourceId;
        throw new Error('HTTP 404');
      },
    });
    try {
      await vi.waitFor(() => {
        expect(removedId).toBeTruthy();
        expect(getSource(removedId!)).toBeFalsy();
        expect(current().deliveries.map(d => d.status)).toEqual(['fetched', 'fetching']);
      });
      expect(queue.requestCancel(coordinator.id)).toBe('cancelled');
      reconcileResearchRun(stored.run.id);
    } finally {
      release();
      await expect(pending).rejects.toThrow(AgentCancelled);
    }
    const { run, deliveries } = current();
    expect(run.status).toBe('awaiting-ingest');
    expect(deliveries[1]).toMatchObject({ status: 'failed', sourceId: null });
    repo.refetchResearchDeliveriesAtomic({
      runId: run.id, subjectId: subject.id, expectedVersion: run.version,
      candidateIds: [deliveries[1].candidateId], coordinatorJobId: 'refetch-after-rollback',
    });
    const fetch = htmlFetch();
    const result = await runResearchImportJob(queue.claim('research-import')!, vi.fn(), { fetchUrlSource: fetch });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(urls[1]);
    expect(result.deliveries.map(d => d.status)).toEqual(['fetched', 'fetched']);
    expect(result.deliveries[0].sourceId).toBe(deliveries[0].sourceId);
    expect(getSource(result.deliveries[1].sourceId!)).toBeTruthy();
  });

  it('逐候选取文：成功篇落 source + reader text 置 fetched，失败篇回滚 source 置 failed；run 停在 awaiting-ingest，零 ingest job', async () => {
    const urls = ['https://example.com/a', 'https://example.com/bad', 'https://example.com/c'];
    const { subject, repo, stored, coordinator } = await setup(urls);
    const service = await import('../research-import-service');
    const sourceReader = await import('../../sources/source-reader');
    const sourcesRepo = await import('../../db/repos/sources-repo');
    const { getRawDb } = await import('../../db/client');
    const fetch = htmlFetch(['https://example.com/bad']);
    const emit = vi.fn();

    const result = await service.runResearchImportJob(coordinator, emit, { fetchUrlSource: fetch });

    expect(fetch).toHaveBeenCalledTimes(3);
    expect(result.deliveries.map((delivery) => delivery.status)).toEqual(['fetched', 'failed', 'fetched']);
    const run = repo.findResearchRunById(stored.run.id, subject.id)!;
    expect(run.run.status).toBe('awaiting-ingest');
    expect(countIngestJobs(getRawDb())).toBe(0);

    const [good, bad, other] = run.deliveries;
    expect(good).toMatchObject({ status: 'fetched', ingestJobId: null, attemptCount: 1 });
    expect(good!.sourceId).toBeTruthy();
    expect(sourceReader.readUrlSourceReaderContent(good!.sourceId!).text).toContain('正文 https://example.com/a');
    const goodSource = sourcesRepo.getSource(good!.sourceId!)!;
    expect(JSON.parse(goodSource.metadataJson)).toMatchObject({
      kind: 'url',
      originUrl: 'https://example.com/a',
      title: 'Title of https://example.com/a',
    });
    expect(existsSync(join(dir, 'vault', 'raw', 'general', goodSource.filename))).toBe(false);

    expect(bad).toMatchObject({ status: 'failed', sourceId: null, ingestJobId: null });
    expect(bad!.errorJson).toContain('404');
    expect(other).toMatchObject({ status: 'fetched' });
    // 失败篇的 source 行已回滚：库里只剩两篇
    expect(getRawDb().prepare('SELECT count(*) AS count FROM sources').get()).toEqual({ count: 2 });
    expect(emit).toHaveBeenCalledWith('research-import:fetched', expect.any(String), expect.objectContaining({ candidateId: stored.candidates[0]!.id }));
    expect(emit).toHaveBeenCalledWith('research-import:awaiting-ingest', expect.any(String), expect.objectContaining({ fetched: 2, failed: 1 }));
  });

  it('重复执行 coordinator：fetched 篇不再 claim、不重复抓取，结果幂等', async () => {
    const { subject, repo, stored, coordinator } = await setup();
    const service = await import('../research-import-service');
    const { getRawDb } = await import('../../db/client');
    const fetch = htmlFetch();

    await service.runResearchImportJob(coordinator, vi.fn(), { fetchUrlSource: fetch });
    await service.runResearchImportJob(coordinator, vi.fn(), { fetchUrlSource: fetch });

    expect(fetch).toHaveBeenCalledTimes(1);
    const sqlite = getRawDb();
    expect(sqlite.prepare('SELECT count(*) AS count FROM sources').get()).toEqual({ count: 1 });
    expect(countIngestJobs(sqlite)).toBe(0);
    expect(repo.findResearchRunById(stored.run.id, subject.id)!.deliveries[0]).toMatchObject({ status: 'fetched' });
    expect(readdirSync(join(dir, 'vault', '.llm-wiki', 'sources', 'general'))).toHaveLength(1);
  });

  it('需要登录的站点：delivery 置 auth-required、source 行保留、错误携带 authOrigin', async () => {
    const { subject, repo, stored, coordinator } = await setup(['https://private.example.com/doc']);
    const service = await import('../research-import-service');
    const { UrlAuthenticationRequiredError } = await import('../../sources/url-fetcher');
    const { getRawDb } = await import('../../db/client');
    const fetch = vi.fn(async () => {
      throw new UrlAuthenticationRequiredError(401, 'https://private.example.com');
    });

    const result = await service.runResearchImportJob(coordinator, vi.fn(), { fetchUrlSource: fetch });

    expect(result.deliveries[0]!.status).toBe('auth-required');
    const run = repo.findResearchRunById(stored.run.id, subject.id)!;
    expect(run.run.status).toBe('awaiting-ingest');
    const delivery = run.deliveries[0]!;
    expect(delivery.sourceId).toBeTruthy();
    expect(JSON.parse(delivery.errorJson!)).toMatchObject({ code: 'url-auth-required', status: 401, authOrigin: 'https://private.example.com' });
    expect(getRawDb().prepare('SELECT count(*) AS count FROM sources').get()).toEqual({ count: 1 });
  });

  it('拒绝未知参数、URL 参数与 job/params Subject 不一致', async () => {
    const { coordinator } = await setup();
    const service = await import('../research-import-service');
    const fetch = vi.fn();
    const base = JSON.parse(coordinator.paramsJson) as Record<string, unknown>;

    for (const params of [
      { ...base, url: 'https://attacker.invalid' },
      { ...base, unexpected: true },
      { ...base, subjectId: 'other-subject' },
      { ...base, candidateIds: 'not-an-array' },
      { ...base, fetchedTextHashes: { invalid: 'not-a-version' } },
    ]) {
      const malformed: Job = { ...coordinator, paramsJson: JSON.stringify(params) };
      await expect(service.runResearchImportJob(malformed, vi.fn(), { fetchUrlSource: fetch }))
        .rejects.toThrow(/params|subject/i);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refetch：只重取指定候选，其余 fetched 不动；带 grant 时凭据交给抓取器；对 fetched 候选拒绝', async () => {
    const urls = ['https://example.com/a', 'https://private.example.com/doc'];
    const { subject, repo, queue, stored, coordinator } = await setup(urls);
    const service = await import('../research-import-service');
    const { UrlAuthenticationRequiredError } = await import('../../sources/url-fetcher');
    const { createSourceAuthGrant } = await import('../../sources/source-auth-grant');
    const { randomUUID } = await import('node:crypto');

    const firstFetch = vi.fn(async (url: string) => {
      if (url.startsWith('https://private')) throw new UrlAuthenticationRequiredError(401, 'https://private.example.com');
      return { filename: 'a.html', content: '<p>正文 a</p>' };
    });
    await service.runResearchImportJob(coordinator, vi.fn(), { fetchUrlSource: firstFetch });
    let run = repo.findResearchRunById(stored.run.id, subject.id)!;
    expect(run.deliveries.map((delivery) => delivery.status)).toEqual(['fetched', 'auth-required']);
    const authDelivery = run.deliveries[1]!;

    // fetched 候选不可 refetch
    expect(() => repo.refetchResearchDeliveriesAtomic({
      runId: stored.run.id,
      subjectId: subject.id,
      candidateIds: [run.deliveries[0]!.candidateId],
      expectedVersion: run.run.version,
      coordinatorJobId: randomUUID(),
    })).toThrow(/not retryable|refetch/i);

    const coordinatorJobId = randomUUID();
    const grant = createSourceAuthGrant({
      jobId: coordinatorJobId,
      sourceId: authDelivery.sourceId!,
      authOrigin: 'https://private.example.com',
      cookie: 'session=abc',
    });
    const refetched = repo.refetchResearchDeliveriesAtomic({
      runId: stored.run.id,
      subjectId: subject.id,
      candidateIds: [authDelivery.candidateId],
      expectedVersion: run.run.version,
      coordinatorJobId,
      sourceAuthGrantId: grant.id,
    });
    expect(refetched.coordinatorJobId).toBe(coordinatorJobId);
    expect(refetched.stored.run.status).toBe('importing');
    expect(refetched.stored.deliveries.map((delivery) => delivery.status)).toEqual(['fetched', 'pending']);
    const newCoordinator = queue.claim('research-import')!;
    expect(newCoordinator.id).toBe(coordinatorJobId);
    expect(JSON.parse(newCoordinator.paramsJson)).toMatchObject({
      runId: stored.run.id,
      approvalId: stored.approval!.id,
      candidateIds: [authDelivery.candidateId],
      sourceAuthGrantId: grant.id,
    });

    const secondFetch = vi.fn(async (_url: string, options?: { credentials?: { cookie?: string; origin: string } }) => {
      expect(options?.credentials).toMatchObject({ cookie: 'session=abc', origin: 'https://private.example.com' });
      return { filename: 'doc.html', content: '<p>private 正文</p>' };
    });
    await service.runResearchImportJob(newCoordinator, vi.fn(), { fetchUrlSource: secondFetch });

    expect(secondFetch).toHaveBeenCalledTimes(1);
    run = repo.findResearchRunById(stored.run.id, subject.id)!;
    expect(run.run.status).toBe('awaiting-ingest');
    expect(run.deliveries.map((delivery) => delivery.status)).toEqual(['fetched', 'fetched']);
    // 复用同一 source 行，不重复建 source
    expect(run.deliveries[1]!.sourceId).toBe(authDelivery.sourceId);
    expect(JSON.parse(queue.get(newCoordinator.id)!.paramsJson).fetchedTextHashes).toEqual({
      [run.deliveries[0].sourceId!]: fetchedTextHash('正文 a'),
      [authDelivery.sourceId!]: fetchedTextHash('private 正文'),
    });
  });

  it('source 落库失败时不留 source/sidecar，delivery 终结为 failed；一篇都没取到则不停 awaiting-ingest，由 reconciler 终结为 failed', async () => {
    const { subject, repo, stored, coordinator } = await setup();
    const service = await import('../research-import-service');
    const { getRawDb } = await import('../../db/client');
    const sqlite = getRawDb();
    sqlite.exec(`
      CREATE TRIGGER fail_source_insert
      BEFORE INSERT ON sources
      BEGIN SELECT RAISE(ABORT, 'source insert failed'); END
    `);
    const fetch = htmlFetch();

    const result = await service.runResearchImportJob(coordinator, vi.fn(), { fetchUrlSource: fetch });

    expect(result.deliveries).toEqual([expect.objectContaining({ status: 'failed' })]);
    expect(sqlite.prepare('SELECT count(*) AS count FROM sources').get()).toEqual({ count: 0 });
    expect(repo.findResearchRunById(stored.run.id, subject.id)!.run.status).toBe('importing');
    sqlite.prepare(`UPDATE jobs SET status = 'completed' WHERE id = ?`).run(coordinator.id);
    const reconciler = await import('../research-provenance-reconciler');
    reconciler.reconcileResearchRun(stored.run.id);
    expect(repo.findResearchRunById(stored.run.id, subject.id)!.run.status).toBe('failed');
    const sidecarDir = join(dir, 'vault', '.llm-wiki', 'sources', 'general');
    expect(existsSync(sidecarDir) ? readdirSync(sidecarDir) : []).toEqual([]);
  });

  it('reconciler：coordinator 中途失败、delivery 已全部离开 pending/fetching 且尚无 ingest job → run 收敛到 awaiting-ingest', async () => {
    const { subject, repo, stored, coordinator } = await setup(['https://example.com/a', 'https://example.com/b']);
    const service = await import('../research-import-service');
    const reconciler = await import('../research-provenance-reconciler');
    const { getRawDb } = await import('../../db/client');
    await service.runResearchImportJob(coordinator, vi.fn(), { fetchUrlSource: htmlFetch() });

    // 模拟：run 仍在 importing（awaiting-ingest 写入前崩溃），coordinator 记为 failed
    const sqlite = getRawDb();
    sqlite.prepare(`UPDATE research_runs SET status = 'importing' WHERE id = ?`).run(stored.run.id);
    sqlite.prepare(`UPDATE jobs SET status = 'failed' WHERE id = ?`).run(coordinator.id);

    reconciler.reconcileResearchRun(stored.run.id);

    const run = repo.findResearchRunById(stored.run.id, subject.id)!;
    expect(run.run.status).toBe('awaiting-ingest');
    expect(run.deliveries.map((delivery) => delivery.status)).toEqual(['fetched', 'fetched']);
  });
});

describe('取文 coordinator 的处置上下文继承', () => {
  it('findings 发起：approve 建的 coordinator 继承 remediationContext，且 handler 仍接受该参数形状', async () => {
    const { subject, repo, queue, coordinator, remediationContext, stored } = await setup(
      ['https://example.com/a'],
      { lintJobId: 'lint-current' },
    );
    const service = await import('../research-import-service');

    // 取文窗口内行内门控要靠它认出「这条 finding 正在研究」。
    expect(JSON.parse(coordinator.paramsJson).remediationContext).toEqual(remediationContext);

    // coordinator 参数是严格白名单：多带一个未知字段会让整个取文阶段当场抛错。
    await service.runResearchImportJob(coordinator, vi.fn(), { fetchUrlSource: htmlFetch() });
    const run = repo.findResearchRunById(stored.run.id, subject.id)!;
    expect(run.run.status).toBe('awaiting-ingest');
    expect(run.deliveries.map((delivery) => delivery.status)).toEqual(['fetched']);
    expect(queue.get(coordinator.id)!.type).toBe('research-import');
  });

  it('topic 发起：coordinator 不带 remediationContext', async () => {
    const { coordinator } = await setup(['https://example.com/a']);
    expect(JSON.parse(coordinator.paramsJson)).not.toHaveProperty('remediationContext');
  });
});

describe('startResearchIngest：确认后入队一个多源 ingest job', () => {
  async function fetchedRun(
    urls = ['https://example.com/a', 'https://example.com/b', 'https://example.com/bad'],
    remediation?: RemediationOriginOptions,
  ) {
    const ctx = await setup(urls, remediation);
    const service = await import('../research-import-service');
    await service.runResearchImportJob(ctx.coordinator, vi.fn(), { fetchUrlSource: htmlFetch(['https://example.com/bad']) });
    const run = ctx.repo.findResearchRunById(ctx.stored.run.id, ctx.subject.id)!;
    return { ...ctx, run };
  }

  it('2 选 1：一个 ingest job（sources[] + candidateIds），所选 queued 共用 jobId，未选 fetched 置 skipped，run → importing', async () => {
    const { subject, repo, queue, run } = await fetchedRun();
    const [a, b, bad] = run.deliveries;
    const { getRawDb } = await import('../../db/client');

    const result = repo.enqueueResearchIngestAtomic({
      runId: run.run.id,
      subjectId: subject.id,
      candidateIds: [a!.candidateId],
      expectedVersion: run.run.version,
      idempotencyKey: 'ingest-1',
    });

    expect(result.replayed).toBe(false);
    expect(result.stored.run.status).toBe('importing');
    expect(result.stored.run.version).toBe(run.run.version + 1);
    expect(countIngestJobs(getRawDb())).toBe(1);
    const job = queue.get(result.ingestJobId)!;
    expect(job).toMatchObject({ type: 'ingest', status: 'pending', subjectId: subject.id });
    expect(JSON.parse(job.paramsJson)).toEqual({
      subjectId: subject.id,
      sources: [{ sourceId: a!.sourceId, filename: expect.stringMatching(/\.html$/) }],
      fetchedTextHashes: { [a!.sourceId!]: fetchedTextHash('正文 ' + a!.normalizedUrl) },
      filename: expect.any(String),
      researchProvenance: {
        runId: run.run.id,
        approvalId: run.approval!.id,
        candidateIds: [a!.candidateId],
        idempotencyKey: 'ingest-1',
      },
    });
    const after = new Map(result.stored.deliveries.map((delivery) => [delivery.candidateId, delivery]));
    expect(after.get(a!.candidateId)).toMatchObject({ status: 'queued', ingestJobId: result.ingestJobId });
    expect(after.get(b!.candidateId)).toMatchObject({ status: 'skipped', ingestJobId: null });
    expect(after.get(bad!.candidateId)).toMatchObject({ status: 'failed' });
  });

  it('两篇都选 → 两条 delivery 共用同一个 ingestJobId', async () => {
    const { subject, repo, run } = await fetchedRun();
    const [a, b] = run.deliveries;
    const result = repo.enqueueResearchIngestAtomic({
      runId: run.run.id,
      subjectId: subject.id,
      candidateIds: [a!.candidateId, b!.candidateId],
      expectedVersion: run.run.version,
      idempotencyKey: 'ingest-2',
    });
    const queued = result.stored.deliveries.filter((delivery) => delivery.status === 'queued');
    expect(queued).toHaveLength(2);
    expect(new Set(queued.map((delivery) => delivery.ingestJobId))).toEqual(new Set([result.ingestJobId]));
    expect(JSON.parse((await import('../../jobs/queue')).get(result.ingestJobId)!.paramsJson).sources).toHaveLength(2);
  });

  it('findings 发起的 run：多源 ingest job 继承 research job 的 remediationContext，Health 行才跟得住', async () => {
    const { subject, repo, queue, run, remediationContext } = await fetchedRun(
      ['https://example.com/a'],
      { lintJobId: 'lint-current' },
    );
    const [a] = run.deliveries;

    const result = repo.enqueueResearchIngestAtomic({
      runId: run.run.id,
      subjectId: subject.id,
      candidateIds: [a!.candidateId],
      expectedVersion: run.run.version,
      idempotencyKey: 'ingest-remediation',
    });

    // 没有这份 context，采集在途时 Health 行既禁用不了「研究主题」也 Stop 不掉这个 job。
    expect(JSON.parse(queue.get(result.ingestJobId)!.paramsJson).remediationContext)
      .toEqual(remediationContext);
  });

  it('research job 的 context 损坏或不是对象时，下游 job 一律不带该字段', async () => {
    const { subject, repo, queue, run, researchJobId } = await fetchedRun(
      ['https://example.com/a'],
      { lintJobId: 'lint-current' },
    );
    const { getRawDb } = await import('../../db/client');
    getRawDb().prepare('UPDATE jobs SET params_json = ? WHERE id = ?')
      .run(JSON.stringify({ remediationContext: 'not-an-object' }), researchJobId);

    const result = repo.enqueueResearchIngestAtomic({
      runId: run.run.id,
      subjectId: subject.id,
      candidateIds: [run.deliveries[0]!.candidateId],
      expectedVersion: run.run.version,
      idempotencyKey: 'ingest-broken-context',
    });

    expect(JSON.parse(queue.get(result.ingestJobId)!.paramsJson))
      .not.toHaveProperty('remediationContext');
  });

  it('topic 发起的 run：research job 没有 remediationContext，多源 ingest job 也不凭空捏造', async () => {
    const { subject, repo, queue, run } = await fetchedRun(['https://example.com/a']);
    const result = repo.enqueueResearchIngestAtomic({
      runId: run.run.id,
      subjectId: subject.id,
      candidateIds: [run.deliveries[0]!.candidateId],
      expectedVersion: run.run.version,
      idempotencyKey: 'ingest-topic',
    });

    expect(JSON.parse(queue.get(result.ingestJobId)!.paramsJson))
      .not.toHaveProperty('remediationContext');
  });

  it('选中 failed 候选 → 拒绝且零 job；同 idempotencyKey 重放 → 同一 job；不同 key 再来 → run 已 importing 拒绝', async () => {
    const { subject, repo, run } = await fetchedRun();
    const [a, , bad] = run.deliveries;
    const { getRawDb } = await import('../../db/client');

    expect(() => repo.enqueueResearchIngestAtomic({
      runId: run.run.id,
      subjectId: subject.id,
      candidateIds: [a!.candidateId, bad!.candidateId],
      expectedVersion: run.run.version,
      idempotencyKey: 'ingest-3',
    })).toThrow(/not fetched|selection/i);
    expect(countIngestJobs(getRawDb())).toBe(0);

    const first = repo.enqueueResearchIngestAtomic({
      runId: run.run.id,
      subjectId: subject.id,
      candidateIds: [a!.candidateId],
      expectedVersion: run.run.version,
      idempotencyKey: 'ingest-3',
    });
    const replay = repo.enqueueResearchIngestAtomic({
      runId: run.run.id,
      subjectId: subject.id,
      candidateIds: [a!.candidateId],
      expectedVersion: run.run.version,
      idempotencyKey: 'ingest-3',
    });
    expect(replay.replayed).toBe(true);
    expect(replay.ingestJobId).toBe(first.ingestJobId);
    expect(countIngestJobs(getRawDb())).toBe(1);

    expect(() => repo.enqueueResearchIngestAtomic({
      runId: run.run.id,
      subjectId: subject.id,
      candidateIds: [a!.candidateId],
      expectedVersion: first.stored.run.version,
      idempotencyKey: 'ingest-4',
    })).toThrow(/awaiting ingest|not/i);
  });

  it('多源 job 完成后：skipped 不算失败，run 聚合 completed；有 failed 篇则 partial', async () => {
    const { subject, repo, queue, run } = await fetchedRun(['https://example.com/a', 'https://example.com/b']);
    const [a, b] = run.deliveries;
    const reconciler = await import('../research-provenance-reconciler');
    const { getRawDb } = await import('../../db/client');
    const result = repo.enqueueResearchIngestAtomic({
      runId: run.run.id,
      subjectId: subject.id,
      candidateIds: [a!.candidateId],
      expectedVersion: run.run.version,
      idempotencyKey: 'ingest-5',
    });
    // 模拟多源 ingest job 完成
    getRawDb().prepare(`UPDATE jobs SET status = 'completed', result_json = ? WHERE id = ?`).run(
      JSON.stringify({ pagesCreated: ['page-a'], pagesUpdated: [], commitSha: 'sha', pagesBySource: { [a!.sourceId!]: ['page-a'] } }),
      result.ingestJobId,
    );
    reconciler.reconcileResearchRun(run.run.id);
    const done = repo.findResearchRunById(run.run.id, subject.id)!;
    expect(done.run.status).toBe('completed');
    expect(done.deliveries.find((d) => d.candidateId === a!.candidateId)).toMatchObject({ status: 'completed', touchedPagesJson: expect.stringContaining('page-a') });
    expect(done.deliveries.find((d) => d.candidateId === b!.candidateId)).toMatchObject({ status: 'skipped' });
    expect(queue.get(result.ingestJobId)!.status).toBe('completed');
  });
});

describe('评审修复：auth-required 残留、租约过期收敛、grant 清理、多源 job 重试', () => {
  it('C1：开始采集时未选中的 auth-required 也置 skipped（保留错误），job 完成后 run 能收敛为 completed', async () => {
    const urls = ['https://example.com/a', 'https://private.example.com/doc'];
    const { subject, repo, stored, coordinator } = await setup(urls);
    const service = await import('../research-import-service');
    const reconciler = await import('../research-provenance-reconciler');
    const { UrlAuthenticationRequiredError } = await import('../../sources/url-fetcher');
    const { getRawDb } = await import('../../db/client');
    await service.runResearchImportJob(coordinator, vi.fn(), {
      fetchUrlSource: vi.fn(async (url: string) => {
        if (url.startsWith('https://private')) throw new UrlAuthenticationRequiredError(401, 'https://private.example.com');
        return { filename: 'a.html', content: '<p>正文 a</p>' };
      }),
    });
    let run = repo.findResearchRunById(stored.run.id, subject.id)!;
    expect(run.deliveries.map((d) => d.status)).toEqual(['fetched', 'auth-required']);

    const result = repo.enqueueResearchIngestAtomic({
      runId: stored.run.id,
      subjectId: subject.id,
      candidateIds: [run.deliveries[0]!.candidateId],
      expectedVersion: run.run.version,
      idempotencyKey: 'ingest-c1',
    });
    const skipped = result.stored.deliveries[1]!;
    expect(skipped.status).toBe('skipped');
    expect(skipped.errorJson).toContain('url-auth-required');

    getRawDb().prepare(`UPDATE jobs SET status = 'completed', result_json = ? WHERE id = ?`).run(
      JSON.stringify({ pagesCreated: ['page-a'], pagesUpdated: [], commitSha: 'sha', pagesBySource: { [run.deliveries[0]!.sourceId!]: ['page-a'] } }),
      result.ingestJobId,
    );
    reconciler.reconcileResearchRun(stored.run.id);
    run = repo.findResearchRunById(stored.run.id, subject.id)!;
    expect(run.run.status).toBe('completed');
  });

  it('I2：coordinator 已终态（completed）而某篇仍卡在过期 fetching → reconciler 判 failed 并收敛到 awaiting-ingest', async () => {
    const { subject, repo, stored, coordinator } = await setup(['https://example.com/a', 'https://example.com/b']);
    const service = await import('../research-import-service');
    const reconciler = await import('../research-provenance-reconciler');
    const { getRawDb } = await import('../../db/client');
    await service.runResearchImportJob(coordinator, vi.fn(), { fetchUrlSource: htmlFetch() });
    const sqlite = getRawDb();
    const b = repo.findResearchRunById(stored.run.id, subject.id)!.deliveries[1]!;
    // 模拟：b 的取文超过租约后 markFetched CAS 失败，行留在 fetching；run 未能进入 awaiting-ingest
    sqlite.prepare(`UPDATE research_candidate_ingests SET status = 'fetching', claim_token = 'stale', lease_expires_at = '2020-01-01T00:00:00.000Z' WHERE candidate_id = ?`).run(b.candidateId);
    sqlite.prepare(`UPDATE research_runs SET status = 'importing' WHERE id = ?`).run(stored.run.id);
    sqlite.prepare(`UPDATE jobs SET status = 'completed' WHERE id = ?`).run(coordinator.id);

    reconciler.reconcileResearchRun(stored.run.id);

    const run = repo.findResearchRunById(stored.run.id, subject.id)!;
    expect(run.deliveries.map((d) => d.status)).toEqual(['fetched', 'failed']);
    expect(run.run.status).toBe('awaiting-ingest');
  });

  it('M4：带 grant 的 refetch 抓取成功后删除 grant，不留到 TTL', async () => {
    const { subject, repo, queue, stored, coordinator } = await setup(['https://private.example.com/doc']);
    const service = await import('../research-import-service');
    const { UrlAuthenticationRequiredError } = await import('../../sources/url-fetcher');
    const { createSourceAuthGrant, readSourceAuthGrant } = await import('../../sources/source-auth-grant');
    const { randomUUID } = await import('node:crypto');
    await service.runResearchImportJob(coordinator, vi.fn(), {
      fetchUrlSource: vi.fn(async () => { throw new UrlAuthenticationRequiredError(401, 'https://private.example.com'); }),
    });
    const run = repo.findResearchRunById(stored.run.id, subject.id)!;
    const delivery = run.deliveries[0]!;
    const coordinatorJobId = randomUUID();
    const grant = createSourceAuthGrant({
      jobId: coordinatorJobId, sourceId: delivery.sourceId!, authOrigin: 'https://private.example.com', cookie: 'session=abc',
    });
    repo.refetchResearchDeliveriesAtomic({
      runId: stored.run.id, subjectId: subject.id, candidateIds: [delivery.candidateId],
      expectedVersion: run.run.version, coordinatorJobId, sourceAuthGrantId: grant.id,
    });
    expect(readSourceAuthGrant(grant.id, { jobId: coordinatorJobId, sourceId: delivery.sourceId! })).not.toBeNull();
    await service.runResearchImportJob(queue.claim('research-import')!, vi.fn(), {
      fetchUrlSource: vi.fn(async () => ({ filename: 'doc.html', content: '<p>private</p>' })),
    });
    expect(repo.findResearchRunById(stored.run.id, subject.id)!.deliveries[0]!.status).toBe('fetched');
    expect(readSourceAuthGrant(grant.id, { jobId: coordinatorJobId, sourceId: delivery.sourceId! })).toBeNull();
  });

  it('多源 job 失败后可整体重试：deliveries 回 queued、job 回 pending、run 回 importing；状态不符拒绝', async () => {
    const { subject, repo, queue, stored, coordinator } = await setup(['https://example.com/a', 'https://example.com/b']);
    const service = await import('../research-import-service');
    const { getRawDb } = await import('../../db/client');
    await service.runResearchImportJob(coordinator, vi.fn(), { fetchUrlSource: htmlFetch() });
    let run = repo.findResearchRunById(stored.run.id, subject.id)!;
    const result = repo.enqueueResearchIngestAtomic({
      runId: stored.run.id, subjectId: subject.id,
      candidateIds: run.deliveries.map((d) => d.candidateId),
      expectedVersion: run.run.version, idempotencyKey: 'ingest-retry',
    });
    const sqlite = getRawDb();
    sqlite.prepare(`UPDATE jobs SET status = 'failed', result_json = ? WHERE id = ?`).run(
      JSON.stringify({ error: { message: 'boom' } }), result.ingestJobId,
    );
    const reconciler = await import('../research-provenance-reconciler');
    reconciler.reconcileResearchRun(stored.run.id);
    run = repo.findResearchRunById(stored.run.id, subject.id)!;
    expect(run.deliveries.map((d) => d.status)).toEqual(['failed', 'failed']);
    expect(run.run.status).toBe('failed');

    const retried = repo.retryResearchMultiIngestJobAtomic({
      runId: stored.run.id, subjectId: subject.id, approvalId: run.approval!.id, ingestJobId: result.ingestJobId,
    });
    expect(retried.run.status).toBe('importing');
    expect(retried.deliveries.map((d) => [d.status, d.ingestJobId])).toEqual([
      ['queued', result.ingestJobId], ['queued', result.ingestJobId],
    ]);
    expect(queue.get(result.ingestJobId)!.status).toBe('pending');

    expect(() => repo.retryResearchMultiIngestJobAtomic({
      runId: stored.run.id, subjectId: subject.id, approvalId: run.approval!.id, ingestJobId: result.ingestJobId,
    })).toThrow(/not retryable/i);
  });
});
