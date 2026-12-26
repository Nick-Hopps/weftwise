'use client';

/**
 * JobDetailDialog —— job 详情弹窗：上半部展示当前任务全部事件日志（时间线，
 * error 行红色高亮），失败时下半部经 GET /api/jobs/[id] 取 resultJson.error
 * 展示完整错误（message + 可折叠技术细节 + 一键复制）。
 *
 * 关键约束：本组件不自建 useJobStream —— events/status 由详情调用方透传，
 * 避免对同一 jobId 新开第二条 EventSource。
 */

import { Component, createRef, memo, useMemo, useState, type ReactNode } from 'react';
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
import { eventLogLine, isLogEvent, lastLogError, parseJobError, type JobLogLine } from '@/lib/job-log';
import { jobActivityTitle } from '@/lib/tool-activity';
import { SemanticIcon } from './tool-activity-icon';
import { useI18n } from '@/components/i18n-provider';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { OverlayPortal, useOverlayMotion } from '@/components/ui/overlay-portal';

interface JobDetailDialogProps {
  jobId: string;
  events: JobStreamEvent[];
  status: JobStreamStatus | 'cancelled';
  label?: string;
  attempt?: number;
  open: boolean;
  onClose: () => void;
}

const FOLLOW_THRESHOLD = 24;

function nearLogBottom(el: HTMLDivElement) {
  return el.scrollHeight - el.clientHeight - el.scrollTop < FOLLOW_THRESHOLD;
}

interface LogViewportProps {
  open: boolean;
  count: number;
  children: ReactNode;
}

// 在 React 插入新行前读取旧列表。此时窗口变化造成的换行和滚动上限已生效，
// 即使手动滚动的通知还未送达，也能区分上翻、回底和仍跟随原位置。
class LogViewport extends Component<LogViewportProps> {
  private list = createRef<HTMLDivElement>();
  private followedTop: number | null = null;

  private follow() {
    const el = this.list.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    this.followedTop = el.scrollTop;
  }

  componentDidMount() {
    if (this.props.open) this.follow();
  }

  getSnapshotBeforeUpdate(previous: LogViewportProps) {
    if (!this.props.open || (previous.open && previous.count === this.props.count)) return null;
    const el = this.list.current;
    return el && (el.scrollTop === this.followedTop || nearLogBottom(el));
  }

  componentDidUpdate(_previous: LogViewportProps, _state: unknown, follow?: boolean | null) {
    if (follow) this.follow();
    else if (follow === false) this.followedTop = null;
  }

  render() {
    return (
      <div
        ref={this.list}
        onScroll={({ currentTarget }) => {
          // 上次贴底写入的通知可能晚于视口缩小，位置未动时保留原判断。
          if (currentTarget.scrollTop === this.followedTop) return;
          this.followedTop = nearLogBottom(currentTarget) ? currentTarget.scrollTop : null;
        }}
        className="min-h-0 flex-1 overflow-y-auto px-3 py-2"
      >
        {this.props.children}
      </div>
    );
  }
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

// 任务流按批追加，历史事件的引用稳定。只在记录本身变化时格式化时间、文案和图标。
const LogRow = memo(function LogRow({ event }: { event: JobStreamEvent }) {
  const line = eventLogLine(event);
  return (
    <div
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
  );
});

export function JobDetailDialog(props: JobDetailDialogProps) {
  // 让焦点处理随浮层一起挂载。父层初次渲染时 portal 的 DOM 还不存在。
  return <OverlayPortal>{props.open && <JobDetailBody {...props} />}</OverlayPortal>;
}

function JobDetailBody({ jobId, events, status, onClose, label, attempt }: JobDetailDialogProps) {
  const motion = useOverlayMotion();
  const open = !motion?.inert;
  const focusRef = useDialogFocus(open, true, onClose);
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const [errorExpanded, setErrorExpanded] = useState(true);

  const rows = useMemo(() => events.filter(isLogEvent), [events]);

  // 失败时拉权威完整错误（resultJson.error）。SSE 实时 job:failed 只带摘要。
  const jobQuery = useQuery<Job>({
    queryKey: ['job', jobId, attempt],
    queryFn: async () => {
      const res = await apiFetch(`/api/jobs/${jobId}`);
      if (!res.ok) throw new Error(`GET /api/jobs/${jobId} → ${res.status}`);
      return (await res.json()) as Job;
    },
    enabled: open && status === 'failed',
    staleTime: 0,
  });

  const jobError = parseJobError(jobQuery.data?.resultJson);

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
  const title = label || t(jobActivityTitle(events));

  // 经 OverlayPortal 挂到 body：挂载点祖先带 transform 类，
  // 会劫持 position:fixed 的包含块，导致全屏遮罩被钉在右下角小面板内。
  return (
    <div
      {...motion}
      data-motion="dialog"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-command flex items-center justify-center bg-overlay/40 backdrop-blur-sm"
    >
      <div
        ref={focusRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`job-detail-title-${jobId}`}
        className="mx-3 flex h-[82dvh] max-h-[680px] w-full max-w-2xl flex-col rounded-2xl bg-surface shadow-lg border border-border overflow-hidden"
      >
        <div className="flex items-center justify-between h-14 shrink-0 px-5 border-b border-border">
          <h2 id={`job-detail-title-${jobId}`} className="min-w-0 truncate text-base font-semibold text-foreground">
            {title}
            {status === 'completed' && ` — ${t('jobs.done')}`}
            {status === 'cancelled' && ` — ${t('jobs.cancelled')}`}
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
            {t('jobs.log', { count: rows.length })}
          </div>
          <LogViewport open={open} count={rows.length}>
            {rows.length === 0 ? (
              <p className="px-2 py-3 text-xs text-foreground-tertiary">{t('jobs.noLogs')}</p>
            ) : (
              rows.map((event, idx) => <LogRow key={idx} event={event} />)
            )}
          </LogViewport>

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
                      {lastLogError(events) ?? t('jobs.noFailureDetails')}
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
