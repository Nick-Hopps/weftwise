'use client';

import { isPlainEscape } from '@/lib/keyboard';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PanelRightOpen, PanelsTopLeft, Minus, Sparkles, X } from 'lucide-react';
import { usePointerDrag } from '@/hooks/use-pointer-drag';
import { useMatchesMobile } from '@/hooks/use-matches-mobile';
import { revealDraftEnd } from '@/hooks/use-mobile-viewport';
import { useMotionPresence } from '@/hooks/use-motion-presence';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { IconButton } from '@/components/ui/icon-button';
import { ContextPanelChatTab } from './context-panel-chat-tab';
import { useI18n } from '@/components/i18n-provider';
import { useUIStore } from '@/stores/ui-store';
import {
  clampAskAiPosition,
  fitAskAiRectToViewport,
  positionAskAiAtTrigger,
  positionAskAiFromAnchor,
  resizeAskAiSize,
  shouldDismissAskAiSheet,
  type AskAiPoint,
  type AskAiSize,
} from '@/lib/ask-ai-floating-panel';
import { AI_DOCK_WIDTH } from './workspace-layout';
import { cn } from '@/lib/cn';

const DESKTOP_PANEL_SIZE = { width: 400, height: 550 };
type ResizeAxis = 'width' | 'height' | 'both';
type AskAiPanelStyle = React.CSSProperties & {
  '--ask-ai-width': string;
  '--ask-ai-height': string;
};

