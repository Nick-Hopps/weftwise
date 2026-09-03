import { notFound, permanentRedirect } from 'next/navigation';
import Link from 'next/link';
import { cookies } from 'next/headers';
import type { Metadata } from 'next';
import * as pagesRepo from '@/server/db/repos/pages-repo';
import * as subjectsRepo from '@/server/db/repos/subjects-repo';
import * as sourcesRepo from '@/server/db/repos/sources-repo';
import { GENERAL_SUBJECT_SLUG } from '@/server/wiki/page-identity';
import { readPageInSubject } from '@/server/wiki/wiki-store';
import { serializeWikiDocument } from '@/server/wiki/markdown';
import WikiReadingView from '@/components/wiki/wiki-reading-view';
import { RetitleNotice } from '@/components/wiki/retitle-notice';
import { PageSubjectSync } from '@/components/subjects/page-subject-sync';
import { decodeRouteSegments } from '@/lib/route-params';
import type { Subject } from '@/lib/contracts';
import { getServerI18n } from '@/lib/i18n/server';

const SUBJECT_COOKIE = 'wiki_subject';

interface WikiPageProps {
  params: Promise<{ slug: string[] }>;
  searchParams?: Promise<{ s?: string }>;
}

async function resolveActiveSubject(searchSubjectSlug?: string): Promise<Subject> {
  if (searchSubjectSlug) {
    const fromQuery = subjectsRepo.getBySlug(searchSubjectSlug);
    if (fromQuery) return fromQuery;
  }
  const store = await cookies();
  const slug = store.get(SUBJECT_COOKIE)?.value ?? GENERAL_SUBJECT_SLUG;
  const resolved = subjectsRepo.getBySlug(slug) ?? subjectsRepo.getFallbackSubject();
  if (!resolved) {
    throw new Error('No project exists yet');
  }
  return resolved;
}

export async function generateMetadata({ params, searchParams }: WikiPageProps): Promise<Metadata> {
  const { slug: slugParts } = await params;
  const slug = decodeRouteSegments(slugParts);
  const sp = (await searchParams) ?? {};
  const subject = await resolveActiveSubject(sp.s);
  const canonicalSlug = pagesRepo.resolvePageAlias(subject.id, slug) ?? slug;
  const page = pagesRepo.getPageBySlug(subject.id, canonicalSlug);

  if (!page) {
    const { t } = await getServerI18n();
    return { title: t('page.notFound') };
  }

  return {
    title: `${page.title} — ${subject.name}`,
    description: page.summary || undefined,
  };
}

export default async function WikiPage({ params, searchParams }: WikiPageProps) {
  const { slug: slugParts } = await params;
  const slug = decodeRouteSegments(slugParts);
  const sp = (await searchParams) ?? {};
  const subject = await resolveActiveSubject(sp.s);

  const page = pagesRepo.getPageBySlug(subject.id, slug);
  if (!page) {
    const canonicalSlug = pagesRepo.resolvePageAlias(subject.id, slug);
    if (canonicalSlug) {
      permanentRedirect(
        `/wiki/${canonicalSlug}${sp.s ? `?s=${encodeURIComponent(sp.s)}` : ''}`,
      );
    }
    const elsewhere = pagesRepo
      .findPageBySlugAcrossSubjects(slug)
      .filter((p) => p.subjectId !== subject.id);
    if (elsewhere.length > 0) {
      const hints = elsewhere
        .map((p) => {
          const owning = subjectsRepo.getById(p.subjectId);
          return owning
            ? { subject: owning, page: p }
            : null;
        })
        .filter((h): h is { subject: Subject; page: typeof elsewhere[number] } => h !== null);

      return <WikiPageElsewhere slug={slug} hints={hints} activeSubjectName={subject.name} />;
    }
    notFound();
  }

  const doc = readPageInSubject(subject.slug, slug);
  if (!doc) notFound();

  const titleSlugMap = Object.fromEntries(pagesRepo.getTitleToSlugMap(subject.id));

  const backlinks = pagesRepo.getBacklinks(subject.id, slug);
  const backlinkItems = backlinks.map((bl) => ({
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
        content={doc.body}
        rawContent={serializeWikiDocument(doc)}
        slug={slug}
        title={doc.frontmatter.title ?? page.title}
        tags={doc.frontmatter.tags ?? page.tags}
        sources={doc.frontmatter.sources ?? []}
        created={doc.frontmatter.created ?? page.createdAt}
        updated={doc.frontmatter.updated ?? page.updatedAt}
        titleSlugMap={titleSlugMap}
        editHref={`/wiki/edit/${slug}?s=${encodeURIComponent(subject.slug)}`}
        subjectSlug={subject.slug}
        backlinks={backlinkItems}
        sourceCount={sourceCount}
      />
    </>
  );
}

interface ElsewhereHint {
  subject: Subject;
  page: { slug: string; title: string; subjectId: string };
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
