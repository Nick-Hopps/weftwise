'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  MessageCircle,
  RefreshCw,
  Square,
  ChevronDown,
  FileInput,
  Loader2,
  Pencil,
  Sparkles,
  Trash2,
  X,
  Check,
} from 'lucide-react';
import { renderMarkdown } from '@/lib/markdown-client';
import { truncateForContext } from '@/lib/selection-text';
import { useUIStore } from '@/stores/ui-store';
import { cn } from '@/lib/cn';
import { useI18n } from '@/components/i18n-provider';
import type { ExplainCard as ExplainCardData, ExplainCardPatch } from '@/lib/contracts';

/**
 * 单张深入解释卡片（P2）：段落下方的浅色 aside。流式态只读增量文本；
 * ready 态可收起/编辑/删除/并入正文（后两者 armed 两步确认）。
 * 正文写入成功后移除已并入版本。写入期间发生的独立修改留在卡片上。
 *
 * 展开/收起走 `grid-template-rows: 0fr ↔ 1fr` 过渡：正文高度由内容决定，
 * 无法对 `height: auto` 做 transition，也不想为此测量 DOM。代价是正文在收起后
 * **仍留在 DOM**（卸载了就没有可收缩的内容），故收起时 `aria-hidden` + `inert`
 * 把它同时从读屏与 Tab 序列里摘掉。全局 `prefers-reduced-motion` 规则已把
 * transition-duration 压到 0.01ms，这里不再单独处理。
 */
