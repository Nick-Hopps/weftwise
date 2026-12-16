'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, FileText, Files, Globe, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { useSubjectDirectory } from '@/components/subjects/use-subject-directory';
import { useSourceDirectory } from '@/hooks/use-source-directory';
import { WorkspacePage, WorkspacePageHeader, WorkspaceState } from '@/components/ui/workspace-page';
import { Button, buttonVariants } from '@/components/ui/button';
import { Tag } from '@/components/ui/tag';
import { Select } from '@/components/ui/select';
import { FilterInput } from '@/components/ui/filter-input';
import { ManagementBrowser } from '@/components/ui/management-browser';
import { SourceBody } from '@/components/wiki/source-comparison';
import { useApiFetch } from '@/lib/api-fetch';
import { withSubjectParam } from '@/lib/subject-nav';
import { dispatchJobStarted } from '@/lib/job-started-event';
import type { SourceDetail, SourceListEntry } from '@/lib/contracts';

const formats = {
  Markdown: 'source.format.markdown',
  PDF: 'source.format.pdf',
  HTML: 'source.format.html',
  Web: 'source.web',
  Text: 'source.format.text',
} as const;

export function SourcesView() {
  const { id, slug, name } = useSubjectDirectory();
  const { t } = useI18n();
  return (
    <WorkspacePage className="sm:space-y-5">
      <WorkspacePageHeader
        title={t('nav.sources')}
        description={t('source.intro', { subject: name })}
        actions={
          <Link href={withSubjectParam('/ingest', slug)} className={buttonVariants({ intent: 'primary' })}>
            <Plus size={16} aria-hidden />
            {t('nav.newIngest')}
          </Link>
        }
      />
      {id && <SourceDirectory key={id} subjectId={id} slug={slug} />}
    </WorkspacePage>
  );
}

function SourceDirectory({ subjectId, slug }: { subjectId: string; slug: string }) {
  const { t } = useI18n();
  const query = useSourceDirectory();
  const [filter, setFilter] = useState('');
  const [format, setFormat] = useState('');
  const items = query.data ?? [];
  const q = filter.trim().toLocaleLowerCase();
  const rows = items.filter(
    (item) =>
      (!format || item.format === format) &&
      [item.filename, item.title, item.description].some((text) => text?.toLocaleLowerCase().includes(q)),
  );
  if (query.isLoading) return <div className="h-56 animate-pulse rounded-xl bg-subtle" />;
  return (
    <>
      {query.isError && <LoadError retry={() => void query.refetch()} />}
      {items.length ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-3">
            <Select aria-label={t('source.filter')} value={format} onChange={(e) => setFormat(e.target.value)}>
              <option value="">{t('source.all')}</option>
              {items
                .map((item) => item.format)
                .filter((type, i, all) => all.indexOf(type) === i)
                .sort()
                .map((type) => (
                  <option key={type} value={type}>
                    {t(formats[type])}
                  </option>
                ))}
            </Select>
            <span className="text-xs text-foreground-secondary">
              {t('subjects.sources', { count: rows.length })}
            </span>
          </div>
          <FilterInput
            label={t('source.find')}
            className="w-full sm:max-w-xs"
            value={filter}
            onChange={setFilter}
          />
        </div>
      ) : null}
      {rows.length ? (
        <ManagementBrowser
          label={t('nav.allSources')}
          detailLabel={t('source.details')}
          items={rows}
          identify={(item) => item.id}
          row={(item) => {
            const Icon = item.format === 'Web' ? Globe : FileText;
            return (
              <span className="flex items-center gap-3">
                <Icon aria-hidden size={17} className="shrink-0" />
                <span className="min-w-0">
                  <span className="block truncate font-medium" title={item.title}>
                    {item.title || item.filename}
                  </span>
                  <span className="mt-1 block truncate text-xs text-foreground-tertiary">
                    {t(formats[item.format])}
                    {item.filename !== item.title && ' · ' + item.filename}
                  </span>
                </span>
              </span>
            );
          }}
          detail={(item) => <Preview item={item} slug={slug} subjectId={subjectId} />}
        />
      ) : items.length ? (
        <WorkspaceState
          title={t('filters.none')}
          action={
            <Button
              intent="outline"
              onClick={() => {
                setFilter('');
                setFormat('');
              }}
            >
              {t('filters.reset')}
            </Button>
          }
        />
      ) : (
        !query.isError && <WorkspaceState title={t('source.empty')} icon={<Files aria-hidden />} />
      )}
    </>
  );
}

function LoadError({ retry }: { retry: () => void }) {
  const { t } = useI18n();
  return (
    <WorkspaceState
      role="alert"
      title={t('source.loadFailed')}
      action={
        <Button intent="outline" onClick={retry}>
          {t('common.retry')}
        </Button>
      }
    />
  );
}

