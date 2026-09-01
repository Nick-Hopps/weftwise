'use client';

import { type RefObject } from 'react';
import { Sparkles, Lightbulb } from 'lucide-react';
import { useTextSelection } from '@/hooks/use-text-selection';
import { useUIStore } from '@/stores/ui-store';
import type { SelectionAnchorInput, SelectionSourceKind } from '@/lib/contracts';
import { useI18n } from '@/components/i18n-provider';

/** 选区上方按钮与选区之间的间距（px）。 */
const OFFSET = 8;
/** 选区距视口顶部小于此值时，按钮翻到选区下方，避免溢出视口。 */
const FLIP_THRESHOLD = 48;

export function SelectionAskButton({
  containerRef,
  sourceKind,
  onExplain,
}: {
  containerRef: RefObject<HTMLElement | null>;
  sourceKind: SelectionSourceKind;
  /** 「深入解释」动作（P2 卡片）；仅 canonical 阅读视图传入，reshape 不给。 */
  onExplain?: (selection: SelectionAnchorInput) => void;
}) {
  const { t } = useI18n();
  const selection = useTextSelection(containerRef);
  const askAboutSelection = useUIStore((s) => s.askAboutSelection);

  if (!selection) return null;

  const anchor = selection.endRect;
  const flipBelow = anchor.top < FLIP_THRESHOLD;
  const top = flipBelow ? anchor.top + anchor.height + OFFSET : anchor.top - OFFSET;
  const left = anchor.left + anchor.width / 2;

  const structuredSelection: SelectionAnchorInput = {
    sourceKind,
    quote: selection.text,
    section: selection.section,
    blockStart: selection.blockStart,
    blockEnd: selection.blockEnd,
  };

  const actionClass =
    'inline-flex items-center gap-1.5 px-2.5 h-8 text-xs font-medium text-foreground transition-colors hover:bg-subtle focus-ring';

  return (
    <div
      style={{
        position: 'fixed',
        top,
        left,
        transform: `translate(-50%, ${flipBelow ? '0' : '-100%'})`,
      }}
      className="z-overlay flex overflow-hidden rounded-md border border-border bg-surface shadow-md animate-fade-in divide-x divide-border"
    >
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
