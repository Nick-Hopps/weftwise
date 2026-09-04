'use client';

import { Check } from 'lucide-react';
import type { HighlightColor } from '@/lib/contracts';
import { useI18n } from '@/components/i18n-provider';
import type { MessageKey } from '@/lib/i18n/messages';

/** 固定四色，顺序即浮层里的显示顺序。 */
export const HIGHLIGHT_COLORS: readonly HighlightColor[] = ['orange', 'yellow', 'blue', 'green'];

const SWATCH_CLASS: Record<HighlightColor, string> = {
  orange: 'bg-highlight-orange',
  yellow: 'bg-highlight-yellow',
  blue: 'bg-highlight-blue',
  green: 'bg-highlight-green',
};

const LABEL_KEY: Record<HighlightColor, MessageKey> = {
  orange: 'highlight.orange',
  yellow: 'highlight.yellow',
  blue: 'highlight.blue',
  green: 'highlight.green',
};

/**
 * 四色色点。创建态（选区浮层）与编辑态（已有高亮）共用一套按钮，
 * 差别只在 `activeColor` 与 `disabled`。
 */
export function HighlightSwatches({
  onPick,
  activeColor,
  disabled = false,
  disabledHint,
}: {
  onPick: (color: HighlightColor) => void;
  activeColor?: HighlightColor;
  disabled?: boolean;
  disabledHint?: string;
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-center gap-1 px-2" title={disabled ? disabledHint : undefined}>
      {HIGHLIGHT_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          disabled={disabled}
          aria-label={t(LABEL_KEY[color])}
          // 创建态没有「当前色」，不能渲染成一个从未按下的切换组（读屏会误读）。
          aria-pressed={activeColor ? activeColor === color : undefined}
          aria-disabled={disabled || undefined}
          title={disabled ? disabledHint : undefined}
          // 阻止默认避免点击清掉原生选区（创建态必须保住它）。
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(color)}
          className={[
            'inline-flex h-5 w-5 items-center justify-center rounded-full border border-border',
            'transition-transform focus-ring',
            SWATCH_CLASS[color],
            disabled ? 'cursor-not-allowed opacity-40' : 'hover:scale-110',
          ].join(' ')}
        >
          {activeColor === color && <Check className="h-3 w-3 text-foreground" />}
        </button>
      ))}
    </div>
  );
}
