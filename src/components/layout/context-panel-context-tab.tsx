'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { Link2, FileText } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useApiFetch } from '@/lib/api-fetch';
import { useSubjectDirectory } from '@/components/subjects/use-subject-directory';
import { useReadingDock } from './reading-dock';
import { readingMetrics } from '@/lib/reading-metrics';
import { withSubjectParam } from '@/lib/subject-nav';
import { Button } from '@/components/ui/button';
import { WorkspaceState } from '@/components/ui/workspace-page';
import { SectionLabel } from '@/components/ui/panel';
import { TagLink } from '@/components/wiki/tag-link';
import { useI18n } from '@/components/i18n-provider';

function GraphLoading() {
  const { t } = useI18n();
  return (
    <div className="w-full h-48 rounded-md border border-border bg-canvas flex items-center justify-center text-xs text-foreground-tertiary">
      {t('context.loadingGraph')}
    </div>
  );
}

const MiniGraphView = dynamic(
  () => import('@/components/graph/mini-graph-view').then((m) => ({ default: m.MiniGraphView })),
  {
    ssr: false,
    loading: GraphLoading,
  },
);

interface PageDetail {
  slug: string;
  title: string;
  content: string;
  frontmatter: {
    title: string;
    created: string;
    updated: string;
    tags: string[];
    sources: string[];
  } | null;
  outgoing?: PageDetail['backlinks'];
  backlinks: { subjectId: string; slug: string; title: string }[];
}

interface ContextTabProps {
  slug: string | null;
  view?: 'info' | 'related';
  onNavigate?: () => void;
}

