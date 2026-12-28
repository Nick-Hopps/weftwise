import { notFound, permanentRedirect } from 'next/navigation';
import Link from 'next/link';
import { cookies } from 'next/headers';
import type { Metadata } from 'next';
import { readingConnections } from '@/server/reading-path/connections';
import { readingFooter } from '@/server/reading-path/footer';
import { readingVersion, selectionVersion } from '@/server/reading-path/body-version';
import { parseFrontmatter } from '@/server/wiki/frontmatter';
import { readReadingPath } from '@/server/reading-path/store';
import * as pagesRepo from '@/server/db/repos/pages-repo';
import * as subjectsRepo from '@/server/db/repos/subjects-repo';
import * as sourcesRepo from '@/server/db/repos/sources-repo';
import { GENERAL_SUBJECT_SLUG, META_PAGE_SLUGS } from '@/server/wiki/page-identity';
import { readPageInSubject, readPageRawInSubject } from '@/server/wiki/wiki-store';
import {
  locatePage as locatePageWithDeps,
  type ElsewhereHint,
  type PageLocation,
} from '@/server/wiki/locate-page';
import { cache } from 'react';
import { extractArticleToc } from '@/lib/article-toc';
import WikiReadingView from '@/components/wiki/wiki-reading-view';
import { RetitleNotice } from '@/components/wiki/retitle-notice';
import { PageSubjectSync } from '@/components/subjects/page-subject-sync';
import { decodeRouteSegments } from '@/lib/route-params';
import type { Subject } from '@/lib/contracts';
import { getServerI18n } from '@/lib/i18n/server';

const SUBJECT_COOKIE = 'wiki_subject';

interface WikiPageProps {
  params: Promise<{ slug: string[] }>;
  searchParams?: Promise<{ s?: string; resume?: string }>;
}

async function resolveActiveSubject(
  searchSubjectSlug?: string,
): Promise<{ subject: Subject; explicit: boolean }> {
  if (searchSubjectSlug) {
    const fromQuery = subjectsRepo.getBySlug(searchSubjectSlug);
    if (fromQuery) return { subject: fromQuery, explicit: true };
  }
  const store = await cookies();
  const slug = store.get(SUBJECT_COOKIE)?.value ?? GENERAL_SUBJECT_SLUG;
  const resolved = subjectsRepo.getBySlug(slug) ?? subjectsRepo.getFallbackSubject();
  if (!resolved) {
    throw new Error('No project exists yet');
  }
  return { subject: resolved, explicit: false };
}

/** 组合逻辑与测试在 `server/wiki/locate-page.ts`；这里只注入真实 repo。*/
const locatePage = cache(async (slug: string, searchSubjectSlug?: string): Promise<PageLocation> => {
  const { subject, explicit } = await resolveActiveSubject(searchSubjectSlug);
  return locatePageWithDeps(
    { slug, activeSubject: subject, explicitSubject: explicit },
    {
      getPageBySlug: pagesRepo.getPageBySlug,
      resolvePageAlias: pagesRepo.resolvePageAlias,
      findPageBySlugAcrossSubjects: pagesRepo.findPageBySlugAcrossSubjects,
      getSubjectById: subjectsRepo.getById,
    },
  );
});

export async function generateMetadata({ params, searchParams }: WikiPageProps): Promise<Metadata> {
  const { slug: slugParts } = await params;
  const slug = decodeRouteSegments(slugParts);
  const sp = (await searchParams) ?? {};
  const located = await locatePage(slug, sp.s);

  if (located.kind !== 'page') {
    const { t } = await getServerI18n();
    return { title: t('page.notFound') };
  }

  return {
    title: `${located.page.title} — ${located.subject.name}`,
    description: located.page.summary || undefined,
  };
}

