import type { TaskFilter, TaskOverview, TaskPage, TaskSummary } from '@/lib/contracts';
import { taskTypesMatching } from '@/lib/task-search';
import { previewPolicies } from './checkpoints-repo';
import { getRawDb } from '../client';

const registered = new WeakSet<ReturnType<typeof getRawDb>>();
const CANCELED = `(j.status = 'failed' AND (
  j.cancel_requested = 1 OR CASE WHEN json_valid(j.result_json)
    THEN json_type(j.result_json,'$.cancelled') IS 'true' ELSE 0 END
))`;
const AUTH = `(j.type = 'ingest' AND j.status = 'failed' AND NOT ${CANCELED}
  AND CASE WHEN json_valid(j.result_json) THEN json_extract(j.result_json,'$.error.code') IS 'url-auth-required' ELSE 0 END)`;
// 列表上只允许来源名、研究主题与页面身份。不要回传 prompt、原始输入、错误堆栈或 URL 参数。
const LABEL = `CASE WHEN json_valid(j.params_json) THEN COALESCE(
  json_extract(j.params_json, '$.filename'), json_extract(j.params_json, '$.topic'),
  json_extract(j.params_json, '$.slug'), json_extract(j.params_json, '$.pageSlug'),
  json_extract(j.params_json, '$.title'), json_extract(j.params_json, '$.url')
) END`;
const SELECT = `SELECT j.id, j.type, j.subject_id AS subjectId,
  s.name AS subjectName, s.slug AS subjectSlug,
  CASE WHEN ${CANCELED} THEN 'cancelled' ELSE j.status END AS status,
  ${AUTH} AS requiresAuth, ${LABEL} AS label,
  j.created_at AS createdAt, j.started_at AS startedAt, j.completed_at AS completedAt,
  j.attempt_count AS attemptCount
  FROM jobs j LEFT JOIN subjects s ON j.subject_id = s.id`;
const order = ' ORDER BY j.created_at DESC, j.id DESC';
const pageSize = 40;

function publicLabel(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const label = value.trim();
  if (!/^https?:\/\//i.test(label)) return label.slice(0, 320);
  try {
    const url = new URL(label);
    return (url.origin + url.pathname).slice(0, 320);
  } catch {
    return null;
  }
}

type Row = Omit<TaskSummary, 'requiresAuth'> & { requiresAuth: number };
function summary(row: Row): TaskSummary {
  return { ...row, label: publicLabel(row.label), requiresAuth: row.requiresAuth === 1 };
}

/** 高频读取只取在途和有界的近期记录。旧授权需要额外保留入口，不能随最近记录滚掉。 */
export function taskOverview(): TaskOverview {
  const db = getRawDb();
  function rows(where: string) {
    return (db.prepare(SELECT + ' WHERE ' + where).all() as Row[]).map(summary);
  }
  return db.transaction(() => {
    const active = rows("j.status IN ('pending','running')" + order);
    const ingests = new Map(
      active.filter((item) => item.type === 'ingest' && item.status === 'running').map((item) => [item.id, item]),
    );
    // 批量查当前轮次，再按可见任务汇总。两次查询与任务数量无关，不读取正文和图片。
    if (ingests.size) {
      const visible = previewPolicies([...ingests.keys()]);
      const counts = db
        .prepare(
          `SELECT job_id AS id, COUNT(*) FILTER (WHERE kind='writer-page') AS written,
        MAX(CASE WHEN kind='plan' AND key='' AND json_valid(data_json)
          THEN json_array_length(data_json, '$.plan.pages') END) AS total
        FROM ingest_checkpoints WHERE job_id IN (SELECT value FROM json_each(?))
        AND kind IN ('plan', 'writer-page') GROUP BY job_id`,
        )
        .all(JSON.stringify([...visible.keys()])) as { id: string; written: number; total: number | null }[];
      for (const { id, written, total } of counts) {
        const item = ingests.get(id);
        if (item && total) item.ingestProgress = { written, total };
      }
    }
    return {
      active,
      recent: rows("j.status IN ('completed','failed')" + order + ' LIMIT 8'),
      attention: rows("j.status='failed' AND j.type='ingest' AND " + AUTH + order + ' LIMIT 5'),
    };
  })();
}

export function trackedTasks(ids: string[]): TaskSummary[] {
  const rows = getRawDb()
    .prepare(SELECT + ' WHERE j.id IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify(ids)) as Row[];
  return rows.map(summary);
}

interface Filter {
  subjectId?: string;
  status: TaskFilter;
  q?: string;
  selected?: string;
  before?: string;
}

/** 游标按 created_at 和 id 续读，避免新任务入队时 offset 翻页重行。 */
export function taskPage(filter: Filter): TaskPage {
  const db = getRawDb();
  const where: string[] = [];
  const args: Record<string, string> = {};
  if (filter.subjectId) {
    where.push('j.subject_id=@subjectId');
    args.subjectId = filter.subjectId;
  }
  if (filter.status === 'active') where.push("j.status IN ('running','pending')");
  else if (filter.status === 'cancelled') where.push(CANCELED);
  else if (filter.status === 'failed') where.push("j.status='failed' AND NOT " + CANCELED);
  else if (filter.status === 'completed') where.push("j.status='completed'");
  if (filter.q) {
    if (!registered.has(db)) {
      db.function('task_public_label', { deterministic: true }, publicLabel);
      registered.add(db);
    }
    args.types = JSON.stringify(taskTypesMatching(filter.q));
    where.push(`(j.type IN (SELECT value FROM json_each(@types)) OR instr(lower(
      j.id||' '||j.type||' '||coalesce(s.name,'')||' '||coalesce(s.slug,'')||' '||
      coalesce(task_public_label(label),'')),lower(@q))>0)`);
    args.q = filter.q;
  }
  if (filter.before) {
    where.push('(j.created_at,j.id)<(SELECT created_at,id FROM jobs WHERE id=@before)');
    args.before = filter.before;
  }
  const filtered = SELECT + ' WHERE ' + (where.join(' AND ') || '1');
  return db.transaction(() => {
    const rows = db.prepare(filtered + order + ' LIMIT ?').all(args, pageSize + 1) as Row[];
    const items = rows.slice(0, pageSize).map(summary);
    let selected: TaskSummary | null = null;
    if (filter.selected && !filter.before) {
      const found = items.find((t) => t.id === filter.selected);
      if (found) selected = found;
      else {
        const row = db.prepare(filtered + ' AND j.id=@selected').get({ ...args, selected: filter.selected }) as
          Row | undefined;
        if (row) selected = summary(row);
      }
    }
    return { items, selected, next: rows.length > pageSize ? items.at(-1)!.id : null };
  })();
}
