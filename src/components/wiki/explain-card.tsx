'use client';

import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, FileInput, Loader2, Pencil, Sparkles, Trash2, X, Check } from 'lucide-react';
import { renderMarkdown } from '@/lib/markdown-client';
import { cn } from '@/lib/cn';
import { useI18n } from '@/components/i18n-provider';
import type { ExplainCard as ExplainCardData } from '@/lib/contracts';

/**
 * 单张深入解释卡片（P2）：段落下方的浅色 aside。流式态只读增量文本；
 * ready 态可收起/编辑/删除（armed 两步确认）；merged 态只读收起标注（并入后正文归 vault 真源）。
 *
 * 展开/收起走 `grid-template-rows: 0fr ↔ 1fr` 过渡：正文高度由内容决定，
 * 无法对 `height: auto` 做 transition，也不想为此测量 DOM。代价是正文在收起后
 * **仍留在 DOM**（卸载了就没有可收缩的内容），故收起时 `aria-hidden` + `inert`
 * 把它同时从读屏与 Tab 序列里摘掉。全局 `prefers-reduced-motion` 规则已把
 * transition-duration 压到 0.01ms，这里不再单独处理。
 */
export function ExplainCardView({
  card,
  streamingText,
  onPatch,
  onRemove,
  onMerge,
}: {
  card: ExplainCardData;
  streamingText?: string;
  onPatch: (id: string, patch: { contentMd?: string; collapsed?: boolean }) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  onMerge?: (id: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  // 并入是覆盖式正文写入：armed 两步确认（先例：orphan-source 删除）。
  const [mergeArmed, setMergeArmed] = useState(false);
  // 删除是物理删除（卡片 + 图片资产）且无撤销：同样 armed 两步确认。
  const [deleteArmed, setDeleteArmed] = useState(false);
  // 动作失败必须可见（评审 I-2）：尤其 merge 的锚点陈旧 422 若静默，用户以为已并入。
  const [actionError, setActionError] = useState<string | null>(null);

  const isStreaming = streamingText !== undefined;
  const content = isStreaming ? streamingText : card.contentMd;
  const collapsed = !isStreaming && card.collapsed;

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
      className={cn(
        'my-3 rounded-lg border border-border bg-subtle/50 text-sm',
        card.status === 'failed' && 'border-danger/40',
      )}
    >
      <div className="flex items-center gap-2 px-3 py-2 text-xs text-foreground-secondary">
        <button
          type="button"
          className="inline-flex items-center gap-1.5 font-medium text-foreground focus-ring rounded"
          onClick={() => !isStreaming && onPatch(card.id, { collapsed: !card.collapsed })}
          aria-expanded={!collapsed}
        >
          <ChevronDown
            className={cn(
              'h-3.5 w-3.5 transition-transform duration-base ease-standard',
              collapsed && '-rotate-90',
            )}
          />
          <Sparkles className="h-3.5 w-3.5 text-accent" />
          {t('explainCard.title')}
          <span className="truncate max-w-[16rem] font-normal text-foreground-secondary">· {card.quote}</span>
        </button>
        {isStreaming && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
        {card.status === 'merged' && <span className="rounded bg-subtle px-1.5 py-0.5">{t('explainCard.merged')}</span>}
        {card.status === 'failed' && <span className="text-danger">{t('explainCard.failed')}</span>}
        <span className="flex-1" />
        {!isStreaming && card.status === 'ready' && !editing && onMerge && (
          <button
            type="button"
            className={cn(
              'focus-ring inline-flex items-center gap-1 rounded px-1.5 py-1 text-xs',
              mergeArmed ? 'bg-accent text-white' : 'hover:bg-subtle',
            )}
            disabled={busy}
            onBlur={() => setMergeArmed(false)}
            onClick={() => {
              if (!mergeArmed) { setMergeArmed(true); return; }
              setMergeArmed(false);
              run(() => onMerge(card.id));
            }}
          >
            <FileInput className="h-3.5 w-3.5" />
            {mergeArmed ? t('explainCard.mergeConfirm') : t('explainCard.merge')}
          </button>
        )}
        {!isStreaming && card.status !== 'merged' && !editing && (
          <>
            <button
              type="button"
              className="focus-ring rounded p-1 hover:bg-subtle"
              title={t('common.edit')}
              onClick={() => { setDraft(card.contentMd); setEditing(true); }}
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="explain-card-delete"
              className={cn(
                'focus-ring inline-flex items-center gap-1 rounded p-1 text-xs',
                deleteArmed ? 'bg-danger text-white px-1.5' : 'hover:bg-subtle text-danger',
              )}
              title={deleteArmed ? t('explainCard.deleteConfirm') : t('common.delete')}
              disabled={busy}
              onBlur={() => setDeleteArmed(false)}
              onClick={() => {
                if (!deleteArmed) { setDeleteArmed(true); return; }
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

      {actionError && (
        <p className="border-t border-border px-4 py-2 text-xs text-danger">{actionError}</p>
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
        <div className="overflow-hidden">
          <div className="border-t border-border px-4 py-3">
            {editing ? (
              <div className="space-y-2">
                <textarea
                  className="w-full min-h-32 rounded border border-border bg-surface p-2 font-mono text-xs focus-ring"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    className="focus-ring inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs hover:bg-subtle"
                    onClick={() => setEditing(false)}
                  >
                    <X className="h-3 w-3" /> {t('common.cancel')}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !draft.trim()}
                    className="focus-ring inline-flex items-center gap-1 rounded bg-accent px-2 py-1 text-xs text-white disabled:opacity-50"
                    onClick={() => run(async () => { await onPatch(card.id, { contentMd: draft }); setEditing(false); })}
                  >
                    <Check className="h-3 w-3" /> {t('common.save')}
                  </button>
                </div>
              </div>
            ) : (
              <div className="prose-wiki text-sm">
                {rendered}
                {isStreaming && <span className="inline-block h-4 w-1.5 animate-pulse bg-accent align-text-bottom" />}
              </div>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}
