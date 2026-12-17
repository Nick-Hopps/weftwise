import type { Job, TaskOverview, TaskSummary, TaskStatus } from '@/lib/contracts';

type ApiFetch = (input: string, init?: RequestInit) => Promise<Response>;

/** 提醒可能早于最近八条。重试或取消后的新状态优先，不重新置顶旧错误。 */
export function taskMenuRows(data: TaskOverview | undefined, notice: TaskSummary | null) {
  const rows = [...(data?.attention ?? []), ...(data?.active ?? []), ...(data?.recent ?? [])];
  const current = notice && (rows.find((row) => row.id === notice.id) ?? notice);
  if (current?.status === 'failed') rows.unshift(current);
  return Array.from(new Map(rows.map((row) => [row.id, row])).values()).slice(0, 5);
}

/** 旧列表仍在路上时保留去重记录。否则只需覆盖当前在途、终态摘要和未消费的观察。 */
export function pruneTaskNotifications(
  sent: Map<string, unknown>,
  active: ReadonlySet<string>,
  terminal: readonly Pick<TaskSummary, 'id'>[],
  observed: ReadonlyMap<string, unknown>,
  fetching: boolean,
) {
  if (fetching || !sent.size) return;
  const recent = new Set(terminal.map((item) => item.id));
  for (const id of sent.keys()) {
    if (!active.has(id) && !recent.has(id) && !observed.has(id)) sent.delete(id);
  }
}

export function shouldRefreshPageForCompletedJob(type: Job['type'], status: TaskStatus) {
  return type === 'image-insert' && status === 'completed';
}

export async function requestTrackedJobCancel(jobId: string, apiFetch: ApiFetch): Promise<void> {
  const response = await apiFetch(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: 'POST',
  });
  if (response.ok) return;
  const payload = (await response.json().catch(() => ({}))) as { error?: unknown };
  throw new Error(
    typeof payload.error === 'string' && payload.error
      ? payload.error
      : `Task cancellation failed (${response.status})`,
  );
}
