'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { resolveBlockStart, type BlockRange } from '@/lib/block-anchor-resolve';
import { findQuoteRange } from '@/lib/highlight-range';
import {
  groupRectsIntoLines,
  buildBands,
  toContainerCoords,
  hitBand,
  type Band,
  type FlatRect,
} from '@/lib/highlight-geometry';
import type { HighlightColor, PageHighlight, SelectionAnchorInput } from '@/lib/contracts';
import { useUIStore } from '@/stores/ui-store';
import { useMotionPresence } from '@/hooks/use-motion-presence';
import { HighlightEditPopover, POPOVER_ATTR } from './highlight-edit-popover';

const OVERLAY_ATTR = 'data-highlight-overlay';
const BAND_ATTR = 'data-highlight-band';
/** 色带上下各内收，避免相邻行的色带糊成一片。 */
const BAND_INSET = 1;
/** 行高兜底：块的 computed line-height 为 `normal` 时按字号估算。 */
const FALLBACK_LINE_HEIGHT_RATIO = 1.5;

interface PlacedBand extends Band {
  highlightId: string;
  color: HighlightColor;
}

interface HitTarget {
  highlight: PageHighlight;
  point: { x: number; y: number };
}

/**
 * 选中文本高亮的上色层：**几何覆盖层**（spec O1）。
 *
 * 不用 `::highlight()`——它只涂文本节点的字形盒子，而 KaTeX 用空的 `.mspace`
 * 元素加 margin 撑符号间距、字号 1.21× 正文，于是正文与公式混排时高亮碎成一串
 * 高低不齐的小色块。这里从 `Range.getClientRects()` 出发按行合成**等高**色带，
 * 画在正文下方的独立层里，与 DOM 结构无关。
 *
 * 色带 div 由 effect 直接管理而非 React 渲染（spec O7）：一次 resize 可能重算
 * 几十条矩形，走状态会带来无意义的 reconcile；该层是我们自己创建的节点，不与
 * rehype-react 的输出冲突。
 *
 * 锚点仍是两级：`resolveBlockStart` 定块 → 块内按 quote + occurrence 找区间。
 * 任一级失配就跳过该条，记录保留（spec D9）。
 */