export function AskAiFloatingPanel({
  covered = false,
  docked = false,
  canDock = false,
  pageAvailable = true,
  subjectName,
}: {
  covered?: boolean;
  docked?: boolean;
  canDock?: boolean;
  pageAvailable?: boolean;
  subjectName?: string;
}) {
  const subjectId = useUIStore((s) => s.currentSubjectId);
  const minimized = useUIStore((s) => s.askAiMinimized);
  const minimize = useUIStore((s) => s.minimizeAskAi);
  const restore = useUIStore((s) => s.openAskAi);
  const setDocked = useUIStore((s) => s.setAskAiDocked);
  const busy = useUIStore((s) => s.askAiBusy);
  const { t } = useI18n();
  const requested = useUIStore((state) => state.askAiOpen);
  const open = requested && !covered;
  const anchor = useUIStore((state) => state.askAiAnchor);
  const anchorMode = useUIStore((state) => state.askAiAnchorMode);
  const position = useUIStore((state) => state.askAiPosition);
  const invocationId = useUIStore((state) => state.askAiInvocationId);
  const close = useUIStore((state) => state.closeAskAi);
  const setPosition = useUIStore((state) => state.setAskAiPosition);
  const isMobile = useMatchesMobile();
  const panelSizeRef = useRef<AskAiSize>(DESKTOP_PANEL_SIZE);
  const startGesture = usePointerDrag(open && !isMobile && !docked);
  const startSheetGesture = usePointerDrag(open && isMobile);
  const sizeInitializedRef = useRef(false);
  const [mountedFor, setMountedFor] = useState<string | null>();
  const everMounted = mountedFor === subjectId || open;
  const presence = useMotionPresence(open);
  const panelRef = useDialogFocus<HTMLElement>(open && everMounted, isMobile);
  const [panelSize, setPanelSize] = useState<AskAiSize>(DESKTOP_PANEL_SIZE);

  useLayoutEffect(() => {
    if (open) setMountedFor(subjectId);
    else if (subjectId !== mountedFor) setMountedFor(undefined);
  }, [open, subjectId, mountedFor]);

  useEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) return;
    // 从提纲编辑直接恢复时键盘可能还没收起。先解除隐藏问题框的两种状态，再交还焦点。
    const pending = panel.querySelector('.chat-pending');
    const active = document.activeElement;
    if (active instanceof HTMLElement && pending?.contains(active)) active.blur();
    pending?.removeAttribute('data-keyboard-editing');
    const question = panel.querySelector<HTMLTextAreaElement>('textarea[data-initial-focus]');
    if (!question) return;
    question.focus({ preventScroll: true });
    // 恢复时键盘高度可能不变，无法靠视口变化露出长草稿末行。
    if (!question.value) return;
    const frame = requestAnimationFrame(() => revealDraftEnd(question));
    return () => cancelAnimationFrame(frame);
  }, [invocationId, open, panelRef]);

  useEffect(() => {
    panelSizeRef.current = panelSize;
  }, [panelSize]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isPlainEscape(event)) {
        const active = document.activeElement?.closest('[role="dialog"]');
        if (!active || active === panelRef.current) {
          event.preventDefault();
          close();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [close, open, panelRef]);

  useEffect(() => {
    if (!open || !isMobile) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [isMobile, open]);

  // 首次可见前完成贴靠，避免先在默认坐标闪现再跳到入口。
  useLayoutEffect(() => {
    if (!open || isMobile || docked) return;
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const requestedSize = sizeInitializedRef.current
      ? panelSizeRef.current
      : {
          width: DESKTOP_PANEL_SIZE.width,
          height: Math.min(DESKTOP_PANEL_SIZE.height, window.innerHeight - 64),
        };
    sizeInitializedRef.current = true;
    const currentPosition = useUIStore.getState().askAiPosition;
    const requestedPosition = anchor
      ? anchorMode === 'selection'
        ? positionAskAiFromAnchor(anchor, requestedSize, viewport)
        : positionAskAiAtTrigger(anchor, requestedSize, viewport)
      : currentPosition
        ? clampAskAiPosition(currentPosition, requestedSize, viewport)
        : { x: viewport.width - requestedSize.width - 42, y: viewport.height - requestedSize.height - 38 };
    const fitted = fitAskAiRectToViewport({ position: requestedPosition, size: requestedSize }, viewport);
    setPanelSize(fitted.size);
    setPosition(fitted.position);
  }, [anchor, anchorMode, isMobile, open, docked, setPosition]);

  useLayoutEffect(() => {
    if (open && panelRef.current) panelRef.current.style.transform = isMobile ? 'translateY(0px)' : '';
  }, [isMobile, open, panelRef]);

  useEffect(() => {
    if (!open || isMobile || docked) return;
    const onResize = () => {
      const currentPosition = useUIStore.getState().askAiPosition;
      if (!currentPosition) return;
      const fitted = fitAskAiRectToViewport(
        { position: currentPosition, size: panelSizeRef.current },
        { width: window.innerWidth, height: window.innerHeight },
      );
      setPanelSize(fitted.size);
      setPosition(fitted.position);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [isMobile, open, docked, setPosition]);

  const startDesktopDrag = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (isMobile || event.button !== 0) return;
      if ((event.target as Element).closest('button, a, input, textarea, select')) return;
      event.preventDefault();
      const startPosition = useUIStore.getState().askAiPosition ?? { x: 16, y: 72 };
      const start = { x: event.clientX, y: event.clientY };
      const panel = panelRef.current;
      if (!panel) return;

      const onMove = (moveEvent: PointerEvent) => {
        const candidate: AskAiPoint = {
          x: startPosition.x + moveEvent.clientX - start.x,
          y: startPosition.y + moveEvent.clientY - start.y,
        };
        setPosition(
          clampAskAiPosition(
            candidate,
            { width: panel.offsetWidth, height: panel.offsetHeight },
            { width: window.innerWidth, height: window.innerHeight },
          ),
        );
      };
      startGesture(event.pointerId, 'grabbing', onMove, { capture: event.currentTarget });
    },
    [isMobile, setPosition, panelRef, startGesture],
  );

  const startDesktopResize = useCallback(
    (event: React.PointerEvent<HTMLDivElement>, axis: ResizeAxis) => {
      if (isMobile || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();

      const start = { x: event.clientX, y: event.clientY };
      const startSize = panelSizeRef.current;
      const position = useUIStore.getState().askAiPosition ?? { x: 16, y: 72 };
      const cursor = axis === 'width' ? 'ew-resize' : axis === 'height' ? 'ns-resize' : 'nwse-resize';

      const onMove = (moveEvent: PointerEvent) => {
        const delta = {
          width: axis === 'height' ? 0 : moveEvent.clientX - start.x,
          height: axis === 'width' ? 0 : moveEvent.clientY - start.y,
        };
        setPanelSize(
          resizeAskAiSize(startSize, delta, position, { width: window.innerWidth, height: window.innerHeight }),
        );
      };
      startGesture(event.pointerId, cursor, onMove, { capture: event.currentTarget });
    },
    [isMobile, startGesture],
  );

  const resizeWithKeyboard = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>, axis: ResizeAxis) => {
      if (isMobile) return;
      const step = event.shiftKey ? 32 : 16;
      let width = 0;
      let height = 0;
      if (axis !== 'height' && event.key === 'ArrowLeft') width = -step;
      if (axis !== 'height' && event.key === 'ArrowRight') width = step;
      if (axis !== 'width' && event.key === 'ArrowUp') height = -step;
      if (axis !== 'width' && event.key === 'ArrowDown') height = step;
      if (width === 0 && height === 0) return;
      event.preventDefault();
      const position = useUIStore.getState().askAiPosition ?? { x: 16, y: 72 };
      setPanelSize((current) =>
        resizeAskAiSize(current, { width, height }, position, {
          width: window.innerWidth,
          height: window.innerHeight,
        }),
      );
    },
    [isMobile],
  );

  const startSheetDrag = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const panel = panelRef.current;
      if (!open || !isMobile || !panel || panel.hasAttribute('data-dragging')) return;
      if (event.button !== 0 || event.isPrimary === false) return;
      event.preventDefault();
      const start = event.clientY;
      const startedAt = performance.now();
      panel.dataset.dragging = '';
      // 拖动只写位移，不让对话和正在生成的回答随每个采样重新渲染。
      startSheetGesture(event.pointerId, 'grabbing', (move) => {
        panel.style.transform = `translateY(${Math.max(0, move.clientY - start)}px)`;
      }, {
        capture: event.currentTarget,
        finish: (end) => {
          delete panel.dataset.dragging;
          const distance = end?.type === 'pointerup' ? Math.max(0, end.clientY - start) : 0;
          const velocity = distance / Math.max(1, performance.now() - startedAt);
          if (shouldDismissAskAiSheet(distance, velocity)) close();
          else panel.style.transform = 'translateY(0px)';
        },
      });
    },
    [close, isMobile, open, panelRef, startSheetGesture],
  );

  if (!everMounted) return null;

  return (
    <>
      {minimized && !covered && (
        <button
          type="button"
          onClick={() => restore()}
          data-ask-ai-minimized=""
          className="focus-ring fixed bottom-5 right-5 z-overlay inline-flex h-10 items-center gap-2 rounded-full border border-accent/25 bg-surface px-4 text-sm font-medium text-accent-strong shadow-md hover:bg-accent-subtle"
        >
          <Sparkles className="h-4 w-4" aria-hidden />
          <span aria-live="polite">{t(busy ? 'chat.answering' : 'chat.restore')}</span>
        </button>
      )}
      <div
        {...presence.props}
        data-motion={isMobile ? 'sheet' : 'assistant'}
        className={cn('pointer-events-none fixed inset-0', docked ? 'z-20' : 'z-command')}
        hidden={covered || !presence.present}
      >
        <div
          className={cn(
            'absolute inset-0 bg-overlay/40 opacity-0 backdrop-blur-[2px] transition-opacity duration-base lg:hidden',
            open && 'pointer-events-auto opacity-100',
          )}
          aria-hidden
          onClick={close}
        />

        <section
          ref={panelRef}
          data-motion-panel
          role="dialog"
          aria-modal={isMobile ? 'true' : undefined}
          aria-label={t('chat.askAI')}
          style={
            {
              '--ask-ai-width': `${panelSize.width}px`,
              '--ask-ai-height': `${panelSize.height}px`,
              ...(docked
                ? { right: 0, top: 'var(--header-height)', width: AI_DOCK_WIDTH, bottom: 0 }
                : isMobile
                  ? {}
                  : {
                      left: position?.x ?? 16,
                      top: position?.y ?? 72,
                    }),
            } as AskAiPanelStyle
          }
          className={cn(
            'pointer-events-auto absolute flex flex-col overflow-hidden bg-surface',
            docked
              ? 'border-l border-border'
              : 'bottom-0 left-0 h-[88dvh] w-full rounded-t-xl border border-border shadow-lg lg:bottom-auto lg:h-[var(--ask-ai-height)] lg:w-[var(--ask-ai-width)] lg:rounded-xl',
          )}
        >
          <div
            data-ask-ai-sheet-handle
            className="flex h-7 shrink-0 touch-none cursor-grab items-center justify-center lg:hidden"
            onPointerDown={startSheetDrag}
            aria-hidden
          >
            <span className="h-1 w-10 rounded-full bg-border-strong" />
          </div>

          <header
            data-ask-ai-drag-handle
            className={cn(
              'flex h-[52px] shrink-0 items-center gap-1.5 border-b border-border px-3',
              !docked && 'lg:cursor-grab lg:active:cursor-grabbing',
            )}
            onPointerDown={docked ? undefined : startDesktopDrag}
          >
            <Sparkles aria-hidden className="ml-1 h-4 w-4 text-accent" />
            <h2 className="shrink-0 text-sm font-semibold text-accent-strong">{t('nav.ask')}</h2>
            <span
              className="min-w-0 flex-1 truncate pl-1 text-xs text-foreground-secondary"
              title={subjectName}
            >
              {subjectName}
            </span>
            {canDock && (
              <IconButton
                onClick={() => setDocked(!docked)}
                aria-label={t(docked ? 'chat.float' : 'chat.dock')}
                title={t(docked ? 'chat.float' : 'chat.dock')}
              >
                {docked ? <PanelsTopLeft /> : <PanelRightOpen />}
              </IconButton>
            )}
            <IconButton aria-label={t('chat.minimize')} title={t('chat.minimize')} onClick={minimize}>
              <Minus />
            </IconButton>
            <IconButton size="base" aria-label={t('chat.closeAI')} onClick={close}>
              <X />
            </IconButton>
          </header>

          <div className="min-h-0 flex-1">
            <ContextPanelChatTab pageAvailable={pageAvailable} />
          </div>

          {!docked && !isMobile && (
            <>
              <div
                role="separator"
                aria-label={t('chat.resizeWidth')}
                aria-orientation="vertical"
                tabIndex={0}
                data-ask-ai-resize-handle="width"
                className="absolute bottom-3 right-0 top-12 z-20 hidden w-2 cursor-ew-resize focus-ring lg:block"
                onPointerDown={(event) => startDesktopResize(event, 'width')}
                onKeyDown={(event) => resizeWithKeyboard(event, 'width')}
              />
              <div
                role="separator"
                aria-label={t('chat.resizeHeight')}
                aria-orientation="horizontal"
                tabIndex={0}
                data-ask-ai-resize-handle="height"
                className="absolute bottom-0 left-3 right-3 z-20 hidden h-2 cursor-ns-resize focus-ring lg:block"
                onPointerDown={(event) => startDesktopResize(event, 'height')}
                onKeyDown={(event) => resizeWithKeyboard(event, 'height')}
              />
              <div
                role="separator"
                aria-label={t('chat.resizeBoth')}
                tabIndex={0}
                data-ask-ai-resize-handle="both"
                className="group absolute bottom-0 right-0 z-30 hidden h-4 w-4 cursor-nwse-resize rounded-br-xl focus-ring lg:block"
                onPointerDown={(event) => startDesktopResize(event, 'both')}
                onKeyDown={(event) => resizeWithKeyboard(event, 'both')}
              >
                <span className="absolute bottom-1 right-1 h-1.5 w-1.5 border-b border-r border-foreground-tertiary/60 transition-colors group-hover:border-accent" />
              </div>
            </>
          )}
        </section>
      </div>
    </>
  );
}
