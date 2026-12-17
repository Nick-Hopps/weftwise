/**
 * SQLite index update utilities.
 * Handles incremental (touched-slug) and full-rebuild indexing of wiki pages.
 */

import { createHash } from 'crypto';
import { lstatSync } from 'node:fs';
import { vaultPath } from '../config/env';
import { readPageInSubject, scanWikiPages } from './wiki-store';
import { buildWikiPath } from './page-identity';
import { parseFrontmatter } from './frontmatter';
import { parseWikiDocument } from './markdown';
import * as pagesRepo from '../db/repos/pages-repo';
import * as evidenceRepo from '../db/repos/evidence-repo';
import * as explainCardsRepo from '../db/repos/explain-cards-repo';
import * as highlightsRepo from '../db/repos/highlights-repo';
import * as subjectsRepo from '../db/repos/subjects-repo';
import { deleteProgress, indexReadingVersion } from '../db/repos/reading-progress-repo';
import { getRawDb } from '../db/client';
import type { WikiPage, SubjectId, Subject } from '@/lib/contracts';
import type { TitleResolver, ExtractedLink } from './wikilinks';

export function contentHash(content: string): string {
  return createHash('sha256').update(content).digest('hex').slice(0, 16);
}

interface SubjectAwareFrontmatter {
  title: string;
  created: string;
  updated: string;
  tags: string[];
  summary?: string;
}

function buildWikiPage(
  subjectId: SubjectId,
  subjectSlug: string,
  slug: string,
  rawContent: string,
  frontmatter: SubjectAwareFrontmatter
): WikiPage {
  return {
    subjectId,
    slug,
    title: frontmatter.title || slug,
    path: buildWikiPath(subjectSlug, slug),
    summary: frontmatter.summary ?? '',
    contentHash: contentHash(rawContent),
    tags: frontmatter.tags ?? [],
    createdAt: frontmatter.created || new Date().toISOString(),
    updatedAt: frontmatter.updated || new Date().toISOString(),
  };
}

function buildTitleResolver(currentSubject: Subject): TitleResolver {
  const titleMaps = new Map<string, Map<string, string>>([
    [currentSubject.slug, pagesRepo.getTitleToSlugMap(currentSubject.id)],
  ]);

  return (title: string, targetSubjectSlug = currentSubject.slug) => {
    let titleMap = titleMaps.get(targetSubjectSlug);
    if (!titleMap) {
      const targetSubject = subjectsRepo.getBySlug(targetSubjectSlug);
      if (!targetSubject) return undefined;
      titleMap = pagesRepo.getTitleToSlugMap(targetSubject.id);
      titleMaps.set(targetSubjectSlug, titleMap);
    }
    return titleMap.get(title) ?? titleMap.get(title.toLowerCase());
  };
}

function resolveLinkTargetSubject(
  link: ExtractedLink,
  fallbackSubject: Subject
): { targetSubjectId: SubjectId; targetSlug: string } | null {
  const { targetSubjectSlug, target } = link;
  if (!targetSubjectSlug || targetSubjectSlug === fallbackSubject.slug) {
    return {
      targetSubjectId: fallbackSubject.id,
      targetSlug: pagesRepo.resolvePageAlias(fallbackSubject.id, target) ?? target,
    };
  }
  const targetSubject = subjectsRepo.getBySlug(targetSubjectSlug);
  if (!targetSubject) return null;
  return {
    targetSubjectId: targetSubject.id,
    targetSlug: pagesRepo.resolvePageAlias(targetSubject.id, target) ?? target,
  };
}

/**
 * Update the SQLite index for a set of slugs within a single subject.
 *
 * Two passes so wikilinks between pages in the SAME batch resolve correctly:
 * 1. Upsert every page row + FTS entry (or delete missing files), so the
 *    title→slug map seen in pass 2 is complete for the touched batch.
 * 2. Re-extract wikilinks against the up-to-date title map and replace each
 *    page's outgoing links.
 *
 * Without the two passes, a fresh batch of pages whose bodies cite each other
 * by title (common with non-ASCII / Chinese titles) loses every cross-link to
 * `normalizeSlug` fallback, which strips most non-ASCII content.
 */
export function indexTouchedPages(
  subjectId: SubjectId,
  slugs: string[],
  options?: { deferReadingDeletes: boolean },
): void {
  if (slugs.length === 0) return;
  const subject = subjectsRepo.getById(subjectId);
  if (!subject) return;

  const presentSlugs: string[] = [];

  // Pass 1 — upsert pages / FTS, or delete missing files. No wikilink resolution
  // yet: the resolver built in pass 2 must see every freshly-upserted title.
  for (const slug of slugs) {
    const doc = readPageInSubject(subject.slug, slug, {
      currentSubjectSlug: subject.slug,
    });

    if (doc === null) {
      // 页面没了，掌握度证据也失去归属；留着会在同 slug 重建时复活旧判定。
      evidenceRepo.deleteByPage(subjectId, slug);
      // 深入解释卡片锚定该页正文，页面删除后失去归属（同 slug 重建时锚点也必然失配）。
      explainCardsRepo.deleteByPage(subjectId, slug);
      // 高亮同理：锚点绑定该页正文，页面删除即失去归属。
      highlightsRepo.deleteByPage(subjectId, slug);
      if (!options?.deferReadingDeletes) deleteProgress(subjectId, slug);
      pagesRepo.deletePage(subjectId, slug);
      pagesRepo.deletePageAliases(subjectId, slug);
      continue;
    }

    const rawContent = JSON.stringify(doc.frontmatter) + doc.body;
    const page = buildWikiPage(subjectId, subject.slug, slug, rawContent, doc.frontmatter);

    pagesRepo.upsertPage(page);
    indexReadingVersion(subjectId, slug, doc.body);
    pagesRepo.syncPageAliases(
      subjectId,
      slug,
      doc.frontmatter.aliases ?? [],
      doc.frontmatter.updated || new Date().toISOString(),
    );
    pagesRepo.updateFtsEntry(subjectId, slug, page.title, page.summary, doc.body);
    presentSlugs.push(slug);
  }

  // Pass 2 — resolve wikilinks with a title map that now includes the batch.
  const resolver = buildTitleResolver(subject);
  for (const slug of presentSlugs) {
    const doc = readPageInSubject(subject.slug, slug, {
      currentSubjectSlug: subject.slug,
      titleResolver: resolver,
    });
    if (!doc) continue;

    const outgoing = doc.links
      .map((link) => {
        const resolved = resolveLinkTargetSubject(link, subject);
        if (!resolved) return null;
        return { ...resolved, context: link.raw };
      })
      .filter((l): l is { targetSubjectId: SubjectId; targetSlug: string; context: string } => l !== null);

    pagesRepo.setLinksForPage(subjectId, slug, outgoing);
  }
}