export function ContextPanelContextTab({ slug, view, onNavigate }: ContextTabProps) {
  const { t, formatDate } = useI18n();
  const dock = useReadingDock();
  const apiFetch = useApiFetch();
  const { id: subjectId, slug: subjectSlug, byId } = useSubjectDirectory();
  const {
    data: pageDetail,
    isLoading,
    isError,
    refetch,
  } = useQuery({
    queryKey: ['page-detail', subjectId, slug],
    queryFn: async () => {
      if (!slug) return null;
      const res = await apiFetch(`/api/pages/${slug}`);
      if (!res.ok) throw new Error('Page ' + res.status);
      return (await res.json()) as PageDetail;
    },
    enabled: !!slug && !!subjectId,
    staleTime: 30_000,
  });

  if (!slug) {
    return (
      <div className="flex flex-col items-center justify-center text-center px-6 py-12 gap-2 h-full">
        <FileText className="h-6 w-6 text-foreground-tertiary" aria-hidden />
        <p className="text-sm font-medium text-foreground">{t('context.noPage.title')}</p>
        <p className="text-xs text-foreground-secondary max-w-[240px]">{t('context.noPage.description')}</p>
      </div>
    );
  }

  if (isError) {
    return (
      <WorkspaceState
        role="alert"
        title={t('context.loadFailed')}
        action={
          <Button intent="outline" onClick={() => void refetch()}>
            {t('common.retry')}
          </Button>
        }
      />
    );
  }

  const fm = pageDetail?.frontmatter;
  const backlinks = (pageDetail?.backlinks ?? []).filter(
    (link) => link.subjectId !== subjectId || link.slug !== slug,
  );
  const outgoing = pageDetail?.outgoing ?? [];
  const { words: wordCount } = readingMetrics(pageDetail?.content ?? '');

  return (
    <div className="flex flex-col h-full overflow-y-auto">
      <div className="space-y-6 p-5">
        {view !== 'related' && (
          <>
            {/* Metadata as property list */}
            <section aria-labelledby="ctx-meta">
              <SectionLabel id="ctx-meta" className="mb-2">
                {t('context.properties')}
              </SectionLabel>
              {isLoading || !pageDetail ? (
                <div className="space-y-2">
                  {[1, 2, 3].map((i) => (
                    <div key={i} className="h-4 rounded bg-subtle animate-pulse" />
                  ))}
                </div>
              ) : (
                <dl className="grid grid-cols-[86px_minmax(0,1fr)] items-baseline gap-y-2.5 text-[13px]">
                  <dt className="text-foreground-secondary">{t('context.created')}</dt>
                  <dd className="text-xs text-foreground">
                    {fm?.created
                      ? formatDate(fm.created, { year: 'numeric', month: 'short', day: 'numeric' })
                      : '—'}
                  </dd>
                  <dt className="text-foreground-secondary">{t('context.updated')}</dt>
                  <dd className="text-xs text-foreground">
                    {fm?.updated
                      ? formatDate(fm.updated, { year: 'numeric', month: 'short', day: 'numeric' })
                      : '—'}
                  </dd>
                  <dt className="text-foreground-secondary">{t('context.words')}</dt>
                  <dd className="text-xs text-foreground tabular-nums">{wordCount}</dd>
                  {fm?.tags && fm.tags.filter((t) => t !== 'meta').length > 0 && (
                    <>
                      <dt className="text-foreground-secondary pt-0.5">{t('context.tags')}</dt>
                      <dd className="flex flex-wrap gap-1">
                        {fm.tags
                          .filter((t) => t !== 'meta')
                          .map((t) => (
                            <TagLink key={t} tag={t} subjectSlug={subjectSlug} />
                          ))}
                      </dd>
                    </>
                  )}
                </dl>
              )}
            </section>

            <section>
              <SectionLabel className="mb-2">{t('wiki.frontmatter.sources')}</SectionLabel>
              {isLoading ? (
                <div className="h-6 animate-pulse rounded bg-subtle" />
              ) : fm?.sources?.length ? (
                <ul className="space-y-2">
                  {fm.sources.map((source, i) => (
                    <li
                      key={i}
                      className="flex gap-2 rounded-md bg-canvas p-3 text-sm text-foreground-secondary"
                    >
                      <FileText className="h-4 w-4 shrink-0 text-accent" aria-hidden />
                      <span className="min-w-0 [overflow-wrap:anywhere]">{source}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-foreground-tertiary">{t('context.noSources')}</p>
              )}
            </section>
            <div ref={dock?.setInfoSlot} className="empty:hidden" />
          </>
        )}
        {view !== 'info' && (
          <>
            {/* Graph — compact, interactive neighborhood view */}
            <section aria-labelledby="ctx-graph" className="flex-1 min-h-0">
              <div className="mb-2 flex items-baseline justify-between">
                <SectionLabel id="ctx-graph">{t('context.graph')}</SectionLabel>
              </div>
              <MiniGraphView key={subjectId ?? 'no-subject'} currentSlug={slug} onNavigate={onNavigate} />
            </section>
            {[
              {
                id: 'outgoing',
                title: t('context.outgoing', { count: outgoing.length }),
                empty: t('context.noOutgoing'),
                items: outgoing,
              },
              {
                id: 'backlinks',
                title: t('context.backlinks', { count: backlinks.length }),
                empty: t('context.noBacklinks'),
                items: backlinks,
              },
            ].map(({ id, title, empty, items }) => (
              <section key={id} aria-label={title}>
                <SectionLabel className="mb-2">{title}</SectionLabel>
                {isLoading ? (
                  <div className="h-6 animate-pulse rounded bg-subtle" />
                ) : items.length === 0 ? (
                  <p className="text-xs text-foreground-tertiary italic">{empty}</p>
                ) : (
                  <ul className="space-y-0.5">
                    {items.map((link) => {
                      const local = link.subjectId === subjectId;
                      const project = byId.get(link.subjectId);
                      const target = local ? subjectSlug : project?.slug;
                      return (
                        <li key={link.subjectId + ':' + link.slug} className="min-w-0">
                          {target ? (
                            <Link
                              href={withSubjectParam('/wiki/' + link.slug, target)}
                              className="flex min-h-10 w-full min-w-0 items-center gap-2.5 rounded-md px-2 text-sm hover:bg-accent-subtle focus-ring"
                            >
                              <Link2 className="h-4 w-4 shrink-0 text-accent" aria-hidden />
                              <span className="min-w-0 flex-1 truncate" title={link.title}>
                                {link.title}
                              </span>
                              {!local && (
                                <span
                                  className="max-w-[44%] truncate rounded border border-border bg-surface px-1.5 py-0.5 text-xs text-foreground-secondary"
                                  title={project?.name}
                                >
                                  {project?.name}
                                </span>
                              )}
                            </Link>
                          ) : (
                            <div className="flex min-h-10 items-center justify-between gap-2 px-2 text-sm text-foreground-tertiary">
                              <span className="truncate">{link.title}</span>
                              <span className="text-xs">{t('common.unavailable')}</span>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
