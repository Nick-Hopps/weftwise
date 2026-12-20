import { createHash } from 'node:crypto';
import type { ChangesetEntry, IngestPreview, IngestPreviewPage, Job, Subject } from '@/lib/contracts';
import { resultSlugs } from '@/lib/task-results';
import { previewCheckpoints, previewPolicies, previewVersions } from '../db/repos/checkpoints-repo';
import * as pagesRepo from '../db/repos/pages-repo';
import { getById } from '../db/repos/subjects-repo';
import { previewSources } from '../db/repos/sources-repo';
import { chunkVersion, PREVIEW_SOURCE_LIMIT } from '../sources/preview-version';
import { readPreviewMetadata } from '../sources/source-store';
import { readUrlSourceReference } from '../sources/url-source';
import { sortByReadingPath } from '../reading-path/sort';
import { withSubjectParam } from '@/lib/subject-nav';
import { readReadingPath } from '../reading-path/store';
import { parseFrontmatter } from '../wiki/frontmatter';
import { isCanonicalPageSlug, META_PAGE_SLUGS, buildWikiPath } from '../wiki/page-identity';
import { readPageRawInSubject } from '../wiki/wiki-store';
import { degradeAllFigureSlots } from '../wiki/figure-slot';
import type { SectionedOutline } from '../agents/runtime/sectioned-writer';

type Ref = { sourceId: string; chunkIds?: string[] };
type Planned = { slug: string; title: string; summary?: string; sourceRefs?: Ref[] };
type Snapshot = ReturnType<typeof previewCheckpoints>;
const stages = [
  ['verifier-page', 'reviewed'],
  ['enricher-page', 'enriched'],
  ['figure-page', 'illustrated'],
  ['writer-page', 'draft'],
] as const;

function excerpts(
  subject: Subject,
  job: Job,
  slug: string | null,
  allowText: boolean,
  refs: Ref[] = [],
): IngestPreview['sources'] {
  let params: { sourceId?: string; sources?: Ref[] };
  try {
    params = JSON.parse(job.paramsJson) ?? {};
  } catch {
    return [];
  }
  const allowed = (
    Array.isArray(params.sources) ? params.sources.map((x) => x?.sourceId) : [params.sourceId]
  ).filter((id): id is string => typeof id === 'string' && !!id);
  const ids = allowed.filter((id) => refs.some((r) => r.sourceId === id));
  const scope = job.status === 'completed' && slug ? { page: slug } : { ids: ids.length ? ids : allowed };
  const versions = previewVersions(job.id, Array.isArray(params.sources));
  return previewSources(subject.id, scope, PREVIEW_SOURCE_LIMIT).map((src) => {
    const { id } = src;
    const ref = src.metadataJson === null ? null : readUrlSourceReference({ metadataJson: src.metadataJson });
    const meta = allowText && src.metadataJson !== null ? readPreviewMetadata(subject, id) : null;
    const blocks = Array.isArray(meta?.chunks)
      ? meta.chunks.filter((c) => typeof c?.text === 'string' && typeof c.id === 'string')
      : [];
    // URL 被另一个任务重新抓取时块号会重复，不能将新网页当作旧任务的依据。
    const verified = !ref || (!!blocks.length && versions.get(id) === chunkVersion(blocks));
    const chunks = verified ? blocks : [];
    const keys = new Set(refs.filter((r) => r.sourceId === id).flatMap((r) => r.chunkIds ?? []));
    const matches = chunks.filter((c) => keys.has(c.id));
    const text =
      (matches.length ? matches : chunks)
        .slice(0, 5)
        .map((c) => c.text)
        .join('\n\n') || (!ref && typeof meta?.readerText === 'string' ? meta.readerText : '');
    return {
      name: ref?.title || src.filename,
      text: text.slice(0, 6000),
      matched: !!matches.length,
      url: ref?.originUrl ?? withSubjectParam('/sources/' + encodeURIComponent(id), subject.slug),
    };
  });
}

