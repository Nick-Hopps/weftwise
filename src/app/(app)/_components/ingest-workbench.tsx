'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookPlus, FileUp, Link2, Sparkles, X } from 'lucide-react';
import { useIngestPreview } from '@/hooks/use-ingest-preview';
import { useJobStream } from '@/hooks/use-job-stream';
import { apiFetch, useApiFetch } from '@/lib/api-fetch';
import { takePendingIngestFile } from '@/lib/pending-ingest-file';
import { parseUrlLines } from '@/lib/url-list';
import { ingestRetryLabel } from '@/lib/ingest-studio';
import { currentUrlAuthChallenge } from '@/lib/ingest-auth';
import { readIngestDraft, saveIngestDraft, settleIngestDraft } from '@/lib/ingest-draft';
import { useSubjectDirectory } from '@/components/subjects/use-subject-directory';
import { useTaskActivity } from '@/components/shared/global-job-tracker';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { SubjectBadge } from '@/components/subjects/subject-badge';
import { classifyInput, validLinkList, type InputKind } from '@/lib/ingest-input';
import { appendSelectedFiles, uploadSelectedFiles } from '@/lib/ingest-files';
import { IngestEntry, RecentIngest } from './ingest-entry';
import { IconButton } from '@/components/ui/icon-button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/cn';
import {
  ingestFailure,
  ingestRestartWarning,
  ingestRetryRequest,
  type IngestRestartWarning,
  restoreIngestTask,
  rememberIngestReceipt,
  mergeIngestTasks,
  type IngestTask,
} from '@/lib/ingest-task-list';
import { CancelledIngestActions } from './cancelled-ingest-actions';
import { IngestLiveView } from './ingest-live-view';
import { IngestAuthDialog } from './ingest-auth-dialog';
import { IngestTaskSwitcher } from './ingest-task-switcher';
import { briefStorageScope, useResearchBriefDraft } from './use-research-brief-draft';
import { readPendingTopic } from '@/lib/research-brief-storage';
import { ResearchBriefDialog } from '@/components/health/research-brief-dialog';
import { OverlayPortal } from '@/components/ui/overlay-portal';
import { MAX_PROMPT_TOPIC_LENGTH } from '@/lib/research-plan';
import { isImeComposing } from '@/lib/keyboard';
import { resultSlugs, taskArticleLinks } from '@/lib/task-results';
import type { CheckpointProgress, Job, WikiPage } from '@/lib/contracts';
import { dispatchJobStarted } from '@/lib/job-started-event';
import { useI18n } from '@/components/i18n-provider';

const ACCEPT = '.md,.mdx,.txt,.html,.htm,.pdf';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function queuedTask(jobId: string, sourceName: string, order = 0): IngestTask {
  return {
    id: jobId,
    sourceName,
    queueStatus: 'pending',
    createdAt: new Date(Date.now() + order).toISOString(),
    checkpointProgress: null,
  };
}

type IngestReceipt = { jobId: string; filename?: string; reused?: IngestTask['reused']; status?: Job['status'] };

function receivedTask(
  receipt: IngestReceipt,
  name: string,
  order = 0,
): IngestTask {
  const task = queuedTask(receipt.jobId, receipt.filename ?? name, order);
  if (receipt.reused) {
    const reused = { ...task, reused: receipt.reused, queueStatus: receipt.status ?? 'pending' };
    rememberIngestReceipt(reused);
    return reused;
  }
  dispatchJobStarted({ jobId: task.id, type: 'ingest', label: task.sourceName, queueStatus: 'pending' });
  return task;
}

