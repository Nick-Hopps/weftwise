export type MasteryDueInfo =
  | { kind: 'today' }
  | { kind: 'overdue'; days: number }
  | { kind: 'future'; date: string };

const DAY_MS = 86_400_000;

function localDay(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

function localDateString(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * 把掌握度的 `dueAt` 归类为今天到期、逾期整天数或未来本地日期。
 * 无效值返回 null，由调用方决定不渲染到期行。
 */
export function describeMasteryDue(dueAt: string | null | undefined, now: Date): MasteryDueInfo | null {
  if (!dueAt) return null;
  const due = new Date(dueAt);
  if (Number.isNaN(due.getTime())) return null;
  const diffDays = Math.round((localDay(due) - localDay(now)) / DAY_MS);
  if (diffDays === 0) return { kind: 'today' };
  if (diffDays < 0) return { kind: 'overdue', days: -diffDays };
  return { kind: 'future', date: localDateString(due) };
}
