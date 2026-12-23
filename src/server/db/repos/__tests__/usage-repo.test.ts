import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;
let prevDb: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'usage-repo-'));
  prevDb = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  vi.resetModules();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  process.env.DATABASE_PATH = prevDb;
  rmSync(dir, { recursive: true, force: true });
});

describe('usage-repo', () => {
  it('recordUsage 写入一行并可被 summarizeUsage 聚合', async () => {
    const repo = await import('../usage-repo');
    expect(repo.recordUsage({ task: 'query', model: 'm1', inputTokens: 100, outputTokens: 20 })).toBe(true);
    expect(repo.recordUsage({ task: 'query', model: 'm1', inputTokens: 50, outputTokens: 5 })).toBe(true);
    expect(repo.recordUsage({ task: 'lint', model: 'm2', inputTokens: 10, outputTokens: 1 })).toBe(true);
    const rows = repo.summarizeUsage();
    expect(rows).toEqual([
      { task: 'lint', model: 'm2', calls: 1, inputTokens: 10, outputTokens: 1 },
      { task: 'query', model: 'm1', calls: 2, inputTokens: 150, outputTokens: 25 },
    ]);
  });

  it('input/output 全缺失不写行；单侧缺失按 0；负数按 0', async () => {
    const repo = await import('../usage-repo');
    expect(repo.recordUsage({ task: 'query', model: 'm1' })).toBe(false);
    expect(repo.recordUsage({ task: 'query', model: 'm1', inputTokens: NaN, outputTokens: NaN })).toBe(false);
    expect(repo.recordUsage({ task: 'embedding', model: 'e1', inputTokens: 40 })).toBe(true);
    expect(repo.recordUsage({ task: 'query', model: 'm1', inputTokens: -5, outputTokens: 3 })).toBe(true);
    const rows = repo.summarizeUsage();
    expect(rows).toEqual([
      { task: 'embedding', model: 'e1', calls: 1, inputTokens: 40, outputTokens: 0 },
      { task: 'query', model: 'm1', calls: 1, inputTokens: 0, outputTokens: 3 },
    ]);
  });

  it('summarizeUsage(sinceMs) 只统计 created_at >= sinceMs 的行（含边界）', async () => {
    const repo = await import('../usage-repo');
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    repo.recordUsage({ task: 'query', model: 'm1', inputTokens: 1, outputTokens: 1 });
    vi.setSystemTime(2_000_000);
    repo.recordUsage({ task: 'query', model: 'm1', inputTokens: 10, outputTokens: 10 });
    vi.useRealTimers();
    expect(repo.summarizeUsage({ sinceMs: 2_000_000 })).toEqual([
      { task: 'query', model: 'm1', calls: 1, inputTokens: 10, outputTokens: 10 },
    ]);
    expect(repo.summarizeUsage()).toEqual([
      { task: 'query', model: 'm1', calls: 2, inputTokens: 11, outputTokens: 11 },
    ]);
  });

  it('按 subjectId 过滤，并可与时间窗口组合', async () => {
    const repo = await import('../usage-repo');
    const subjectsRepo = await import('../subjects-repo');
    const general = subjectsRepo.getBySlug('general')!;
    const notes = subjectsRepo.create({ slug: 'notes', name: 'Notes' });

    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    repo.recordUsage({
      task: 'query', model: 'm1', inputTokens: 1, outputTokens: 1, subjectId: general.id,
    });
    vi.setSystemTime(2_000);
    repo.recordUsage({
      task: 'query', model: 'm1', inputTokens: 10, outputTokens: 5, subjectId: notes.id,
    });
    repo.recordUsage({ task: 'query', model: 'm1', inputTokens: 100, outputTokens: 50 });
    vi.useRealTimers();

    expect(repo.summarizeUsage({ subjectId: notes.id })).toEqual([
      { task: 'query', model: 'm1', calls: 1, inputTokens: 10, outputTokens: 5 },
    ]);
    expect(repo.summarizeUsage({ sinceMs: 2_000, subjectId: notes.id })).toEqual([
      { task: 'query', model: 'm1', calls: 1, inputTokens: 10, outputTokens: 5 },
    ]);
    expect(repo.summarizeUsage()).toEqual([
      { task: 'query', model: 'm1', calls: 3, inputTokens: 111, outputTokens: 56 },
    ]);
  });

  it('按服务器当地小时统计，排除零点前、截止后与其他项目记录，补齐空小时', async () => {
    const repo = await import('../usage-repo');
    const subjects = await import('../subjects-repo');
    const subjectId = subjects.getBySlug('general')!.id;
    const sinceMs = new Date(2026, 11, 23).getTime();
    const untilMs = new Date(2026, 11, 23, 2, 30).getTime();
    const filter = { subjectId, sinceMs, untilMs, hourly: true };
    expect(repo.usageReport(filter)).toEqual({ rows: [], trend: [] });
    vi.useFakeTimers();
    for (const time of [sinceMs - 1, sinceMs, sinceMs + 1, untilMs, untilMs + 1]) {
      vi.setSystemTime(time);
      repo.recordUsage({ subjectId, task: 'query', model: 'm', inputTokens: 5, outputTokens: 2 });
      repo.recordUsage({ task: 'query', model: 'm', inputTokens: 50 });
    }
    expect(repo.usageReport(filter)).toEqual({
      rows: [{ task: 'query', model: 'm', calls: 3, inputTokens: 15, outputTokens: 6 }],
      trend: [
        { period: '00:00', calls: 2, inputTokens: 10, outputTokens: 4 },
        { period: '01:00', calls: 0, inputTokens: 0, outputTokens: 0 },
        { period: '02:00', calls: 1, inputTokens: 5, outputTokens: 2 },
      ],
    });
  });

  it('SQLite 当地时区与 Node 不一致时，趋势沿用 Node 的时间边界', async () => {
    const repo = await import('../usage-repo');
    const { getRawDb } = await import('../../client');
    const sinceMs = new Date(2026, 11, 23).getTime();
    const untilMs = sinceMs + 3_600_000;
    vi.useFakeTimers();
    vi.setSystemTime(sinceMs + 900_000);
    repo.recordUsage({ task: 'query', model: 'm', inputTokens: 12 });
    // 模拟系统在 Node 零点时仍停留在前一日 16 点，限定在本用例的临时连接内。
    getRawDb().function('strftime', { varargs: true }, (format) =>
      format === '%H:00' ? '16:00' : '2026-12-22');
    for (const hourly of [true, false]) {
      const { rows, trend } = repo.usageReport({ sinceMs, untilMs, hourly });
      expect(trend[0]).toEqual({
        period: hourly ? '00:00' : '2026-12-23', calls: 1, inputTokens: 12, outputTokens: 0,
      });
      expect(trend.reduce((sum, point) => sum + point.calls, 0)).toBe(rows[0].calls);
    }
  });

  it('保留不足一小时的当地时段，包括 Pacific/Chatham 夏令时从 02:45 跳到 03:45 的当天', async () => {
    const repo = await import('../usage-repo');
    vi.stubEnv('TZ', 'Pacific/Chatham');
    expect(new Date(2026, 8, 27, 2, 45).getHours()).toBe(3);
    const sinceMs = new Date(2026, 8, 27).getTime();
    const untilMs = new Date(2026, 8, 27, 3, 55).getTime();
    vi.useFakeTimers();
    vi.setSystemTime(sinceMs);
    repo.recordUsage({ task: 'query', model: 'm', inputTokens: 1 });
    const empty = repo.usageReport({ sinceMs, untilMs, hourly: true });
    expect(empty.trend.at(-1)).toEqual({ period: '03:00', calls: 0, inputTokens: 0, outputTokens: 0 });
    vi.setSystemTime(untilMs - 60_000);
    repo.recordUsage({ task: 'query', model: 'm', inputTokens: 5 });
    const { trend } = repo.usageReport({ sinceMs, untilMs, hourly: true });
    expect(trend.at(-1)).toEqual({ period: '03:00', calls: 1, inputTokens: 5, outputTokens: 0 });
  });

  it('按当地日期补齐空日，全部时间从首条记录开始，滚动窗口保留首尾的部分日期', async () => {
    const repo = await import('../usage-repo');
    vi.useFakeTimers();
    const untilMs = new Date(2026, 2, 9, 12).getTime();
    const sinceMs = new Date(2026, 2, 7, 12).getTime();
    for (const time of [sinceMs - 1, sinceMs, untilMs]) {
      vi.setSystemTime(time);
      repo.recordUsage({ task: 'query', model: 'm', inputTokens: 3 });
    }
    const { trend } = repo.usageReport({ sinceMs, untilMs, hourly: false });
    expect(trend).toEqual([
      { period: '2026-03-07', calls: 1, inputTokens: 3, outputTokens: 0 },
      { period: '2026-03-08', calls: 0, inputTokens: 0, outputTokens: 0 },
      { period: '2026-03-09', calls: 1, inputTokens: 3, outputTokens: 0 },
    ]);
    expect(repo.usageReport({ untilMs, hourly: false }).trend)
      .toEqual([{ ...trend[0], calls: 2, inputTokens: 6 }, ...trend.slice(1)]);
  });

  it('删除项目时把历史用量归因置空而不是删除记录', async () => {
    const repo = await import('../usage-repo');
    const subjectsRepo = await import('../subjects-repo');
    const { getRawDb } = await import('../../client');
    const notes = subjectsRepo.create({ slug: 'notes', name: 'Notes' });
    repo.recordUsage({
      task: 'query', model: 'm1', inputTokens: 9, outputTokens: 2, subjectId: notes.id,
    });

    getRawDb().prepare('DELETE FROM subjects WHERE id = ?').run(notes.id);

    expect(repo.summarizeUsage({ subjectId: notes.id })).toEqual([]);
    expect(repo.summarizeUsage()).toEqual([
      { task: 'query', model: 'm1', calls: 1, inputTokens: 9, outputTokens: 2 },
    ]);
    expect(getRawDb().prepare('SELECT subject_id FROM llm_usage').get())
      .toEqual({ subject_id: null });
  });

  it('pruneOldUsage 删除 cutoff 之前的行并返回删除数', async () => {
    const repo = await import('../usage-repo');
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    repo.recordUsage({ task: 'query', model: 'm1', inputTokens: 1, outputTokens: 1 });
    vi.setSystemTime(5_000);
    repo.recordUsage({ task: 'query', model: 'm1', inputTokens: 2, outputTokens: 2 });
    vi.useRealTimers();
    expect(repo.pruneOldUsage(5_000)).toBe(1);
    expect(repo.summarizeUsage()[0].calls).toBe(1);
  });
});
