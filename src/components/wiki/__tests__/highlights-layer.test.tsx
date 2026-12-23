// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRef } from 'react';
import { HighlightsLayer } from '@/components/wiki/highlights-layer';
import { useUIStore } from '@/stores/ui-store';
import type { PageHighlight, SelectionAnchorInput } from '@/lib/contracts';

/**
 * jsdom 无布局：`getClientRects()` 恒返回空、`getBoundingClientRect()` 恒为 0。
 * 覆盖层的正确性全在几何上，故这里 stub 这两处，让「Range → 色带 div」这条链
 * 可测；行聚类与等高规则本身由 `highlight-geometry.test.ts` 的纯函数测试锁定。
 *
 * DOM 结构必须与阅读页一致：覆盖层与编辑态浮层都在容器**内部**，否则命中监听
 * 与 React 委托监听的先后顺序失真，测不出「浮层自己的点击被吞掉」这个真实缺陷。
 */
const BODY = '线性代数是研究向量的数学分支。';

const highlight: PageHighlight = {
  id: 'hl-1',
  subjectId: 's1',
  pageSlug: 'page',
  color: 'orange',
  anchor: {
    start: 0,
    end: BODY.length,
    markdown: BODY,
    prefix: '',
    suffix: '',
    quote: '线性代数',
    section: null,
    occurrence: 0,
  },
  createdAt: '2026-09-04T00:00:00.000Z',
  updatedAt: '2026-09-04T00:00:00.000Z',
};

/** 当前 stub 的矩形；测试可改它来模拟重排。 */
let stubbedRects: DOMRect[] = [];

function domRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left, top, width, height,
    right: left + width, bottom: top + height, x: left, y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function Harness({
  highlights,
  onRecolor = async () => {},
  onRemove = async () => {},
  sourceVersion,
  explaining,
  onExplain,
}: {
  highlights: PageHighlight[];
  onRecolor?: (id: string, color: 'orange' | 'yellow' | 'blue' | 'green') => Promise<void>;
  onRemove?: (id: string) => Promise<void>;
  sourceVersion?: string;
  explaining?: boolean;
  onExplain?: (selection: SelectionAnchorInput) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} data-testid="article">
      <p data-md-block-start="0" data-md-block-end={String(BODY.length)}>{BODY}</p>
      <HighlightsLayer
        containerRef={ref}
        body={BODY}
        highlights={highlights}
        onRecolor={onRecolor}
        onRemove={onRemove}
        sourceVersion={sourceVersion}
        explaining={explaining}
        onExplain={onExplain}
      />
    </div>
  );
}

function bands(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-highlight-band]'));
}

