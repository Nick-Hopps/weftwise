'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertTriangle, ArrowUpRight, Hash, MoreHorizontal } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useApiFetch } from '@/lib/api-fetch';
import { useSubjectDirectory } from '@/components/subjects/use-subject-directory';
import {
  buildTagReviewQueue,
  filterTagReviewQueue,
  filterTagSummaries,
  sortTagSummaries,
  summarizeTags,
  tagStats,
  type TagSort,
} from '@/lib/tags';
import { Button, buttonVariants } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { ManagementBrowser } from '@/components/ui/management-browser';
import { FilterInput } from '@/components/ui/filter-input';
import { usePageDirectory } from '@/hooks/use-page-directory';
import { withSubjectParam } from '@/lib/subject-nav';
import { Segmented } from '@/components/ui/segmented';
import { Select } from '@/components/ui/select';
import {
  WorkspacePage,
  WorkspacePageHeader,
  WorkspaceState,
  WorkspaceToolbar,
} from '@/components/ui/workspace-page';
import { OverlayPortal } from '@/components/ui/overlay-portal';
import type { PendingActionView } from '@/lib/contracts';
import { PendingActionCard } from '@/components/chat/pending-action-card';
import { useI18n } from '@/components/i18n-provider';
import { TagGovernanceDialog } from './tag-governance-dialog';
import { selectActiveTagAction } from './tag-governance-state';
import { TagReviewQueueView } from './tag-review-queue';
import { useTagSearchParams } from './use-tag-search-params';

type DirectoryScope = 'all' | 'review';

