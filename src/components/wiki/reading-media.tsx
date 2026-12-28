'use client';

import { createContext, useMemo, useRef, useState, useEffect, type ReactNode } from 'react';
import { AlertCircle, Check, Copy } from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { usePointerDrag } from '@/hooks/use-pointer-drag';
import { OverlayPortal, useOverlayMotion } from '@/components/ui/overlay-portal';
import { DiagramPreviewToolbar, handleDiagramKey, stepDiagramZoom } from './mermaid-preview';
import { cn } from '@/lib/cn';

/** 按钮只包含图标。额外的文字标签会污染高亮和划词使用的块内文本坐标。 */
export function CopyTool({
  label,
  read,
  className,
}: {
  label: string;
  read: () => string;
  className?: string;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = window.setTimeout(() => setState('idle'), 1800);
    return () => window.clearTimeout(timer);
  }, [state]);
  const message = state === 'idle' ? label : t(state === 'failed' ? 'reader.copyFailed' : 'jobs.copied');
  const Icon = state === 'idle' ? Copy : state === 'copied' ? Check : AlertCircle;
  return (
    <button
      type="button"
      aria-label={message}
      title={message}
      data-copy={state}
      className={cn('reader-copy focus-ring', state === 'failed' && 'text-danger', className)}
      onMouseDown={(event) => event.preventDefault()}
      onClick={async () => {
        try {
          const text = read();
          if (!text) throw new Error('Empty');
          await navigator.clipboard.writeText(text);
          setState('copied');
        } catch {
          setState('failed');
        }
      }}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden />
    </button>
  );
}

export function ReadingCode({ children, language, ...block }: { children: ReactNode; language?: string }) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  return (
    <div {...block} className="reader-code" ref={box}>
      <div className="reader-code-bar" data-language={language || t('reader.code')}>
        <CopyTool
          label={t('reader.copyCode')}
          read={() => box.current?.querySelector('pre')?.textContent ?? ''}
        />
      </div>
      {children}
    </div>
  );
}

function originalFormula(container: Element | null) {
  const encoded = container?.querySelector('[data-tex-with-cr]')?.getAttribute('data-tex-with-cr');
  if (encoded) return JSON.parse(encoded) as string;
  return container?.querySelector('[data-original-tex]')?.getAttribute('data-original-tex')
    ?? container?.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? '';
}

export const InlineMathButton = createContext<ReactNode>(null);

/** 全篇共用一个按钮模板和 React 委托事件。仅点击后才为目标按钮分配反馈计时器。 */
export function InlineMathTools({ children }: { children?: ReactNode }) {
  const { t } = useI18n();
  const label = t('reader.copyMath');
  const timers = useRef(new Map<HTMLButtonElement, number>());
  useEffect(() => {
    const active = timers.current;
    return () => {
      active.forEach((timer) => window.clearTimeout(timer));
      active.clear();
    };
  }, []);
  // 模板身份变化会穿透叶子的 memo，重写公式 DOM 并使已有 Range 失效。
  const button = useMemo(() => (
    <button
      key={label}
      type="button"
      className="reader-copy focus-ring"
      data-copy="idle"
      data-copy-math=""
      aria-label={label}
      title={label}
      onMouseDown={(event) => event.preventDefault()}
      onClick={async ({ currentTarget: target }) => {
        const tex = originalFormula(target.parentElement);
        let success = false;
        try {
          if (tex) {
            await navigator.clipboard.writeText(tex);
            success = true;
          }
        } catch { /* 反馈失败，允许再次点击 */ }
        if (!target.isConnected) return;
        const feedback = (state: string, message: string) => {
          target.dataset.copy = state;
          target.title = message;
          target.setAttribute('aria-label', message);
        };
        feedback(success ? 'copied' : 'failed', t(success ? 'jobs.copied' : 'reader.copyFailed'));
        window.clearTimeout(timers.current.get(target));
        timers.current.set(target, window.setTimeout(() => {
          timers.current.delete(target);
          feedback('idle', label);
        }, 1800));
      }}
    />
  ), [label, t]);
  return <InlineMathButton.Provider value={button}>{children}</InlineMathButton.Provider>;
}

