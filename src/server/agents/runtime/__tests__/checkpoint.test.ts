import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;
let prevDb: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'checkpoint-handle-'));
  prevDb = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  vi.resetModules();
});

afterEach(() => {
  process.env.DATABASE_PATH = prevDb;
  rmSync(dir, { recursive: true, force: true });
});

describe('loadCheckpoint', () => {
  it('路线摘要按任务、页面和输入复用，不影响页数，清空时一起删除', async () => {
    const { loadCheckpoint } = await import('../checkpoint');
    const ck = loadCheckpoint('j1');
    ck.pathSummaries!.put('a', 'hash', '摘要');
    expect(ck.hasAny()).toBe(false);
    expect(ck.pathSummaries!.get('a', 'hash')).toBe('摘要');
    expect(ck.pathSummaries!.get('b', 'hash')).toBeUndefined();
    expect(loadCheckpoint('j2').pathSummaries!.get('a', 'hash')).toBeUndefined();
    const next = loadCheckpoint('j1');
    expect(next.pathSummaries!.get('a', 'hash')).toBe('摘要');
    expect(next.pathSummaries!.get('a', 'changed')).toBeUndefined();
    expect(next.progress()).toEqual({ plan: false, chunkSummaries: 0, writerPages: 0, totalPages: null });
    next.clear();
    expect(next.pathSummaries!.get('a', 'hash')).toBeUndefined();
    expect(loadCheckpoint('j1').pathSummaries!.get('a', 'hash')).toBeUndefined();
  });

  it('空 job：hasAny=false，各 getter 返回 undefined', async () => {
    const { loadCheckpoint } = await import('../checkpoint');
    const ckpt = loadCheckpoint('j1');
    expect(ckpt.hasAny()).toBe(false);
    expect(ckpt.getPlan()).toBeUndefined();
    expect(ckpt.getChunkSummary('s1:c0')).toBeUndefined();
    expect(ckpt.getWriterPage('a')).toBeUndefined();
    expect(ckpt.progress()).toEqual({ plan: false, chunkSummaries: 0, writerPages: 0, totalPages: null });
  });

  it('put 后内存即时可读，且重新 loadCheckpoint 能从 DB 读回（落盘）', async () => {
    const { loadCheckpoint } = await import('../checkpoint');
    const ckpt = loadCheckpoint('j1');
    ckpt.putChunkSummary('s1:c0', '摘要零');
    ckpt.putPlan({ plan: { pages: [{ slug: 'a' }, { slug: 'b' }] } });
    ckpt.putWriterPage('a', { action: 'create', path: 'wiki/general/a.md', content: '# A' });

    expect(ckpt.getChunkSummary('s1:c0')).toBe('摘要零');
    expect(ckpt.getWriterPage('a')).toEqual({ action: 'create', path: 'wiki/general/a.md', content: '# A' });
    expect(ckpt.hasAny()).toBe(true);

    const reloaded = loadCheckpoint('j1');
    expect(reloaded.getChunkSummary('s1:c0')).toBe('摘要零');
    expect((reloaded.getPlan() as { plan: { pages: unknown[] } }).plan.pages).toHaveLength(2);
    expect(reloaded.getWriterPage('a')).toEqual({ action: 'create', path: 'wiki/general/a.md', content: '# A' });
  });

  it('progress 汇总计数并从 plan 推出 totalPages', async () => {
    const { loadCheckpoint } = await import('../checkpoint');
    const ckpt = loadCheckpoint('j1');
    ckpt.putPlan({ plan: { pages: [{ slug: 'a' }, { slug: 'b' }, { slug: 'c' }] } });
    ckpt.putChunkSummary('s1:c0', 'x');
    ckpt.putWriterPage('a', { action: 'create', path: 'wiki/general/a.md', content: '' });
    expect(ckpt.progress()).toEqual({ plan: true, chunkSummaries: 1, writerPages: 1, totalPages: 3 });
  });

  it('clear 后 hasAny=false 且重新加载为空', async () => {
    const { loadCheckpoint } = await import('../checkpoint');
    const ckpt = loadCheckpoint('j1');
    ckpt.putPlan({ plan: { pages: [] } });
    ckpt.clear();
    expect(ckpt.hasAny()).toBe(false);
    expect(loadCheckpoint('j1').hasAny()).toBe(false);
  });
});

describe('IngestCheckpoint — cited sources (⑨ 续传补源)', () => {
  it('putCitedSources 落盘 + 重新 loadCheckpoint 读回；clear 后清空', async () => {
    const { loadCheckpoint } = await import('../checkpoint');
    const jobId = `ckpt-cited-${Math.random().toString(36).slice(2)}`;
    const ck = loadCheckpoint(jobId);
    expect(ck.getCitedSources()).toEqual([]);

    const list = [
      { url: 'https://a.com/x', title: 'A', citedBy: ['p1', 'p2'], fallbackContent: 'snip-a' },
      { url: 'https://b.com/y', title: 'B', citedBy: ['p3'], fallbackContent: 'snip-b' },
    ];
    ck.putCitedSources(list);
    expect(ck.getCitedSources()).toEqual(list);

    const reloaded = loadCheckpoint(jobId);
    expect(reloaded.getCitedSources()).toEqual(list);
    expect(reloaded.hasAny()).toBe(true);

    reloaded.clear();
    expect(reloaded.getCitedSources()).toEqual([]);
    expect(loadCheckpoint(jobId).getCitedSources()).toEqual([]);
  });
});

