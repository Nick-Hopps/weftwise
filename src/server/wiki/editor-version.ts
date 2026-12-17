import { createHash } from 'node:crypto';
import type { EditorSnapshot, Subject } from '@/lib/contracts';
import { previousPageSlugs } from '../db/repos/pages-repo';
import { readPageRawInSubject } from './wiki-store';

type Identity = Pick<Subject, 'id' | 'slug'>;

/** 编辑基准绑定主题、路径和完整文件，包含注释与元数据，独立于仅覆盖正文的阅读版本。 */
export function editorVersion(subjectId: string, slug: string, raw: string) {
  return createHash('sha256')
    .update(JSON.stringify([subjectId, slug]))
    .update(raw)
    .digest('hex');
}

export function readEditorSnapshot(subject: Identity, slug: string, title: string): EditorSnapshot | null {
  const raw = readPageRawInSubject(subject.slug, slug);
  if (raw === null) return null;
  const previousSlugs = previousPageSlugs(subject.id, slug);
  return {
    subjectId: subject.id,
    slug,
    title,
    raw,
    version: editorVersion(subject.id, slug, raw),
    ...(previousSlugs.length ? { previousSlugs } : {}),
  };
}

export class EditorVersionConflict extends Error {
  constructor(readonly slug: string) {
    super('The page changed after the editor loaded it.');
  }
}

export function assertEditorVersions(subject: Identity, versions: ReadonlyMap<string, string>) {
  for (const [slug, version] of versions) {
    const raw = readPageRawInSubject(subject.slug, slug);
    if (raw === null || editorVersion(subject.id, slug, raw) !== version) throw new EditorVersionConflict(slug);
  }
}
