'use client';

/**
 * JobDetailDialog —— job 详情弹窗：上半部展示当前任务全部事件日志（时间线，
 * error 行红色高亮），失败时下半部经 GET /api/jobs/[id] 取 resultJson.error
 * 展示完整错误（message + 可折叠技术细节 + 一键复制）。
 *
 * 关键约束：本组件不自建 useJobStream —— events/status 由 ProgressToast 透传，
 * 避免对同一 jobId 新开第二条 EventSource。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Copy,
  TriangleAlert,
  X,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api-fetch';
import { IconButton } from '@/components/ui/icon-button';
import { cn } from '@/lib/cn';
import type { Job } from '@/lib/contracts';
import type { JobStreamEvent, JobStreamStatus } from '@/hooks/use-job-stream';
import { eventLogLines, parseJobError, type JobLogLine } from '@/lib/job-log';
import { jobActivityTitle } from '@/lib/tool-activity';
import { SemanticIcon } from './tool-activity-icon';
import { useI18n } from '@/components/i18n-provider';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { OverlayPortal } from '@/components/ui/overlay-portal';

interface JobDetailDialogProps {
  jobId: string;
  events: JobStreamEvent[];
  status: JobStreamStatus;
  open: boolean;
  onClose: () => void;
}

// 每一行都是同尺寸同笔画的语义图标：工具行取工具图标，语气行取语气图标，
// 其余普通进度行按事件类型前缀取阶段图标——不再退化成一个视觉上割裂的小圆点。
function LogEventIcon({ line }: { line: JobLogLine }) {
  if (line.tool) {
    return <SemanticIcon name={line.icon} className="h-3.5 w-3.5 text-accent" />;
  }
  if (line.tone === 'success') return <Check className="h-3.5 w-3.5 text-success" />;
  if (line.tone === 'warning') return <TriangleAlert className="h-3.5 w-3.5 text-warning" />;
  if (line.tone === 'error') return <CircleAlert className="h-3.5 w-3.5 text-danger" />;
  return <SemanticIcon name={line.icon} className="h-3.5 w-3.5 text-foreground-tertiary" />;
}

export function JobDetailDialog(props: JobDetailDialogProps) {
  // 让焦点处理随浮层一起挂载。父层初次渲染时 portal 的 DOM 还不存在。
  if (!props.open) return null;
  return <OverlayPortal><JobDetailBody {...props} /></OverlayPortal>;
}

function JobDetailBody({ jobId, events, status, open, onClose }: JobDetailDialogProps) {
  const focusRef = useDialogFocus(open);
  const { t } = useI18n();
  const logRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const [copied, setCopied] = useState(false);
  const [errorExpanded, setErrorExpanded] = useState(true);

  const lines = useMemo(() => eventLogLines(events), [events]);

  // 失败时拉权威完整错误（resultJson.error）。SSE 实时 job:failed 只带摘要。
  const jobQuery = useQuery<Job>({
    queryKey: ['job', jobId],
    queryFn: async () => {
      const res = await apiFetch(`/api/jobs/${jobId}`);
      if (!res.ok) throw new Error(`GET /api/jobs/${jobId} → ${res.status}`);
      return (await res.json()) as Job;
    },
    enabled: open && status === 'failed',
    staleTime: Infinity,
  });

  const jobError = parseJobError(jobQuery.data?.resultJson);

  // Esc 关闭
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // 新日志到达时自动滚到底（仅当用户当前已在底部，避免打断手动上滚）
  useEffect(() => {
    if (!open) return;
    const el = logRef.current;
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [lines.length, open]);

  if (!open) return null;

  const handleScroll = () => {
    const el = logRef.current;
    if (!el) return;
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  };

  const copyError = async () => {
    if (!jobError) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(jobError, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* 剪贴板不可用（非安全上下文）时静默 */
    }
  };

  // jobActivityTitle 返回的是 message key，必须过 t()——直接渲染会把 `jobs.activity.ingest` 上屏。
  const title = t(jobActivityTitle(events));

  // 经 OverlayPortal 挂到 body：挂载点（JobsPanel/ProgressToast）祖先带 transform 类，
  // 会劫持 position:fixed 的包含块，导致全屏遮罩被钉在右下角小面板内。
  return (
    <div
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-command flex items-center justify-center bg-overlay/40 backdrop-blur-sm animate-fade-in"
    >
      <div
        ref={focusRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`job-detail-title-${jobId}`}
        className="mx-3 flex h-[82dvh] max-h-[680px] w-full max-w-2xl flex-col rounded-2xl bg-surface shadow-lg border border-border overflow-hidden animate-slide-down"
      >
        <div className="flex items-center justify-between h-14 shrink-0 px-5 border-b border-border">
          <h2 id={`job-detail-title-${jobId}`} className="text-base font-semibold text-foreground">
            {title}
            {status === 'completed' && ` — ${t('jobs.done')}`}
            {status === 'failed' && ` — ${t('jobs.failed')}`}
          </h2>
          <IconButton
            data-initial-focus
            size="base"
            onClick={onClose}
            aria-label={t('jobs.close')}
            className="tip tip-l"
            data-tip={t('jobs.closeShortcut')}
          >
            <X />
          </IconButton>
        </div>

        <div className="flex min-h-0 flex-1 flex-col">
          {/* 日志区 */}
          <div className="shrink-0 border-b border-border bg-subtle/40 px-5 py-2.5 text-xs font-medium text-foreground-secondary">
            {t('jobs.log', { count: lines.length })}
          </div>
          <div
            ref={logRef}
            onScroll={handleScroll}
            className="min-h-0 flex-1 overflow-y-auto px-3 py-2"
          >
            {lines.length === 0 ? (
              <p className="px-2 py-3 text-xs text-foreground-tertiary">{t('jobs.noLogs')}</p>
            ) : (
              lines.map((line, idx) => (
                <div
                  key={idx}
                  className={cn(
                    'grid grid-cols-[4.5rem_1.25rem_minmax(0,1fr)] items-start gap-x-2 rounded-sm px-2 py-1.5 transition-colors hover:bg-subtle/60',
                    line.tone === 'error' && 'bg-danger/5',
                  )}
                >
                  <time className="pt-px font-mono text-[11px] leading-5 tabular-nums text-foreground-tertiary">
                    {line.time}
                  </time>
                  <span className="flex h-5 items-center justify-center" aria-hidden="true">
                    <LogEventIcon line={line} />
                  </span>
                  <span
                    className={cn(
                      'min-w-0 whitespace-pre-wrap break-words text-[13px] leading-5 text-foreground-secondary',
                      line.tone === 'success' && 'font-medium text-foreground',
                      line.tone === 'warning' && 'text-warning',
                      line.tone === 'error' && 'font-medium text-danger',
                    )}
                  >
                    {line.text}
                  </span>
                </div>
              ))
            )}
          </div>

          {/* 错误区（仅失败时） */}
          {status === 'failed' && (
            <div className="shrink-0 border-t border-border bg-danger/5 max-h-[45%] overflow-y-auto">
              <div className="flex items-center justify-between px-4 py-2">
                <span className="text-xs font-medium text-danger">{t('common.error')}</span>
                {jobError && (
                  <IconButton
                    size="sm"
                    onClick={copyError}
                    aria-label={t('jobs.copyError')}
                    className="tip tip-l"
                    data-tip={copied ? t('jobs.copied') : t('jobs.copyErrorDetails')}
                  >
                    {copied ? <Check /> : <Copy />}
                  </IconButton>
                )}
              </div>
              <div className="px-4 pb-3 space-y-2">
                {jobQuery.isLoading && <p className="text-xs text-foreground-tertiary">{t('jobs.loadingError')}</p>}
                {jobError ? (
                  <>
                    <p className="text-sm font-medium text-foreground whitespace-pre-wrap break-words">
                      {jobError.message}
                    </p>
                    <button
                      type="button"
                      onClick={() => setErrorExpanded((v) => !v)}
                      aria-expanded={errorExpanded}
                      data-tip={errorExpanded ? t('jobs.hideTechnical') : t('jobs.showTechnical')}
                      className="tip tip-b flex items-center gap-1 text-xs text-foreground-secondary focus-ring"
                    >
                      {errorExpanded ? (
                        <ChevronDown className="h-3 w-3" />
                      ) : (
                        <ChevronRight className="h-3 w-3" />
                      )}
                      {t('jobs.technicalDetails')}
                    </button>
                    {errorExpanded && (
                      <div className="space-y-2 font-mono text-xs text-foreground-tertiary">
                        {jobError.stack && <pre className="whitespace-pre-wrap break-words">{jobError.stack}</pre>}
                        {jobError.cause && (
                          <pre className="whitespace-pre-wrap break-words">cause: {jobError.cause}</pre>
                        )}
                        {jobError.responseText && (
                          <pre className="whitespace-pre-wrap break-words">response: {jobError.responseText}</pre>
                        )}
                        {jobError.finishReason && (
                          <pre className="whitespace-pre-wrap break-words">finishReason: {jobError.finishReason}</pre>
                        )}
                        {jobError.usage != null && (
                          <pre className="whitespace-pre-wrap break-words">usage: {JSON.stringify(jobError.usage)}</pre>
                        )}
                      </div>
                    )}
                  </>
                ) : (
                  !jobQuery.isLoading && (
                    <p className="text-sm text-foreground-secondary whitespace-pre-wrap break-words">
                      {lines.filter((l) => l.isError).slice(-1)[0]?.text ?? t('jobs.noFailureDetails')}
                    </p>
                  )
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