/**
 * Full rebuild of the pages + wiki_links tables across all subjects.
 *
 * Two-pass per subject:
 * 1. Upsert every page so the title→slug map is complete.
 * 2. Re-extract and store wikilinks using the title resolver.
 */
export function rebuildPageIndex(options?: { ftsBodyOnly: boolean }): void {
  const sqlite = getRawDb();

  const rebuild = sqlite.transaction(() => {
    sqlite.exec('DELETE FROM pages_fts');
    sqlite.exec('DELETE FROM wiki_links');
    sqlite.exec('DELETE FROM page_aliases');
    sqlite.exec('DELETE FROM pages');

    const allSubjects = subjectsRepo.listSubjects();
    const scanned = scanWikiPages();

    // Group scanned pages by subject slug
    const bySubject = new Map<string, typeof scanned>();
    const paths = new Set(scanned.map((entry) => entry.relativePath));
    for (const entry of scanned) {
      // 老布局 wiki/foo.md 与 wiki/general/foo.md 可能共存。两轮只接受阅读器实际使用的规范文件。
      const canonical = buildWikiPath(entry.subjectSlug, entry.slug);
      if (canonical !== entry.relativePath) {
        if (paths.has(canonical)) continue;
        if (lstatSync(vaultPath(canonical), { throwIfNoEntry: false }))
          throw new Error('The wiki scan missed the canonical page. Verify the vault mount.');
      }
      const existing = bySubject.get(entry.subjectSlug) ?? [];
      existing.push(entry);
      bySubject.set(entry.subjectSlug, existing);
    }

    // Pass 1 — upsert pages and FTS rows for every known subject
    for (const subject of allSubjects) {
      const entries = bySubject.get(subject.slug) ?? [];
      for (const entry of entries) {
        const { data: frontmatter, body } = parseFrontmatter(entry.content);
        const page = buildWikiPage(
          subject.id,
          subject.slug,
          entry.slug,
          entry.content,
          frontmatter
        );
        pagesRepo.upsertPage(page);
        indexReadingVersion(subject.id, entry.slug, body, entry.relativePath === page.path);
        pagesRepo.syncPageAliases(
          subject.id,
          entry.slug,
          frontmatter.aliases ?? [],
          frontmatter.updated || new Date().toISOString(),
        );
        pagesRepo.updateFtsEntry(
          subject.id,
          entry.slug,
          page.title,
          page.summary,
          options?.ftsBodyOnly ? body : entry.content
        );
      }
    }

    // Pass 2 — resolve wikilinks with full title maps
    for (const subject of allSubjects) {
      const resolver = buildTitleResolver(subject);
      const entries = bySubject.get(subject.slug) ?? [];
      for (const entry of entries) {
        // 两轮解析使用同一份扫描结果，防止临时挂载变化造成页面、链接和全文索引不一致。
        const doc = parseWikiDocument(entry.content, {
          currentSubjectSlug: subject.slug,
          titleResolver: resolver,
        });

        const outgoing = doc.links
          .map((link) => {
            const resolved = resolveLinkTargetSubject(link, subject);
            if (!resolved) return null;
            return { ...resolved, context: link.raw };
          })
          .filter((l): l is { targetSubjectId: SubjectId; targetSlug: string; context: string } => l !== null);

        pagesRepo.setLinksForPage(subject.id, entry.slug, outgoing);
      }
    }
  });
  rebuild();
}

/**
 * Rebuild the FTS5 search index from the on-disk vault.
 */
export function rebuildSearchIndex(): void {
  const sqlite = getRawDb();
  sqlite.exec('DELETE FROM pages_fts');

  const allSubjects = subjectsRepo.listSubjects();
  const scanned = scanWikiPages();

  for (const subject of allSubjects) {
    const entries = scanned.filter((e) => e.subjectSlug === subject.slug);
    for (const entry of entries) {
      const doc = readPageInSubject(subject.slug, entry.slug, {
        currentSubjectSlug: subject.slug,
      });
      if (!doc) continue;
      pagesRepo.updateFtsEntry(
        subject.id,
        entry.slug,
        doc.frontmatter.title || entry.slug,
        doc.frontmatter.summary ?? '',
        doc.body
      );
    }
  }
}