function IngestTaskDetail({
  task,
  subjectSlug,
  onBackground,
  onRemove,
  onResume,
  onStatusChange,
}: {
  task: IngestTask;
  subjectSlug?: string | null;
  onBackground: () => void;
  onRemove: (jobId: string) => void;
  onResume: (jobId: string) => void;
  onStatusChange: (jobId: string, status: IngestTask['queueStatus'], cancelled?: boolean) => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [reconnectKey, setReconnectKey] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [serverWarning, setServerWarning] = useState<IngestRestartWarning>();
  const [terminating, setTerminating] = useState(false);
  const [checkpointProgress, setCheckpointProgress] = useState<CheckpointProgress | null>(
    task.checkpointProgress,
  );
  const [error, setError] = useState<string | null>(null);
  const [authDialogOpen, setAuthDialogOpen] = useState(false);
  const { events, status, latestMessage, reset, disconnected } = useJobStream(task.id, reconnectKey, 'full');
  const authChallenge = useMemo(() => currentUrlAuthChallenge(events), [events]);
  const isDone = status === 'completed';
  const hasEvents = events.length > 0;
  const waitingRetry = status === 'streaming' && events.at(-1)?.type === 'job:retrying';
  const failure = useMemo(() => (status === 'failed' ? ingestFailure(events) : null), [events, status]);
  const manuallyStopped = !isDone && !!(task.cancelled || failure?.cancelled);
  const restartWarning = failure && (serverWarning ?? failure.restartWarning);
  const studio = useIngestPreview(task.id, task.subjectId, status, events, manuallyStopped, reconnectKey);
  const message = manuallyStopped
    ? t('jobs.cancelled')
    : restartWarning ? t(restartWarning)
    : failure
      ? failure.message || t('ingest.failed')
      : latestMessage;

  useEffect(() => {
    if (status !== 'failed') setServerWarning(undefined);
    if (disconnected) return;
    if (status === 'completed' || status === 'failed') {
      onStatusChange(task.id, status, manuallyStopped);
    } else if (status === 'streaming' && hasEvents) {
      onStatusChange(task.id, waitingRetry ? 'pending' : 'running');
    }
  }, [waitingRetry, disconnected, hasEvents, manuallyStopped, onStatusChange, status, task.id]);

  useEffect(() => {
    if (!isDone) return;
    queryClient.invalidateQueries({ queryKey: ['pages'] });
    queryClient.invalidateQueries({ queryKey: ['sources'] });
    queryClient.invalidateQueries({ queryKey: ['subjects'] });
  }, [isDone, queryClient]);

  // 终态事件可能只是一条 final 标记，ingest:complete 也可能只是策展通知。
  // 用持久化结果和目标主题目录相交，旧任务不会把已删除的页面或索引、日志当成文章。
  const {
    data: articles,
    isError: resultFailed,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ['ingest-articles', task.id, task.subjectId, subjectSlug],
    enabled: isDone && studio.previewError && !!task.subjectId && !!subjectSlug,
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      const [jobRes, pagesRes] = await Promise.all([
        apiFetch('/api/jobs/' + encodeURIComponent(task.id)),
        apiFetch('/api/pages?subjectId=' + encodeURIComponent(task.subjectId!)),
      ]);
      if (!jobRes.ok || !pagesRes.ok) throw new Error('Cannot read ingest result');
      const { resultJson } = (await jobRes.json()) as Job;
      const pages = (await pagesRes.json()) as WikiPage[];
      const slugs = resultSlugs(JSON.parse(resultJson ?? '{}'));
      const ordered = new Set(pages.map(p => p.slug).filter(slug => slugs.has(slug)));
      return taskArticleLinks(ordered, pages, subjectSlug!);
    },
  });

  const handleRetry = useCallback(async () => {
    setRetrying(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/jobs/${task.id}/retry`, ingestRetryRequest(restartWarning || undefined));
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const warning = ingestRestartWarning(body.code, body.reason);
        if (warning) {
          setServerWarning(warning);
          return;
        }
        if (body.error === 'source-unavailable') throw new Error(t('ingest.sourceUnavailable'));
        if (body.error === 'in-flight') throw new Error(t('ingest.sourceBusy'));
        throw new Error(body.error || t('ingest.error.retryStatus', { status: res.status }));
      }
      setServerWarning(undefined);
      setCheckpointProgress(null);
      onStatusChange(task.id, 'pending');
      setReconnectKey((key) => key + 1);
      dispatchJobStarted({
        jobId: task.id,
        type: 'ingest',
        label: task.sourceName,
        queueStatus: 'pending',
      });
    } catch (retryError) {
      setError(retryError instanceof Error ? retryError.message : String(retryError));
    } finally {
      setRetrying(false);
    }
  }, [onStatusChange, restartWarning, t, task.id, task.sourceName]);

  const handleRequeued = useCallback(() => {
    setAuthDialogOpen(false);
    setCheckpointProgress(null);
    setError(null);
    onStatusChange(task.id, 'pending');
    setReconnectKey((key) => key + 1);
    dispatchJobStarted({
      jobId: task.id,
      type: 'ingest',
      label: task.sourceName,
      queueStatus: 'pending',
    });
  }, [onStatusChange, task.id, task.sourceName]);

  useEffect(() => {
    if (status !== 'failed') setAuthDialogOpen(false);
  }, [status]);

  const handleTerminate = useCallback(async () => {
    if (terminating) return;
    setTerminating(true);
    setError(null);
    try {
      const response = await apiFetch(`/api/jobs/${task.id}/cancel`, { method: 'POST' });
      if (!response.ok) throw new Error();
      if (new URLSearchParams(window.location.search).get('task') !== task.id) {
        onRemove(task.id);
        return;
      }
      reset();
      onStatusChange(task.id, 'failed', true);
      setReconnectKey(key => key + 1);
    } catch {
      setError(t('jobs.cancelFailed'));
    } finally {
      setTerminating(false);
    }
  }, [onRemove, onStatusChange, reset, task.id, terminating, t]);

  useEffect(() => {
    if (status !== 'failed' || manuallyStopped) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch(`/api/jobs/${task.id}`);
        if (!res.ok) return;
        const job = (await res.json()) as { checkpointProgress?: CheckpointProgress | null };
        if (!cancelled) setCheckpointProgress(job.checkpointProgress ?? null);
      } catch {
        // 续传进度只用于优化按钮文案。
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [status, task.id, manuallyStopped]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {error && (
        <p
          role="alert"
          className="shrink-0 border-b border-danger-border/40 bg-danger-bg px-6 py-2 text-xs text-danger"
        >
          {error}
        </p>
      )}
      {isDone && studio.previewError && resultFailed && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
          {t('ingest.resultError')}
          <Button intent="outline" loading={isFetching} onClick={() => void refetch()}>
            {t('ingest.reloadResult')}
          </Button>
        </div>
      )}
      <div className="min-h-0 flex-1">
        <IngestLiveView
          inline
          {...studio}
          subjectId={task.subjectId}
          subjectSlug={subjectSlug}
          disconnected={disconnected}
          onReconnect={() => setReconnectKey((key) => key + 1)}
          jobId={task.id}
          sourceName={task.sourceName}
          status={status}
          cancelled={manuallyStopped}
          cancelledActions={manuallyStopped && task.subjectId && (
            <CancelledIngestActions
              task={task}
              onResumed={() => {
                reset();
                handleRequeued();
                onResume(task.id);
              }}
              onClose={onBackground}
              onRemoved={onRemove}
              onError={setError}
            />
          )}
          events={events}
          latestMessage={message}
          articles={studio.previewError ? articles : undefined}
          reused={task.reused === 'completed'}
          onBackground={onBackground}
          onRetry={manuallyStopped ? undefined : authChallenge ? () => setAuthDialogOpen(true) : handleRetry}
          retrying={authChallenge ? false : retrying}
          retryKind={authChallenge ? 'authenticate' : 'retry'}
          retryLabel={authChallenge ? t('ingest.auth.action')
            : restartWarning ? t('ingest.confirmRestart') : ingestRetryLabel(events, checkpointProgress, t)}
          onTerminate={manuallyStopped ? undefined : handleTerminate}
          terminating={terminating}
          queued={waitingRetry || (task.queueStatus === 'pending' && !hasEvents)}
        />
      </div>
      <IngestAuthDialog
        open={authDialogOpen}
        jobId={task.id}
        subjectId={task.subjectId}
        challenge={authChallenge}
        onChallengeChanged={() => {
          reset();
          setAuthDialogOpen(false);
          setError(t('ingest.auth.changed'));
          setReconnectKey((key) => key + 1);
        }}
        onClose={() => setAuthDialogOpen(false)}
        onAuthenticated={handleRequeued}
      />
    </div>
  );
}

/**
 * The dedicated ingest workspace (route `/ingest`). One surface that moves from
 * setup → live progress → completion. The job keeps running in the background
 * if the user navigates away; returning here reflects its current state.
 */
type IngestMode = 'auto' | 'file' | 'text' | 'url' | 'research';

export function IngestWorkbench() {
  const { id } = useSubjectDirectory();
  if (!id) return null;
  return <SubjectWorkbench key={id} workspace={id} />;
}

function SubjectWorkbench({ workspace }: { workspace: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const { subjects, byId, name, slug } = useSubjectDirectory();
  const [initial] = useState(() => readIngestDraft(workspace));
  const [subjectId, setSubjectId] = useState(initial?.target ?? workspace);
  const invalidTarget = subjectId !== workspace && !byId.has(subjectId);
  const [reselect, setReselect] = useState(initial?.reselect ?? false);
  const [storageFailed, setStorageFailed] = useState(false);
  const taskParam = useSearchParams().get('task');

  const api = useApiFetch();
  const [mode, setMode] = useState<IngestMode>(initial?.mode ?? 'auto');
  const [input, setInput] = useState(initial?.input ?? '');
  const [kind, setKind] = useState<InputKind>(initial?.kind ?? 'auto');
  const detected = useMemo(() => classifyInput(input), [input]);
  const format = kind === 'auto' ? detected : kind;
  const invalidLinks = mode === 'auto' && format === 'url' && !validLinkList(input);
  const [focusInput, setFocusInput] = useState(false);
  const [urlInput, setUrlInput] = useState(initial?.urls ?? '');
  const [urlResults, setUrlResults] = useState<Array<{
    url: string;
    jobId?: string;
    sourceId?: string;
    error?: string;
  }> | null>(null);
  const [tasks, setTasks] = useState<IngestTask[]>([]);
  // 继续请求返回前可能已经离开又重新打开同一任务。由工作台让当前详情重新订阅。
  const [resumeKeys, setResumeKeys] = useState<Record<string, number>>({});
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [posting, setUploading] = useState(false);
  const [comparing, setComparing] = useState(false);
  const pendingSelection = useRef<Promise<File[]> | null>(null);
  const uploading = posting || comparing;
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [force, setForce] = useState(false);
  const [failedQuick, setFailedQuick] = useState<File | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [fileResults, setFileResults] = useState<Array<{
    filename: string;
    jobId?: string;
    error?: string;
  }> | null>(null);
  const [textInput, setTextInput] = useState(initial?.text ?? '');
  const [filenameInput, setFilenameInput] = useState(initial?.filename ?? '');
  const [topicInput, setTopicInput] = useState(
    () => initial?.topic ?? readPendingTopic(briefStorageScope(workspace)) ?? '',
  );
  const fileRef = useRef<HTMLInputElement>(null);

  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const draft = useMemo(
    () => ({
      mode,
      input,
      kind,
      filename: filenameInput,
      text: textInput,
      urls: urlInput,
      topic: topicInput,
      target: subjectId,
      reselect: reselect || selectedFiles.length > 0,
    }),
    [mode, input, kind, filenameInput, textInput, urlInput, topicInput, subjectId, reselect, selectedFiles],
  );

  useEffect(() => {
    setStorageFailed(!saveIngestDraft(workspace, draft));
  }, [workspace, draft]);

  // /ingest 始终新建。地址栏仅记录当前查看的任务，不切换工作区。
  const selectTask = useCallback((id: string | null) => {
    if (!mounted.current) return;
    const url = new URL(window.location.href);
    if (id) url.searchParams.set('task', id);
    else url.searchParams.delete('task');
    window.history.replaceState(null, '', url);
    setSelectedTaskId(id);
  }, []);
  useEffect(() => {
    setSelectedTaskId(taskParam);
  }, [taskParam]);

  // 当前详情由 SSE 驱动。后台标签只消费新到的全局摘要，切换标签时不重放旧结果。
  const { data: overview, observeReused } = useTaskActivity();
  const lastOverview = useRef<typeof overview>(undefined);
  useEffect(() => {
    if (!overview || lastOverview.current === overview) return;
    lastOverview.current = overview;
    setTasks((current) => {
      if (current.length < 2) return current;
      const summaries = new Map(
        [...overview.recent, ...overview.attention, ...overview.active, ...overview.recovered]
          .map((row) => [row.id, row]),
      );
      let changed = false;
      const next = current.map((task) => {
        if (task.id === selectedTaskId || task.queueStatus === 'completed' || task.queueStatus === 'failed') return task;
        const row = summaries.get(task.id);
        if (row?.type !== 'ingest' || row.subjectId !== task.subjectId || row.status === task.queueStatus) return task;
        changed = true;
        const queueStatus: Job['status'] = row.status === 'cancelled' ? 'failed' : row.status;
        return { ...task, queueStatus, cancelled: row.status === 'cancelled' };
      });
      return changed ? next : current;
    });
  }, [overview, selectedTaskId]);

  const reset = useCallback(() => {
    selectTask(null);
    setError(null);
    setFileResults(null);
    setUrlResults(null);
  }, [selectTask]);

  const showAccepted = useCallback(
    (accepted: IngestTask[], target: string, remaining?: string) => {
      if (!mounted.current) return settleIngestDraft(workspace, draft, remaining);
      const incoming = accepted.map((task) => ({ ...task, subjectId: target }));
      setTasks((current) => mergeIngestTasks(current, incoming));
      selectTask(incoming[0].id);
      setForce(false);
      if (!remaining) {
        setSubjectId(workspace);
        setMode('auto');
        setInput('');
        setKind('auto');
      }
    },
    [selectTask, workspace, draft],
  );

  const handleTaskStatusChange = useCallback(
    (jobId: string, queueStatus: IngestTask['queueStatus'], cancelled = false) => {
      setTasks((current) => {
        let changed = false;
        const next = current.map((task) => {
          if (task.id !== jobId || (task.queueStatus === queueStatus && !!task.cancelled === cancelled))
            return task;
          changed = true;
          return { ...task, queueStatus, cancelled };
        });
        return changed ? next : current;
      });
    },
    [],
  );

  const handleRemoveTask = useCallback(
    (jobId: string) => {
      if (!mounted.current) return;
      setTasks((current) => current.filter((task) => task.id !== jobId));
      // 删除或停止的回执可能晚于另一个任务的提交或选择。
      if (new URLSearchParams(window.location.search).get('task') === jobId) selectTask(null);
    },
    [selectTask],
  );

  // 「研究主题」Tab：提示词弹窗确认后入队一个 prompt ingest job，呈现与文本模式一致
  const handlePromptQueued = useCallback(
    ({ jobId, topic }: { jobId: string; topic: string }) => {
      const task = queuedTask(jobId, topic);
      setTopicInput('');
      showAccepted([task], subjectId);
      dispatchJobStarted({ jobId, type: 'ingest', label: topic, queueStatus: 'pending' });
    },
    [showAccepted, subjectId],
  );
  const briefDraft = useResearchBriefDraft({
    onQueued: handlePromptQueued,
    onDetachedSuccess: () => settleIngestDraft(workspace, draft),
  });

  // 首页快捷上传只消费一次，始终投递原工作区，不覆盖采集页草稿。
  const handoffStarted = useRef(false);
  useEffect(() => {
    if (handoffStarted.current) return;
    const handoff = takePendingIngestFile();
    if (!handoff) return;
    handoffStarted.current = true;
    void startUpload(handoff, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 目标主题独立缓存，切换时旧请求只会更新旧缓存。任务详情继续由 SSE 推送。
  const recent = useQuery({
    queryKey: ['ingest-recent', subjectId],
    queryFn: async ({ signal }) => {
      const response = await api('/api/ingest?subjectId=' + encodeURIComponent(subjectId), { signal });
      if (!response.ok) throw new Error(t('ingest.recentFailed'));
      return (await response.json()) as IngestTask[];
    },
    enabled: !invalidTarget && !selectedTaskId,
    retry: false,
    staleTime: 0,
    refetchInterval: (query) =>
      query.state.data?.some((task) => ['pending', 'running'].includes(task.queueStatus)) ? 10000 : false,
  });

  const needsTask = !!selectedTaskId && !tasks.some((task) => task.id === selectedTaskId);
  const lookup = useQuery({
    queryKey: ['ingest-task', selectedTaskId],
    enabled: needsTask,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const response = await api('/api/jobs/' + encodeURIComponent(selectedTaskId!), { signal });
      const job = response.ok ? ((await response.json()) as Job) : null;
      if (!job || job.type !== 'ingest' || job.id !== selectedTaskId) throw new Error(t('ingest.taskMissing'));
      return restoreIngestTask(job);
    },
  });
  useEffect(() => {
    const task = lookup.data;
    if (needsTask && task?.id === selectedTaskId) setTasks((current) => mergeIngestTasks([task], current));
  }, [lookup.data, needsTask, selectedTaskId]);

  const postFile = useCallback(
    async (file: File, quick = false): Promise<IngestReceipt> => {
      const destination = quick ? workspace : subjectId;
      const formData = new FormData();
      formData.append('file', file);
      if (!quick && force) formData.append('force', 'true');
      formData.append('subjectId', destination);
      const res = await apiFetch('/api/ingest', { method: 'POST', body: formData });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || t('ingest.error.uploadStatus', { status: res.status }));
      }
      const receipt = await res.json() as IngestReceipt | null;
      if (!receipt?.jobId || typeof receipt.jobId !== 'string') throw new Error(t('ingest.taskMissing'));
      return receipt;
    },
    [t, force, workspace, subjectId],
  );

  const startUpload = useCallback(
    async (file: File, quick = false) => {
      setError(null);
      setUploading(true);
      try {
        const data = await postFile(file, quick);
        const task = receivedTask(data, file.name);
        if (quick) {
          setFailedQuick(null);
          setTasks((current) => mergeIngestTasks(current, [{ ...task, subjectId: workspace }]));
          selectTask(task.id);
        } else {
          setSelectedFiles([]);
          showAccepted([task], subjectId);
        }
      } catch (err) {
        if (quick) setFailedQuick(file);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setUploading(false);
      }
    },
    [postFile, workspace, subjectId, selectTask, showAccepted],
  );

  const handleStart = async () => {
    if (uploading || invalidTarget || invalidLinks) return;
    if (mode === 'file') {
      if (selectedFiles.length === 0) {
        fileRef.current?.click();
        return;
      }
      if (selectedFiles.length === 1) {
        await startUpload(selectedFiles[0]);
        return;
      }
      // 只并行请求。按选择顺序处理回执，让默认打开的任务和失败文件都与响应先后无关。
      setError(null);
      setFileResults(null);
      setUploading(true);
      const uploads = await uploadSelectedFiles(selectedFiles, postFile);
      const accepted = new Map<string, { receipt: IngestReceipt; name: string }>();
      const results = uploads.map((upload, index) => {
        const name = selectedFiles[index].name;
        if (upload.status === 'rejected') {
          const err = upload.reason;
          return { filename: name, error: err instanceof Error ? err.message : String(err) };
        }
        const receipt = upload.value;
        const previous = accepted.get(receipt.jobId);
        // 同批请求复用同一个任务时，只发布一次，并优先采用创建该任务的回执。
        if (!previous || (previous.receipt.reused && !receipt.reused)) {
          accepted.set(receipt.jobId, { receipt, name });
        }
        return { filename: receipt.filename ?? name, jobId: receipt.jobId };
      });
      setFileResults(results);
      setSelectedFiles(selectedFiles.filter((_, index) => !results[index].jobId));
      if (fileRef.current) fileRef.current.value = '';
      setUploading(false);
      const queued = Array.from(accepted.values(), ({ receipt, name }, index) => receivedTask(receipt, name, index));
      if (queued.length > 0) {
        for (const task of queued) {
          if (task.reused === 'active' && (task.queueStatus === 'pending' || task.queueStatus === 'running')) {
            observeReused(task.id, task.queueStatus);
          }
        }
        showAccepted(queued, subjectId, results.some((result) => !result.jobId) ? 'reselect' : undefined);
        const failures = results.filter((result) => result.error);
        if (failures.length > 0) {
          setError(
            t(failures.length === 1 ? 'ingest.error.fileQueue.one' : 'ingest.error.fileQueue.many', {
              count: failures.length,
              details: failures.map((result) => `${result.filename} — ${result.error}`).join('; '),
            }),
          );
        }
      }
      return;
    }
    if (mode === 'research') {
      const topic = topicInput.trim();
      if (!topic) {
        setError(t('ingest.error.topicRequired'));
        return;
      }
      setError(null);
      briefDraft.open(topic, subjectId);
      return;
    }
    if (mode === 'url' || (mode === 'auto' && format === 'url')) {
      const { urls, invalid } = parseUrlLines(mode === 'auto' ? input : urlInput);
      if (invalid.length > 0) {
        setError(t('ingest.error.invalidUrls', { urls: invalid.join(', ') }));
        return;
      }
      if (urls.length === 0) {
        setError(t('ingest.error.urlRequired'));
        return;
      }
      setError(null);
      setUrlResults(null);
      setUploading(true);
      try {
        const res = await apiFetch('/api/ingest', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(subjectId ? { urls, subjectId } : { urls }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok && res.status !== 422) {
          throw new Error(data.error || t('ingest.error.submitStatus', { status: res.status }));
        }
        const results = (data.results ?? []) as Array<{ url: string; jobId?: string; error?: string }>;
        const queued = results.flatMap((result, index) =>
          result.jobId ? [queuedTask(result.jobId, result.url, index)] : [],
        );
        // 通知全局任务面板追踪每个后台 job。
        for (const task of queued) {
          dispatchJobStarted({
            jobId: task.id,
            type: 'ingest',
            label: task.sourceName,
            queueStatus: 'pending',
          });
        }
        if (queued.length > 0) {
          const remaining = results.filter((result) => !result.jobId).map((result) => result.url);
          (mode === 'auto' ? setInput : setUrlInput)(remaining.join('\n'));
          showAccepted(queued, subjectId, remaining.join('\n'));
          const failures = results.filter((result) => result.error);
          if (failures.length > 0) {
            setError(
              t(failures.length === 1 ? 'ingest.error.urlQueue.one' : 'ingest.error.urlQueue.many', {
                count: failures.length,
                details: failures.map((result) => `${result.url} — ${result.error}`).join('; '),
              }),
            );
          }
        } else {
          setUrlResults(results);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setUploading(false);
      }
      return;
    }
    // Text mode
    const text = mode === 'auto' ? input : textInput;
    if (!text.trim()) {
      setError(t('ingest.error.textRequired'));
      return;
    }
    setError(null);
    setUploading(true);
    const filename =
      mode === 'auto'
        ? `note-${Date.now()}.${format === 'markdown' ? 'md' : 'txt'}`
        : filenameInput.trim() || `note-${Date.now()}.md`;
    try {
      const res = await apiFetch('/api/ingest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          filename,
          ...(subjectId ? { subjectId } : {}),
          ...(force ? { force } : {}),
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || t('ingest.error.submitStatus', { status: res.status }));
      }
      const data = await res.json();
      const task = receivedTask(data, filename);
      if (mode === 'text') {
        setTextInput('');
        setFilenameInput('');
      }
      showAccepted([task], subjectId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  };

  function chooseFiles(files: File[]) {
    if (posting || !files.length) return;
    setMode('file');
    setForce(false);
    setReselect(false);
    const selection = pendingSelection.current
      ? pendingSelection.current.then(current => appendSelectedFiles(current, files))
      : appendSelectedFiles(selectedFiles, files);
    if (Array.isArray(selection)) setSelectedFiles(selection);
    else {
      pendingSelection.current = selection;
      setComparing(true);
      void selection.then(next => {
        if (pendingSelection.current !== selection) return;
        pendingSelection.current = null;
        setSelectedFiles(next);
        setComparing(false);
      });
    }
    setFileResults(null);
    setError(null);
  }

  // ── Live / done / failed: the unified progress surface ──────────────────────
  const selectedTask = tasks.find((task) => task.id === selectedTaskId) ?? null;
  if (selectedTask) {
    return (
      <IngestTaskSwitcher
        tasks={tasks.filter((row) => row.subjectId === selectedTask.subjectId)}
        selectedId={selectedTask.id}
        onSelect={selectTask}
        onAdd={reset}
        error={error}
        target={
          <>
            <SubjectBadge subject={byId.get(selectedTask.subjectId ?? workspace)} />
            <span>{t('ingest.filingInto')}</span>
            <span className="truncate font-medium text-foreground">
              {byId.get(selectedTask.subjectId ?? workspace)?.name ?? t('ingest.targetMissing')}
            </span>
          </>
        }
      >
        {selectedTask.reused === 'active' && selectedTask.queueStatus === 'completed' && (
          <p role="status" className="px-4 pt-3 text-sm text-foreground-secondary">
            {t('ingest.activeDone')}
          </p>
        )}
        {selectedTask.reused === 'completed' && (
          <p role="status" className="px-4 pt-3 text-sm text-foreground-secondary">
            {t('ingest.reusedDone')}
          </p>
        )}
        {selectedTask.reused === 'active' && ['pending', 'running'].includes(selectedTask.queueStatus) && (
          <p role="status" className="px-4 pt-3 text-sm text-foreground-secondary">
            {t('ingest.reusedActive')}
          </p>
        )}
        <IngestTaskDetail
          key={selectedTask.id + '/' + (resumeKeys[selectedTask.id] ?? 0)}
          task={selectedTask}
          subjectSlug={
            byId.get(selectedTask.subjectId ?? workspace)?.slug ??
            (selectedTask.subjectId === workspace ? slug : undefined)
          }
          onBackground={() => router.push('/')}
          onRemove={handleRemoveTask}
          onResume={id => setResumeKeys(keys => ({ ...keys, [id]: (keys[id] ?? 0) + 1 }))}
          onStatusChange={handleTaskStatusChange}
        />
      </IngestTaskSwitcher>
    );
  }

  // ── Setup ───────────────────────────────────────────────────────────────────
  const canStart =
    mode === 'auto'
      ? !!input.trim() && !invalidLinks
      : mode === 'file'
        ? selectedFiles.length > 0
        : mode === 'url'
          ? !!urlInput.trim()
          : mode === 'research'
            ? !!topicInput.trim()
            : !!textInput.trim();

  return (
    <div className="lg:h-full lg:overflow-y-auto">
      <div className="mx-auto flex max-w-[840px] flex-col gap-6 px-4 pb-16 pt-6 sm:px-8 sm:pt-10">
        <input
          ref={fileRef}
          type="file"
          accept={ACCEPT}
          multiple
          disabled={uploading}
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            chooseFiles(files);
          }}
        />
        <div className="mx-auto flex flex-col items-center gap-2 text-center">
          <span className="mb-1 grid h-12 w-12 place-items-center rounded-xl bg-accent-subtle text-accent">
            <BookPlus size={26} aria-hidden />
          </span>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-[28px]">{t('ingest.addKnowledge')}</h1>
          <p className="text-sm text-foreground-secondary">{t('ingest.intro')}</p>
        </div>

        {needsTask && (
          <div className="flex flex-wrap items-center justify-center gap-3 text-sm">
            {lookup.isError ? (
              <>
                <span role="alert">{t('ingest.taskMissing')}</span>
                <Button intent="outline" onClick={() => void lookup.refetch()}>
                  {t('common.retry')}
                </Button>
              </>
            ) : (
              <span role="status">{t('common.loading')}</span>
            )}
            <Button intent="ghost" onClick={reset}>
              {t('ingest.add')}
            </Button>
          </div>
        )}
        {failedQuick && (
          <Button intent="outline" disabled={uploading} onClick={() => void startUpload(failedQuick, true)}>
            <span className="truncate">
              {t('ingest.quickRetry', { file: failedQuick.name, name: name ?? '' })}
            </span>
          </Button>
        )}
        {storageFailed && (
          <p role="alert" className="text-sm text-danger">
            {t('ingest.draftUnavailable')}
          </p>
        )}
        {mode === 'file' && reselect && (
          <p role="status" className="text-sm text-foreground-secondary">
            {t('ingest.restoreFiles')}
          </p>
        )}
        <div
          onFocusCapture={() => {
            if (needsTask) reset();
          }}
          onPaste={(event) => {
            if (!event.clipboardData.files?.length) return;
            event.preventDefault();
            chooseFiles(Array.from(event.clipboardData.files));
          }}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('Files')) {
              e.preventDefault();
              setIsDragging(true);
            }
          }}
          onDragLeave={(e) => {
            if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
              setIsDragging(false);
          }}
          onDrop={(e) => {
            setIsDragging(false);
            if (e.dataTransfer.files?.length) {
              e.preventDefault();
              chooseFiles(Array.from(e.dataTransfer.files));
            }
          }}
          className="ingest-composer"
        >
          <Tabs
            value={mode}
            onValueChange={(value) => {
              setForce(false);
              setError(null);
              setMode(value as IngestMode);
            }}
            className={cn(
              'rounded-2xl border border-border bg-surface p-3 shadow-sm sm:p-5',
              isDragging && 'border-accent bg-accent-subtle ring-2 ring-accent/20',
            )}
          >
            <TabsList
              aria-label={t('ingest.new')}
              data-mode={mode}
              onClickCapture={(event) => setFocusInput(event.detail > 0)}
              className="ingest-tabs grid h-auto w-full grid-cols-5 gap-1 rounded-lg p-1"
            >
              {(['auto', 'file', 'text', 'url', 'research'] as const).map((key) => (
                <TabsTrigger
                  key={key}
                  value={key}
                  disabled={uploading}
                  className="h-10 min-w-0 rounded-md px-1 text-[13px] data-[state=active]:text-accent-strong sm:text-sm"
                >
                  {t(`ingest.${key}`)}
                </TabsTrigger>
              ))}
            </TabsList>

            <TabsContent key={mode} value={mode} className="mt-5 flex flex-col gap-4">
              {mode === 'auto' ? (
                <IngestEntry
                  value={input}
                  kind={kind}
                  detected={detected}
                  invalid={invalidLinks}
                  disabled={uploading}
                  autoFocus={focusInput}
                  onAttach={() => fileRef.current?.click()}
                  onChange={(value) => {
                    setInput(value);
                    setError(null);
                    setUrlResults(null);
                  }}
                  onKind={(next) => {
                    setKind(next);
                    setError(null);
                    setUrlResults(null);
                  }}
                />
              ) : mode === 'file' ? (
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileRef.current?.click()}
                  className={cn(
                    'flex w-full flex-col items-center gap-3 rounded-xl border-[1.5px] border-dashed px-4 py-10 sm:py-14 text-center transition-colors duration-fast ease-standard focus-ring',
                    isDragging
                      ? 'border-accent bg-accent/[0.04]'
                      : selectedFiles.length > 0
                        ? 'border-accent/60 bg-accent/[0.04]'
                        : 'border-border-strong bg-canvas hover:border-accent hover:bg-accent/[0.04]',
                  )}
                >
                  {selectedFiles.length > 0 ? (
                    <>
                      <span className="inline-flex items-center gap-2 text-sm font-medium text-foreground">
                        <FileUp className="h-5 w-5 text-accent" aria-hidden />
                        {t('ingest.filesSelected', { count: selectedFiles.length })}
                      </span>
                      <span className="font-mono text-xs text-foreground-tertiary">
                        {t('ingest.chooseAgain', {
                          size: formatBytes(selectedFiles.reduce((sum, f) => sum + f.size, 0)),
                        })}
                      </span>
                    </>
                  ) : (
                    <>
                      <FileUp className="h-12 w-12 rounded-xl bg-accent-subtle p-3 text-accent" aria-hidden />
                      <span className="text-sm font-medium text-foreground">{t('ingest.drop')}</span>
                      <span className="font-mono text-xs text-foreground-tertiary">
                        {t('ingest.fileLimits')}
                      </span>
                    </>
                  )}
                </button>
              ) : mode === 'url' ? (
                <div className="flex flex-col gap-3">
                  <Textarea
                    rows={7}
                    autoFocus={focusInput}
                    placeholder={t('ingest.urlPlaceholder')}
                    disabled={uploading}
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    aria-label={t('ingest.urlsLabel')}
                  />
                  <span className="font-mono text-xs text-foreground-tertiary">{t('ingest.urlLimits')}</span>
                </div>
              ) : mode === 'research' ? (
                <div className="flex flex-col gap-3">
                  <Input
                    type="text"
                    autoFocus={focusInput}
                    maxLength={MAX_PROMPT_TOPIC_LENGTH}
                    placeholder={t('ingest.researchTopicPlaceholder')}
                    disabled={uploading}
                    value={topicInput}
                    onChange={(e) => setTopicInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !isImeComposing(e)) {
                        e.preventDefault();
                        void handleStart();
                      }
                    }}
                    aria-label={t('ingest.researchTopicLabel')}
                  />
                  <span className="text-xs text-foreground-tertiary">{t('ingest.researchHint')}</span>
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  <Input
                    type="text"
                    placeholder={t('ingest.filenamePlaceholder')}
                    disabled={uploading}
                    value={filenameInput}
                    onChange={(e) => {
                      setForce(false);
                      setFilenameInput(e.target.value);
                    }}
                    aria-label={t('ingest.filenameLabel')}
                  />
                  <Textarea
                    rows={7}
                    autoFocus={focusInput}
                    aria-label={t('ingest.bodyLabel')}
                    placeholder={t('ingest.textPlaceholder')}
                    disabled={uploading}
                    value={textInput}
                    onChange={(e) => setTextInput(e.target.value)}
                  />
                </div>
              )}

              {mode === 'file' && selectedFiles.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={uploading}
                      onClick={() => {
                        setSelectedFiles([]);
                        setError(null);
                      }}
                      className="focus-ring rounded-md px-2 py-1 text-xs font-medium text-accent-strong transition-colors hover:bg-subtle disabled:opacity-50"
                    >
                      {t('ingest.clearFiles')}
                    </button>
                  </div>
                  <ul className="max-h-56 divide-y divide-border-subtle overflow-y-auto rounded-lg border border-border">
                    {selectedFiles.map((file, index) => (
                      <li key={`${file.name}-${index}`} className="flex items-center gap-3 px-3 py-1.5 text-sm">
                        <FileUp aria-hidden className="h-4 w-4 shrink-0 text-accent" />
                        <span className="flex-1 truncate" title={file.name}>
                          {file.name}
                        </span>
                        <span className="shrink-0 text-xs tabular-nums text-foreground-secondary">
                          {formatBytes(file.size)}
                        </span>
                        <IconButton
                          aria-label={t('ingest.removeFile', { name: file.name })}
                          disabled={uploading}
                          onClick={() => {
                            setSelectedFiles((files) => files.filter((_, i) => i !== index));
                            setError(null);
                          }}
                        >
                          <X />
                        </IconButton>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {error && (
                <p role="alert" className="text-xs text-danger">
                  {error}
                </p>
              )}

              {(mode === 'url' || (mode === 'auto' && format === 'url')) && urlResults && (
                <div className="flex flex-col gap-1.5 rounded-md border border-border bg-canvas p-3">
                  <span className="text-xs font-semibold text-foreground">
                    {t('ingest.urlsQueued', {
                      queued: urlResults.filter((r) => r.jobId).length,
                      total: urlResults.length,
                    })}
                  </span>
                  <ul className="flex flex-col gap-1">
                    {urlResults.map((r) => (
                      <li key={r.url} className="flex items-start gap-2 text-xs">
                        <Link2
                          className={cn('mt-0.5 h-3 w-3 shrink-0', r.jobId ? 'text-accent' : 'text-danger')}
                          aria-hidden
                        />
                        <span className="min-w-0">
                          <span className="break-all font-mono text-foreground-secondary">{r.url}</span>
                          {r.error && <span className="text-danger"> — {r.error}</span>}
                          {r.jobId && (
                            <span className="text-foreground-tertiary"> — {t('ingest.queuedSuffix')}</span>
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <span className="text-xs text-foreground-tertiary">{t('ingest.backgroundToast')}</span>
                </div>
              )}

              {((mode === 'file' && selectedFiles.length > 0) || (mode === 'text' && filenameInput.trim())) && (
                <label className="flex items-center gap-2 text-sm text-foreground-secondary">
                  <input
                    type="checkbox"
                    checked={force}
                    disabled={uploading}
                    onChange={(event) => setForce(event.target.checked)}
                  />
                  {t('ingest.force')}
                </label>
              )}
              {mode === 'file' && fileResults && (
                <div className="flex flex-col gap-1.5 rounded-md border border-border bg-canvas p-3">
                  <span className="text-xs font-semibold text-foreground">
                    {t('ingest.fileQueueSummary', {
                      queued: fileResults.filter((r) => r.jobId).length,
                      total: fileResults.length,
                    })}
                  </span>
                  <ul className="flex flex-col gap-1">
                    {fileResults.map((r, index) => (
                      <li key={index + r.filename} className="flex items-start gap-2 text-xs">
                        <FileUp
                          className={cn('mt-0.5 h-3 w-3 shrink-0', r.jobId ? 'text-accent' : 'text-danger')}
                          aria-hidden
                        />
                        <span className="min-w-0">
                          <span className="break-all font-mono text-foreground-secondary">{r.filename}</span>
                          {r.error && <span className="text-danger"> — {r.error}</span>}
                          {r.jobId && (
                            <span className="text-foreground-tertiary"> — {t('ingest.queuedSuffix')}</span>
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <span className="text-xs text-foreground-tertiary">{t('ingest.backgroundPanel')}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-4">
                <label className="flex min-w-0 max-w-full items-center gap-2 text-sm text-foreground-secondary">
                  <SubjectBadge subject={byId.get(subjectId)} />
                  <span className="shrink-0">{t('ingest.filingInto')}</span>
                  <select
                    aria-label={t('ingest.filingInto')}
                    value={subjectId}
                    disabled={uploading}
                    onChange={(e) => {
                      setSubjectId(e.target.value);
                      setForce(false);
                    }}
                    className="h-10 min-w-0 max-w-60 truncate rounded-md border border-border bg-surface px-2 font-medium text-foreground focus-ring"
                  >
                    {invalidTarget && (
                      <option value={subjectId} disabled>
                        {t('ingest.targetMissing')}
                      </option>
                    )}
                    {!byId.has(workspace) && <option value={workspace}>{name}</option>}
                    {subjects.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
                <Button
                  intent="primary"
                  size="lg"
                  onClick={() => handleStart()}
                  loading={uploading}
                  disabled={uploading || !canStart || invalidTarget}
                >
                  <Sparkles className="h-3.5 w-3.5" />{' '}
                  {t(mode === 'research' ? 'ingest.outline' : 'ingest.start')}
                </Button>
              </div>
            </TabsContent>
          </Tabs>
        </div>

        <OverlayPortal>
          {briefDraft.draft && (
            <ResearchBriefDialog
              brief={briefDraft.draft.brief}
              onBriefChange={briefDraft.setBrief}
              generating={briefDraft.draft.generating}
              generationError={briefDraft.draft.generationError}
              allowWebSearch={false}
              confirming={briefDraft.draft.confirming}
              confirmError={briefDraft.draft.confirmError}
              onRegenerate={briefDraft.regenerate}
              onConfirm={() => void briefDraft.confirm()}
              onClose={briefDraft.close}
            />
          )}
        </OverlayPortal>

        {!needsTask && !invalidTarget && (
          <RecentIngest
            loading={recent.isLoading}
            failed={recent.isError}
            disabled={uploading}
            tasks={recent.data ?? []}
            onRetry={() => void recent.refetch()}
            onOpen={(task) => {
              setTasks((items) => mergeIngestTasks(items, recent.data ?? [task]));
              selectTask(task.id);
            }}
          />
        )}
      </div>
    </div>
  );
}
