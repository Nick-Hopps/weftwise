'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, BookOpen, FileClock, History as HistoryIcon } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useApiFetch } from '@/lib/api-fetch';
import { useSubjectDirectory } from '@/components/subjects/use-subject-directory';
import { Button, buttonVariants } from '@/components/ui/button';
import { Tag } from '@/components/ui/tag';
import { WorkspacePage, WorkspacePageHeader, WorkspaceState } from '@/components/ui/workspace-page';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { ManagementBrowser } from '@/components/ui/management-browser';
import { FilterInput } from '@/components/ui/filter-input';
import type { HistoryEntry, ReadingSummary, WikiPage } from '@/lib/contracts';
import { useReadingList } from '@/hooks/use-reading-list';
import { usePageDirectory } from '@/hooks/use-page-directory';
import { readingLabel, resumeHref } from '@/lib/reading-navigation';
import { withSubjectParam } from '@/lib/subject-nav';
import { OperationDiff } from './operation-diff';
import { RevertButton } from './revert-button';
import { useI18n } from '@/components/i18n-provider';
import type { TranslationFunction } from '@/lib/i18n/translator';

function operationTypeLabel(type: string, t: TranslationFunction): string {
  const keys = {
    ingest: 'history.type.ingest',
    'save-to-wiki': 'history.type.save',
    curate: 'history.type.curate',
    merge: 'history.type.merge',
    split: 'history.type.split',
    edit: 'history.type.edit',
    delete: 'history.type.delete',
  } as const;
  return type in keys ? t(keys[type as keyof typeof keys]) : type;
}

