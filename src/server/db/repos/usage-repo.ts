import { and, asc, count, eq, gte, lt, lte, sql } from 'drizzle-orm';
import { getDb, getRawDb } from '../client';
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

function localPeriod(date: Date, hourly: boolean) {
  return hourly
    ? pad(date.getHours()) + ':00'
    : [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
}

// 容器的系统时区数据可能与 Node 不同。分组、补零和路由的零点统一使用 Node Date。
const registered = new WeakSet<ReturnType<typeof getRawDb>>();

function registerUsagePeriod() {
  const db = getRawDb();
  if (registered.has(db)) return;
  db.function('usage_period', (timestamp: number, hourly: number) => localPeriod(new Date(timestamp), !!hourly));
  registered.add(db);
}

/** 只增加空时段，保留全部实际记录。回拨时合并同名小时。 */
function fillPeriods(points: UsagePoint[], sinceMs: number | undefined, now: number, hourly: boolean) {
  if (!points.length) return [];
  const values = new Map(points.map((point) => [point.period, point]));
  const start = hourly ? now : sinceMs ?? points[0].period + 'T00:00:00';
  const cursor = new Date(start);
  cursor.setHours(0, 0, 0, 0);
  while (cursor.getTime() <= now) {
    const period = localPeriod(cursor, hourly);
    if (!values.has(period)) values.set(period, { period, calls: 0, inputTokens: 0, outputTokens: 0 });
    // 当天只遍历一个自然日。沿真实分钟推进，覆盖在非整点跳时后仅剩部分分钟的小时。
    if (hourly) cursor.setTime(cursor.getTime() + 60_000);
    else cursor.setHours(24, 0, 0, 0);
  }
  return [...values.values()].sort((a, b) => a.period.localeCompare(b.period));
}

/** 两种聚合共用读快照，避免 worker 在两次查询间写入导致合计不一致。 */
export function usageReport(
  options: UsageFilter & { untilMs: number; hourly: boolean },
): Pick<UsageReport, 'rows' | 'trend'> {
  registerUsagePeriod();
  return getDb().transaction((tx) => {
    const rows = summarizeUsage(options);
    const period = sql<string>`usage_period(${llmUsage.createdAt}, ${options.hourly ? 1 : 0})`;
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
