'use client';

import { useEffect, type RefObject } from 'react';
import { linkTextPoint } from '@/lib/highlight-range';
import type { LinkTextPoint } from '@/lib/contracts';
import { useDistinctState } from './use-distinct-state';
import {
  normalizeSelectionText,
  truncateForContext,
  findNearestHeadingText,
  findSelectionBlockRange,
  textOffsetInBlock,
  computeTextOccurrence,
  visibleTextOf,
  type HeadingScanNode,
  type SelectionBlockScanNode,
  type TextScanNode,
} from '@/lib/selection-text';

export interface SelectionRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface SelectionInfo {
  text: string;
  /** 复制没有模型上下文的长度限制。 */
  copyText?: string;
  section: string | null;
  rect: SelectionRect;
  /** 选区的视觉末端，用作 Ask AI 面板锚点。 */
  endRect: SelectionRect;
  blockStart: number;
  blockEnd: number;
  /** 选区是否落在单个顶层块内（高亮的前提，spec D2）。 */
  singleBlock: boolean;
  /**
   * 高亮用的块内定位：选区在其所属块渲染文本中的原样子串与出现序号。
   * 跨块、或起点处渲染文本与选区不符（含公式/图片等非文本内容）时为 null——
   * 调用方据此禁用高亮，而不是存一个必然错位的锚点。
   */
  rangeText: string | null;
  occurrence: number | null;
  linkPoint?: LinkTextPoint;
}

/**
 * 追踪 `containerRef` 容器内的文本选区。
 * - 拖拽中不输出，松手或键盘调整后才计算；
 * - 选区折叠 / 落在容器外 / 滚动 / 改窗尺寸时输出 null。
 */