function plannedPages(
  plan: Planned[],
  subject: Subject,
  snap: Snapshot,
  allowedStages: (typeof stages)[number][],
): IngestPreviewPage[] {
  const byKind = new Map<string, Set<string>>();
  for (const { kind, key } of snap.keys) {
    if (!byKind.has(kind)) byKind.set(kind, new Set());
    byKind.get(kind)!.add(key);
  }
  const seen = new Set<string>();
  return plan.flatMap((p) => {
    const slug = p.slug;
    if (typeof slug !== 'string' || !slug || seen.has(slug) || META_PAGE_SLUGS.has(slug)) return [];
    seen.add(slug);
    const stage = allowedStages.find(([key]) => byKind.get(key)?.has(slug))?.[1];
    const outline = !stage ? snap.read<SectionedOutline>('writer-outline', slug) : undefined;
    const total = outline?.sections?.length ?? 0;
    let saved = 0;
    while (saved < total && byKind.get('writer-section')?.has(saved + '::' + slug)) saved++;
    return [
      {
        slug,
        title: p.title || slug,
        summary: p.summary ?? '',
        update: !!pagesRepo.getPageBySlug(subject.id, slug),
        stage: stage ?? (total ? 'sections' : 'planned'),
        saved,
        total,
      },
    ];
  });
}
export function publishedPages(job: Job, subject: Subject): IngestPreviewPage[] {
  let result: Record<string, unknown>;
  try {
    result = JSON.parse(job.resultJson ?? '{}') ?? {};
  } catch {
    return [];
  }
  const slugs = resultSlugs(result);
  const pages = [...slugs].flatMap((slug) => {
    const p = pagesRepo.getPageBySlug(subject.id, slug);
    if (!p || pagesRepo.isMetaPage(p) || META_PAGE_SLUGS.has(slug) || !isCanonicalPageSlug(slug)) return [];
    return [
      {
        slug,
        title: p.title,
        summary: p.summary,
        update: Array.isArray(result.pagesUpdated) && result.pagesUpdated.includes(slug),
        stage: 'published' as const,
        saved: 0,
        total: 0,
      },
    ];
  });
  return sortByReadingPath(pages, readReadingPath(subject.slug).order);
}
function draft(
  snap: Snapshot,
  subject: Subject,
  page: IngestPreviewPage,
  allowedStages: (typeof stages)[number][],
) {
  const { slug } = page;
  const writer = snap.read<ChangesetEntry>('writer-page', slug);
  if (!writer) {
    const outline = snap.read<SectionedOutline>('writer-outline', slug);
    const headings = outline?.sections?.map((s) => s.heading) ?? [];
    const blocks = [outline?.lead ?? ''];
    for (let i = 0; i < page.saved; i++) {
      const section = snap.read<{ body: string }>('writer-section', i + '::' + slug);
      if (!section?.body) break;
      blocks.push('## ' + headings[i] + '\n\n' + section.body);
    }
    return { content: blocks.join('\n\n'), headings, attachments: [] };
  }
  for (const [key] of allowedStages) {
    const row = key === 'writer-page' ? writer : snap.read<ChangesetEntry & { draftHash?: string }>(key, slug);
    if (!row?.content) continue;
    if (key === 'figure-page') {
      if (
        !('draftHash' in row) ||
        row.draftHash !==
          createHash('sha256')
            .update(writer.content ?? '')
            .digest('hex')
      )
        continue;
    } else if (row.path !== buildWikiPath(subject.slug, slug)) continue;
    return { content: row.content, headings: [], attachments: row.attachments ?? [] };
  }
  return { content: '', headings: [], attachments: [] };
}

export function ingestPreview(
  job: Job,
  subject: Subject,
  query: URLSearchParams,
): IngestPreview | Uint8Array | null {
  const completed = job.status === 'completed';
  const snap = previewCheckpoints(job.id);
  const policy = !completed && job.status !== 'pending' ? previewPolicies([job.id]).get(job.id) : undefined;
  const allowedStages = stages.filter(([key]) => policy?.augment || key === 'writer-page');
  const plan = !policy ? [] : (snap.read<{ plan: { pages: Planned[] } }>('plan', '')?.plan?.pages ?? []);
  const pages = completed ? publishedPages(job, subject) : plannedPages(plan, subject, snap, allowedStages);
  const selected = pages.find((p) => p.slug === query.get('slug')) ?? pages[0];
  const slug = selected?.slug ?? null;
  const doc =
    selected && !completed
      ? draft(snap, subject, selected, allowedStages)
      : { content: slug ? (readPageRawInSubject(subject.slug, slug) ?? '') : '', headings: [], attachments: [] };
  const prefix = 'assets/' + subject.slug + '/';
  const assets = doc.attachments.filter(
    (a) =>
      a.auxiliaryKind === 'asset' &&
      a.assetFor === slug &&
      a.contentEncoding === 'base64' &&
      a.path.startsWith(prefix) &&
      /^[\w-]+\.webp$/.test(a.path.slice(prefix.length)) &&
      doc.content.includes('/api/' + a.path),
  );
  if (query.has('asset')) {
    if (!slug || query.get('slug') !== slug || completed) return null;
    const asset = assets.find((a) => a.path === prefix + query.get('asset'));
    if (!asset?.content) return null;
    const buf = Buffer.from(asset.content, 'base64');
    return buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP' ? buf : null;
  }
  const body = degradeAllFigureSlots(parseFrontmatter(doc.content).body).content;
  const links =
    slug && completed
      ? pagesRepo.getOutgoingPages(subject.id, slug).flatMap((p) => {
          const target = p.subjectId === subject.id ? subject : getById(p.subjectId);
          return target ? [{ slug: p.slug, title: p.title, subjectSlug: target.slug }] : [];
        })
      : [];
  return {
    pages,
    status: job.status,
    attempt: job.attemptCount,
    selected: slug,
    body,
    headings: doc.headings,
    images: assets.map((a) => '/api/' + a.path),
    links,
    sources:
      query.get('sources') === '1'
        ? excerpts(subject, job, slug, completed || !!policy, plan.find((p) => p.slug === slug)?.sourceRefs)
        : [],
  };
}
