'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { usePointerDrag } from '@/hooks/use-pointer-drag';
import { useMotionPresence } from '@/hooks/use-motion-presence';
import { createPortal } from 'react-dom';
import { Minus, Plus, RotateCcw, X } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import { useI18n } from '@/components/i18n-provider';
import { MermaidSvg } from './mermaid-svg';

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2;
const ZOOM_STEP = 0.25;

export function clampDiagramZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function stepDiagramZoom(zoom: number, direction: -1 | 1): number {
  return clampDiagramZoom(zoom + direction * ZOOM_STEP);
}

interface DiagramPreviewToolbarProps {
  zoom: number;
  onZoomOut: () => void;
  onReset: () => void;
  onZoomIn: () => void;
  onClose: () => void;
}

export function DiagramPreviewToolbar({
  zoom,
  onZoomOut,
  onReset,
  onZoomIn,
  onClose,
}: DiagramPreviewToolbarProps) {
  const { t } = useI18n();
  return (
    <div className="flex items-center gap-1">
      <IconButton
        type="button"
        size="base"
        onClick={onZoomOut}
        disabled={zoom <= MIN_ZOOM}
        aria-label={t('wiki.diagram.zoomOut')}
        data-tip={t('wiki.diagram.zoomOut')}
        className="tip tip-b"
      >
        <Minus aria-hidden />
      </IconButton>
      <button
        type="button"
        onClick={onReset}
        aria-label={t('wiki.diagram.resetZoom')}
        className="h-8 min-w-14 rounded-md px-2 text-xs tabular-nums text-foreground-secondary transition-colors hover:bg-subtle hover:text-foreground focus-ring"
      >
        {Math.round(zoom * 100)}%
      </button>
      <IconButton
        type="button"
        size="base"
        onClick={onZoomIn}
        disabled={zoom >= MAX_ZOOM}
        aria-label={t('wiki.diagram.zoomIn')}
        data-tip={t('wiki.diagram.zoomIn')}
        className="tip tip-b"
      >
        <Plus aria-hidden />
      </IconButton>
      <IconButton
        type="button"
        size="base"
        onClick={onReset}
        aria-label={t('wiki.diagram.resetZoom')}
        data-tip={t('wiki.diagram.resetZoom')}
        className="tip tip-b"
      >
        <RotateCcw aria-hidden />
      </IconButton>
      <span className="mx-1 h-5 border-l border-border" aria-hidden />
      <IconButton
        data-initial-focus
        type="button"
        size="base"
        onClick={onClose}
        aria-label={t('wiki.diagram.closePreview')}
        data-tip={t('wiki.diagram.closePreview')}
        className="tip tip-l"
      >
        <X aria-hidden />
      </IconButton>
    </div>
  );
}

export function handleDiagramKey(
  event: React.KeyboardEvent,
  step: (direction: -1 | 1) => void,
  reset: () => void,
  pan: (x: number, y: number) => void,
) {
  if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return;
  switch (event.key) {
    case '+':
    case '=':
      step(1);
      break;
    case '-':
      step(-1);
      break;
    case '0':
      reset();
      break;
    case 'ArrowLeft':
      pan(-24, 0);
      break;
    case 'ArrowRight':
      pan(24, 0);
      break;
    case 'ArrowUp':
      pan(0, -24);
      break;
    case 'ArrowDown':
      pan(0, 24);
      break;
    default:
      return;
  }
  event.preventDefault();
}

export function MermaidPreview({ code, open, onClose }: { code: string; open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const titleId = useId();
  const dialog = useDialogFocus<HTMLElement>(open, true, onClose);
  const viewport = useRef<HTMLDivElement>(null);
  const drag = usePointerDrag(open);
  const [zoom, setZoom] = useState(1);
  const step = (direction: -1 | 1) => setZoom((value) => stepDiagramZoom(value, direction));
  const reset = React.useCallback(() => {
    setZoom(1);
    if (viewport.current) {
      viewport.current.scrollTop = 0;
      viewport.current.scrollLeft = 0;
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    reset();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open, reset]);

  const { present, props } = useMotionPresence(open);
  if (!present || typeof document === 'undefined') return null;

  return createPortal(
    <div
      {...props}
      data-motion="dialog"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="fixed inset-0 z-overlay flex items-center justify-center bg-overlay/50 p-3 backdrop-blur-sm sm:p-5"
    >
      <section
        ref={dialog}
        role="dialog"
        onKeyDown={(event) =>
          handleDiagramKey(event, step, reset, (x, y) => {
            if (!viewport.current) return;
            viewport.current.scrollLeft -= x;
            viewport.current.scrollTop -= y;
          })
        }
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex max-h-full max-w-full min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-canvas shadow-lg"
      >
        <header className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-border bg-surface px-3 sm:px-4">
          <h2 id={titleId} className="truncate text-sm font-semibold text-foreground">
            {t('wiki.diagram.previewTitle')}
          </h2>
          <DiagramPreviewToolbar
            zoom={zoom}
            onZoomOut={() => step(-1)}
            onReset={reset}
            onZoomIn={() => step(1)}
            onClose={onClose}
          />
        </header>
        <div
          ref={viewport}
          className="min-h-0 flex-1 cursor-grab touch-none select-none overflow-auto bg-subtle/30"
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            const pane = e.currentTarget;
            // 捕获会把随后的 click 重定向给视口。SVG 链接内按下时仅用窗口监听拖动。
            const link = e.target instanceof Element && e.target.closest('a');
            const { clientX, clientY } = e;
            const { scrollLeft, scrollTop } = pane;
            drag(e.pointerId, 'grabbing', (move) => {
              pane.scrollLeft = scrollLeft + clientX - move.clientX;
              pane.scrollTop = scrollTop + clientY - move.clientY;
            }, { capture: link ? undefined : pane });
          }}
        >
          <div className="flex min-h-full min-w-full w-max items-start justify-center p-6 sm:p-10">
            <MermaidSvg
              eager
              code={code}
              ariaLabel={t('wiki.diagram.ariaLabel')}
              naturalSize
              scale={zoom}
              className="mermaid-diagram-preview w-max shrink-0 overflow-visible"
            />
          </div>
        </div>
      </section>
    </div>,
    document.body,
  );
}
