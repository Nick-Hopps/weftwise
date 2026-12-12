'use client';

import { type RefObject } from 'react';
import { Sparkles, Lightbulb } from 'lucide-react';
import { useMotionPresence } from '@/hooks/use-motion-presence';
import { useTextSelection } from '@/hooks/use-text-selection';
import { useUIStore } from '@/stores/ui-store';
import { HIGHLIGHT_QUOTE_MAX, type HighlightCreateInput, type SelectionAnchorInput } from '@/lib/contracts';
import { useI18n } from '@/components/i18n-provider';
import { HighlightSwatches } from './highlight-swatches';

/** 选区上方按钮与选区之间的间距（px）。 */
const OFFSET = 8;
/** 选区距视口顶部小于此值时，按钮翻到选区下方，避免溢出视口。 */
const FLIP_THRESHOLD = 48;

export function SelectionAskButton({
  containerRef,
  onExplain,
  onHighlight,
}: {
  containerRef: RefObject<HTMLElement | null>;
  /** 「深入解释」动作（P2 卡片）。 */
  onExplain?: (selection: SelectionAnchorInput) => void;
  /** 高亮动作：仅单块且块内坐标可算时可用。 */
  onHighlight?: (input: HighlightCreateInput) => void;
}) {
  const { t } = useI18n();
  const { present: selection, props: motion } = useMotionPresence(useTextSelection(containerRef));
  const askAboutSelection = useUIStore((s) => s.askAboutSelection);

  if (!selection) return null;

  const anchor = selection.endRect;
  const flipBelow = anchor.top < FLIP_THRESHOLD;
  const top = flipBelow ? anchor.top + anchor.height + OFFSET : anchor.top - OFFSET;
  const left = anchor.left + anchor.width / 2;

  const structuredSelection: SelectionAnchorInput = {
    quote: selection.text,
    section: selection.section,
    blockStart: selection.blockStart,
    blockEnd: selection.blockEnd,
  };

  const actionClass =
    'inline-flex items-center gap-1.5 px-2.5 h-8 text-xs font-medium text-foreground transition-colors hover:bg-subtle focus-ring';

  // 高亮只接受单块选区，且块内坐标必须算得出（含公式/图片的选区算不出）。
  const tooLong = (selection.rangeText?.length ?? 0) > HIGHLIGHT_QUOTE_MAX;
  const canHighlight = selection.singleBlock
    && selection.occurrence !== null
    && selection.rangeText !== null
    && !tooLong;

  return (
    <div
      {...motion}
      data-motion="popover"
      style={{
        position: 'fixed',
        top,
        left,
        transform: `translate(-50%, ${flipBelow ? '0' : '-100%'})`,
      }}
      className="z-overlay flex overflow-hidden rounded-md border border-border bg-surface shadow-md divide-x divide-border"
    >
      {onHighlight && (
        <HighlightSwatches
          disabled={!canHighlight}
          disabledHint={tooLong ? t('highlight.tooLong') : t('highlight.singleBlockOnly')}
          onPick={(color) => {
            if (!canHighlight) return;
            onHighlight({
              ...structuredSelection,
              quote: selection.rangeText!,
              occurrence: selection.occurrence!,
              color,
            });
            // 选区已消费，收起浮层（selectionchange 会让 hook 归 null）。
            window.getSelection()?.removeAllRanges();
          }}
        />
      )}
      <button
        type="button"
        // 阻止默认避免点击清掉原生选区（文本已在 hook state 里捕获，双保险）。
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => askAboutSelection(
          {
            section: selection.section,
            text: selection.text,
            selection: structuredSelection,
          },
          { x: anchor.left + anchor.width, y: anchor.top + anchor.height },
        )}
        className={actionClass}
      >
        <Sparkles className="h-3.5 w-3.5 text-accent" />
        {t('chat.askAI')}
      </button>
      {onExplain && (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onExplain(structuredSelection)}
          className={actionClass}
        >
          <Lightbulb className="h-3.5 w-3.5 text-accent" />
          {t('explainCard.action')}
        </button>
      )}
    </div>
  );
}