export function HighlightsLayer({
  containerRef,
  body,
  highlights,
  sourceVersion,
  explaining,
  onExplain,
  onRecolor,
  onRemove,
}: {
  containerRef: RefObject<HTMLElement | null>;
  body: string;
  highlights: PageHighlight[];
  sourceVersion?: string;
  explaining?: boolean;
  onExplain?: (selection: SelectionAnchorInput) => void;
  onRecolor: (id: string, color: HighlightColor) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
}) {
  const askAboutSelection = useUIStore((state) => state.askAboutSelection);
  const bandsRef = useRef<PlacedBand[]>([]);
  const [hit, setHit] = useState<HitTarget | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || highlights.length === 0) return;

    const doc = container.ownerDocument;
    const overlay = doc.createElement('div');
    overlay.setAttribute(OVERLAY_ATTR, '');
    overlay.style.position = 'absolute';
    overlay.style.top = '0';
    overlay.style.left = '0';
    overlay.style.pointerEvents = 'none';
    // 覆盖层是容器的最后一个子节点、不设 z-index：于是绘制在正文**之上**（同为
    // z-auto 时后来者在上），色带不会被正文里带背景的元素（代码块 / 行内 code /
    // callout / 表头）挡住；而 ReadingProgress(z-10) 与选区浮层(z-overlay) 有更
    // 高层级，仍压在色带之上。色带自身是半透明的，文字透过来可读。
    //
    // 高度随**内容**而非视口：分栏模式下容器自身滚动，`inset:0` 的绝对定位包含块
    // 只有 clientHeight 高、且随内容滚走，配 overflow:hidden 会把第一屏之外的色带
    // 全部裁掉（评审 C-1，实测证实）。故不设 overflow，并在 paint 里按 scrollHeight
    // 撑满整个内容区。宽度则只取 clientWidth：容器从不合法地横向滚动（代码块 / 宽表
    // 格 / katex-display 各自是横向滚动器），若照抄 scrollWidth，任何瞬时的横向溢出
    // （如气泡伪元素伸出 6px）都会被覆盖层固化成真实盒子，去掉源头也滚不回去。
    container.appendChild(overlay);

    const paint = () => {
      const blockEls = Array.from(container.querySelectorAll<HTMLElement>('[data-md-block-start]'));
      const blocks: BlockRange[] = blockEls.map((el) => ({
        start: Number(el.dataset.mdBlockStart),
        end: Number(el.dataset.mdBlockEnd),
      }));
      const elByStart = new Map(blockEls.map((el) => [Number(el.dataset.mdBlockStart), el]));
      const containerRect = container.getBoundingClientRect();
      const scroll = { x: container.scrollLeft, y: container.scrollTop };
      const border = { top: container.clientTop, left: container.clientLeft };
      overlay.style.width = `${container.clientWidth}px`;
      // 自身是绝对定位层，旧高度会进入容器 scrollHeight。以真实排版层为准，折叠后也能缩短。
      const layout = container.querySelector<HTMLElement>('.wiki-reading-layout');
      const height = layout ? Math.max(layout.offsetHeight, container.clientHeight) : container.scrollHeight;
      overlay.style.height = `${height}px`;

      const placed: PlacedBand[] = [];
      for (const item of highlights) {
        const blockStart = resolveBlockStart(body, blocks, item.anchor);
        const blockEl = blockStart !== null ? elByStart.get(blockStart) : undefined;
        if (!blockEl) continue;
        const range = findQuoteRange(blockEl, item.anchor.quote, item.anchor.occurrence, item.anchor.linkPoint);
        if (!range) continue;

        const rects = Array.from(range.getClientRects()) as unknown as FlatRect[];
        // 行高取选区起点最近的**块级**祖先：callout / blockquote / 表格单元格内的
        // leading 与外层不同，取顶层块会算错；但也不能取"最近元素"——公式内部的
        // span 是 KaTeX 自己的 1.2 倍行高，取它色带会明显偏矮（实测 21px vs 28px）。
        const lineHeight = lineHeightOf(nearestBlockElement(range.startContainer, blockEl));
        const lines = groupRectsIntoLines(lineHeight, rects);
        if (lines.length === 0) continue;

        for (const band of buildBands(lines, lineHeight, BAND_INSET)) {
          placed.push({
            ...toContainerCoords(band, containerRect, scroll, border),
            highlightId: item.id,
            color: item.color,
          });
        }
      }

      // 全量重建：色带数量随换行变化，逐条 diff 的复杂度换不来可感收益。
      overlay.replaceChildren(
        ...placed.map((band) => {
          const el = doc.createElement('div');
          el.setAttribute(BAND_ATTR, band.highlightId);
          el.dataset.color = band.color;
          el.style.position = 'absolute';
          el.style.top = `${band.top}px`;
          el.style.left = `${band.left}px`;
          el.style.width = `${band.width}px`;
          el.style.height = `${band.height}px`;
          return el;
        }),
      );
      bandsRef.current = placed;
    };

    paint();

    // 任何会移动文字的事情都要重画：窗口/容器尺寸、字体晚到、mermaid 异步渲染、
    // 图片撑开布局、quiz 展开收起（spec O5，顺带修掉上一轮记录不改的 M-10）。
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        paint();
      });
    };

    const resizeObserver = new ResizeObserver(schedule);
    resizeObserver.observe(container);
    const layout = container.querySelector('.wiki-reading-layout');
    if (layout) resizeObserver.observe(layout);

    const mutationObserver = new MutationObserver((records) => {
      // 忽略自己写的那一层，否则 replaceChildren 会把自己再唤醒一次（死循环）。
      if (records.every((r) => r.target === overlay || overlay.contains(r.target))) return;
      schedule();
    });
    mutationObserver.observe(container, { childList: true, subtree: true, characterData: true });

    container.addEventListener('load', schedule, true); // 图片 / iframe 加载完成
    // 内层横向滚动器（代码块 / 宽表格 / katex-display 都有 overflow-x-auto）横滚时
    // 文字相对覆盖层移动。容器自身滚动时二者同移，无需重画。
    const onScroll = (event: Event) => {
      if (event.target !== container) schedule();
    };
    container.addEventListener('scroll', onScroll, true);
    let cancelled = false;
    doc.fonts?.ready
      .then(() => {
        if (!cancelled) schedule();
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      if (frame) cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      container.removeEventListener('load', schedule, true);
      container.removeEventListener('scroll', onScroll, true);
      overlay.remove();
      bandsRef.current = [];
    };
    // body 变化 = 正文重渲染（块元素全换），必须重建 Range。
  }, [containerRef, body, highlights]);

  // 命中判定纯几何：色带矩形本来就有，不再需要 caretPositionFromPoint（spec O4）。
  useEffect(() => {
    const container = containerRef.current;
    if (!container || highlights.length === 0) return;

    const onClick = (event: MouseEvent) => {
      // 浮层、链接与媒体控件的点击保留原本的操作语义。
      const target = event.target;
      if (target instanceof Element && target.closest(`[${POPOVER_ATTR}], a, button, textarea, input`)) return;

      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) return; // 正在选词，交给选区浮层

      const rect = container.getBoundingClientRect();
      const x = event.clientX - rect.left + container.scrollLeft;
      const y = event.clientY - rect.top + container.scrollTop;
      const index = hitBand(bandsRef.current, x, y);
      if (index === null) {
        setHit(null);
        return;
      }
      const id = bandsRef.current[index].highlightId;
      const found = highlights.find((item) => item.id === id);
      setHit(found ? { highlight: found, point: { x: event.clientX, y: event.clientY } } : null);
    };

    container.addEventListener('click', onClick);
    return () => container.removeEventListener('click', onClick);
  }, [containerRef, highlights]);

  // 高亮被删掉后，编辑态不能继续挂在一条不存在的记录上。
  useEffect(() => {
    if (hit && !highlights.some((h) => h.id === hit.highlight.id)) setHit(null);
  }, [highlights, hit]);

  const close = useCallback(() => setHit(null), []);

  const { present, props } = useMotionPresence(hit);
  if (!present) return null;
  const anchor = present.highlight.anchor;
  const selection: SelectionAnchorInput = {
    ...(sourceVersion ? { sourceVersion } : {}),
    quote: anchor.quote,
    section: anchor.section,
    blockStart: anchor.start,
    blockEnd: anchor.end,
  };
  return (
    <HighlightEditPopover
      motion={props}
      highlight={present.highlight}
      point={present.point}
      explaining={explaining}
      onAsk={() => {
        close();
        askAboutSelection({ section: anchor.section, text: anchor.quote, selection }, present.point);
      }}
      onExplain={
        onExplain
          ? () => {
              close();
              onExplain(selection);
            }
          : undefined
      }
      onRecolor={async (color) => {
        close();
        await onRecolor(present.highlight.id, color);
      }}
      onDelete={async () => {
        close();
        await onRemove(present.highlight.id);
      }}
      onDismiss={close}
    />
  );
}

/**
 * Range 端点向上最近的**块级**元素（行内元素的 line-height 不代表行盒节奏）。
 * 找不到就退回顶层块。
 */
function nearestBlockElement(node: Node, fallback: Element): Element {
  let el: Element | null = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element);
  while (el && el !== fallback) {
    if (!getComputedStyle(el).display.startsWith('inline')) return el;
    el = el.parentElement;
  }
  return fallback;
}

/** 元素的行高；`normal` 时按字号估算，否则色带高度会退化成 NaN。 */
function lineHeightOf(el: Element): number {
  const style = getComputedStyle(el);
  const parsed = Number.parseFloat(style.lineHeight);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  const fontSize = Number.parseFloat(style.fontSize);
  return (Number.isFinite(fontSize) ? fontSize : 16) * FALLBACK_LINE_HEIGHT_RATIO;
}
