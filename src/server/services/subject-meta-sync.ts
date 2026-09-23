/**
 * project 改名后把 index/log 两篇元页面的标题（及 index 首句）同步为当前名。
 *
 * 元页面是系统路径维护的保护页，这里不经 page-write 护栏，直接走 Saga：
 * 定点替换（`retitleMetaPage`）→ createChangeset → validate → apply（vault 锁 + 重索引 + git）。
 * 无改动则零写入。失败由调用方决定如何呈现（改名路由记 `metaPagesSynced: false`）。
 * 见 `docs/specs/2026-09-23-subject-rename-meta-titles.md`。
 */

import { randomUUID } from 'crypto';
import type { ChangesetEntry, Subject } from '@/lib/contracts';
import { buildWikiPath } from '../wiki/page-identity';
import { retitleMetaPage } from '../wiki/meta-pages';
import { readPageRawInSubject } from '../wiki/wiki-store';
import {
  applyChangeset,
  captureSubjectMutationEpoch,
  createChangeset,
  validateChangeset,
} from '../wiki/wiki-transaction';

const META_KINDS = ['index', 'log'] as const;

export async function syncSubjectMetaTitles(
  subject: Pick<Subject, 'id' | 'slug' | 'name'>,
): Promise<{ updatedSlugs: string[] }> {
  const mutationEpoch = captureSubjectMutationEpoch(subject.id);
  const now = new Date().toISOString();

  const entries: ChangesetEntry[] = [];
  const updatedSlugs: string[] = [];
  for (const kind of META_KINDS) {
    const raw = readPageRawInSubject(subject.slug, kind);
    if (raw === null) continue;
    const next = retitleMetaPage(kind, raw, subject.name, now);
    if (next === null) continue;
    entries.push({ action: 'update', path: buildWikiPath(subject.slug, kind), content: next });
    updatedSlugs.push(kind);
  }
  if (entries.length === 0) return { updatedSlugs };

  const changeset = createChangeset(randomUUID(), subject, entries, mutationEpoch);
  const validation = validateChangeset(changeset);
  if (!validation.valid) {
    throw new Error(`meta page retitle changeset invalid: ${validation.errors.join('; ')}`);
  }
  await applyChangeset(changeset);
  return { updatedSlugs };
}
