'use client';

import type { MotionProps } from '@/hooks/use-motion-presence';
import { isPlainEscape } from '@/lib/keyboard';
import { createPortal } from 'react-dom';
import { useReaderPopover } from './use-reader-popover';
import { useEffect } from 'react';
import { MessageCircle, Sparkles, Trash2 } from 'lucide-react';
import type { HighlightColor, PageHighlight } from '@/lib/contracts';
import { useI18n } from '@/components/i18n-provider';
import { HighlightSwatches } from './highlight-swatches';
import { CopyTool } from './reading-media';

/** 浮层的标记属性：上色层的命中监听据此放行浮层自身的点击。 */
export const POPOVER_ATTR = 'data-highlight-popover';

/**
 * 已有高亮的编辑态：改色 + 删除。删除不二次确认——高亮是轻量标记，
 * 划错重划的成本远低于每次都弹确认（spec D5）。
 */
export function HighlightEditPopover({
  motion,
  highlight,
  point,
  onRecolor,
  onDelete,
  onDismiss,
  onAsk,
  onExplain,
  explaining,
}: {
  motion?: MotionProps;
  highlight: PageHighlight;
  point: { x: number; y: number };
  onRecolor: (color: HighlightColor) => void;
  onDelete: () => void;
  onDismiss: () => void;
  onAsk?: () => void;
  onExplain?: () => void;
  explaining?: boolean;
}) {
  const { t } = useI18n();
  const ref = useReaderPopover<HTMLDivElement>({ left: point.x, top: point.y, width: 0, height: 0 });

  useEffect(() => {
    if (motion?.inert) return;
    const onKey = (e: KeyboardEvent) => {
      if (isPlainEscape(e)) { e.preventDefault(); onDismiss(); return; }
      if (e.isComposing || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
      const toolbar = ref.current;
      if (!toolbar) return;
      const buttons = Array.from(toolbar.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      if (buttons.length === 0) return;
      const index = buttons.findIndex((button) => button === document.activeElement);
      if (e.key === 'Tab') {
        if (index < 0 && e.shiftKey) return;
        e.preventDefault();
        const next = index < 0 ? 0 : (index + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
        buttons[next].focus({ preventScroll: true });
        return;
      }
      if (index < 0) return;
      let next: number;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (index + 1) % buttons.length;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (index + buttons.length - 1) % buttons.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = buttons.length - 1;
      else return;
      e.preventDefault();
      buttons[next].focus({ preventScroll: true });
    };
    // rect 随滚动失效，直接收起（同选区浮层）。
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onDismiss, true);
    window.addEventListener('resize', onDismiss);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onDismiss, true);
      window.removeEventListener('resize', onDismiss);
    };
  }, [onDismiss, motion?.inert, ref]);

  const action =
    'inline-flex h-8 items-center gap-1.5 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-subtle focus-ring disabled:cursor-not-allowed disabled:opacity-45';
  return createPortal(
    <div
      {...motion}
      data-motion="popover"
      role="toolbar"
      aria-label={t('highlight.edit')}
      {...{ [POPOVER_ATTR]: '' }}
      ref={ref}
      style={{ position: 'fixed', transform: 'translateX(-50%)' }}
      className="z-overlay flex items-center overflow-hidden rounded-md border border-border bg-surface shadow-md divide-x divide-border"
    >
      <HighlightSwatches activeColor={highlight.color} onPick={onRecolor} />
      {onAsk && (
        <button
          type="button"
          aria-label={t('chat.askAI')}
          title={t('chat.askAI')}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onAsk}
          className={action}
        >
          <MessageCircle aria-hidden className="h-3.5 w-3.5" />
        </button>
      )}
      {onExplain && (
        <button
          type="button"
          aria-label={t('explainCard.action')}
          title={explaining ? t('highlight.explainUnavailable') : t('explainCard.action')}
          disabled={explaining}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onExplain}
          className={action}
        >
          <Sparkles aria-hidden className="h-3.5 w-3.5" />
        </button>
      )}
      <CopyTool label={t('highlight.copy')} read={() => highlight.anchor.quote} className="inline-flex h-8 items-center px-2.5" />
      <button
        type="button"
        aria-label={t('highlight.delete')}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onDelete}
        className="inline-flex h-8 items-center gap-1.5 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-subtle focus-ring"
      >
        <Trash2 className="h-3.5 w-3.5 text-danger" />
      </button>
    </div>,
    document.body,
  );
}