export default async function WikiPage({ params, searchParams }: WikiPageProps) {
  const { slug: slugParts } = await params;
  const slug = decodeRouteSegments(slugParts);
  const sp = (await searchParams) ?? {};
  const located = await locatePage(slug, sp.s);

  if (located.kind === 'alias') {
    const params = new URLSearchParams();
    if (sp.s) params.set('s', sp.s);
    if (sp.resume === '1') params.set('resume', '1');
    permanentRedirect(`/wiki/${located.canonicalSlug}${params.size ? '?' + params : ''}`);
  }
  if (located.kind === 'elsewhere') {
    return (
      <WikiPageElsewhere
        slug={slug}
        hints={located.hints}
        activeSubjectName={located.subject.name}
      />
    );
  }
  if (located.kind === 'missing') notFound();

  const { subject, page } = located;

  const doc = readPageInSubject(subject.slug, slug);
  if (!doc) notFound();

  const directory = pagesRepo.getPageDirectory(subject.id);
  const titleSlugMap = Object.fromEntries(directory.titleToSlug);
  // 仅为本文实际出现、能直接确认目标的本主题 slug 补标题。沿用已读取的目录。
  const linkedSlugs = new Set(doc.links.filter(link => link.targetSubjectSlug === subject.slug
    && !link.alias && link.target === link.rawTitle
    && (directory.titleToSlug.get(link.rawTitle) ?? link.target) === link.target).map(link => link.target));
  const slugTitles = Object.fromEntries(directory.pages
    .filter(target => linkedSlugs.has(target.slug) && target.title.trim() && target.title !== target.slug)
    .map(target => [target.slug, target.title]));
  const connections = readingConnections({
    ...directory, subjectSlug: subject.slug, slug, body: doc.body, order: readReadingPath(subject.slug).order,
  });

  const backlinks = pagesRepo.getBacklinks(subject.id, slug);
  const article = !pagesRepo.isMetaPage(page) && !META_PAGE_SLUGS.has(slug);
  const footer = article ? readingFooter({
    subject, slug, pages: directory.pages, links: connections, backlinks,
    outgoing: pagesRepo.getOutgoingPages(subject.id, slug),
    subjectById: subjectsRepo.getById,
    readBody: target => {
      const raw = readPageRawInSubject(subject.slug, target);
      return raw === null ? null : parseFrontmatter(raw).body;
    },
  }) : undefined;
  const backlinkItems = article ? [] : backlinks.map((bl) => ({
    key: `${bl.subjectId}:${bl.slug}`,
    href:
      bl.subjectId === subject.id
        ? `/wiki/${bl.slug}`
        : `/wiki/${bl.slug}?s=${encodeURIComponent(subjectsRepo.getById(bl.subjectId)?.slug ?? '')}`,
    title: bl.title,
  }));

  const sourceCount = sourcesRepo.getSourcesForPage(subject.id, slug).length;

  return (
    <>
      {/* 页面自报 subject：客户端 store / cookie / 记忆页跟随服务端实际渲染的页面。*/}
      <PageSubjectSync subject={{ id: subject.id, slug: subject.slug }} />
      <RetitleNotice />
      <WikiReadingView
        key={subject.id + ':' + slug}
        reading={article ? { subjectId: subject.id, bodyVersion: readingVersion(doc.body), resume: sp.resume === '1' } : undefined}
        sourceVersion={selectionVersion(doc.body)}
        footer={footer}
        content={doc.body}
        headings={extractArticleToc(doc.body, slugTitles)}
        slug={slug}
        title={doc.frontmatter.title ?? page.title}
        tags={doc.frontmatter.tags ?? page.tags}
        created={doc.frontmatter.created ?? page.createdAt}
        updated={doc.frontmatter.updated ?? page.updatedAt}
        titleSlugMap={titleSlugMap}
        slugTitles={slugTitles}
        editHref={`/wiki/edit/${slug}?s=${encodeURIComponent(subject.slug)}`}
        subjectSlug={subject.slug}
        connections={connections}
        backlinks={backlinkItems}
        sourceCount={sourceCount}
      />
    </>
  );
}

async function WikiPageElsewhere({
  slug,
  hints,
  activeSubjectName,
}: {
  slug: string;
  hints: ElsewhereHint[];
  activeSubjectName: string;
}) {
  const { t } = await getServerI18n();
  return (
    <div className="max-w-content mx-auto px-6 py-12 w-full">
      <h1 className="text-xl font-semibold text-foreground">{t('page.notFound')}</h1>
      <p className="mt-2 text-sm text-foreground-secondary">
        {t(hints.length === 1 ? 'wiki.elsewhere.description.one' : 'wiki.elsewhere.description.many', {
          slug,
          subject: activeSubjectName,
          count: hints.length,
        })}
      </p>
      <ul className="mt-4 space-y-2">
        {hints.map(({ subject: owning, page }) => (
          <li key={owning.id}>
            <Link
              href={`/wiki/${page.slug}?s=${encodeURIComponent(owning.slug)}`}
              className="inline-flex items-center gap-2 px-3 h-9 rounded-md text-sm font-medium text-accent-strong bg-accent-subtle border border-accent/20 hover:bg-accent/15 hover:border-accent/40 transition-colors focus-ring"
            >
              <span>{page.title}</span>
              <span className="text-xs text-foreground-tertiary">
                {t('wiki.elsewhere.location', { subject: owning.name })}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