export function ExplainCardView({
  card,
  missing = false,
  onEditingChange,
  streamingText,
  onPatch,
  onRemove,
  onMerge,
  onRetry,
  onStop,
  stopped,
}: {
  card: ExplainCardData;
  missing?: boolean;
  onEditingChange?: (active: boolean) => void;
  streamingText?: string;
  onPatch: (id: string, patch: ExplainCardPatch) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  onMerge?: (id: string) => Promise<void>;
  onRetry?: (id: string) => Promise<void>;
  onStop?: () => void;
  stopped?: boolean;
}) {
  const { t } = useI18n();
  const [base, setBase] = useState<ExplainCardPatch['base']>();
  const editing = !!base;
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  // 并入是覆盖式正文写入：armed 两步确认（先例：orphan-source 删除）。
  const [mergeArmed, setMergeArmed] = useState(false);
  useEffect(() => setMergeArmed(false), [card.id, card.pageSlug, card.contentMd, card.status]);
  // 删除是物理删除（卡片 + 图片资产）且无撤销：同样 armed 两步确认。
  const [deleteArmed, setDeleteArmed] = useState(false);
  // 动作失败必须可见（评审 I-2）：尤其 merge 的锚点陈旧 422 若静默，用户以为已并入。
  const [actionError, setActionError] = useState<string | null>(null);

  const isStreaming = streamingText !== undefined;
  const content = isStreaming ? streamingText : card.contentMd;
  const generating = isStreaming || card.status === 'generating';
  const collapsed = !generating && !editing && card.collapsed;
  const followUp = () => {
    // 引文和批注共同组成追问材料，不能冒充正文里的连续选区。
    const text = truncateForContext([truncateForContext(card.quote, 1200), card.contentMd].join('\n\n'));
    useUIStore.getState().askAboutSelection({ section: card.section, text });
  };

  // 初始即收起的卡片不预渲染正文（一页可能挂很多张）；一旦展开过就常驻，
  // 这样再次收起才有内容可以做收缩动画。
  const [everExpanded, setEverExpanded] = useState(!collapsed);
  useEffect(() => {
    if (!collapsed) setEverExpanded(true);
  }, [collapsed]);
  const bodyMounted = !collapsed || everExpanded;

  // 与阅读页正文同管线：math 必须显式开启（renderMarkdown 缺省关闭）。
  // headingAnchors/selectionBlocks/interactive 不开——卡片是无标题的独立 aside。
  const rendered = useMemo(
    () => (!bodyMounted || editing ? null : renderMarkdown(content, undefined, { math: true })),
    [content, bodyMounted, editing],
  );

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside
      data-explain-card={card.id}
      data-ask-ai-ignore=""
      className={cn(
        'my-5 min-w-0 rounded-r-lg border-l-[3px] bg-accent/[.055] px-4 py-3 font-sans text-sm leading-relaxed text-foreground sm:px-5',
        card.status === 'failed' && !generating && !stopped ? 'border-danger/60' : 'border-accent/75',
      )}
    >
      <div className="flex min-h-7 items-center gap-2 text-xs text-foreground-secondary">
        <button
          type="button"
          className="focus-ring inline-flex min-w-0 flex-1 items-center gap-2 rounded text-sm font-semibold text-accent-strong"
          disabled={generating || editing || busy}
          onClick={() => run(() => onPatch(card.id, { collapsed: !card.collapsed }))}
          aria-expanded={!collapsed}
        >
          <Sparkles className="h-4 w-4 shrink-0 text-accent" aria-hidden />
          <span className="shrink-0">{t('explainCard.title')}</span>
          <span
            className="min-w-0 truncate text-left text-[13px] font-normal text-foreground-secondary"
            title={card.quote}
          >
            · {card.quote}
          </span>
          {!generating && !editing && (
            <ChevronDown
              aria-hidden
              className={cn('ml-auto h-4 w-4 shrink-0 transition-transform', collapsed && '-rotate-90')}
            />
          )}
        </button>
        {generating && (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-label={t('explainCard.inProgress')} />
        )}
        {card.recoverable && !isStreaming && !editing && (
          <button
            type="button"
            className="focus-ring shrink-0 rounded px-2 py-1 text-link hover:bg-surface"
            disabled={busy}
            onClick={() => run(() => onPatch(card.id, { releaseGeneration: card.updatedAt }))}
          >
            {t('explainCard.release')}
          </button>
        )}
        {isStreaming && onStop && (
          <button
            type="button"
            className="focus-ring inline-flex shrink-0 items-center gap-1.5 rounded px-2 py-1 hover:bg-surface"
            onClick={onStop}
          >
            <Square aria-hidden className="h-3 w-3 fill-current" />
            {t('explainCard.stop')}
          </button>
        )}
        {!generating && !editing && (
          <>
            <button
              type="button"
              className="focus-ring rounded p-1.5 hover:bg-surface"
              title={t('common.edit')}
              disabled={busy}
              onClick={() => {
                setDraft(card.contentMd);
                if (card.status === 'generating') return;
                setBase({ pageSlug: card.pageSlug, status: card.status, contentMd: card.contentMd });
                onEditingChange?.(true);
              }}
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="explain-card-delete"
              className={cn(
                'focus-ring inline-flex shrink-0 items-center gap-1 rounded p-1.5 text-xs',
                deleteArmed ? 'bg-danger text-white' : 'hover:bg-surface hover:text-danger',
              )}
              title={deleteArmed ? t('explainCard.deleteConfirm') : t('common.delete')}
              disabled={busy}
              onBlur={() => setDeleteArmed(false)}
              onClick={() => {
                if (!deleteArmed) {
                  setDeleteArmed(true);
                  return;
                }
                setDeleteArmed(false);
                run(() => onRemove(card.id));
              }}
            >
              <Trash2 className="h-3.5 w-3.5" />
              {deleteArmed && t('explainCard.deleteConfirm')}
            </button>
          </>
        )}
      </div>
      {(actionError || missing) && (
        <p role="alert" className="break-words py-2 text-xs text-danger">
          {missing ? t('explainCard.missing') : actionError}
        </p>
      )}
      <div
        data-explain-card-body
        aria-hidden={collapsed}
        inert={collapsed || undefined}
        className={cn(
          'grid transition-[grid-template-rows,opacity] duration-base ease-standard',
          collapsed ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100',
        )}
      >
        <div className="min-w-0 overflow-hidden">
          <div className="pt-2">
            {editing ? (
              <div className="space-y-2">
                <textarea
                  className="w-full min-h-32 rounded border border-border bg-surface p-2 font-mono text-xs focus-ring"
                  value={draft}
                  readOnly={busy || missing}
                  onChange={(e) => setDraft(e.target.value)}
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    className="focus-ring inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs hover:bg-subtle"
                    disabled={busy}
                    onClick={() => {
                      setBase(undefined);
                      setActionError(null);
                      onEditingChange?.(false);
                    }}
                  >
                    <X className="h-3 w-3" /> {t('common.cancel')}
                  </button>
                  <button
                    type="button"
                    disabled={busy || missing || generating || !draft.trim()}
                    className="focus-ring inline-flex items-center gap-1 rounded bg-accent px-2 py-1 text-xs text-white disabled:opacity-50"
                    onClick={() =>
                      run(async () => {
                        await onPatch(card.id, { contentMd: draft, base });
                        setBase(undefined);
                        onEditingChange?.(false);
                      })
                    }
                  >
                    <Check className="h-3 w-3" /> {t('common.save')}
                  </button>
                </div>
              </div>
            ) : card.status === 'failed' && !generating ? (
              <div
                role="status"
                className="flex flex-wrap items-center gap-3 text-[13px] text-foreground-secondary"
              >
                <span>{t(stopped ? 'explainCard.stopped' : 'explainCard.failed')}</span>
                {onRetry && (
                  <button
                    type="button"
                    disabled={busy}
                    className="focus-ring inline-flex items-center gap-1.5 rounded px-2 py-1 font-medium text-link hover:bg-surface"
                    onClick={() => run(() => onRetry(card.id))}
                  >
                    <RefreshCw aria-hidden className="h-3.5 w-3.5" />
                    {t('common.retry')}
                  </button>
                )}
              </div>
            ) : (
              <div className="break-words text-[15px] leading-[1.85] [&>p+p]:mt-2 [&_pre]:overflow-x-auto [&_table]:block [&_table]:overflow-x-auto [&_.katex-display]:overflow-x-auto [&>ul]:list-disc [&>ul]:pl-5 [&>ol]:list-decimal [&>ol]:pl-5">
                {rendered}
                {isStreaming && (
                  <span className="inline-block h-4 w-1.5 animate-pulse bg-accent align-text-bottom" />
                )}
              </div>
            )}
            {!generating && !editing && card.status === 'ready' && (
              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs font-medium text-foreground-secondary">
                <button
                  type="button"
                  onClick={followUp}
                  disabled={busy}
                  className="focus-ring inline-flex items-center gap-1.5 rounded px-1.5 py-1 text-link hover:bg-surface"
                >
                  <MessageCircle aria-hidden className="h-3.5 w-3.5" />
                  {t('explainCard.follow')}
                </button>
                {onMerge && (
                  <button
                    type="button"
                    className={cn(
                      'focus-ring inline-flex items-center gap-1 rounded px-1.5 py-1 text-xs',
                      mergeArmed ? 'bg-accent text-white' : 'hover:bg-surface',
                    )}
                    disabled={busy}
                    onBlur={() => setMergeArmed(false)}
                    onClick={() => {
                      if (!mergeArmed) {
                        setMergeArmed(true);
                        return;
                      }
                      setMergeArmed(false);
                      run(() => onMerge(card.id));
                    }}
                  >
                    <FileInput className="h-3.5 w-3.5" />
                    {mergeArmed ? t('explainCard.mergeConfirm') : t('explainCard.merge')}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}

export function ExplainCardControls({
  cards,
  onCollapseAll,
  className,
}: {
  cards: ExplainCardData[];
  onCollapseAll: (collapsed: boolean) => Promise<void>;
  className?: string;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const notes = cards.filter((card) => card.status !== 'generating');
  if (!notes.length) return null;
  const save = async (collapsed: boolean) => {
    setBusy(true);
    setFailed(false);
    try {
      await onCollapseAll(collapsed);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={cn('mb-5 flex flex-wrap items-center gap-3 font-sans text-xs', className)}>
      {[false, true].map((collapsed) => (
        <button
          key={String(collapsed)}
          type="button"
          onClick={() => save(collapsed)}
          disabled={busy || notes.every((card) => card.collapsed === collapsed)}
          className="focus-ring inline-flex items-center gap-1 rounded py-1 font-medium text-link hover:underline disabled:no-underline disabled:text-foreground-tertiary"
        >
          <ChevronDown aria-hidden className={cn('h-3.5 w-3.5', collapsed && 'rotate-180')} />
          {t(collapsed ? 'explainCard.fold' : 'explainCard.expand')}
        </button>
      ))}
      {failed && (
        <span role="alert" className="text-danger">
          {t('explainCard.saveError')}
        </span>
      )}
    </div>
  );
}
