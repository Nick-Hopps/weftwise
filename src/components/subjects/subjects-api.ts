import { apiFetch } from '@/lib/api-fetch';
import {
  type SubjectAppearance,
  type AugmentationLevel,
  type Subject,
  type SubjectListEntry,
} from '@/lib/contracts';

export interface CreateSubjectPayload extends Partial<SubjectAppearance> {
  slug?: string;
  name: string;
  description: string;
  augmentationLevel: AugmentationLevel;
}

export interface PatchSubjectPayload extends Partial<SubjectAppearance> {
  id: string;
  name?: string;
  description?: string;
  augmentationLevel?: AugmentationLevel;
}

export async function fetchSubjects(): Promise<SubjectListEntry[]> {
  const res = await apiFetch('/api/subjects');
  if (!res.ok) throw new Error(await readError(res));
  return res.json();
}

/** 统一解析后端 `{ error }`，回落到 HTTP 状态码。*/
async function readError(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return body.error ?? `HTTP ${res.status}`;
}

export async function patchSubject(payload: PatchSubjectPayload): Promise<SubjectListEntry> {
  const { id, ...body } = payload;
  const res = await apiFetch(`/api/subjects/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await readError(res));
  return res.json();
}

export class SubjectSlugGenerationError extends Error {}

export async function createSubject(payload: CreateSubjectPayload): Promise<SubjectListEntry> {
  const res = await apiFetch('/api/subjects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    if (body?.code === 'slug-generation-failed') throw new SubjectSlugGenerationError(body.error);
    throw new Error(body?.error ?? `HTTP ${res.status}`);
  }
  return res.json();
}

/** 导出下载 URL（浏览器直接导航触发下载，走 cookie 鉴权）。 */
export function subjectExportUrl(id: string): string {
  return `/api/subjects/${id}/export`;
}

/** 触发导出下载：浏览器直接导航，走 cookie 鉴权；`navigate` 可注入用于测试。 */
export function downloadSubjectExport(
  id: string,
  navigate: (url: string) => void = (url) => window.location.assign(url),
): void {
  navigate(subjectExportUrl(id));
}

export class ImportSubjectError extends Error {
  constructor(
    message: string,
    public code?: string,
  ) {
    super(message);
    this.name = 'ImportSubjectError';
  }
}

export interface ImportSubjectResult {
  subject: Subject;
  stats: { pages: number; sources: number; assets: number };
}

/** 导入归档 zip；slug 冲突时抛 code='slug-conflict'，可换 slug 重试。 */
export async function importSubject(file: File, slug?: string): Promise<ImportSubjectResult> {
  const form = new FormData();
  form.append('file', file);
  if (slug) form.append('slug', slug);
  const res = await apiFetch('/api/subjects/import', { method: 'POST', body: form });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    throw new ImportSubjectError(body.error ?? `HTTP ${res.status}`, body.code);
  }
  return res.json();
}

export interface DeleteSubjectResult {
  subjectId: string;
  /** 删完为零时服务端自动补出的接任 project（slug 恒为 `general`）；否则缺省。 */
  replacement?: SubjectListEntry;
}

export async function deleteSubject(id: string): Promise<DeleteSubjectResult> {
  const res = await apiFetch(`/api/subjects/${id}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(await readError(res));
  const body = (await res.json()) as { subjectId: string; replacement?: Subject };
  return {
    subjectId: body.subjectId,
    // 服务端补出的 project 必然是空的，直接补 pageCount 便于乐观写入列表缓存。
    ...(body.replacement ? { replacement: { ...body.replacement, pageCount: 0, sourceCount: 0 } } : {}),
  };
}
