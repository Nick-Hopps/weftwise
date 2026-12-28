'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { Link2, FileText, ChevronDown, ExternalLink } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useApiFetch } from '@/lib/api-fetch';
import { usePageMastery } from '@/hooks/use-page-mastery';
import { describeMasteryDue } from '@/lib/mastery-due';
import { Tag } from '@/components/ui/tag';
import { cn } from '@/lib/cn';
import { useSubjectDirectory } from '@/components/subjects/use-subject-directory';
import { useReadingDock } from './reading-dock';
import { localSourceMatches, sourceLabel } from '@/lib/source-label';
import { readingMetrics } from '@/lib/reading-metrics';
import { withSubjectParam } from '@/lib/subject-nav';
import { Button } from '@/components/ui/button';
import { WorkspaceState } from '@/components/ui/workspace-page';
import { SectionLabel } from '@/components/ui/panel';
import { TagLink } from '@/components/wiki/tag-link';
import { useI18n } from '@/components/i18n-provider';
import type { MasteryState, PageSourceDoc, PageSourceInfo } from '@/lib/contracts';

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
  content?: string;
  wordCount?: number;
  sourceInfo?: PageSourceInfo[];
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

const MASTERY_TONE: Record<MasteryState, 'neutral' | 'accent' | 'success' | 'danger'> = {
  unknown: 'neutral',
  exposed: 'accent',
  mastered: 'success',
  struggling: 'danger',
};

/** 旧页面详情缓存可能只有页头，沿用原对照入口。地址不可按尾文件名推断。 */
function legacySourceInfo(docs: PageSourceDoc[], entries: string[], subjectSlug?: string | null): PageSourceInfo[] {
  return entries.map(raw => {
    const entry = raw.trim();
    const matches = /^https?:\/\//i.test(entry) ? docs.filter(doc => doc.sourceUrl === entry)
      : localSourceMatches(docs, entry, subjectSlug);
    const name = sourceLabel(entry);
    return matches.length === 1
      ? { kind: 'file', name, id: matches[0].id }
      : { kind: 'manual', name };
  });
}

