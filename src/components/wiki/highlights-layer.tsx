'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { resolveBlockStart, type BlockRange } from '@/lib/block-anchor-resolve';
import { findQuoteRange } from '@/lib/highlight-range';
import type { HighlightColor, PageHighlight } from '@/lib/contracts';
import { HighlightEditPopover, POPOVER_ATTR } from './highlight-edit-popover';

/** CSS Custom Highlight API 的注册名，与 globals.css 的 ::highlight() 规则一一对应。 */
const HIGHLIGHT_NAMES: Record<HighlightColor, string> = {
  orange: 'wh-orange',
  yellow: 'wh-yellow',
  blue: 'wh-blue',
  green: 'wh-green',
};

interface HitTarget {
  highlight: PageHighlight;
  point: { x: number; y: number };
}

function supportsCustomHighlight(): boolean {
  return typeof CSS !== 'undefined' && 'highlights' in CSS;
}

/**
 * 选中文本高亮的上色层。用 CSS Custom Highlight API 注册 Range，**不改动 React
 * 管理的 DOM**（spec C4）——包 span 会与 rehype-react 的重渲染打架。
 *
 * 锚点两级：先用 `resolveBlockStart` 定位顶层块（原文/唯一性判定），再在块内按
 * quote + occurrence 找区间。任一级失配就跳过该条，记录保留（spec D9）。
 */
export function HighlightsLayer({
  containerRef,
  body,
  highlights,
  onRecolor,
  onRemove,
}: {
  containerRef: RefObject<HTMLElement | null>;
  body: string;
  highlights: PageHighlight[];
  onRecolor: (id: string, color: HighlightColor) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
}) {
  const rangesRef = useRef<Map<string, Range>>(new Map());
  const [hit, setHit] = useState<HitTarget | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    rangesRef.current = new Map();
    if (!container || !supportsCustomHighlight()) return;

    const blockEls = Array.from(container.querySelectorAll<HTMLElement>('[data-md-block-start]'));
    const blocks: BlockRange[] = blockEls.map((el) => ({
      start: Number(el.dataset.mdBlockStart),
      end: Number(el.dataset.mdBlockEnd),
    }));
    const elByStart = new Map(blockEls.map((el) => [Number(el.dataset.mdBlockStart), el]));

    const byColor = new Map<HighlightColor, Range[]>();
    for (const item of highlights) {
      const blockStart = resolveBlockStart(body, blocks, item.anchor);
      const blockEl = blockStart !== null ? elByStart.get(blockStart) : undefined;
      if (!blockEl) continue;
      const range = findQuoteRange(blockEl, item.anchor.quote, item.anchor.occurrence);
      if (!range) continue;
      rangesRef.current.set(item.id, range);
      const list = byColor.get(item.color);
      if (list) list.push(range);
      else byColor.set(item.color, [range]);
    }

    for (const [color, name] of Object.entries(HIGHLIGHT_NAMES) as [HighlightColor, string][]) {
      const ranges = byColor.get(color);
      if (ranges && ranges.length > 0) CSS.highlights.set(name, new Highlight(...ranges));
      else CSS.highlights.delete(name);
    }

    return () => {
      for (const name of Object.values(HIGHLIGHT_NAMES)) CSS.highlights.delete(name);
      rangesRef.current = new Map();
    };
    // body 变化 = 正文重渲染（块元素全换），必须重建 Range。
  }, [containerRef, body, highlights]);

  // 命中判定：Custom Highlight 不是真实节点，没有点击目标，只能按坐标反查。
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !supportsCustomHighlight()) return;

    const onClick = (event: MouseEvent) => {
      // 浮层渲染在容器内部，它自己的点击必须放行：浮层区域的落点必然不在任何高亮
      // 区间内，照常处理会 setHit(null) 把浮层拆掉——在真实浏览器里这发生在 React
      // 派发按钮 onClick 之前（容器监听位于 React 根监听之下），色点与删除因此永不响应。
      const target = event.target;
      if (target instanceof Element && target.closest(`[${POPOVER_ATTR}]`)) return;

      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) return; // 正在选词，交给选区浮层
      const point = caretPoint(event.clientX, event.clientY);
      if (!point) {
        setHit(null);
        return;
      }
      for (const item of highlights) {
        const range = rangesRef.current.get(item.id);
        if (range && isPointInsideRange(range, point.node, point.offset)) {
          setHit({ highlight: item, point: { x: event.clientX, y: event.clientY } });
          return;
        }
      }
      setHit(null);
    };

    container.addEventListener('click', onClick);
    return () => container.removeEventListener('click', onClick);
  }, [containerRef, highlights]);

  // 高亮被删掉后，编辑态不能继续挂在一条不存在的记录上。
  useEffect(() => {
    if (hit && !highlights.some((h) => h.id === hit.highlight.id)) setHit(null);
  }, [highlights, hit]);

  const close = useCallback(() => setHit(null), []);

  if (!hit) return null;
  return (
    <HighlightEditPopover
      highlight={hit.highlight}
      point={hit.point}
      onRecolor={async (color) => {
        close();
        await onRecolor(hit.highlight.id, color);
      }}
      onDelete={async () => {
        close();
        await onRemove(hit.highlight.id);
      }}
      onDismiss={close}
    />
  );
}

function caretPoint(x: number, y: number): { node: Node; offset: number } | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const position = doc.caretPositionFromPoint?.(x, y);
  if (position) return { node: position.offsetNode, offset: position.offset };
  const range = doc.caretRangeFromPoint?.(x, y); // Safari
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
}

/**
 * 点是否落在 Range 内。`isPointInRange` 对两个端点都返回 true，这里**刻意保留**
 * 端点：插入符落在首字之前 / 末字之后时，视觉上仍压在高亮的字形上，排除端点会
 * 让点首字左半、末字右半都打不开编辑态。代价是行尾空白吸附到末端插入符时会误
 * 命中一次，可接受（再点一次别处即收起）。
 */
function isPointInsideRange(range: Range, node: Node, offset: number): boolean {
  try {
    return range.isPointInRange(node, offset);
  } catch {
    return false; // 节点已脱离文档
  }
}
