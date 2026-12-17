'use client';

import { MotionDisclosure } from '@/components/ui/motion-disclosure';
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ChevronDown,
  CircleDashed,
  Clock,
  FileMinus,
  FileWarning,
  FileX,
  Link2,
  Sigma,
  Square,
  Trash2,
  Unlink,
  Unplug,
  Loader2,
  type LucideIcon,
} from 'lucide-react';
import type {
  EnrichedLintFinding,
  LintFinding,
  RemediationAction,
  RemediationPlan,
  RemediationStatus,
} from '@/lib/contracts';
import { Tag } from '@/components/ui/tag';
import { Button, buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { useI18n } from '@/components/i18n-provider';
import type { MessageKey } from '@/lib/i18n/messages';
import { findingHref, SEVERITY_TONE } from './lint-findings';
import { nextDeleteArmed, type ExecutableRemediationAction } from './remediation-ui';

const TYPE_ICON: Record<LintFinding['type'], LucideIcon> = {
  'broken-link': Unlink,
  orphan: Unplug,
  'missing-frontmatter': FileWarning,
  'stale-source': Clock,
  contradiction: AlertTriangle,
  'missing-crossref': Link2,
  'coverage-gap': CircleDashed,
  'orphan-source': FileX,
  'thin-page': FileMinus,
  'malformed-math': Sigma,
};

const TYPE_LABEL: Record<LintFinding['type'], MessageKey> = {
  'broken-link': 'health.finding.brokenLink',
  orphan: 'health.finding.orphan',
  'missing-frontmatter': 'health.finding.missingFrontmatter',
  'stale-source': 'health.finding.staleSource',
  contradiction: 'health.finding.contradiction',
  'missing-crossref': 'health.finding.missingCrossref',
  'coverage-gap': 'health.finding.coverageGap',
  'orphan-source': 'health.finding.orphanSource',
  'thin-page': 'health.finding.thinPage',
  'malformed-math': 'health.finding.malformedMath',
};

const STATUS_LABEL: Record<RemediationStatus, MessageKey> = {
  'awaiting-approval': 'health.remediation.awaitingApproval',
  queued: 'health.remediation.queued',
  fixed: 'health.remediation.fixed',
  skipped: 'health.remediation.skipped',
  failed: 'health.remediation.failed',
};

const STATUS_DOT: Record<RemediationStatus, string> = {
  'awaiting-approval': 'bg-warning',
  queued: 'bg-accent',
  fixed: 'bg-success',
  skipped: 'bg-foreground-tertiary',
  failed: 'bg-danger',
};

const WORKFLOW_LABEL: Record<RemediationPlan['workflow'], MessageKey> = {
  fix: 'health.workflow.fix',
  curate: 'health.workflow.curate',
  research: 'health.workflow.research',
  're-ingest': 'health.workflow.reingest',
  'source-review': 'health.workflow.sourceReview',
};

const SEVERITY_LABEL: Record<LintFinding['severity'], MessageKey> = {
  critical: 'health.severity.critical',
  warning: 'health.severity.warning',
  info: 'health.severity.info',
};

const ACTION_LABEL: Record<RemediationAction['type'], MessageKey> = {
  fix: 'health.remediationAction.fix',
  curate: 'health.remediationAction.curate',
  research: 'health.remediationAction.research',
  're-ingest': 'health.remediationAction.reingest',
  'review-source': 'health.remediationAction.reviewSource',
};

const NO_ACTING_ACTIONS = new Set<ExecutableRemediationAction>();

export function remediationStatusLabel(status: RemediationStatus): MessageKey {
  return STATUS_LABEL[status];
}

export function findingTypeLabel(type: LintFinding['type']): MessageKey {
  return TYPE_LABEL[type];
}

export function FindingRow({
  finding,
  plan,
  pageTitle,
  detail = false,
  showSubject = false,
  acting = NO_ACTING_ACTIONS,
  deleting = false,
  disabledActions,
  runningAction,
  onAction,
  onStop,
  onReviewRun,
  onDeleteSource,
  briefState,
  onOpenBrief,
}: {
  finding: EnrichedLintFinding;
  plan?: RemediationPlan;
  pageTitle?: string;
  detail?: boolean;
  showSubject?: boolean;
  acting?: ReadonlySet<ExecutableRemediationAction>;
  deleting?: boolean;
  /**
   * **本行**不可点的动作，由父级按 finding 算好（`rowActionDisabled`）。
   *
   * 不是「哪些 action 类型在忙」——那会让点了一条之后同类的其余行一起变灰，
   * 而服务端本就为每条 finding 建独立 job 并串行执行。
   */
  disabledActions?: ReadonlySet<ExecutableRemediationAction>;
  /** 本行某个动作正在跑时原位切为 Stop；`cancelling` 表示取消请求已在途。 */
  runningAction?: {
    type: ExecutableRemediationAction;
    jobId: string;
    cancelling?: boolean;
  };
  onAction?: (action: RemediationAction) => void;
  onStop?: (jobId: string) => void;
  /** 只有可执行视图会挂：打开该 finding 自己的 Research 候选审批。 */
  onReviewRun?: (runId: string) => void;
  onDeleteSource?: () => void;
  /**
   * 批量研究的提示词生成状态（sessionStorage 恢复）：generating 显示生成中、
   * ready / failed 渲染「查看提示词」入口并取代重复的 Research 按钮。
   */
  briefState?: 'generating' | 'ready' | 'failed';
  /** 只有可执行视图会挂：打开该 finding 的提示词弹窗。 */
  onOpenBrief?: () => void;
}) {
  const { t } = useI18n();
  const [detailsOpen, setDetailsOpen] = useState(detail);
  const [deleteArmed, setDeleteArmed] = useState(false);
  const Icon = TYPE_ICON[finding.type];
  const href = findingHref(finding);
  const planActionBusy = plan?.actions.some(
    (action) => action.type !== 'review-source' && disabledActions?.has(action.type),
  ) ?? false;
  const hasDetails = Boolean(finding.suggestedFix || plan?.reason);
  // 待审批的 Research 有自己的 run 时，行内入口取代重复的「再研究一次」按钮。
  const reviewRunId = plan?.status === 'awaiting-approval' && plan.workflow === 'research'
    ? plan.runId
    : undefined;
  const reviewable = Boolean(reviewRunId && onReviewRun);
  // 提示词入口只在可执行视图出现；有它时行内不再重复渲染「研究」按钮。
  const briefEntry = briefState && onOpenBrief ? briefState : undefined;

  useEffect(() => {
    if (deleting || acting.size > 0 || planActionBusy) {
      setDeleteArmed((current) => nextDeleteArmed(current, 'acting'));
    }
  }, [acting, deleting, planActionBusy]);

  return (
    <article
      className={cn('group bg-surface', detail ? 'finding-detail' : 'transition-colors hover:bg-subtle/40')}
    >
      <div
        className={cn(
          'grid min-w-0 gap-3',
          detail ? 'grid-cols-1 gap-5 pb-4' : 'px-4 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-5',
        )}
      >
        <div className="flex min-w-0 gap-3">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-subtle text-foreground-tertiary">
            <Icon className="h-4 w-4" aria-hidden />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <Tag tone={SEVERITY_TONE[finding.severity]} size="sm">
                {t(SEVERITY_LABEL[finding.severity])}
              </Tag>
              <span className="text-xs font-medium text-foreground-secondary">
                {t(TYPE_LABEL[finding.type])}
              </span>
              {showSubject && (
                <span className="text-xs text-foreground-tertiary">{finding.subjectSlug}</span>
              )}
            </div>

            <div className="mt-1 min-w-0">
              {href ? (
                <Link
                  href={href}
                  title={finding.pageSlug}
                  className="inline-block max-w-full truncate text-sm font-semibold text-foreground hover:text-accent-strong hover:underline"
                >
                  {pageTitle || finding.pageSlug}
                </Link>
              ) : finding.type === 'orphan-source' ? (
                <span className="block truncate text-sm font-semibold text-foreground">
                  {finding.sourceFilename ?? finding.sourceId}
                </span>
              ) : (
                <span className="inline-flex max-w-full items-center gap-2 text-sm font-semibold text-foreground">
                  <span className="truncate">{finding.pageSlug}</span>
                  <span className="shrink-0 text-xs font-normal text-foreground-tertiary">
                    {t('health.suggestedPage')}
                  </span>
                </span>
              )}
            </div>

            {/* 折叠时限两行；展开详情后描述也要完整可读（长描述是 contradiction 等类型的常态）。 */}
            <p
              className={cn(
                detail
                  ? 'mt-3 text-sm leading-7 text-foreground-secondary'
                  : 'mt-1 text-sm leading-5 text-foreground-secondary',
                detailsOpen ? 'whitespace-pre-wrap break-words' : 'line-clamp-2',
              )}
            >
              {finding.description}
            </p>
          </div>
        </div>

        <div
          className={cn(
            'flex items-center justify-between gap-3',
            detail
              ? 'flex-wrap border-t border-border-subtle pt-4'
              : 'pl-11 sm:grid sm:w-[264px] sm:grid-cols-[104px_144px] sm:gap-4 sm:pl-0',
          )}
        >
          <div className="min-w-[96px]">
            {plan ? (
              <>
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <span className={cn('h-1.5 w-1.5 rounded-full', STATUS_DOT[plan.status])} />
                  {t(
                    detail && (plan.status === 'skipped' || plan.status === 'failed')
                      ? `health.filter.${plan.status}`
                      : STATUS_LABEL[plan.status],
                  )}
                </span>
                <span className="mt-0.5 block text-xs text-foreground-tertiary">
                  {t(WORKFLOW_LABEL[plan.workflow])}
                </span>
              </>
            ) : (
              <>
                <span className="text-xs font-medium text-foreground-secondary">{t('health.checkRequired')}</span>
                <span className="mt-0.5 block text-xs text-foreground-tertiary">{t('health.planUnavailable')}</span>
              </>
            )}
          </div>

          <div className="flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1.5">
            {reviewable && reviewRunId && (
              <Button
                intent="outline"
                size="sm"
                disabled={deleting}
                onClick={() => onReviewRun?.(reviewRunId)}
              >
                {t('health.reviewCandidates')}
              </Button>
            )}
            {briefEntry === 'generating' && (
              <span className="inline-flex items-center gap-1.5 text-xs text-foreground-tertiary" role="status">
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                {t('health.brief.generatingShort')}
              </span>
            )}
            {(briefEntry === 'ready' || briefEntry === 'failed') && (
              <Button
                intent={briefEntry === 'failed' ? 'secondary' : 'outline'}
                size="sm"
                disabled={deleting}
                onClick={() => onOpenBrief?.()}
              >
                {briefEntry === 'failed' ? t('health.brief.viewFailed') : t('health.brief.view')}
              </Button>
            )}
            {plan?.actions.filter((item) => !((reviewable || briefEntry) && item.type === 'research')).map((item) =>
              item.type === 'review-source' && item.href ? (
                <Link
                  key={item.type}
                  href={item.href}
                  aria-disabled={deleting}
                  tabIndex={deleting ? -1 : undefined}
                  onClick={(event) => {
                    if (deleting) event.preventDefault();
                  }}
                  className={cn(
                    buttonVariants({ intent: 'outline', size: 'sm' }),
                    deleting && 'pointer-events-none opacity-50',
                  )}
                >
                  {t(ACTION_LABEL[item.type])}
                </Link>
              ) : item.type !== 'review-source'
                && runningAction?.type === item.type
                && onStop ? (
                <Button
                  key={item.type}
                  intent="danger"
                  size="sm"
                  loading={runningAction.cancelling}
                  disabled={deleting || runningAction.cancelling}
                  title={t('jobs.stop')}
                  onClick={() => onStop(runningAction.jobId)}
                >
                  {!runningAction.cancelling && <Square className="h-3 w-3" aria-hidden />}
                  {t('jobs.stop')}
                </Button>
              ) : (
                <Button
                  key={item.type}
                  intent="outline"
                  size="sm"
                  loading={item.type !== 'review-source' && acting.has(item.type)}
                  disabled={
                    deleting
                    || (item.type !== 'review-source' && disabledActions?.has(item.type))
                  }
                  onClick={() => {
                    setDeleteArmed((current) => nextDeleteArmed(current, 'action'));
                    onAction?.(item);
                  }}
                >
                  {t(ACTION_LABEL[item.type])}
                </Button>
              ),
            )}

            {/* 始终渲染：没有建议 / 原因的条目也要能展开看全描述。 */}
            <Button
              type="button"
              intent="ghost"
              size="sm"
              className="w-6 px-0"
              aria-label={detailsOpen ? t('health.hideDetails') : t('health.showDetails')}
              aria-expanded={detailsOpen}
              title={detailsOpen ? t('health.hideDetails') : t('health.showDetails')}
              onClick={() => setDetailsOpen((current) => !current)}
            >
              <ChevronDown
                className={cn('h-3.5 w-3.5 transition-transform duration-base', detailsOpen && 'rotate-180')}
                aria-hidden
              />
            </Button>
          </div>
        </div>
      </div>

      <MotionDisclosure open={detailsOpen && !!hasDetails}>
        <div
          className={cn(
            'bg-canvas/60 px-4 py-3',
            detail
              ? 'space-y-3 rounded-lg'
              : 'border-t border-border-subtle pl-16 sm:grid sm:grid-cols-2 sm:gap-8',
          )}
        >
          {finding.suggestedFix && (
            <div>
              <h3 className="text-xs font-medium text-foreground">{t('health.recommended')}</h3>
              <p className="mt-1 text-xs leading-5 text-foreground-secondary">{finding.suggestedFix}</p>
            </div>
          )}
          {plan?.reason && (
            <div className={cn(finding.suggestedFix && 'mt-3 sm:mt-0')}>
              <h3 className="text-xs font-medium text-foreground">{t('health.why')}</h3>
              <p className="mt-1 text-xs leading-5 text-foreground-secondary">
                {plan.reasonCode ? t(`health.reason.${plan.reasonCode}`) : plan.reason}
              </p>
            </div>
          )}
        </div>
      </MotionDisclosure>

      {!plan && (
        <p className="border-t border-border-subtle bg-canvas/60 px-4 py-2 pl-16 text-xs text-foreground-tertiary">
          {t('health.rerunBeforeRemediation')}
        </p>
      )}

      {plan && onDeleteSource && (
        <div className="flex justify-end border-t border-border-subtle bg-canvas/60 px-4 py-2">
          <Button
            intent={deleteArmed ? 'danger' : 'ghost'}
            size="sm"
            loading={deleting}
            disabled={deleting || acting.size > 0 || planActionBusy}
            onClick={() => {
              if (!deleteArmed) {
                setDeleteArmed((current) => nextDeleteArmed(current, 'arm'));
                return;
              }
              setDeleteArmed((current) => nextDeleteArmed(current, 'action'));
              onDeleteSource();
            }}
          >
            <Trash2 className="h-3 w-3" aria-hidden />
            {deleteArmed ? t('health.confirmDelete') : t('health.deleteSource')}
          </Button>
        </div>
      )}
    </article>
  );
}