function Preview({ item, subjectId, slug }: { item: SourceListEntry; subjectId: string; slug: string }) {
  const api = useApiFetch();
  const { t } = useI18n();
  const [reader, setReader] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const client = useQueryClient();
  const endpoint = '/api/sources/' + encodeURIComponent(item.id);
  const key = ['source-detail', subjectId, item.id] as const;
  const query = useQuery<SourceDetail>({
    queryKey: key,
    retry: false,
    staleTime: 0,
    refetchInterval: (state) => (state.state.data?.activeTaskId ? 10000 : false),
    queryFn: async ({ signal }) => {
      const response = await api(endpoint, { signal });
      if (!response.ok) throw new Error('Source ' + response.status);
      return (await response.json()) as SourceDetail;
    },
  });
  const change = useMutation({
    mutationFn: async (action: 'remove' | 'reingest') => {
      const path =
        endpoint + (action === 'remove' ? '' : '/reingest') + '?subjectId=' + encodeURIComponent(subjectId);
      const res = await api(path, { method: action === 'remove' ? 'DELETE' : 'POST' });
      if (!res.ok) throw new Error(t([404, 409].includes(res.status) ? 'source.changed' : 'source.failed'));
      if (action === 'remove') return null;
      return ((await res.json()) as { jobId: string }).jobId;
    },
    onSuccess: async (jobId) => {
      if (jobId) {
        dispatchJobStarted({ jobId, type: 'ingest', queueStatus: 'pending', label: item.title });
        await client.invalidateQueries({ queryKey: key });
        void client.invalidateQueries({ queryKey: ['ingest-recent', subjectId] });
        return;
      }
      client.setQueryData<SourceListEntry[]>(['sources', subjectId], (prev) =>
        prev?.filter((s) => s.id !== item.id),
      );
      await Promise.all(
        [['sources', subjectId], ['subjects'], ['lint-latest']].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      );
    },
    onError: () => setDeleting(false),
  });
  if (!query.data)
    return query.isError ? (
      <LoadError retry={() => void query.refetch()} />
    ) : (
      <div className="h-52 animate-pulse rounded-lg bg-subtle" />
    );
  const { document: doc, unreferenced, pages, activeTaskId, isPromptSource } = query.data;
  const unlinked = unreferenced && !activeTaskId;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-foreground-tertiary">
          <Tag tone="accent">{t(isPromptSource ? 'source.prompt' : formats[item.format])}</Tag>
          {doc.added && <time dateTime={doc.added}>{t('source.added', { date: doc.added })}</time>}
        </div>
        <Link
          prefetch={false}
          className={buttonVariants({ size: 'sm', intent: 'outline' })}
          href={withSubjectParam('/sources/' + encodeURIComponent(item.id), slug)}
        >
          {t('source.open')}
          <ArrowUpRight size={15} aria-hidden />
        </Link>
      </div>
      <h2 className="text-xl font-semibold">{item.title || item.filename}</h2>
      {item.description && (
        <p className="text-sm leading-relaxed text-foreground-secondary">{item.description}</p>
      )}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {pages.length > 0 && <span className="text-foreground-tertiary">{t('source.pages')}</span>}
        {pages.map((page) => (
          <Link
            prefetch={false}
            key={page.slug}
            className="focus-ring max-w-full truncate rounded-md bg-subtle px-2 py-1 text-link hover:underline"
            href={withSubjectParam('/wiki/' + page.slug, slug)}
          >
            {page.title || page.slug}
          </Link>
        ))}
        {activeTaskId ? (
          <Link
            className="focus-ring text-link hover:underline"
            href={withSubjectParam('/ingest?task=' + encodeURIComponent(activeTaskId), slug)}
          >
            {t('source.active')}
          </Link>
        ) : (
          unlinked && <span className="text-foreground-tertiary">{t('source.unlinked')}</span>
        )}
      </div>
      {unlinked && !deleting && (
        <div className="flex flex-wrap gap-2">
          <Button
            intent="outline"
            size="sm"
            disabled={change.isPending}
            onClick={() => change.mutate('reingest')}
          >
            <RefreshCw size={14} aria-hidden />
            {t('source.reingest')}
          </Button>
          <Button
            intent="ghost"
            size="sm"
            className="text-danger"
            disabled={change.isPending}
            onClick={() => setDeleting(true)}
          >
            <Trash2 size={14} aria-hidden />
            {t('health.deleteSource')}
          </Button>
        </div>
      )}
      {unlinked && deleting && (
        <div className="space-y-3 rounded-lg bg-danger-bg p-3 text-sm">
          <p>{t('source.deleteHint', { name: item.filename })}</p>
          <div className="flex flex-wrap gap-2">
            <Button intent="outline" size="sm" disabled={change.isPending} onClick={() => setDeleting(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              intent="danger"
              size="sm"
              loading={change.isPending}
              onClick={() => change.mutate('remove')}
            >
              {t('source.confirmDelete')}
            </Button>
          </div>
        </div>
      )}
      {(change.isError || query.isError) && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger">
          {change.error?.message ?? t('source.loadFailed')}
          <Button
            intent="outline"
            size="sm"
            onClick={() => {
              change.reset();
              setDeleting(false);
              void query.refetch();
            }}
          >
            {t('source.refresh')}
          </Button>
        </div>
      )}
      {doc.truncated && <p className="text-xs text-foreground-tertiary">{t('source.readerTruncated')}</p>}
      <div className="source-library-preview overflow-auto rounded-lg border border-border bg-canvas">
        {!doc.text && (doc.format === 'text' || doc.format === 'markdown') ? (
          <p className="p-5 text-sm text-foreground-tertiary">{t('source.noContent')}</p>
        ) : (
          <SourceBody source={doc} reader={reader} onReader={setReader} />
        )}
      </div>
    </div>
  );
}
