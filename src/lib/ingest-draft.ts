import { z } from 'zod';

const format = z.object({
  mode: z.enum(['auto', 'file', 'text', 'url', 'research']),
  input: z.string().optional(),
  kind: z.enum(['auto', 'text', 'markdown', 'url']).optional(),
  filename: z.string(),
  text: z.string(),
  urls: z.string(),
  topic: z.string(),
  target: z.string().min(1),
  reselect: z.boolean(),
});
export type IngestDraft = z.infer<typeof format>;
const key = (subject: string) => 'weftwise:ingest-draft:' + subject;

export function readIngestDraft(subject: string): IngestDraft | null {
  try {
    const parsed = format.safeParse(JSON.parse(sessionStorage.getItem(key(subject)) ?? 'null'));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** 只保存可恢复字段。浏览器拒绝存储或超出配额时由表单提示，仍允许提交。 */
export function saveIngestDraft(subject: string, draft: IngestDraft): boolean {
  try {
    sessionStorage.setItem(key(subject), JSON.stringify(format.parse(draft)));
    return true;
  } catch {
    return false;
  }
}

/** 离开页面后才收到成功回执时，仅清原工作主题中尚未被继续编辑的快照。 */
export function settleIngestDraft(workspace: string, submitted: IngestDraft, remaining?: string) {
  const current = readIngestDraft(workspace);
  if (!current || JSON.stringify(current) !== JSON.stringify(format.parse(submitted))) return;
  const next = { ...current };
  if (current.mode === 'auto') {
    next.input = remaining ?? '';
    if (!remaining) next.kind = 'auto';
  }
  if (current.mode === 'text') {
    next.filename = '';
    next.text = '';
  }
  if (current.mode === 'research') next.topic = '';
  if (current.mode === 'url') next.urls = remaining ?? '';
  if (current.mode === 'file') next.reselect = !!remaining;
  if (!remaining) {
    next.target = workspace;
    next.mode = current.mode === 'auto' ? 'auto' : 'file';
  }
  saveIngestDraft(workspace, next);
}
