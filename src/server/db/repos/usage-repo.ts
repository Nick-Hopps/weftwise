import { and, asc, count, eq, gte, lt, lte, sql } from 'drizzle-orm';
import { getDb } from '../client';
import { llmUsage } from '../schema';
import type { UsagePoint, UsageReport, UsageSummaryRow } from '@/lib/contracts';

/** llm_usage 保留窗口：90 天（worker sweep tick 按此清理）。 */
export const USAGE_RETENTION_MS = 90 * 24 * 3600 * 1000;

/** 非 finite / 负数归一化为 null（两者皆 null 时整行不记）。 */
function normalizeTokens(n: number | undefined): number | null {
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  return Math.max(0, Math.round(n));
}

/**
 * 记录一次 LLM 调用用量。best-effort：写库失败吞错返回 false，绝不影响调用方。
 * input/output 两者都缺失（供应商未返回 usage）时不写行，避免污染统计。
 */
export function recordUsage(entry: {
  task: string;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  subjectId?: string;
}): boolean {
  const input = normalizeTokens(entry.inputTokens);
  const output = normalizeTokens(entry.outputTokens);
  if (input === null && output === null) return false;
  try {
    getDb()
      .insert(llmUsage)
      .values({
        subjectId: entry.subjectId ?? null,
        task: entry.task,
        model: entry.model,
        inputTokens: input ?? 0,
        outputTokens: output ?? 0,
        createdAt: Date.now(),
      })
      .run();
    return true;
  } catch (err) {
    console.warn('[usage] recordUsage failed (ignored)', err);
    return false;
  }
}

type UsageFilter = {
  sinceMs?: number;
  subjectId?: string;
  untilMs?: number;
};

function usageWhere({ sinceMs, subjectId, untilMs }: UsageFilter) {
  return and(
    sinceMs !== undefined ? gte(llmUsage.createdAt, sinceMs) : undefined,
    untilMs !== undefined ? lte(llmUsage.createdAt, untilMs) : undefined,
    subjectId !== undefined ? eq(llmUsage.subjectId, subjectId) : undefined,
  );
}

const counters = {
  calls: count(),
  inputTokens: sql<number>`sum(${llmUsage.inputTokens})`,
  outputTokens: sql<number>`sum(${llmUsage.outputTokens})`,
};

/** 按 (task, model) 聚合；sinceMs 含边界，subjectId 为精确项目过滤。 */
export function summarizeUsage(options: UsageFilter = {}): UsageSummaryRow[] {
  return getDb()
    .select({ task: llmUsage.task, model: llmUsage.model, ...counters })
    .from(llmUsage)
    .where(usageWhere(options))
    .groupBy(llmUsage.task, llmUsage.model)
    .orderBy(asc(llmUsage.task), asc(llmUsage.model))
    .all();
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 按服务器日历补齐空档。当地时钟回拨时相同小时合并，跳过不存在的小时。 */
function fillPeriods(points: UsagePoint[], sinceMs: number | undefined, now: number, hourly: boolean) {
  if (!points.length) return [];
  const values = new Map(points.map((point) => [point.period, point]));
  const cursor = sinceMs === undefined ? new Date(points[0].period + 'T00:00:00') : new Date(sinceMs);
  cursor.setHours(0, 0, 0, 0);
  const trend: UsagePoint[] = [];
  while (cursor.getTime() <= now) {
    const period = hourly
      ? pad(cursor.getHours()) + ':00'
      : [cursor.getFullYear(), pad(cursor.getMonth() + 1), pad(cursor.getDate())].join('-');
    trend.push(values.get(period) ?? { period, calls: 0, inputTokens: 0, outputTokens: 0 });
    if (hourly) cursor.setHours(cursor.getHours() + 1, 0, 0, 0);
    else cursor.setHours(24, 0, 0, 0);
  }
  return trend;
}

/** 两种聚合共用读快照，避免 worker 在两次查询间写入导致合计不一致。 */
export function usageReport(
  options: UsageFilter & { untilMs: number; hourly: boolean },
): Pick<UsageReport, 'rows' | 'trend'> {
  return getDb().transaction((tx) => {
    const rows = summarizeUsage(options);
    const format = options.hourly ? '%H:00' : '%Y-%m-%d';
    const period = sql<string>`strftime(${format}, ${llmUsage.createdAt} / 1000, 'unixepoch', 'localtime')`;
    const points = tx.select({ period, ...counters })
      .from(llmUsage)
      .where(usageWhere(options))
      .groupBy(period)
      .orderBy(asc(period))
      .all();
    return { rows, trend: fillPeriods(points, options.sinceMs, options.untilMs, options.hourly) };
  });
}

/** 删除 cutoffMs 之前的行，返回删除行数。 */
export function pruneOldUsage(cutoffMs: number): number {
  const result = getDb().delete(llmUsage).where(lt(llmUsage.createdAt, cutoffMs)).run();
  return result.changes;
}