/** 被改写的原型方法原件，afterEach 必须还原——否则污染同 worker 的其它用例。 */
const originals = {
  rangeRects: Range.prototype.getClientRects,
  rangeBox: Range.prototype.getBoundingClientRect,
  elementBox: Element.prototype.getBoundingClientRect,
  resizeObserver: (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver,
};

/** 容器 rect 与滚动量，供「分栏模式坐标系」用例改写。 */
let containerBox = { left: 0, top: 0, width: 800, height: 600 };

beforeEach(() => {
  // jsdom 没有 ResizeObserver；覆盖层用它感知容器尺寸变化，这里补一个惰性桩。
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  stubbedRects = [domRect(100, 200, 60, 20)];
  containerBox = { left: 0, top: 0, width: 800, height: 600 };
  Range.prototype.getClientRects = function getClientRects() {
    return stubbedRects as unknown as DOMRectList;
  };
  Range.prototype.getBoundingClientRect = function getBoundingClientRect() {
    return stubbedRects[0] ?? domRect(0, 0, 0, 0);
  };
  Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
    return domRect(containerBox.left, containerBox.top, containerBox.width, containerBox.height);
  };
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  Range.prototype.getClientRects = originals.rangeRects;
  Range.prototype.getBoundingClientRect = originals.rangeBox;
  Element.prototype.getBoundingClientRect = originals.elementBox;
  (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = originals.resizeObserver;
});

describe('HighlightsLayer 覆盖层', () => {
  it('覆盖层宽度跟随容器可见宽度，不把瞬时横向溢出固化成真实盒子', async () => {
    render(<Harness highlights={[highlight]} />);
    const container = document.querySelector<HTMLElement>('[data-testid="article"]')!;
    // 模拟正文里某个元素（如气泡伪元素）让 scrollWidth 暂时比 clientWidth 多 6px：
    // 覆盖层若照抄 scrollWidth，这 6px 就被它固化成永久的横向溢出（实测 1024 宽复现）。
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 756 });
    Object.defineProperty(container, 'scrollWidth', { configurable: true, value: 762 });
    Object.defineProperty(container, 'scrollHeight', { configurable: true, value: 3000 });
    // 触发重画：容器内一次无关的 DOM 变更 + 一帧。
    container.appendChild(document.createElement('span'));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const overlay = document.querySelector<HTMLElement>('[data-highlight-overlay]')!;
    expect(overlay.style.height).toBe('3000px');
    expect(overlay.style.width).toBe('756px');
  });

  it('为高亮绘制色带，带上颜色与身份标记', () => {
    render(<Harness highlights={[highlight]} />);
    const drawn = bands();
    expect(drawn).toHaveLength(1);
    expect(drawn[0].dataset.color).toBe('orange');
    expect(drawn[0].dataset.highlightBand).toBe('hl-1');
  });

  it('同一高亮跨两行 → 两条色带', () => {
    stubbedRects = [domRect(100, 200, 60, 20), domRect(20, 230, 80, 20)];
    render(<Harness highlights={[highlight]} />);
    expect(bands()).toHaveLength(2);
  });

  it('覆盖层不吃指针事件（不得妨碍选词与链接）', () => {
    render(<Harness highlights={[highlight]} />);
    const overlay = document.querySelector<HTMLElement>('[data-highlight-overlay]')!;
    expect(overlay.style.pointerEvents).toBe('none');
  });

  it('quote 已不在块内的高亮不产生色带，且不影响同页其它高亮（spec D9）', () => {
    const stale: PageHighlight = {
      ...highlight,
      id: 'hl-stale',
      color: 'blue',
      anchor: { ...highlight.anchor, quote: '这段文字已被改写掉' },
    };
    render(<Harness highlights={[highlight, stale]} />);
    const drawn = bands();
    expect(drawn).toHaveLength(1);
    expect(drawn[0].dataset.highlightBand).toBe('hl-1');
  });

  it('点击色带内坐标弹出编辑态', () => {
    render(<Harness highlights={[highlight]} />);
    fireEvent.click(screen.getByTestId('article'), { clientX: 120, clientY: 210 });
    expect(screen.getByRole('toolbar', { name: 'Edit highlight' })).toBeTruthy();
  });

  it('高亮编辑态退场立即失活，按 Esc 不会继续干扰正文', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('TransitionEvent', Event);
    try {
      render(<Harness highlights={[highlight]} />);
      fireEvent.click(screen.getByTestId('article'), { clientX: 120, clientY: 210 });
      const bar = screen.getByRole('toolbar', { name: 'Edit highlight' });
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(bar.isConnected).toBe(true);
      expect(bar.hasAttribute('inert')).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('点击色带外收起编辑态', () => {
    render(<Harness highlights={[highlight]} />);
    const article = screen.getByTestId('article');
    fireEvent.click(article, { clientX: 120, clientY: 210 });
    fireEvent.click(article, { clientX: 500, clientY: 400 });
    expect(screen.queryByRole('toolbar', { name: 'Edit highlight' })).toBeNull();
  });

  it('编辑态内点色点触发改色——浮层自己的点击不得被命中监听吞掉', () => {
    const onRecolor = vi.fn(async () => {});
    render(<Harness highlights={[highlight]} onRecolor={onRecolor} />);
    fireEvent.click(screen.getByTestId('article'), { clientX: 120, clientY: 210 });

    fireEvent.click(screen.getByRole('button', { name: 'Blue highlight' }));
    expect(onRecolor).toHaveBeenCalledWith('hl-1', 'blue');
  });

  it('浮层内部的点击不得收起浮层', () => {
    render(<Harness highlights={[highlight]} />);
    fireEvent.click(screen.getByTestId('article'), { clientX: 120, clientY: 210 });
    const bar = screen.getByRole('toolbar', { name: 'Edit highlight' });

    fireEvent.click(bar, { clientX: 999, clientY: 999 });
    expect(screen.queryByRole('toolbar', { name: 'Edit highlight' })).not.toBeNull();
  });

  it('编辑态问 AI 携带原文版本与块范围，并收起浮层', () => {
    const sourceVersion = 'b'.repeat(64);
    render(<Harness highlights={[highlight]} sourceVersion={sourceVersion} />);
    fireEvent.click(screen.getByTestId('article'), { clientX: 120, clientY: 210 });
    fireEvent.click(screen.getByRole('button', { name: 'Ask AI' }));
    expect(useUIStore.getState().pendingChatReference?.selection).toEqual({
      sourceVersion,
      quote: '线性代数',
      section: null,
      blockStart: 0,
      blockEnd: BODY.length,
    });
    expect(useUIStore.getState().askAiOpen).toBe(true);
    expect(screen.queryByRole('toolbar', { name: 'Edit highlight' })).toBeNull();
  });

  it('编辑态深入解释调用 onExplain 并收起浮层；生成中禁用', () => {
    const onExplain = vi.fn();
    render(<Harness highlights={[highlight]} onExplain={onExplain} sourceVersion={'c'.repeat(64)} />);
    fireEvent.click(screen.getByTestId('article'), { clientX: 120, clientY: 210 });
    fireEvent.click(screen.getByRole('button', { name: 'Explain deeply' }));
    expect(onExplain).toHaveBeenCalledWith({
      sourceVersion: 'c'.repeat(64),
      quote: '线性代数',
      section: null,
      blockStart: 0,
      blockEnd: BODY.length,
    });
    expect(screen.queryByRole('toolbar', { name: 'Edit highlight' })).toBeNull();
    cleanup();
    render(<Harness highlights={[highlight]} onExplain={onExplain} explaining />);
    fireEvent.click(screen.getByTestId('article'), { clientX: 120, clientY: 210 });
    expect((screen.getByRole('button', { name: 'Explain deeply' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('编辑态内点删除触发删除', () => {
    const onRemove = vi.fn(async () => {});
    render(<Harness highlights={[highlight]} onRemove={onRemove} />);
    fireEvent.click(screen.getByTestId('article'), { clientX: 120, clientY: 210 });

    fireEvent.click(screen.getByRole('button', { name: 'Remove highlight' }));
    expect(onRemove).toHaveBeenCalledWith('hl-1');
  });

  /** 把容器伪装成分栏模式那样的滚动容器，并重画一次。 */
  async function asScrollContainer() {
    const article = screen.getByTestId('article');
    for (const [key, value] of [
      ['scrollTop', 900], ['scrollLeft', 0], ['scrollHeight', 2000], ['scrollWidth', 800],
    ] as const) {
      Object.defineProperty(article, key, { value, configurable: true });
    }
    article.querySelector('p')!.appendChild(document.createElement('span'));
    await new Promise((resolve) => setTimeout(resolve, 60));
    return article;
  }

  it('分栏模式坐标系：容器自身滚动时色带用内容坐标，且不被第一屏裁掉', async () => {
    // 容器是滚动容器（clientHeight 300、内容 2000），色带落在第一屏之外。
    containerBox = { left: 0, top: 100, width: 800, height: 300 };
    stubbedRects = [domRect(120, 250, 60, 20)];
    render(<Harness highlights={[highlight]} />);
    await asScrollContainer();

    const drawn = bands();
    expect(drawn).toHaveLength(1);
    // 视口 250 + 高 20 → 行心 260；jsdom line-height 为 normal → 16*1.5=24，色带高 22。
    // 视口 top = 260 - 11 = 249 → 内容坐标 = 249 - 容器 top 100 + scrollTop 900。
    expect(Math.round(parseFloat(drawn[0].style.top))).toBe(1049);
    const overlay = document.querySelector<HTMLElement>('[data-highlight-overlay]')!;
    // 覆盖层撑满内容而非视口，且不裁剪——否则第一屏之外的色带全部看不见（评审 C-1）
    expect(overlay.style.height).toBe('2000px');
    expect(overlay.style.overflow).toBe('');
  });

  it('命中判定同样走内容坐标（容器滚动后仍能点开编辑态）', async () => {
    containerBox = { left: 0, top: 100, width: 800, height: 300 };
    stubbedRects = [domRect(120, 250, 60, 20)];
    render(<Harness highlights={[highlight]} />);
    const article = await asScrollContainer();

    // 视口点 (140, 255) → 内容坐标 (140, 1055)，落在色带 1049..1071 内
    fireEvent.click(article, { clientX: 140, clientY: 255 });
    expect(screen.getByRole('toolbar', { name: 'Edit highlight' })).toBeTruthy();
  });

  it('选区起点在行内元素内时，色带高度取**块级**祖先的行高', async () => {
    // KaTeX 内部 span 的 line-height 是它自己的 1.2 倍字号；取它色带会明显偏矮
    // （实机 21px vs 正文 28px）。此处给块级 p 与行内 span 设不同 line-height。
    const style = document.createElement('style');
    style.textContent = `
      [data-md-block-start] { line-height: 40px; }
      [data-md-block-start] span.inline-probe { display: inline; line-height: 12px; }
    `;
    document.head.appendChild(style);
    try {
      render(<Harness highlights={[highlight]} />);
      const p = screen.getByTestId('article').querySelector('p')!;
      // 把 quote 包进一个行内 span，让 Range 起点落在它里面
      p.innerHTML = `<span class="inline-probe">线性代数</span>是研究向量的数学分支。`;
      await new Promise((resolve) => setTimeout(resolve, 60));

      const drawn = bands();
      expect(drawn).toHaveLength(1);
      expect(drawn[0].style.height).toBe('38px'); // 40 - 2*inset，不是 12 - 2
    } finally {
      style.remove();
    }
  });

  it('卸载后覆盖层不残留', () => {
    const { unmount } = render(<Harness highlights={[highlight]} />);
    expect(document.querySelector('[data-highlight-overlay]')).not.toBeNull();
    unmount();
    expect(document.querySelector('[data-highlight-overlay]')).toBeNull();
  });

  it('重画不会自触发（写色带引起的 mutation 必须被忽略，否则死循环）', async () => {
    render(<Harness highlights={[highlight]} />);
    let paints = 0;
    const observer = new MutationObserver(() => { paints += 1; });
    const overlay = document.querySelector<HTMLElement>('[data-highlight-overlay]')!;
    observer.observe(overlay, { childList: true, subtree: true });

    // 一次真实的正文变动应只引起一轮重画，随后收敛
    screen.getByTestId('article').querySelector('p')!.appendChild(document.createElement('span'));
    await new Promise((resolve) => setTimeout(resolve, 200));
    const afterFirst = paints;
    await new Promise((resolve) => setTimeout(resolve, 200));
    observer.disconnect();
    expect(paints).toBe(afterFirst); // 静默期内不再有新的重画
    expect(afterFirst).toBeLessThanOrEqual(2);
  });

  it('正文重排（子树变动）后按新矩形重绘', async () => {
    render(<Harness highlights={[highlight]} />);
    expect(bands()).toHaveLength(1);

    // 模拟 mermaid / 图片撑开布局：矩形换成两行，并触发子树变动
    stubbedRects = [domRect(100, 300, 60, 20), domRect(20, 330, 80, 20)];
    screen.getByTestId('article').querySelector('p')!.appendChild(document.createElement('span'));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(bands()).toHaveLength(2);
  });
});

it('没有高亮时不在正文后追加整页绝对定位层', () => {
  render(<Harness highlights={[]} />);
  expect(document.querySelector('[data-highlight-overlay]')).toBeNull();
});

it('解释收起后覆盖层不把旧的 scrollHeight 固化为页面高度', async () => {
  render(<Harness highlights={[highlight]} />);
  const container = screen.getByTestId('article');
  const overlay = container.querySelector<HTMLElement>('[data-highlight-overlay]')!;
  const layout = document.createElement('div');
  layout.className = 'wiki-reading-layout';
  let content = 1400;
  Object.defineProperty(layout, 'offsetHeight', { get: () => content });
  Object.defineProperty(container, 'scrollHeight', {
    get: () => Math.max(content, parseFloat(overlay.style.height) || 0),
  });
  container.append(layout);
  await new Promise((r) => requestAnimationFrame(r));
  expect(overlay.style.height).toBe('1400px');
  content = 900;
  layout.append('shorter');
  await new Promise((r) => requestAnimationFrame(r));
  expect(overlay.style.height).toBe('900px');
});

it('正文容器滚动复用色带，内层横滚仍重新测量', async () => {
  render(<Harness highlights={[highlight]} />);
  const container = screen.getByTestId('article');
  const band = bands()[0];
  expect(band).toBeTruthy();
  fireEvent.scroll(container);
  await new Promise(requestAnimationFrame);
  expect(bands()[0]).toBe(band);
  fireEvent.scroll(container.querySelector('p')!);
  await new Promise(requestAnimationFrame);
  expect(bands()[0]).not.toBe(band);
});
