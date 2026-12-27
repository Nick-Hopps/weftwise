'use client';

import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { revealField } from '@/hooks/use-mobile-viewport';
import { useOverlayMotion } from '@/components/ui/overlay-portal';
import React from 'react';
import { Globe, Loader2, RefreshCw, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/components/i18n-provider';
import { MAX_RESEARCH_BRIEF_LENGTH } from '@/lib/research-plan';

export interface ResearchBriefDialogProps {
  brief: string;
  onBriefChange: (brief: string) => void;
  /** 正在同步生成 brief；文本框可编辑但确认禁用（避免用半成品确认）。 */
  generating: boolean;
  /** 生成失败的提示（不阻塞：用户可手写后确认）。 */
  generationError: string | null;
  /** 以下三项仅在 allowWebSearch 时有意义；采集页入口不传。 */
  webSearch?: boolean;
  onWebSearchChange?: (value: boolean) => void;
  /** null = 配置状态未知（设置尚未加载），不禁用。false 时勾选框禁用并提示。 */
  webSearchConfigured?: boolean | null;
  confirming: boolean;
  /** 确认请求失败的文案；非空时弹窗保持打开并以 alert 呈现。 */
  confirmError?: string | null;
  /** false = 不提供「联网搜索」（采集页入口）：不渲染勾选框，确认文案固定为「按提示词采集」。默认 true。 */
  allowWebSearch?: boolean;
  /** 传了才渲染「重新生成」（采集页入口：提示词按主题暂存，重开不会自动重新生成）。 */
  onRegenerate?: () => void;
  onConfirm: () => void;
  onClose: () => void;
}

/**
 * 提示词弹窗（纯展示）：可编辑简报 → 「联网搜索」可选 → 确认。
 * 生成/存储/提交都由父级（health-view）处理，便于 SSR 渲染测试。
 */
export function ResearchBriefDialog({
  brief,
  onBriefChange,
  generating,
  generationError,
  webSearch = false,
  onWebSearchChange,
  webSearchConfigured = null,
  confirming,
  confirmError = null,
  allowWebSearch = true,
  onRegenerate,
  onConfirm,
  onClose,
}: ResearchBriefDialogProps) {
  const { t } = useI18n();
  const motion = useOverlayMotion();
  const focus = useDialogFocus(!motion?.inert, true, confirming ? undefined : onClose);
  const busy = generating || confirming;
  const webSearchDisabled = webSearchConfigured === false;
  const effectiveWebSearch = allowWebSearch && webSearch && !webSearchDisabled;
  const canConfirm = !busy && brief.trim().length > 0;

  // 生成期间用户可以离开输入区查看说明或按钮。只有再次编辑才恢复跟随光标。
  const browsing = React.useRef<{ scroller?: HTMLElement; atBottom?: boolean } | null>(null);
  const markBrowsing = () => {
    if (generating) browsing.current ??= {};
  };
  const resumeEditing = () => { browsing.current = null; };
  React.useLayoutEffect(() => {
    const position = browsing.current;
    browsing.current = null;
    const field = document.activeElement;
    const panel = focus.current;
    if (!generationError || generating || !panel || !(field instanceof HTMLTextAreaElement) || !panel.contains(field)) return;
    if (position?.scroller && panel.contains(position.scroller)) {
      // 失败提示比生成进度高。用户已滚到底时，让下方的按钮继续留在原地。
      const { scroller, atBottom } = position;
      if (atBottom) scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight;
      return;
    }
    if (field.selectionStart === field.value.length && field.scrollHeight - field.clientHeight - field.scrollTop <= 2) {
      revealField(panel, field, 'down');
    }
  }, [focus, generationError, generating]);

  return (
    <div
      {...motion}
      data-motion="dialog"
      role="presentation"
      onClick={(event) => {
        if (!confirming && event.target === event.currentTarget) onClose();
      }}
      className="form-dialog-overlay fixed inset-0 z-command flex items-start justify-center pt-[10vh] bg-overlay/40 backdrop-blur-sm"
    >
      <div
        ref={focus}
        role="dialog"
        aria-modal="true"
        aria-labelledby="research-brief-title"
        onTouchMoveCapture={markBrowsing}
        onWheelCapture={markBrowsing}
        onPointerDownCapture={(event) => event.target instanceof HTMLTextAreaElement ? resumeEditing() : markBrowsing()}
        onScrollCapture={({ target }) => {
          if (!browsing.current || !(target instanceof HTMLElement) || target instanceof HTMLTextAreaElement) return;
          const remaining = target.scrollHeight - target.clientHeight - target.scrollTop;
          browsing.current.scroller = target;
          browsing.current.atBottom = remaining <= 2;
        }}
        className="form-dialog w-full max-w-2xl mx-4 flex flex-col bg-surface rounded-lg shadow-lg border border-border overflow-hidden max-h-[80vh]"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <h2 id="research-brief-title" className="text-sm font-semibold text-foreground">
            {t('health.brief.title')}
          </h2>
          <button
            type="button"
            data-initial-focus
            onClick={onClose}
            disabled={confirming}
            className="text-foreground-tertiary hover:text-foreground"
            aria-label={t('health.close')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
          <p className="text-xs text-foreground-secondary">{t('health.brief.description')}</p>
          {generating && (
            <p className="flex items-center gap-2 text-xs text-foreground-tertiary" role="status">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              {t('health.brief.generating')}
            </p>
          )}
          {generationError && !generating && (
            <p className="rounded-md border border-warning-border/40 bg-warning-bg px-3 py-2 text-xs text-warning" role="alert">
              {t('health.brief.generationFailed')}
            </p>
          )}
          <textarea
            value={brief}
            onFocus={resumeEditing}
            onKeyDown={resumeEditing}
            onInput={resumeEditing}
            onChange={(event) => onBriefChange(event.target.value.slice(0, MAX_RESEARCH_BRIEF_LENGTH))}
            disabled={confirming}
            rows={10}
            maxLength={MAX_RESEARCH_BRIEF_LENGTH}
            aria-label={t('health.brief.textareaLabel')}
            placeholder={t('health.brief.placeholder')}
            className="w-full resize-y rounded-md border border-border bg-canvas px-3 py-2 text-sm leading-relaxed text-foreground focus:outline-none focus:ring-2 focus:ring-focus"
          />
          <div className="flex items-center justify-between gap-3 text-xs text-foreground-tertiary">
            <span>{t('health.brief.length', { count: brief.length, max: MAX_RESEARCH_BRIEF_LENGTH })}</span>
            {onRegenerate && (
              <Button intent="ghost" size="sm" onClick={onRegenerate} disabled={busy}>
                <RefreshCw className="h-3 w-3" aria-hidden />
                {t('health.brief.regenerate')}
              </Button>
            )}
          </div>

          {confirmError && (
            <p className="rounded-md border border-danger/40 bg-danger-bg px-3 py-2 text-xs text-danger" role="alert">
              {confirmError}
            </p>
          )}

          {allowWebSearch && (
            <label className={`flex items-start gap-2 rounded-md border border-border px-3 py-2 ${webSearchDisabled ? 'opacity-70' : ''}`}>
              <input
                type="checkbox"
                className="mt-0.5"
                checked={effectiveWebSearch}
                onChange={(event) => onWebSearchChange?.(event.target.checked)}
                disabled={webSearchDisabled || confirming}
              />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 text-sm text-foreground">
                  <Globe className="h-3.5 w-3.5 text-foreground-tertiary" aria-hidden />
                  {t('health.brief.webSearch')}
                </span>
                <span className="block text-xs text-foreground-tertiary">
                  {webSearchDisabled
                    ? t('health.brief.webSearchNotConfigured')
                    : t('health.brief.webSearchHint')}
                </span>
              </span>
            </label>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-border">
          <Button intent="secondary" onClick={onClose} disabled={confirming}>
            {t('health.researchCandidates.cancel')}
          </Button>
          <Button intent="primary" onClick={onConfirm} loading={confirming} disabled={!canConfirm}>
            {effectiveWebSearch ? t('health.brief.confirmResearch') : t('health.brief.confirmIngest')}
          </Button>
        </div>
      </div>
    </div>
  );
}
