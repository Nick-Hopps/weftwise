import type { TaskFilter, TaskSummary } from './contracts';
import { messages } from './i18n/messages';

const typePrefix = 'tasks.type.';
const typeNames = Object.values(messages).flatMap((catalog) =>
  Object.entries(catalog)
    .filter(([key]) => key.startsWith(typePrefix))
    .map(([key, label]) => ({ type: key.slice(typePrefix.length), name: label.toLowerCase() })),
);

export function taskTypesMatching(q: string) {
  const needle = q.toLowerCase();
  return typeNames.filter((row) => row.name.includes(needle)).map((row) => row.type);
}

export const taskIsActive = ({ status }: TaskSummary) => status === 'pending' || status === 'running';

// 摘要只能提示列表需要重读，不能本地生成分页或替换任务状态。
export function taskListOutOfSync(
  rows: TaskSummary[],
  latest: TaskSummary[],
  filter: { subject: string; status: TaskFilter; q: string; pin?: string },
  boundary?: TaskSummary,
) {
  const visible = new Map(rows.map((item) => [item.id, item]));
  const known = new Map(latest.map((item) => [item.id, item]));
  for (const item of rows) {
    const seen = known.get(item.id);
    if (
      !seen
        ? taskIsActive(item)
        : seen.status !== item.status ||
          seen.attemptCount !== item.attemptCount ||
          seen.requiresAuth !== item.requiresAuth
    )
      return true;
  }

  // 定位到的较早任务不参与分页边界计算。先核对主题和状态，关键词只匹配可见字段。
  const types = filter.q ? taskTypesMatching(filter.q) : [];
  return latest.some((item) => {
    if (visible.has(item.id) || (filter.subject && filter.subject !== item.subjectId)) return false;
    if (
      filter.status === 'active'
        ? !taskIsActive(item)
        : filter.status !== 'all' && item.status !== filter.status
    )
      return false;
    if (
      boundary &&
      item.id !== filter.pin &&
      (item.createdAt < boundary.createdAt || (item.createdAt === boundary.createdAt && item.id < boundary.id))
    )
      return false;
    return (
      !filter.q ||
      types.includes(item.type) ||
      [item.id, item.type, item.subjectName, item.subjectSlug, item.label]
        .join(' ')
        .toLowerCase()
        .includes(filter.q.toLowerCase())
    );
  });
}
