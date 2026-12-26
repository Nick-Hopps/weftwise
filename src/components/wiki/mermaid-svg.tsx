'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { renderCache } from '@/lib/render-cache';
import { cn } from '@/lib/cn';
import { createMermaidConfig } from './mermaid-theme';

const diagrams = renderCache<{ svg: string; id: string }>(
  32, 2 * 1024 * 1024, ({ svg, id }) => svg.length + id.length,
);

interface MermaidSvgProps {
  eager?: boolean;
  code: string;
  ariaLabel: string;
  className?: string;
  naturalSize?: boolean;
  scale?: number;
  onReadyChange?: (ready: boolean) => void;
}

function viewBoxWidth(svg: SVGElement): number | null {
  const values = svg.getAttribute('viewBox')?.trim().split(/[ ,]+/).map(Number);
  const width = values?.length === 4 ? values[2] : Number.NaN;
  return Number.isFinite(width) && width! > 0 ? width! : null;
}

export function MermaidSvg({
  code,
  ariaLabel,
  className,
  eager = false,
  naturalSize = false,
  scale = 1,
  onReadyChange,
}: MermaidSvgProps) {
  const ref = useRef<HTMLDivElement>(null);
  const reactId = useId();
  const readyCallbackRef = useRef(onReadyChange);
  const naturalWidthRef = useRef<number | null>(null);
  const scaleRef = useRef(scale);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const [darkMode, setDarkMode] = useState(
    () => typeof document !== 'undefined' && document.documentElement.classList.contains('dark'),
  );
  const [nearby, setNearby] = useState(false);

  useEffect(() => {
    if (eager || nearby || !ref.current) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNearby(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setNearby(true);
    }, { rootMargin: '300px 0px' });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [eager, nearby]);

  useEffect(() => {
    readyCallbackRef.current = onReadyChange;
  }, [onReadyChange]);

  useEffect(() => {
    scaleRef.current = scale;
  }, [scale]);

  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setDarkMode(root.classList.contains('dark'));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!naturalSize || !ready || !ref.current) return;
    const svg = ref.current.querySelector('svg');
    const width = naturalWidthRef.current;
    if (!svg || width === null) return;
    svg.style.width = `${Math.round(width * scale)}px`;
  }, [naturalSize, ready, scale]);

  useEffect(() => {
    if (!eager && !nearby) return;
    let cancelled = false;
    setFailed(false);
    setReady(false);
    readyCallbackRef.current?.(false);
    naturalWidthRef.current = null;
    (async () => {
      try {
        const key = (darkMode ? 'dark:' : 'light:') + code;
        const id = `mermaid-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
        const cached = diagrams.get(key);
        let svg: string;
        if (cached) {
          // Mermaid 的样式和 marker 引用带渲染 ID。预览与正文同时存在时分开命名。
          svg = cached.svg.replaceAll(cached.id, id);
        } else {
          const mermaid = (await import('mermaid')).default;
          if (cancelled) return;
          mermaid.initialize(createMermaidConfig(darkMode));
          svg = (await mermaid.render(id, code)).svg;
          if (!cancelled && !code.includes(id)) diagrams.set(key, { svg, id });
        }
        if (!cancelled && ref.current) {
          ref.current.innerHTML = svg;
          const svgElement = ref.current.querySelector('svg');
          svgElement?.setAttribute('role', 'img');
          svgElement?.setAttribute('aria-label', ariaLabel);
          if (svgElement && naturalSize) {
            naturalWidthRef.current = viewBoxWidth(svgElement);
            if (naturalWidthRef.current !== null) {
              // Mermaid 默认把原图宽度写为内联上限，预览放大时需要同步解除。
              svgElement.style.maxWidth = 'none';
              svgElement.style.width = `${Math.round(naturalWidthRef.current * scaleRef.current)}px`;
            }
          }
          setReady(true);
          readyCallbackRef.current?.(true);
        }
      } catch {
        if (!cancelled) {
          ref.current?.replaceChildren();
          setFailed(true);
          readyCallbackRef.current?.(false);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [ariaLabel, code, darkMode, naturalSize, reactId, eager, nearby]);

  // 失败时保持同一个绘图容器，回切主题可在同一次 effect 中同步恢复缓存。
  return (
    <>
      <div
        ref={ref}
        data-mermaid-src={code}
        data-ready={ready ? 'true' : 'false'}
        aria-busy={!failed && !ready}
        style={failed ? { display: 'none' } : undefined}
        className={cn('mermaid-diagram flex min-h-24 justify-center py-2', className)}
      />
      {failed && (
        <pre className="my-4 overflow-x-auto rounded-md bg-prose-code-bg p-4 font-mono text-sm text-prose-code">
          {code}
        </pre>
      )}
    </>
  );
}