export function ReadingFormula({ children, ...block }: { children: ReactNode }) {
  const { t } = useI18n();
  const box = useRef<HTMLSpanElement>(null);
  return (
    <span {...block} ref={box} className="reader-equation">
      {children}
      <CopyTool
        label={t('reader.copyMath')}
        read={() => originalFormula(box.current)}
      />
    </span>
  );
}

export function ReadingImage({ children, caption }: { children: ReactNode; caption?: string }) {
  const { t } = useI18n();
  const [source, setSource] = useState('');
  return (
    <>
      <button
        type="button"
        className="reader-image focus-ring"
        aria-label={t('reader.enlarge', { name: caption || t('wiki.diagram.ariaLabel') })}
        onClick={(event) => {
          const img = event.currentTarget.querySelector('img');
          setSource(img?.currentSrc || img?.src || img?.srcset.split(' ')[0] || '');
        }}
      >
        {children}
      </button>
      <OverlayPortal>
        {source && <ImageViewer src={source} caption={caption} close={() => setSource('')} />}
      </OverlayPortal>
    </>
  );
}

function ImageViewer({ src, caption, close }: { src: string; caption?: string; close: () => void }) {
  const { t } = useI18n();
  const motion = useOverlayMotion();
  const active = !motion?.inert;
  const dialog = useDialogFocus<HTMLElement>(active, true, close);
  const drag = usePointerDrag(active);
  const [zoom, setZoom] = useState(1);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const step = (direction: -1 | 1) => setZoom((value) => stepDiagramZoom(value, direction));
  const reset = () => {
    setZoom(1);
    setPosition({ x: 0, y: 0 });
  };
  const title = caption || t('wiki.diagram.previewTitle');
  return (
    <div
      {...motion}
      data-motion="dialog"
      className="fixed inset-0 z-command grid place-items-center bg-overlay/60 p-2 backdrop-blur-sm sm:p-6"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <section
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="flex h-full max-h-[90dvh] w-full max-w-[1440px] min-w-0 flex-col overflow-hidden rounded-xl bg-surface shadow-lg"
        onKeyDown={(e) =>
          handleDiagramKey(e, step, reset, (x, y) => setPosition((p) => ({ x: p.x + x, y: p.y + y })))
        }
      >
        <header className="flex min-h-14 items-center justify-between gap-2 border-b border-border px-3">
          <h2 className="truncate text-sm font-medium">{title}</h2>
          <DiagramPreviewToolbar
            zoom={zoom}
            onReset={reset}
            onZoomIn={() => step(1)}
            onZoomOut={() => step(-1)}
            onClose={close}
          />
        </header>
        <div
          className="flex min-h-0 flex-1 touch-none select-none items-center justify-center overflow-hidden bg-canvas p-4 cursor-grab active:cursor-grabbing"
          onWheel={(e) => {
            if (!e.ctrlKey && e.deltaY) step(e.deltaY < 0 ? 1 : -1);
          }}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            // 阻止指针把键盘焦点挪到 body，平移之后仍能用 0 或方向键。
            event.preventDefault();
            const { clientX, clientY } = event;
            drag(event.pointerId, 'grabbing', (move) => {
              setPosition({
                x: position.x + move.clientX - clientX,
                y: position.y + move.clientY - clientY,
              });
            }, { capture: event.currentTarget });
          }}
        >
          {/* 使用已渲染图片的 currentSrc，保留本地资产与外部图片的原地址。 */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={src}
            alt={caption || ''}
            draggable={false}
            className="max-h-full max-w-full object-contain"
            style={{ transform: `translate(${position.x}px,${position.y}px) scale(${zoom})` }}
          />
        </div>
      </section>
    </div>
  );
}