const dateOptions = { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' } as const;
type Directory = Map<string, WikiPage>;

function operationTitle(entry: HistoryEntry, pages: Directory, t: TranslationFunction) {
  const first = entry.affectedPages[0];
  return first ? pages.get(first.slug)?.title || first.slug : t('history.noPageChanges');
}

function DetailPane({
  entry,
  pages,
  subjectSlug,
}: {
  entry: HistoryEntry;
  pages: Directory;
  subjectSlug: string;
}) {
  const { t, formatDate } = useI18n();
  return (
    <div className="space-y-5">
      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-foreground-tertiary">
          <Tag tone="accent">{operationTypeLabel(entry.type, t)}</Tag>
          {entry.date && (
            <time dateTime={entry.date}>{formatDate(entry.date, { year: 'numeric', ...dateOptions })}</time>
          )}
          {entry.sha && <code title={entry.sha}>{entry.sha.slice(0, 8)}</code>}
        </div>
        <h2 className="text-xl font-semibold">{operationTitle(entry, pages, t)}</h2>
        {entry.message && (
          <details className="text-xs text-foreground-secondary">
            <summary className="focus-ring w-fit cursor-pointer rounded-sm hover:text-foreground">
              {t('history.commitInfo')}
            </summary>
            <p className="mt-2 whitespace-pre-wrap rounded-md bg-subtle p-3 font-mono leading-relaxed">
              {entry.message}
            </p>
          </details>
        )}
        {!!entry.affectedPages.length && (
          <div className="flex flex-wrap gap-1.5">
            {entry.affectedPages.map(({ slug, action }) => {
              const page = pages.get(slug);
              const chip = (
                <Tag tone={action === 'delete' ? 'danger' : action === 'create' ? 'success' : 'neutral'}>
                  {t(`history.action.${action}`)} · {page?.title || slug}
                </Tag>
              );
              return page && action !== 'delete' ? (
                <Link
                  prefetch={false}
                  key={action + slug}
                  className="max-w-full rounded-sm hover:underline focus-ring"
                  href={withSubjectParam('/wiki/' + slug, subjectSlug)}
                  title={slug}
                >
                  {chip}
                </Link>
              ) : (
                <span key={action + slug} className="max-w-full">
                  {chip}
                </span>
              );
            })}
          </div>
        )}
      </header>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-4">
        <h3 className="text-sm font-semibold">{t('history.changeDetails')}</h3>
        <div className="min-w-0 max-w-full">
          <RevertButton entry={entry} />
        </div>
      </div>
      <OperationDiff operationId={entry.id} />
    </div>
  );
}

function ReadingDetail({
  page,
  record,
  subjectSlug,
}: {
  page: WikiPage;
  record: ReadingSummary;
  subjectSlug: string;
}) {
  const { t, formatDate } = useI18n();
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2 text-xs text-foreground-tertiary">
        <time dateTime={record.updatedAt}>
          {formatDate(record.updatedAt, { year: 'numeric', ...dateOptions })}
        </time>
        <span>{readingLabel(t, record)}</span>
      </div>
      <h2 className="text-xl font-semibold">{page.title || page.slug}</h2>
      <div
        className="h-1.5 overflow-hidden rounded-full bg-subtle"
        role="progressbar"
        aria-label={t('reading.state')}
        aria-valuenow={record.furthest}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className="h-full rounded-full bg-accent" style={{ width: record.furthest + '%' }} />
      </div>
      {page.summary && <p className="text-sm leading-7 text-foreground-secondary">{page.summary}</p>}
      <div className="flex flex-wrap gap-2">
        {page.tags?.map((tag) => (
          <Link
            prefetch={false}
            key={tag}
            href={withSubjectParam('/tags/' + encodeURIComponent(tag), subjectSlug)}
            className="focus-ring max-w-full rounded-md"
          >
            <Tag>#{tag}</Tag>
          </Link>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        {record.furthest < 100 && (
          <Link href={resumeHref(page.slug, subjectSlug)} className={buttonVariants({ intent: 'primary' })}>
            {t('explore.continue')}
            <ArrowUpRight size={16} aria-hidden />
          </Link>
        )}
        <Link
          href={withSubjectParam('/wiki/' + page.slug, subjectSlug)}
          className={buttonVariants({ intent: record.furthest === 100 ? 'primary' : 'outline' })}
        >
          {t('reading.restart')}
        </Link>
      </div>
    </div>
  );
}

export function OperationList() {
  const { id, slug, name } = useSubjectDirectory();
  return <SubjectHistory key={id} subjectId={id} subjectName={name} subjectSlug={slug} />;
}

function SubjectHistory({
  subjectId,
  subjectName,
  subjectSlug,
}: {
  subjectId: string | null;
  subjectName: string;
  subjectSlug: string;
}) {
  const { t, formatDate } = useI18n();
  const api = useApiFetch();
  const [tab, setTab] = useState('versions');
  const [filter, setFilter] = useState('');
  const reading = tab === 'reading';
  const history = useQuery({
    queryKey: ['history', subjectId],
    enabled: !!subjectId && !reading,
    staleTime: 10000,
    queryFn: async ({ signal }) => {
      const result = await api('/api/history', { signal });
      if (!result.ok) throw new Error('History ' + result.status);
      return (await result.json()) as HistoryEntry[];
    },
  });
  const entries = history.data ?? [];
  const progress = useReadingList(subjectId, reading);
  const directory = usePageDirectory(reading || !!entries.length);
  const pages = useMemo(() => new Map(directory.data?.map((page) => [page.slug, page])), [directory.data]);
  const records = (progress.data?.items ?? []).flatMap((record) => {
    const page = pages.get(record.slug);
    return page && !page.tags?.includes('meta') ? [{ page, record }] : [];
  });
  const query = filter.trim().toLocaleLowerCase();
  const matches = (texts: (string | undefined | null)[]) =>
    texts.some((text) => text?.toLocaleLowerCase().includes(query));
  const versions = entries.filter(
    (entry) =>
      !query ||
      matches([
        entry.message,
        entry.sha,
        operationTypeLabel(entry.type, t),
        ...entry.affectedPages.flatMap(({ slug }) => [slug, pages.get(slug)?.title]),
      ]),
  );
  const visits = records.filter(({ page }) => !query || matches([page.slug, page.title, ...(page.tags ?? [])]));
  const loading = !subjectId || (reading ? progress.isLoading || directory.isLoading : history.isLoading);
  const failed = reading ? progress.isError || directory.isError : history.isError;
  const count = reading ? records.length : entries.length;
  const reset = () => setFilter('');
  const retry = () => {
    if (!reading) void history.refetch();
    else {
      if (progress.isError) void progress.refetch();
      if (directory.isError) void directory.refetch();
    }
  };
  return (
    <WorkspacePage className="sm:space-y-5">
      <WorkspacePageHeader
        title={t('history.title')}
        description={
          reading
            ? t('history.readingIn', { subject: subjectName })
            : t('history.description', { subject: subjectName || t('history.currentSubject') })
        }
        meta={
          !loading && !failed
            ? reading
              ? t('subjects.pages', { count })
              : t('history.operationCount', { count })
            : undefined
        }
      />
      <Tabs
        value={tab}
        onValueChange={(value) => {
          setTab(value);
          reset();
        }}
        className="space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList aria-label={t('history.title')} className="h-10 rounded-lg p-1">
            <TabsTrigger className="h-8 rounded-md" value="versions">
              {t('history.versions')}
            </TabsTrigger>
            <TabsTrigger className="h-8 rounded-md" value="reading">
              {t('explore.readings')}
            </TabsTrigger>
          </TabsList>
          <FilterInput
            label={t('filters.search')}
            value={filter}
            onChange={setFilter}
            className="w-full sm:max-w-xs"
          />
        </div>
        <TabsContent key={tab} value={tab}>
          {failed && (
            <WorkspaceState
              role="alert"
              className={count ? 'min-h-0 flex-row gap-3 bg-transparent py-2' : ''}
              title={t('history.loadFailed')}
              action={
                <Button intent="outline" onClick={retry}>
                  {t('common.retry')}
                </Button>
              }
            />
          )}
          {loading ? (
            <div className="h-60 animate-pulse rounded-xl bg-subtle" />
          ) : !count ? (
            failed ? null : (
              <WorkspaceState
                icon={<HistoryIcon size={22} aria-hidden />}
                title={t(reading ? 'history.noReading' : 'history.empty.title')}
                description={t(reading ? 'history.noReadingHint' : 'history.empty.description')}
              />
            )
          ) : !(reading ? visits : versions).length ? (
            <WorkspaceState
              title={t('filters.none')}
              action={
                <Button intent="outline" onClick={reset}>
                  {t('filters.reset')}
                </Button>
              }
            />
          ) : reading ? (
            <ManagementBrowser
              label={t('explore.readings')}
              detailLabel={t('reading.state')}
              items={visits}
              identify={({ page }) => page.slug}
              row={({ page, record }) => (
                <span className="flex items-center gap-3">
                  <BookOpen size={17} aria-hidden className="shrink-0" />
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{page.title || page.slug}</span>
                    <span className="mt-1 block text-xs text-foreground-tertiary">
                      {readingLabel(t, record)}
                    </span>
                  </span>
                </span>
              )}
              detail={(item) => <ReadingDetail {...item} subjectSlug={subjectSlug} />}
            />
          ) : (
            <ManagementBrowser
              label={t('history.operations')}
              detailLabel={t('history.operationDetail')}
              items={versions}
              identify={(entry) => entry.id}
              row={(entry) => (
                <span className="flex items-center gap-3">
                  <FileClock size={17} aria-hidden className="shrink-0" />
                  <span className="min-w-0">
                    <span className="block truncate font-medium">
                      {operationTitle(entry, pages, t)}
                      {entry.affectedPages.length > 1 && ' +' + (entry.affectedPages.length - 1)}
                    </span>
                    <span className="mt-1 block truncate text-xs text-foreground-tertiary">
                      {operationTypeLabel(entry.type, t)}
                      {entry.date && ' · ' + formatDate(entry.date, dateOptions)}
                      {entry.status === 'reverted' && ' · ' + t('history.reverted')}
                    </span>
                    {entry.sha && (
                      <span className="mt-1 block font-mono text-[11px] text-foreground-tertiary">
                        {entry.sha.slice(0, 8)}
                      </span>
                    )}
                    <span className="sr-only">{entry.message}</span>
                  </span>
                </span>
              )}
              detail={(entry) => <DetailPane entry={entry} pages={pages} subjectSlug={subjectSlug} />}
            />
          )}
        </TabsContent>
      </Tabs>
    </WorkspacePage>
  );
}