export function TagsIndexView() {
  const { t, formatDate } = useI18n();
  const apiFetch = useApiFetch();
  const queryClient = useQueryClient();
  const router = useRouter();
  const { id: subjectId, slug: subjectSlug, name: subjectName } = useSubjectDirectory();
  const { searchParams, updateSearchParams } = useTagSearchParams();
  const queryParam = searchParams.get('q') ?? '';
  const sortParam = searchParams.get('sort');
  const scopeParam = searchParams.get('scope');
  const sort: TagSort = sortParam === 'name' || sortParam === 'recent' ? sortParam : 'count';
  const scope: DirectoryScope = scopeParam === 'review' ? 'review' : 'all';
  const [query, setQuery] = useState(queryParam);
  const [governanceIntent, setGovernanceIntent] = useState<{
    sourceTag: string;
    suggestedTarget?: string;
  } | null>(null);
  const [localAction, setLocalAction] = useState<PendingActionView | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => setQuery(queryParam), [queryParam]);
  useEffect(() => {
    setGovernanceIntent(null);
    setLocalAction(null);
    setActionError(null);
  }, [subjectId]);

  const { data: pages = [], isLoading, isError, refetch } = usePageDirectory();
  const { data: serverActions = [] } = useQuery({
    queryKey: ['tag-actions', subjectId],
    queryFn: async () => {
      const response = await apiFetch('/api/tag-actions');
      if (!response.ok) return [] as PendingActionView[];
      const data = (await response.json()) as { actions?: PendingActionView[] };
      return data.actions ?? [];
    },
    enabled: !!subjectId,
    staleTime: 5_000,
  });

  const summaries = useMemo(() => summarizeTags(pages), [pages]);
  const stats = useMemo(() => tagStats(pages, summaries), [pages, summaries]);
  const reviewQueue = useMemo(() => buildTagReviewQueue(pages, summaries), [pages, summaries]);
  const visibleReviewQueue = useMemo(() => filterTagReviewQueue(reviewQueue, query), [query, reviewQueue]);
  const visibleTags = useMemo(() => {
    return sortTagSummaries(filterTagSummaries(summaries, query), sort);
  }, [query, sort, summaries]);
  const scopeOptions = useMemo(
    () => [
      { value: 'all' as const, label: t('tags.all') },
      { value: 'review' as const, label: t('tags.review', { count: reviewQueue.issueCount }) },
    ],
    [reviewQueue.issueCount, t],
  );
  const recommendedTargetBySource = useMemo(() => {
    const targets = new Map<string, string>();
    for (const group of reviewQueue.variantGroups) {
      for (const variant of group.variants) targets.set(variant.tag, group.canonical.tag);
    }
    return targets;
  }, [reviewQueue.variantGroups]);
  const currentAction = localAction ?? selectActiveTagAction(serverActions);
  const actionInProgress = Boolean(
    currentAction && ['pending', 'approved', 'executing'].includes(currentAction.status),
  );

  function updateQuery(value: string) {
    setQuery(value);
    updateSearchParams({ q: value || null });
  }

  async function consumeAction(actionId: string, decision: 'approve' | 'reject') {
    if (!subjectId) return;
    setActionBusy(true);
    setActionError(null);
    try {
      const response = await apiFetch(`/api/pending-actions/${actionId}/${decision}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ subjectId }),
      });
      const data = (await response.json()) as { action?: PendingActionView; error?: string };
      if (data.action) setLocalAction(data.action);
      if (!response.ok) {
        setActionError(data.error ?? t('tags.actionUpdateError'));
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ['tag-actions', subjectId] });
      if (decision === 'approve' && data.action?.status === 'applied') {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['pages'] }),
          queryClient.invalidateQueries({ queryKey: ['history'] }),
          queryClient.invalidateQueries({ queryKey: ['search'] }),
          queryClient.invalidateQueries({ queryKey: ['graph'] }),
        ]);
        router.refresh();
      }
    } catch {
      setActionError(t('tags.actionUpdateError'));
    } finally {
      setActionBusy(false);
    }
  }

  return (
    <WorkspacePage className="sm:space-y-5">
      <WorkspacePageHeader
        title={t('tags.title')}
        description={t('tags.description', { subject: subjectName || t('tags.currentSubject') })}
        meta={
          stats.pageCount > 0
            ? t('tags.taggedMeta', { tagged: stats.taggedPageCount, total: stats.pageCount })
            : undefined
        }
      />

      {!isLoading && !isError && summaries.length > 0 && (
        <dl
          aria-label={t('tags.summary')}
          className="flex flex-wrap items-center gap-x-6 gap-y-1 text-[13px] text-foreground-secondary"
        >
          {[
            [t('tags.title'), stats.tagCount],
            [t('tags.pages'), stats.pageCount],
            [t('tags.singleUse'), stats.singletonCount],
            [t('tags.formatVariants'), stats.duplicateGroups.length],
          ].map(([title, value]) => (
            <div key={title} className="flex items-baseline gap-1.5">
              <dt>{title}</dt>
              <dd className="font-semibold tabular-nums text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
      )}

      {currentAction && (
        <section aria-label={t('tags.actionApproval')} className="space-y-2">
          <PendingActionCard
            action={currentAction}
            busy={actionBusy}
            onApprove={(actionId) => void consumeAction(actionId, 'approve')}
            onReject={(actionId) => void consumeAction(actionId, 'reject')}
          />
          {actionError && (
            <p role="alert" className="text-xs text-danger">
              {actionError}
            </p>
          )}
          {['applied', 'rejected', 'expired', 'failed'].includes(currentAction.status) && (
            <Button
              intent="ghost"
              size="sm"
              onClick={() => {
                setLocalAction(null);
                setActionError(null);
              }}
            >
              {t('tags.dismiss')}
            </Button>
          )}
        </section>
      )}

      <WorkspaceToolbar
        aria-label={t('tags.directoryControls')}
        className="flex flex-wrap items-center justify-between gap-3"
      >
        <FilterInput
          label={t('tags.search')}
          placeholder={t('tags.searchPlaceholder')}
          value={query}
          onChange={updateQuery}
          className="min-w-0 flex-[1_1_210px] sm:max-w-xs"
        />
        <div className="flex max-w-full flex-wrap items-center justify-between gap-2 sm:justify-start">
          <Segmented
            value={scope}
            options={scopeOptions}
            onChange={(value) => updateSearchParams({ scope: value === 'all' ? null : value })}
            aria-label={t('tags.scope')}
          />
          {scope === 'all' && (
            <Select
              value={sort}
              onChange={(event) =>
                updateSearchParams({
                  sort: event.target.value === 'count' ? null : event.target.value,
                })
              }
              aria-label={t('tags.sort')}
              className="h-9"
            >
              <option value="count">{t('tags.mostUsed')}</option>
              <option value="name">{t('tags.name')}</option>
              <option value="recent">{t('tags.recent')}</option>
            </Select>
          )}
        </div>
      </WorkspaceToolbar>

      {!subjectId || isLoading ? (
        <div className="divide-y divide-border-subtle border-y border-border-subtle">
          {[1, 2, 3, 4, 5].map((item) => (
            <div key={item} className="h-16 animate-pulse bg-subtle/60" />
          ))}
        </div>
      ) : isError ? (
        <WorkspaceState
          role="alert"
          icon={<AlertTriangle className="h-5 w-5 text-warning" aria-hidden />}
          title={t('tags.loadError')}
          description={t('tags.loadErrorDescription')}
          action={
            <Button intent="outline" size="sm" onClick={() => void refetch()}>
              {t('tags.retry')}
            </Button>
          }
        />
      ) : scope === 'review' && visibleReviewQueue.issueCount === 0 && reviewQueue.issueCount > 0 ? (
        <div className="py-10 text-center">
          <p className="text-sm text-foreground-secondary">{t('tags.reviewEmpty')}</p>
          <Button intent="ghost" size="sm" className="mt-2" onClick={() => updateQuery('')}>
            {t('tags.clearSearch')}
          </Button>
        </div>
      ) : scope === 'review' ? (
        <TagReviewQueueView
          queue={visibleReviewQueue}
          subjectSlug={subjectSlug}
          actionDisabled={actionInProgress}
          onManageTag={(sourceTag, suggestedTarget) =>
            setGovernanceIntent({
              sourceTag,
              ...(suggestedTarget ? { suggestedTarget } : {}),
            })
          }
        />
      ) : summaries.length === 0 ? (
        <WorkspaceState
          icon={<Hash className="h-5 w-5 text-foreground-tertiary" aria-hidden />}
          title={t('tags.empty.title')}
          description={t('tags.empty.description')}
        />
      ) : visibleTags.length === 0 ? (
        <WorkspaceState
          title={t('tags.noMatch.title')}
          description={t('tags.noMatch.description')}
          action={
            query ? (
              <Button
                intent="ghost"
                size="sm"
                onClick={() => {
                  setQuery('');
                  updateSearchParams({ q: null });
                }}
              >
                {t('tags.clearFilters')}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <section aria-label={t('tags.title')}>
          <ManagementBrowser
            key={subjectId + ':' + (currentAction?.actionId ?? '')}
            label={t('tags.title')}
            detailLabel={t('tags.details')}
            items={visibleTags}
            identify={(item) => item.tag}
            row={(summary) => (
              <span className="flex items-center gap-3">
                <Hash size={17} aria-hidden className="shrink-0" />
                <span className="min-w-0">
                  <span className="block truncate font-semibold" title={summary.tag}>
                    {summary.tag}
                  </span>
                  <span className="mt-1 block truncate text-xs text-foreground-tertiary">
                    {t('subjects.pages', { count: summary.count })} · {t('tags.coverage')}{' '}
                    {Math.round(summary.coverage * 100)}%
                  </span>
                </span>
              </span>
            )}
            detail={(summary) => (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-foreground-tertiary">
                    {t('subjects.pages', { count: summary.count })}
                    {summary.updatedAt && (
                      <>
                        {' '}
                        · {t('tags.updated')}{' '}
                        <time dateTime={summary.updatedAt}>
                          {formatDate(summary.updatedAt, { month: 'short', day: 'numeric' })}
                        </time>
                      </>
                    )}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Link
                      prefetch={false}
                      href={withSubjectParam('/tags/' + encodeURIComponent(summary.tag), subjectSlug)}
                      className={buttonVariants({ size: 'sm', intent: 'outline' })}
                    >
                      {t('tags.open')}
                      <ArrowUpRight size={14} aria-hidden />
                    </Link>
                    <IconButton
                      size="base"
                      disabled={actionInProgress}
                      onClick={() =>
                        setGovernanceIntent({
                          sourceTag: summary.tag,
                          suggestedTarget: recommendedTargetBySource.get(summary.tag),
                        })
                      }
                      aria-label={t('tags.manage', { tag: summary.tag })}
                      title={
                        actionInProgress
                          ? t('tags.resolveCurrentAction')
                          : t('tags.manage', { tag: summary.tag })
                      }
                    >
                      <MoreHorizontal aria-hidden />
                    </IconButton>
                  </div>
                </div>
                <h2 className="flex items-start gap-2 text-xl font-semibold">
                  <Hash size={20} aria-hidden className="mt-1 shrink-0 text-accent" />
                  <span className="min-w-0">{summary.tag}</span>
                </h2>
                <ul className="divide-y divide-border-subtle border-t border-border-subtle">
                  {summary.pages.map((page) => (
                    <li key={page.slug}>
                      <Link
                        prefetch={false}
                        href={withSubjectParam('/wiki/' + page.slug, subjectSlug)}
                        className="focus-ring group flex min-w-0 items-center gap-3 rounded-md py-4 pr-1"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium group-hover:text-accent-strong">
                            {page.title || page.slug}
                          </span>
                          {page.summary && (
                            <span className="mt-1 line-clamp-2 text-[13px] leading-6 text-foreground-secondary">
                              {page.summary}
                            </span>
                          )}
                        </span>
                        <ArrowUpRight
                          size={15}
                          aria-hidden
                          className="shrink-0 text-foreground-tertiary group-hover:text-accent-strong"
                        />
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          />
          <p className="mt-3 text-xs tabular-nums text-foreground-tertiary">
            {t('tags.visibleCount', { visible: visibleTags.length, total: summaries.length })}
          </p>
        </section>
      )}

      <OverlayPortal>
        {governanceIntent && subjectId && (
          <TagGovernanceDialog
            sourceTag={governanceIntent.sourceTag}
            suggestedTarget={governanceIntent.suggestedTarget}
            existingTags={summaries.map((summary) => summary.tag)}
            subjectId={subjectId}
            onClose={() => setGovernanceIntent(null)}
            onCreated={(action) => {
              setLocalAction(action);
              setActionError(null);
              void queryClient.invalidateQueries({ queryKey: ['tag-actions', subjectId] });
            }}
          />
        )}
      </OverlayPortal>
    </WorkspacePage>
  );
}