export function ContextPanelContextTab({ slug, view, onNavigate }: ContextTabProps) {
  const { t, formatDate } = useI18n();
  const dock = useReadingDock();
  const apiFetch = useApiFetch();
  const { id: subjectId, slug: subjectSlug, byId } = useSubjectDirectory();
  const [showRecent, setShowRecent] = useState(false);
  useEffect(() => {
    setShowRecent(false);
  }, [slug, subjectId]);
  const client = useQueryClient();
  const fullKey = ['page-detail', subjectId, slug] as const;
  const {
    data: pageDetail,
    isLoading,
    isError,
    refetch,
  } = useQuery({
    // 可复用聊天已读取的完整详情，反向复用会让聊天拿不到正文。
    queryKey: [...fullKey, 'meta'],
    initialData: () => {
      const full = client.getQueryState<PageDetail>(fullKey);
      return full?.status === 'success' && !full.isInvalidated ? full.data : undefined;
    },
    initialDataUpdatedAt: () => client.getQueryState(fullKey)?.dataUpdatedAt,
    queryFn: async () => {
      if (!slug) return null;
      const res = await apiFetch(`/api/pages/${slug}?view=meta`);
      if (!res.ok) throw new Error('Page ' + res.status);
      return (await res.json()) as PageDetail;
    },
    enabled: !!slug && !!subjectId,
    staleTime: 30_000,
  });

  const wordCount = useMemo(
    () => pageDetail?.wordCount ?? readingMetrics(pageDetail?.content ?? '').words,
    [pageDetail?.wordCount, pageDetail?.content],
  );
  const isMeta = Boolean(pageDetail?.frontmatter?.tags?.includes('meta'));
  const infoVisible = view !== 'related';
  const mastery = usePageMastery(
    subjectId,
    slug ?? '',
    infoVisible && Boolean(slug && subjectId && pageDetail) && !isMeta,
  );
  const sourcesQuery = useQuery({
    queryKey: ['page-sources', subjectId, slug],
    queryFn: async ({ signal }) => {
      const res = await apiFetch(`/api/sources?slug=${encodeURIComponent(slug!)}`, { signal });
      if (!res.ok) throw new Error('Sources ' + res.status);
      const data = (await res.json()) as { sources: PageSourceDoc[] };
      return data.sources ?? [];
    },
    enabled: infoVisible && !pageDetail?.sourceInfo && Boolean(slug && subjectId && pageDetail?.frontmatter?.sources?.length),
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
  const verdict = mastery.data;
  const due = verdict ? describeMasteryDue(verdict.dueAt, new Date()) : null;
  const dueText = due
    ? due.kind === 'today'
      ? t('context.mastery.dueToday')
      : due.kind === 'overdue'
        ? t('context.mastery.overdue', { count: due.days })
        : t('context.mastery.dueOn', { date: due.date })
    : null;
  const sourceInfo = pageDetail?.sourceInfo ?? legacySourceInfo(sourcesQuery.data ?? [], fm?.sources ?? [], subjectSlug);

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

            {!isMeta && (
              <section aria-labelledby="ctx-mastery">
                <SectionLabel id="ctx-mastery" className="mb-2">
                  {t('context.mastery.title')}
                </SectionLabel>
                {mastery.isError ? (
                  <div
                    role="alert"
                    className="flex flex-wrap items-center gap-2 rounded-md bg-canvas p-3 text-xs text-danger"
                  >
                    {t('context.mastery.loadFailed')}
                    <button
                      type="button"
                      className="focus-ring text-link"
                      onClick={() => void mastery.refetch()}
                    >
                      {t('common.retry')}
                    </button>
                  </div>
                ) : verdict ? (
                  <div className="space-y-2 rounded-md border border-border bg-canvas p-3 text-[13px]">
                    <div className="flex flex-wrap items-center gap-2">
                      <Tag tone={MASTERY_TONE[verdict.state]}>{t(`context.mastery.state.${verdict.state}`)}</Tag>
                      <span className="text-xs text-foreground-tertiary">
                        {t(`graph.mastery.confidence.${verdict.confidence}`)}
                      </span>
                    </div>
                    <p className="text-xs text-foreground-secondary">
                      {t('context.mastery.evidence', { count: verdict.evidenceCount })}
                    </p>
                    {dueText && <p className="text-xs text-foreground-secondary">{dueText}</p>}
                    {verdict.recent.length > 0 && (
                      <>
                        <button
                          type="button"
                          aria-expanded={showRecent}
                          onClick={() => setShowRecent((value) => !value)}
                          className="focus-ring inline-flex items-center gap-1 text-xs font-medium text-link"
                        >
                          <ChevronDown
                            aria-hidden
                            className={cn('h-3.5 w-3.5 transition-transform', showRecent && 'rotate-180')}
                          />
                          {t('context.mastery.recent', { count: verdict.recent.length })}
                        </button>
                        {showRecent && (
                          <ul className="space-y-1.5 border-t border-border-subtle pt-2">
                            {verdict.recent.map((row, i) => (
                              <li
                                key={`${row.createdAt}-${i}`}
                                className="flex items-baseline justify-between gap-2 text-xs"
                              >
                                <span className="min-w-0 text-foreground-secondary">
                                  {t(`evidence.kind.${row.kind}`)}
                                </span>
                                <time className="shrink-0 tabular-nums text-foreground-tertiary">
                                  {formatDate(row.createdAt)}
                                </time>
                              </li>
                            ))}
                          </ul>
                        )}
                      </>
                    )}
                  </div>
                ) : (
                  <div className="h-16 animate-pulse rounded-md bg-subtle" />
                )}
              </section>
            )}

            <section>
              <SectionLabel className="mb-2">{t('wiki.frontmatter.sources')}</SectionLabel>
              {isLoading ? (
                <div className="h-6 animate-pulse rounded bg-subtle" />
              ) : sourceInfo.length ? (
                <ul className="space-y-2">
                  {sourceInfo.map((doc, i) => {
                    if (doc.kind === 'manual') {
                      return (
                        <li
                          key={'manual-' + i}
                          className="flex gap-2 rounded-md bg-canvas p-3 text-sm text-foreground-secondary"
                        >
                          <FileText className="h-4 w-4 shrink-0 text-accent" aria-hidden />
                          <span className="min-w-0 [overflow-wrap:anywhere]">{doc.name}</span>
                        </li>
                      );
                    }
                    const title = doc.title || doc.name;
                    const detail = doc.urlLabel || (doc.name !== title ? doc.name : undefined);
                    const label = (
                      <>
                        <FileText className="h-4 w-4 shrink-0 text-accent" aria-hidden />
                        <span className="min-w-0 [overflow-wrap:anywhere]">
                          <span className="block">{title}</span>
                          {detail && detail !== title && (
                            <span className="block text-xs text-foreground-tertiary">{detail}</span>
                          )}
                          {(doc.kind === 'prompt' || doc.kind === 'snapshot') && (
                            <span className="block text-xs text-foreground-tertiary">
                              {t(doc.kind === 'prompt' ? 'context.researchBrief' : 'context.webSnapshot')}
                            </span>
                          )}
                        </span>
                      </>
                    );
                    return (
                      <li
                        key={doc.id}
                        className="flex items-stretch gap-1 rounded-md bg-canvas text-sm text-foreground-secondary"
                      >
                        {dock?.openSource ? (
                          <button
                            type="button"
                            className="focus-ring flex min-w-0 flex-1 items-center gap-2 rounded-md p-3 text-left transition-colors hover:bg-subtle hover:text-foreground"
                            onClick={() => {
                              dock.openSource?.(doc.id);
                              onNavigate?.();
                            }}
                          >
                            {label}
                          </button>
                        ) : (
                          <div className="flex min-w-0 flex-1 items-center gap-2 p-3">{label}</div>
                        )}
                        <Link
                          href={withSubjectParam('/sources/' + encodeURIComponent(doc.id), subjectSlug)}
                          aria-label={t('context.openSource')}
                          title={t('context.openSource')}
                          onClick={(event) => {
                            if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey)
                              onNavigate?.();
                          }}
                          className="focus-ring flex items-center rounded-md px-3 text-foreground-tertiary transition-colors hover:text-link"
                        >
                          <ExternalLink className="h-4 w-4" aria-hidden />
                        </Link>
                      </li>
                    );
                  })}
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
