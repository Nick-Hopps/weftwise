'use client';

import { usePointerDrag } from '@/hooks/use-pointer-drag';
import { cn } from '@/lib/cn';

interface PanelResizerProps {
  side: 'left' | 'right';
  label: string;
  active: boolean;
  width: number;
  min: number;
  max: number;
  defaultWidth: number;
  onChange: (value: number) => void;
  onDrag: (active: boolean) => void;
}

export function PanelResizer({
  side,
  label,
  active,
  width,
  min,
  max,
  defaultWidth,
  onChange,
  onDrag,
}: PanelResizerProps) {
  const start = usePointerDrag(active);
  const direction = side === 'left' ? 1 : -1;
  const clamp = (value: number) => Math.min(max, Math.max(min, Math.round(value)));
  const resize = (value: number) => onChange(clamp(value));
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      className={cn(
        'absolute inset-y-0 z-10 w-1.5 touch-none cursor-col-resize transition-colors hover:bg-accent/25 focus-visible:bg-accent active:bg-accent/50',
        side === 'left' ? '-right-0.5' : '-left-0.5',
      )}
      onPointerDown={(event) => {
        if (!active || event.button !== 0) return;
        const actual = event.currentTarget.parentElement?.getBoundingClientRect().width;
        if (actual && actual < min) return;
        const initial = actual || width;
        const x = event.clientX;
        event.preventDefault();
        // 首次移动立即响应。高频输入只提交每帧最后的有效宽度，收尾时不丢最后一次移动。
        let frame: number | undefined;
        let pending: number | undefined;
        let applied: number | undefined;
        const flush = () => {
          if (pending === undefined || pending === applied) return;
          applied = pending;
          onChange(applied);
        };
        const update = () => {
          frame = undefined;
          if (pending === applied) return;
          frame = requestAnimationFrame(update);
          flush();
        };
        start(
          event.pointerId,
          'col-resize',
          (move) => {
            pending = clamp(initial + direction * (move.clientX - x));
            if (frame === undefined) update();
          },
          {
            capture: event.currentTarget,
            finish: () => {
              if (frame !== undefined) cancelAnimationFrame(frame);
              flush();
              onDrag(false);
            },
          },
        );
        // start 会同步完成可能尚未结束的上一次拖动。
        onDrag(true);
      }}
      onDoubleClick={() => onChange(defaultWidth)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowRight') resize(width + direction * 16);
        else if (event.key === 'ArrowLeft') resize(width - direction * 16);
        else if (event.key === 'Home') resize(min);
        else if (event.key === 'End') resize(max);
        else return;
        event.preventDefault();
      }}
    />
  );
}
