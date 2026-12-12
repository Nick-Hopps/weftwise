'use client';

import type { MotionProps } from '@/hooks/use-motion-presence';
import { useEffect } from 'react';
import { Trash2 } from 'lucide-react';
import type { HighlightColor, PageHighlight } from '@/lib/contracts';
import { useI18n } from '@/components/i18n-provider';
import { HighlightSwatches } from './highlight-swatches';

/** 浮层的标记属性：上色层的命中监听据此放行浮层自身的点击。 */
export const POPOVER_ATTR = 'data-highlight-popover';

/** 与选区浮层同一套偏移常量，视觉节奏一致。 */
const OFFSET = 8;
const FLIP_THRESHOLD = 48;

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
}: {
  motion?: MotionProps;
  highlight: PageHighlight;
  point: { x: number; y: number };
  onRecolor: (color: HighlightColor) => void;
  onDelete: () => void;
  onDismiss: () => void;
}) {
  const { t } = useI18n();

  useEffect(() => {
    if (motion?.inert) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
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
  }, [onDismiss, motion?.inert]);

  const flipBelow = point.y < FLIP_THRESHOLD;
  return (
    <div
      {...motion}
      data-motion="popover"
      role="toolbar"
      aria-label={t('highlight.edit')}
      {...{ [POPOVER_ATTR]: '' }}
      style={{
        position: 'fixed',
        top: flipBelow ? point.y + OFFSET : point.y - OFFSET,
        left: point.x,
        transform: `translate(-50%, ${flipBelow ? '0' : '-100%'})`,
      }}
      className="z-overlay flex items-center overflow-hidden rounded-md border border-border bg-surface shadow-md divide-x divide-border"
    >
      <HighlightSwatches activeColor={highlight.color} onPick={onRecolor} />
      <button
        type="button"
        aria-label={t('highlight.delete')}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onDelete}
        className="inline-flex h-8 items-center gap-1.5 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-subtle focus-ring"
      >
        <Trash2 className="h-3.5 w-3.5 text-danger" />
      </button>
    </div>
  );
}
