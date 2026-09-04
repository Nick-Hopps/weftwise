// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRef } from 'react';
import { HighlightsLayer } from '@/components/wiki/highlights-layer';
import type { PageHighlight } from '@/lib/contracts';

// jsdom 缺 CSS Custom Highlight API 与 caretPositionFromPoint，两者都补上才能走通
// 「点高亮文本 → 弹编辑态 → 点色点」这条链。DOM 结构必须与阅读页一致：编辑态浮层
// 渲染在**容器内部**，否则容器上的命中监听与 React 委托监听的先后顺序失真，
// 测不出「浮层自己的点击被命中监听吞掉」这个真实缺陷。
class FakeHighlight {
  ranges: Range[];
  constructor(...ranges: Range[]) {
    this.ranges = ranges;
  }
}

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

/** 测试替身控制的「点击落点」：模拟 caretPositionFromPoint 的返回。 */
let caretTarget: { node: Node; offset: number } | null = null;

function Harness({
  onRecolor,
  onRemove,
}: {
  onRecolor: (id: string, color: 'orange' | 'yellow' | 'blue' | 'green') => Promise<void>;
  onRemove: (id: string) => Promise<void>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} data-testid="article">
      <p data-md-block-start="0" data-md-block-end={String(BODY.length)}>{BODY}</p>
      <HighlightsLayer
        containerRef={ref}
        body={BODY}
        highlights={[highlight]}
        onRecolor={onRecolor}
        onRemove={onRemove}
      />
    </div>
  );
}

function HarnessWith({ highlights }: { highlights: PageHighlight[] }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} data-testid="article">
      <p data-md-block-start="0" data-md-block-end={String(BODY.length)}>{BODY}</p>
      <HighlightsLayer
        containerRef={ref}
        body={BODY}
        highlights={highlights}
        onRecolor={async () => {}}
        onRemove={async () => {}}
      />
    </div>
  );
}

function mount() {
  const onRecolor = vi.fn(async () => {});
  const onRemove = vi.fn(async () => {});
  render(<Harness onRecolor={onRecolor} onRemove={onRemove} />);
  const article = screen.getByTestId('article');
  const block = article.querySelector('p')!;
  // 第一次点击落在高亮文本上。
  caretTarget = { node: block.firstChild!, offset: 1 };
  return { article, block, onRecolor, onRemove };
}

beforeEach(() => {
  (globalThis as unknown as { CSS: unknown }).CSS = { highlights: new Map() };
  (globalThis as unknown as { Highlight: unknown }).Highlight = FakeHighlight;
  (document as unknown as { caretPositionFromPoint: unknown }).caretPositionFromPoint =
    () => (caretTarget ? { offsetNode: caretTarget.node, offset: caretTarget.offset } : null);
});

afterEach(() => {
  cleanup();
  caretTarget = null;
  document.body.innerHTML = '';
});

describe('HighlightsLayer', () => {
  it('quote 已不在块内的高亮被跳过，不影响同页其它高亮（spec D9）', () => {
    const stale: PageHighlight = {
      ...highlight,
      id: 'hl-stale',
      color: 'blue',
      anchor: { ...highlight.anchor, quote: '这段文字已被改写掉' },
    };
    const container = document.createElement('div');
    document.body.appendChild(container);
    render(
      <HarnessWith highlights={[highlight, stale]} />,
    );
    const registry = (globalThis as unknown as { CSS: { highlights: Map<string, FakeHighlight> } }).CSS.highlights;
    expect(registry.get('wh-orange')?.ranges).toHaveLength(1);
    expect(registry.has('wh-blue')).toBe(false);
  });

  it('把高亮 Range 按颜色注册到 CSS.highlights', () => {
    mount();
    const registry = (globalThis as unknown as { CSS: { highlights: Map<string, FakeHighlight> } }).CSS.highlights;
    expect(registry.get('wh-orange')?.ranges[0]?.toString()).toBe('线性代数');
    expect(registry.has('wh-blue')).toBe(false);
  });

  it('点击高亮文本弹出编辑态', () => {
    const { block } = mount();
    fireEvent.click(block);
    expect(screen.getByRole('toolbar', { name: 'Edit highlight' })).toBeTruthy();
  });

  it('点击非高亮处收起编辑态', () => {
    const { block } = mount();
    fireEvent.click(block);
    caretTarget = null; // 落点不在任何高亮区间内
    fireEvent.click(block);
    expect(screen.queryByRole('toolbar', { name: 'Edit highlight' })).toBeNull();
  });

  it('编辑态内点色点触发改色——浮层自己的点击不得被命中监听吞掉', () => {
    const { block, onRecolor } = mount();
    fireEvent.click(block);

    const swatch = screen.getByRole('button', { name: 'Blue highlight' });
    // 浮层上的落点不在高亮区间内（真实情形亦然）。
    caretTarget = { node: swatch, offset: 0 };
    fireEvent.click(swatch);
    expect(onRecolor).toHaveBeenCalledWith('hl-1', 'blue');
  });

  it('浮层内部的点击不得被命中监听判为「点在高亮外」而收起浮层', () => {
    const { block } = mount();
    fireEvent.click(block);
    const bar = screen.getByRole('toolbar', { name: 'Edit highlight' });

    // 浮层自身区域的落点必然不在高亮区间内；命中监听若照常处理就会把浮层拆掉，
    // 真实浏览器里这会在 React 派发 onClick 之前发生，按钮从此永不响应。
    caretTarget = { node: bar, offset: 0 };
    fireEvent.click(bar);
    expect(screen.queryByRole('toolbar', { name: 'Edit highlight' })).not.toBeNull();
  });

  it('编辑态内点删除触发删除', () => {
    const { block, onRemove } = mount();
    fireEvent.click(block);

    const del = screen.getByRole('button', { name: 'Remove highlight' });
    caretTarget = { node: del, offset: 0 };
    fireEvent.click(del);
    expect(onRemove).toHaveBeenCalledWith('hl-1');
  });
});
