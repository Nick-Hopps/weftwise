'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ListChecks, Plus, SearchX } from 'lucide-react';
import { useApiFetch } from '@/lib/api-fetch';
import type { TaskFilter, TaskPage } from '@/lib/contracts';
import { useI18n } from '@/components/i18n-provider';
import { useSubjectDirectory } from '@/components/subjects/use-subject-directory';
import { Button, buttonVariants } from '@/components/ui/button';
import { FilterInput } from '@/components/ui/filter-input';
import { Select } from '@/components/ui/select';
import { ManagementBrowser } from '@/components/ui/management-browser';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { WorkspacePage, WorkspacePageHeader, WorkspaceState } from '@/components/ui/workspace-page';
import { taskPageKey } from '@/components/shared/global-job-tracker';
import { TaskLabel } from '@/components/shared/task-status';
import { TaskDetail } from './task-detail';

const filters = {
  all: 'tasks.all',
  active: 'tasks.active',
  completed: 'tasks.completed',
  failed: 'jobs.failed',
  cancelled: 'jobs.cancelled',
} as const;

export function TaskCenter({ target }: { target?: string }) {
  const { t } = useI18n();
  const api = useApiFetch();
  const { subjects } = useSubjectDirectory();
  // 外层顶栏可能在流式页面接管之前填好主题缓存。首帧仍须与服务端的“全部主题”一致。
  const [directoryReady, setDirectoryReady] = useState(false);
  useEffect(() => setDirectoryReady(true), []);
  const [subject, setSubject] = useState('');
  const [status, setStatus] = useState<TaskFilter>('all');
  const [text, setText] = useState('');
  const [q, setQuery] = useState('');
  const [pin, setPin] = useState(target);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim().slice(0, 256)), 200);
    return () => clearTimeout(timer);
  }, [text]);
  const filtered = !!(subject || q || status !== 'all');
  const query = useInfiniteQuery({
    queryKey: [...taskPageKey, status, subject, q, pin],
    initialPageParam: null as string | null,
    getNextPageParam: (page: TaskPage) => page.next ?? undefined,
    retry: false,
    queryFn: async ({ signal, pageParam }): Promise<TaskPage> => {
      const params = new URLSearchParams({ view: 'center', status });
      if (subject) params.set('subjectId', subject);
      if (q) params.set('q', q);
      if (pageParam) params.set('before', pageParam);
      else if (pin) params.set('selected', pin);
      const response = await api('/api/jobs?' + params, { signal });
      if (!response.ok) throw Error('Task page ' + response.status);
      return response.json();
    },
  });
  const pages = query.data?.pages ?? [];
  const pinned = pages[0]?.selected;
  const missing = pin && !pinned;
  const rows = Array.from(
    new Map(
      [...(pinned ? [pinned] : []), ...pages.flatMap((page) => page.items)].map((task) => [task.id, task]),
    ).values(),
  );
  const ingest = (
    <Link href="/ingest" className={buttonVariants()}>
      <Plus size={16} aria-hidden />
      {t('ingest.new')}
    </Link>
  );

  function reset() {
    setSubject('');
    setText('');
    setQuery('');
    setStatus('all');
    setPin(undefined);
  }
  return (
    <WorkspacePage data-task-center="">
      <WorkspacePageHeader
        icon={<ListChecks aria-hidden />}
        title={t('tasks.title')}
        description={t('tasks.summary')}
        actions={ingest}
      />
      <Tabs
        value={status}
        onValueChange={(value) => {
          setStatus(value as TaskFilter);
          setPin(undefined);
        }}
      >
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <TabsList aria-label={t('tasks.status')} className="h-auto max-w-full flex-wrap rounded-lg p-1">
            {Object.entries(filters).map(([name, label]) => (
              <TabsTrigger
                key={name}
                value={name}
                className="h-8 rounded-md px-2 text-xs sm:px-3 sm:text-[13px]"
              >
                {t(label)}
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="ml-auto flex min-w-0 flex-[1_1_332px] items-center gap-2 sm:max-w-[440px]">
            <Select
              className="w-1/3 max-w-44"
              aria-label={t('tasks.subject')}
              value={subject}
              onChange={(e) => {
                setSubject(e.target.value);
                setPin(undefined);
              }}
            >
              <option value="">{t('tasks.global')}</option>
              {directoryReady &&
                subjects.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.name}
                  </option>
                ))}
            </Select>
            <FilterInput
              label={t('tasks.find')}
              className="flex-1"
              value={text}
              onChange={(value) => {
                setText(value);
                setPin(undefined);
              }}
            />
          </div>
        </div>
        <TabsContent value={status} aria-busy={query.isFetching}>
          {query.isPending ? (
            <div role="status" aria-label={t('common.loading')} className="space-y-2">
              {[1, 2, 3, 4].map((i) => (
                <div className="h-16 animate-pulse rounded-lg bg-subtle" key={i} />
              ))}
            </div>
          ) : query.isError && !pages.length ? (
            <WorkspaceState
              role="alert"
              title={t('tasks.error')}
              action={
                <Button size="sm" onClick={() => void query.refetch()}>
                  {t('common.retry')}
                </Button>
              }
            />
          ) : missing || !rows.length ? (
            <WorkspaceState
              icon={missing || filtered ? <SearchX aria-hidden /> : <ListChecks aria-hidden />}
              title={t(missing ? 'tasks.missing' : filtered ? 'filters.none' : 'tasks.empty')}
              description={!missing && !filtered ? t('tasks.emptyHint') : undefined}
              action={
                missing ? (
                  <Link href="/tasks" className={buttonVariants({ intent: 'outline' })}>
                    {t('tasks.allTasks')}
                  </Link>
                ) : filtered ? (
                  <Button intent="outline" onClick={reset}>
                    {t('filters.reset')}
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <>
              {query.isError && (
                <p role="alert" className="mb-3 flex items-center gap-3 text-sm text-danger">
                  {t('tasks.stale')}
                  <Button
                    size="sm"
                    intent="outline"
                    onClick={() =>
                      query.isFetchNextPageError ? void query.fetchNextPage() : void query.refetch()
                    }
                  >
                    {t('common.retry')}
                  </Button>
                </p>
              )}
              <ManagementBrowser
                key={JSON.stringify([status, subject, q, pin])}
                items={rows}
                initialId={pin}
                identify={(item) => item.id}
                label={t('tasks.allTasks')}
                detailLabel={t('tasks.detail')}
                row={(item) => <TaskLabel item={item} />}
                detail={(item) => <TaskDetail key={item.id + '-' + item.attemptCount} task={item} />}
              />
              {query.hasNextPage && (
                <div className="mt-4 flex justify-center">
                  <Button
                    size="sm"
                    intent="outline"
                    disabled={query.isFetching}
                    loading={query.isFetchingNextPage}
                    onClick={() => void query.fetchNextPage()}
                  >
                    {t('tasks.loadMore')}
                  </Button>
                </div>
              )}
            </>
          )}
        </TabsContent>
      </Tabs>
    </WorkspacePage>
  );
}
