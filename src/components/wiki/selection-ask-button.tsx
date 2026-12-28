'use client';

import { isPlainEscape } from '@/lib/keyboard';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Highlighter, MessageCircle, ScanSearch, Sparkles } from 'lucide-react';
import { useMotionPresence, type MotionProps } from '@/hooks/use-motion-presence';
import { useTextSelection, type SelectionInfo } from '@/hooks/use-text-selection';
import { useUIStore } from '@/stores/ui-store';
import {
  HIGHLIGHT_QUOTE_MAX,
  HighlightColorSchema,
  type HighlightColor,
  type HighlightCreateInput,
  type SelectionAnchorInput,
} from '@/lib/contracts';
import { useI18n } from '@/components/i18n-provider';
import { HighlightSwatches } from './highlight-swatches';
import { CopyTool } from './reading-media';
import { useReaderPopover } from './use-reader-popover';

const COLOR_KEY = 'weftwise:last-highlight-color';

function rememberedColor(): HighlightColor {
  try {
    return HighlightColorSchema.safeParse(window.localStorage.getItem(COLOR_KEY)).data ?? 'orange';
  } catch {
    return 'orange';
  }
}

interface Actions {
  sourceVersion?: string;
  onCompare?: (text: string) => void;
  onExplain?: (selection: SelectionAnchorInput) => void;
  onHighlight?: (input: HighlightCreateInput) => void;
}

export function SelectionAskButton({
  containerRef,
  ...actions
}: Actions & {
  containerRef: RefObject<HTMLElement | null>;
}) {
  const selection = useTextSelection(containerRef);
  const [dismissed, dismiss] = useState<SelectionInfo | null>(null);
  const { present, props: motion } = useMotionPresence(selection !== dismissed && selection);
  if (!present) return null;
  return createPortal(
    <SelectionToolbar
      {...actions}
      selection={present}
      motion={motion}
      key={JSON.stringify([present.blockStart, present.rect, present.occurrence])}
      finish={() => {
        dismiss(present);
        window.getSelection()?.removeAllRanges();
      }}
    />,
    document.body,
  );
}

function SelectionToolbar({
  sourceVersion,
  selection,
  motion,
  finish,
  onExplain,
  onHighlight,
  onCompare,
}: Actions & {
  selection: SelectionInfo;
  motion: MotionProps;
  finish: () => void;
}) {
  const { t } = useI18n();
  const ref = useReaderPopover<HTMLDivElement>(selection.rect);
  const toggle = useRef<HTMLButtonElement>(null);
  const [palette, setPalette] = useState(false);
  const [color] = useState(rememberedColor);
  const ask = useUIStore((s) => s.askAboutSelection);

  useEffect(() => {
    if (motion.inert) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
      const toolbar = ref.current;
      if (!toolbar) return;
      const buttons = Array.from(toolbar.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      const index = buttons.findIndex((button) => button === document.activeElement);
      if (isPlainEscape(event)) {
        event.preventDefault();
        if (!palette) finish();
        else {
          setPalette(false);
          toggle.current?.focus({ preventScroll: true });
        }
        return;
      }
      if (event.key === 'Tab' && index < 0 && !event.shiftKey) {
        event.preventDefault();
        buttons[0]?.focus({ preventScroll: true });
        return;
      }
      if (index < 0) return;
      let next: number;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % buttons.length;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp')
        next = (index + buttons.length - 1) % buttons.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = buttons.length - 1;
      else return;
      event.preventDefault();
      buttons[next].focus({ preventScroll: true });
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [finish, motion.inert, palette, ref]);

  const structured: SelectionAnchorInput = {
    ...(sourceVersion && { sourceVersion }),
    quote: selection.text,
    section: selection.section,
    blockStart: selection.blockStart,
    blockEnd: selection.blockEnd,
  };
  const { endRect, rangeText, occurrence } = selection;
  const tooLong = (rangeText?.length ?? 0) > HIGHLIGHT_QUOTE_MAX;
  const canHighlight = selection.singleBlock && occurrence !== null && rangeText !== null && !tooLong;
  const hint = canHighlight ? undefined : t(tooLong ? 'highlight.tooLong' : 'highlight.singleBlockOnly');
  const highlight = (picked: HighlightColor) => {
    if (!canHighlight || !onHighlight) return;
    try {
      window.localStorage.setItem(COLOR_KEY, picked);
    } catch {
      /* 存储不可用时仍能正常划线 */
    }
    onHighlight({
      ...structured, quote: rangeText, occurrence, color: picked,
      ...(selection.linkPoint && { linkPoint: selection.linkPoint }),
    });
    finish();
  };
  const action =
    'focus-ring inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 transition-colors hover:bg-subtle disabled:cursor-not-allowed disabled:opacity-45';

  return (
    <div
      {...motion}
      ref={ref}
      role="toolbar"
      aria-label={t('reader.selection')}
      data-motion="popover"
      data-selection-toolbar=""
      onMouseDown={(e) => e.preventDefault()}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) finish();
      }}
      className="fixed z-overlay w-max max-w-[calc(100vw-16px)] -translate-x-1/2 rounded-lg border border-border bg-surface p-1 font-sans text-xs font-medium text-foreground shadow-lg"
    >
      <div className="flex flex-wrap items-center justify-center gap-0.5">
        {onExplain && (
          <button
            type="button"
            className={action}
            onClick={() => {
              onExplain(structured);
              finish();
            }}
          >
            <Sparkles className="h-4 w-4 text-accent" aria-hidden />
            {t('explainCard.action')}
          </button>
        )}
        <button
          type="button"
          className={action}
          onClick={() => {
            ask(
              { section: selection.section, text: selection.text, selection: structured },
              { x: endRect.left + endRect.width, y: endRect.top + endRect.height },
            );
            finish();
          }}
        >
          <MessageCircle aria-hidden className="h-4 w-4" />
          {t('chat.askAI')}
        </button>
        {onHighlight && (
          <div className="flex items-center border-l border-border pl-1" title={hint}>
            <button
              type="button"
              aria-label={t('reader.highlight')}
              title={hint ?? t('reader.highlight')}
              className={action}
              disabled={!canHighlight}
              onClick={() => highlight(color)}
            >
              <Highlighter
                aria-hidden
                className="h-4 w-4"
                style={{ boxShadow: '0 3px rgb(var(--color-highlight-' + color + '))' }}
              />
            </button>
            <button
              ref={toggle}
              type="button"
              className={action + ' !px-1'}
              aria-label={t('reader.colors')}
              title={hint ?? t('reader.colors')}
              disabled={!canHighlight}
              aria-expanded={palette}
              onClick={() => setPalette((value) => !value)}
            >
              <ChevronDown className="h-3 w-3" aria-hidden />
            </button>
          </div>
        )}
        {onCompare && (
          <button
            type="button"
            className={action}
            title={t('compare.find')}
            aria-label={t('compare.find')}
            onClick={() => {
              onCompare(selection.copyText ?? selection.text);
              finish();
            }}
          >
            <ScanSearch aria-hidden className="h-4 w-4" />
          </button>
        )}
        <CopyTool label={t('reader.copySelection')} read={() => selection.copyText ?? selection.text} />
      </div>
      {palette && canHighlight && (
        <div className="flex justify-end border-t border-border-subtle py-1.5">
          <HighlightSwatches onPick={highlight} />
        </div>
      )}
    </div>
  );
}