describe('IngestCheckpoint — enricher/verifier page', () => {
  it('enricher/verifier page 双写并按 slug 读回', async () => {
    const { loadCheckpoint } = await import('../checkpoint');
    const jobId = `ckpt-stage-${Math.random().toString(36).slice(2)}`;
    const ck = loadCheckpoint(jobId);
    const e = { action: 'create' as const, path: 'wiki/general/a.md', content: 'enriched' };
    const v = { action: 'create' as const, path: 'wiki/general/a.md', content: 'verified' };
    ck.putEnricherPage('a', e);
    ck.putVerifierPage('a', v);

    const reloaded = loadCheckpoint(jobId);
    expect(reloaded.getEnricherPage('a')).toEqual(e);
    expect(reloaded.getVerifierPage('a')).toEqual(v);
    expect(reloaded.getWriterPage('a')).toBeUndefined();
    reloaded.clear();
  });
});

describe('IngestCheckpoint — deleteStagePage (T1.6 WriterConflict 撤销)', () => {
  it('删除某阶段某页后内存与重新 loadCheckpoint 均读不到', async () => {
    const { loadCheckpoint } = await import('../checkpoint');
    const jobId = `ckpt-delete-${Math.random().toString(36).slice(2)}`;
    const ck = loadCheckpoint(jobId);
    ck.putWriterPage('a', { action: 'create', path: 'wiki/general/a.md', content: '# A' });
    expect(ck.getWriterPage('a')).toBeDefined();

    ck.deleteStagePage('writer-page', 'a');
    expect(ck.getWriterPage('a')).toBeUndefined();
    expect(loadCheckpoint(jobId).getWriterPage('a')).toBeUndefined();
  });

  it('只删指定 slug/kind，不影响其他条目', async () => {
    const { loadCheckpoint } = await import('../checkpoint');
    const jobId = `ckpt-delete-scoped-${Math.random().toString(36).slice(2)}`;
    const ck = loadCheckpoint(jobId);
    ck.putWriterPage('a', { action: 'create', path: 'wiki/general/a.md', content: '# A' });
    ck.putWriterPage('b', { action: 'create', path: 'wiki/general/b.md', content: '# B' });
    ck.putEnricherPage('a', { action: 'create', path: 'wiki/general/a.md', content: 'enriched' });

    ck.deleteStagePage('writer-page', 'a');
    expect(ck.getWriterPage('a')).toBeUndefined();
    expect(ck.getWriterPage('b')).toBeDefined();
    expect(ck.getEnricherPage('a')).toBeDefined();
  });
});

describe('IngestCheckpoint — supplement page', () => {
  it('supplement page 双写并按 slug 读回，clear 后清空', async () => {
    const { loadCheckpoint } = await import('../checkpoint');
    const jobId = `ckpt-supplement-${Math.random().toString(36).slice(2)}`;
    const ck = loadCheckpoint(jobId);
    expect(ck.getSupplementPage('a')).toBeUndefined();
    const s = { action: 'update' as const, path: 'wiki/general/a.md', content: 'supplemented' };
    ck.putSupplementPage('a', s);

    const reloaded = loadCheckpoint(jobId);
    expect(reloaded.getSupplementPage('a')).toEqual(s);
    expect(reloaded.hasAny()).toBe(true);
    reloaded.clear();
    expect(loadCheckpoint(jobId).getSupplementPage('a')).toBeUndefined();
  });
});