export function useTextSelection(
  containerRef: RefObject<HTMLElement | null>,
): SelectionInfo | null {
  const [selection, setSelection] = useDistinctState<SelectionInfo | null>(null);

  useEffect(() => {
    const compute = () => {
      const sel = window.getSelection();
      const container = containerRef.current;
      // 一个正文锚点只能描述一段连续范围，不能把多段选文全部归到首段。
      if (!sel || sel.rangeCount !== 1 || sel.isCollapsed || !container) {
        setSelection(null);
        return;
      }
      const range = sel.getRangeAt(0);
      // 选区必须完全落在正文容器内。
      if (!container.contains(range.commonAncestorContainer)) {
        setSelection(null);
        return;
      }
      const norm = normalizeSelectionText(sel.toString());
      if (!norm) {
        setSelection(null);
        return;
      }
      const domRect = range.getBoundingClientRect();
      if (domRect.width === 0 && domRect.height === 0) {
        setSelection(null);
        return;
      }
      const startNode = range.startContainer;
      const startEl =
        startNode.nodeType === Node.TEXT_NODE
          ? startNode.parentElement
          : (startNode as Element);
      const endNode = range.endContainer;
      const endEl = endNode.nodeType === Node.TEXT_NODE
        ? endNode.parentElement
        : (endNode as Element);
      const blockRange = findSelectionBlockRange(
        startEl as unknown as SelectionBlockScanNode | null,
        endEl as unknown as SelectionBlockScanNode | null,
      );
      if (!blockRange) {
        setSelection(null);
        return;
      }
      // 起点所属块元素：单块判定与块内坐标都以它为基准。
      const blockEl = startEl?.closest?.('[data-md-block-start]') ?? null;
      const blockStartOnly = blockEl ? Number(blockEl.getAttribute('data-md-block-start')) : NaN;
      const blockEndOnly = blockEl ? Number(blockEl.getAttribute('data-md-block-end')) : NaN;
      const section = findNearestHeadingText(
        startEl as unknown as HeadingScanNode | null,
      );
      const clientRects = Array.from(range.getClientRects()).filter(
        (item) => item.width > 0 || item.height > 0,
      );
      const endDomRect = clientRects[clientRects.length - 1] ?? domRect;
      // 两端都在正文时，选区中间仍可能穿过已切换到临时题的卡片。
      // 保留浏览器原生选择和复制，避免用原题的 Markdown 锚定临时题内容。
      const singleBlock = blockRange.blockStart === blockStartOnly
        && blockRange.blockEnd === blockEndOnly;
      if (!singleBlock) {
        const transientBlocks = container.querySelectorAll('[data-md-block-start][data-md-transient]');
        for (const block of transientBlocks) {
          if (range.intersectsNode(block)) {
            setSelection(null);
            return;
          }
        }
      }

      // 高亮的块内坐标只在单块选区上计算。
      let rangeText: string | null = null;
      let occurrence: number | null = null;
      let linkPoint: LinkTextPoint | undefined;
      if (singleBlock && blockEl) {
        // 一律用**可见**文本投影：`range.toString()` 不感知 CSS，跨 KaTeX 公式时
        // 会把隐藏的 MathML 与 LaTeX 源码一起吐出来（spec O6）。
        const blockText = visibleTextOf(blockEl as unknown as TextScanNode);
        const startOffset = textOffsetInBlock(
          blockEl as unknown as TextScanNode,
          range.startContainer as unknown as TextScanNode,
          range.startOffset,
        );
        const endOffset = textOffsetInBlock(
          blockEl as unknown as TextScanNode,
          range.endContainer as unknown as TextScanNode,
          range.endOffset,
        );
        if (startOffset !== null && endOffset !== null && endOffset > startOffset) {
          const slice = blockText.slice(startOffset, endOffset);
          // 服务端会 trim quote，故这里也按 trim 后的文本算 occurrence——否则
          // 选区带首尾空白时，存下的 quote 与算 occurrence 用的文本不是同一个串。
          const trimmed = slice.trim();
          const leading = trimmed.length > 0 ? slice.indexOf(trimmed) : -1;
          if (leading >= 0) {
            const computed = computeTextOccurrence(blockText, startOffset + leading, trimmed);
            if (computed !== null) {
              rangeText = trimmed;
              occurrence = computed;
              linkPoint = linkTextPoint(blockEl, startOffset + leading, trimmed.length);
            }
          }
        }
      }

      setSelection({
        text: truncateForContext(norm),
        copyText: norm,
        section,
        singleBlock,
        rangeText,
        occurrence,
        ...(linkPoint && { linkPoint }),
        rect: {
          top: domRect.top,
          left: domRect.left,
          width: domRect.width,
          height: domRect.height,
        },
        endRect: {
          top: endDomRect.top,
          left: endDomRect.left,
          width: endDomRect.width,
          height: endDomRect.height,
        },
        ...blockRange,
      });
    };

    // 松手后选区已定型，延一帧再算，避免读到中间态。
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(compute, 0);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('[data-selection-toolbar]')) return;
      schedule();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.shiftKey && /^(Arrow|Home|End|Page)/.test(event.key)) schedule();
    };
    // 选区被折叠或分成多段时立即收起按钮。
    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (document.activeElement?.closest('[data-selection-toolbar]')) return;
      if (!sel || sel.rangeCount !== 1 || sel.isCollapsed) setSelection(null);
    };
    // 滚动 / resize 后 rect 失效，直接收起。
    const onInvalidate = () => {
      window.clearTimeout(timer);
      setSelection(null);
    };

    document.addEventListener('pointerup', onPointerUp);
    document.addEventListener('keyup', onKeyUp);
    document.addEventListener('selectionchange', onSelectionChange);
    window.addEventListener('scroll', onInvalidate, true);
    window.addEventListener('resize', onInvalidate);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('selectionchange', onSelectionChange);
      window.removeEventListener('scroll', onInvalidate, true);
      window.removeEventListener('resize', onInvalidate);
    };
  }, [containerRef, setSelection]);

  return selection;
}