describe('writer-outline / writer-section 检查点（P4 逐节深挖档）', () => {
  it('大纲与节 put 后内存即时可读，重新 load 从 DB 读回', async () => {
    const { loadCheckpoint } = await import('../checkpoint');
    const ckpt = loadCheckpoint('j-sect');
    const outline = { lead: '导语', sections: [{ heading: '甲', brief: 'b1' }], runningExample: null, terminology: [] };
    ckpt.putWriterOutline('deep-page', outline);
    ckpt.putWriterSection('deep-page', 0, '第零节正文');
    ckpt.putWriterSection('deep-page', 1, '第一节正文');

    expect(ckpt.getWriterOutline('deep-page')).toEqual(outline);
    expect(ckpt.getWriterSection('deep-page', 0)).toBe('第零节正文');
    expect(ckpt.getWriterSection('deep-page', 1)).toBe('第一节正文');
    expect(ckpt.hasAny()).toBe(true);

    const reloaded = loadCheckpoint('j-sect');
    expect(reloaded.getWriterOutline('deep-page')).toEqual(outline);
    expect(reloaded.getWriterSection('deep-page', 1)).toBe('第一节正文');
  });

  it('deleteWriterStage 清掉该页大纲与全部节（内存 + DB），不影响其他页', async () => {
    const { loadCheckpoint } = await import('../checkpoint');
    const ckpt = loadCheckpoint('j-sect');
    ckpt.putWriterOutline('a', { lead: 'l', sections: [], runningExample: null, terminology: [] });
    ckpt.putWriterSection('a', 0, 'sa');
    ckpt.putWriterOutline('b', { lead: 'l', sections: [], runningExample: null, terminology: [] });
    ckpt.putWriterSection('b', 0, 'sb');

    ckpt.deleteWriterStage('a');

    expect(ckpt.getWriterOutline('a')).toBeUndefined();
    expect(ckpt.getWriterSection('a', 0)).toBeUndefined();
    expect(ckpt.getWriterOutline('b')).toBeDefined();
    const reloaded = loadCheckpoint('j-sect');
    expect(reloaded.getWriterOutline('a')).toBeUndefined();
    expect(reloaded.getWriterSection('b', 0)).toBe('sb');
  });

  it('slug 含 "::" 时节 key 不与他页串位', async () => {
    const { loadCheckpoint } = await import('../checkpoint');
    const ckpt = loadCheckpoint('j-sect');
    ckpt.putWriterSection('a::b', 0, 'x');
    expect(ckpt.getWriterSection('a', 0)).toBeUndefined();
    const reloaded = loadCheckpoint('j-sect');
    expect(reloaded.getWriterSection('a::b', 0)).toBe('x');
    expect(reloaded.getWriterSection('a', 0)).toBeUndefined();
  });

  it('clear 连同大纲/节一起清空', async () => {
    const { loadCheckpoint } = await import('../checkpoint');
    const ckpt = loadCheckpoint('j-sect');
    ckpt.putWriterOutline('a', { lead: 'l', sections: [], runningExample: null, terminology: [] });
    ckpt.putWriterSection('a', 0, 's');
    ckpt.clear();
    expect(ckpt.hasAny()).toBe(false);
    expect(loadCheckpoint('j-sect').getWriterSection('a', 0)).toBeUndefined();
  });
});

describe('IngestCheckpoint — figure page', () => {
  it('填图结果（含图片附件）双写并按 slug 读回，clear 后清空', async () => {
    const { loadCheckpoint } = await import('../checkpoint');
    const jobId = `ckpt-figure-${Math.random().toString(36).slice(2)}`;
    const ckpt = loadCheckpoint(jobId);
    const data = {
      draftHash: 'abc',
      content: '> [!diagram] 📊 图\n> ![图](/api/assets/general/x.webp)',
      attachments: [{
        action: 'create' as const, path: 'assets/general/x.webp', content: 'QUJD', contentEncoding: 'base64' as const,
        auxiliary: true as const, auxiliaryKind: 'asset' as const, assetFor: 'a',
      }],
    };
    ckpt.putFigurePage?.('a', data);
    expect(ckpt.getFigurePage?.('a')).toEqual(data);
    expect(ckpt.hasAny()).toBe(true);

    // 重新载入能从 DB 读回：续传时不重复生图靠的就是这一步
    expect(loadCheckpoint(jobId).getFigurePage?.('a')).toEqual(data);

    ckpt.clear();
    expect(ckpt.getFigurePage?.('a')).toBeUndefined();
    expect(loadCheckpoint(jobId).getFigurePage?.('a')).toBeUndefined();
  });
});

it('重领后旧句柄不能写核查稿、删除单页、清空全部或覆盖已完成结果', async () => {
  const jobs = await import('../../../db/repos/jobs-repo');
  const { loadCheckpoint } = await import('../checkpoint');
  const { getRawDb } = await import('../../../db/client');
  const job = jobs.enqueueJob('ingest');
  const first = jobs.claimNextJob('ingest')!;
  const old = loadCheckpoint(job.id, first.attemptCount);
  old.putPlan({ plan: { pages: [{ slug: 'a' }] } });
  const draft = { action: 'create' as const, path: 'wiki/general/a.md', content: 'B' };
  getRawDb().prepare("UPDATE jobs SET lease_expires_at='2000' WHERE id=?").run(job.id);
  const second = jobs.claimNextJob('ingest')!;
  const current = loadCheckpoint(job.id, second.attemptCount);
  expect(current.getPlan()).toBeTruthy();
  current.putWriterPage('a', draft);
  expect.soft(() => old.putVerifierPage('a', { ...draft, content: 'A' })).toThrow();
  expect.soft(() => old.deleteStagePage('writer-page', 'a')).toThrow();
  expect.soft(() => old.clear()).toThrow();
  const check = loadCheckpoint(job.id);
  expect.soft(check.getWriterPage('a')).toEqual(draft);
  expect.soft(check.getVerifierPage('a')).toBeUndefined();
  current.clear();
  jobs.completeJob(job.id, {}, second.attemptCount);
  expect.soft(() => current.putWriterPage('a', draft)).toThrow();
  expect(loadCheckpoint(job.id).hasAny()).toBe(false);
});
