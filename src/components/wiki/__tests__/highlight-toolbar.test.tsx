// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SelectionInfo } from '@/hooks/use-text-selection';
import { HIGHLIGHT_QUOTE_MAX, type PageHighlight } from '@/lib/contracts';

const mockSelection = vi.hoisted(() => ({ current: null as SelectionInfo | null }));
vi.mock('@/hooks/use-text-selection', () => ({
  useTextSelection: () => mockSelection.current,
}));

import { SelectionAskButton } from '@/components/wiki/selection-ask-button';
import { useUIStore } from '@/stores/ui-store';
import { HighlightEditPopover } from '@/components/wiki/highlight-edit-popover';

const rect = { top: 200, left: 100, width: 80, height: 20 };

function selectionInfo(over: Partial<SelectionInfo> = {}): SelectionInfo {
  return {
    text: 'TBN 基',
    section: '章节一',
    rect,
    endRect: rect,
    blockStart: 10,
    blockEnd: 42,
    singleBlock: true,
    rangeText: 'TBN 基',
    occurrence: 1,
    ...over,
  };
}

const containerRef = { current: document.createElement('div') };

afterEach(cleanup);
beforeEach(() => {
  window.localStorage.clear();
  mockSelection.current = selectionInfo();
});

describe('选区浮层的高亮色点', () => {
  it('渲染四个色点，点击回传选中色与块内坐标', () => {
    const onHighlight = vi.fn();
    render(<SelectionAskButton containerRef={containerRef} onHighlight={onHighlight} />);

    fireEvent.click(screen.getByRole('button', { name: 'Highlight colors' }));
    const swatches = screen.getAllByRole('button', { name: / highlight$/i });
    expect(swatches).toHaveLength(4);

    fireEvent.click(screen.getByRole('button', { name: 'Blue highlight' }));
    expect(onHighlight).toHaveBeenCalledWith({
      quote: 'TBN 基',
      section: '章节一',
      blockStart: 10,
      blockEnd: 42,
      occurrence: 1,
      color: 'blue',
    });
  });

  it('跨块选区时色点禁用且不回调', () => {
    mockSelection.current = selectionInfo({ singleBlock: false, rangeText: null, occurrence: null });
    const onHighlight = vi.fn();
    render(<SelectionAskButton containerRef={containerRef} onHighlight={onHighlight} />);

    const swatch = screen.getByRole('button', { name: 'Highlight' });
    expect((swatch as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(swatch);
    expect(onHighlight).not.toHaveBeenCalled();
  });

  it('块内坐标算不出（含公式等非文本内容）时同样禁用', () => {
    mockSelection.current = selectionInfo({ occurrence: null, rangeText: null });
    render(<SelectionAskButton containerRef={containerRef} onHighlight={vi.fn()} />);
    expect((screen.getByRole('button', { name: 'Highlight colors' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('超长选区（超过 quote 上限）禁用色点', () => {
    const long = 'x'.repeat(HIGHLIGHT_QUOTE_MAX + 1);
    mockSelection.current = selectionInfo({ text: long, rangeText: long });
    const onHighlight = vi.fn();
    render(<SelectionAskButton containerRef={containerRef} onHighlight={onHighlight} />);

    const swatch = screen.getByRole('button', { name: 'Highlight' });
    expect((swatch as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(swatch);
    expect(onHighlight).not.toHaveBeenCalled();
  });

  it('创建态不渲染 aria-pressed（四个色点不是切换组）', () => {
    render(<SelectionAskButton containerRef={containerRef} onHighlight={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Highlight colors' }));
    expect(screen.getByRole('button', { name: 'Orange highlight' }).hasAttribute('aria-pressed')).toBe(false);
  });

  it('未传 onHighlight 时不渲染色点（沿用能力显式授予）', () => {
    render(<SelectionAskButton containerRef={containerRef} />);
    expect(screen.queryByRole('button', { name: /highlight$/i })).toBeNull();
  });
});

const highlight: PageHighlight = {
  id: 'hl-1',
  subjectId: 's1',
  pageSlug: 'page',
  color: 'yellow',
  anchor: {
    start: 0, end: 10, markdown: '原文段落', prefix: '', suffix: '',
    quote: '原文', section: null, occurrence: 0,
  },
  createdAt: '2026-09-04T00:00:00.000Z',
  updatedAt: '2026-09-04T00:00:00.000Z',
};

describe('高亮编辑浮层', () => {
  it('当前色标记为选中态', () => {
    render(
      <HighlightEditPopover
        highlight={highlight}
        point={{ x: 100, y: 200 }}
        onRecolor={vi.fn()}
        onDelete={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Yellow highlight' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Blue highlight' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('点其它色调 onRecolor；点删除直接调 onDelete（不二次确认）', () => {
    const onRecolor = vi.fn();
    const onDelete = vi.fn();
    render(
      <HighlightEditPopover
        highlight={highlight}
        point={{ x: 100, y: 200 }}
        onRecolor={onRecolor}
        onDelete={onDelete}
        onDismiss={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Orange highlight' }));
    expect(onRecolor).toHaveBeenCalledWith('orange');

    fireEvent.click(screen.getByRole('button', { name: 'Remove highlight' }));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it('提供问 AI、深入解释、复制三个动作并回传对应回调', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      const onAsk = vi.fn();
      const onExplain = vi.fn();
      render(
        <HighlightEditPopover
          highlight={highlight}
          point={{ x: 100, y: 200 }}
          onRecolor={vi.fn()}
          onDelete={vi.fn()}
          onDismiss={vi.fn()}
          onAsk={onAsk}
          onExplain={onExplain}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Ask AI' }));
      expect(onAsk).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', { name: 'Explain deeply' }));
      expect(onExplain).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', { name: 'Copy highlight text' }));
      await screen.findByRole('button', { name: 'Copied' });
      expect(writeText).toHaveBeenCalledWith('原文');
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('本页正在生成解释卡时禁用深入解释并给出提示', () => {
    const onExplain = vi.fn();
    render(
      <HighlightEditPopover
        highlight={highlight}
        point={{ x: 100, y: 200 }}
        onRecolor={vi.fn()}
        onDelete={vi.fn()}
        onDismiss={vi.fn()}
        onExplain={onExplain}
        explaining
      />,
    );
    const button = screen.getByRole('button', { name: 'Explain deeply' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe('An explanation is being generated on this page. Try again shortly.');
    fireEvent.click(button);
    expect(onExplain).not.toHaveBeenCalled();
  });

  it('未提供问 AI 或解释回调时不渲染对应动作', () => {
    render(
      <HighlightEditPopover
        highlight={highlight}
        point={{ x: 100, y: 200 }}
        onRecolor={vi.fn()}
        onDelete={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Ask AI' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Explain deeply' })).toBeNull();
  });

  it('键盘可进入浮层、方向键与 Home/End 移动，Tab 首尾循环', () => {
    render(
      <HighlightEditPopover
        highlight={highlight}
        point={{ x: 100, y: 200 }}
        onRecolor={vi.fn()}
        onDelete={vi.fn()}
        onDismiss={vi.fn()}
        onAsk={vi.fn()}
        onExplain={vi.fn()}
      />,
    );
    const buttons = Array.from(screen.getByRole('toolbar').querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    expect(buttons.length).toBeGreaterThan(4);
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(buttons[1]);
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement).toBe(buttons[buttons.length - 1]);
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(buttons[buttons.length - 1]);
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(buttons[buttons.length - 1]);
  });

  it('Esc 收起', () => {
    const onDismiss = vi.fn();
    render(
      <HighlightEditPopover
        highlight={highlight}
        point={{ x: 100, y: 200 }}
        onRecolor={vi.fn()}
        onDelete={vi.fn()}
        onDismiss={onDismiss}
      />,
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onDismiss).toHaveBeenCalled();
  });
});

it('取消选区后工具条先失活再退场，下一次选区使用新坐标', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('TransitionEvent', Event);
  try {
    const makeView = () => <SelectionAskButton containerRef={containerRef} onHighlight={vi.fn()} />;
    const tree = render(makeView());
    const blue = screen.getByRole('button', { name: 'Highlight' });
    mockSelection.current = null;
    tree.rerender(makeView());
    expect(blue.isConnected).toBe(true);
    expect(blue.closest('[inert]')).toBeTruthy();
    mockSelection.current = selectionInfo({ rect: { ...rect, left: 30 } });
    tree.rerender(makeView());
    expect(screen.getByRole('toolbar')?.getAttribute('style'))
      .toContain('left: 70px');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('重新挂载工具栏后可直接沿用上次的颜色，选择颜色只创建一次高亮', () => {
  const onHighlight = vi.fn();
  const makeView = () => <SelectionAskButton containerRef={containerRef} onHighlight={onHighlight} />;
  const view = render(makeView());
  expect(screen.queryByRole('button', { name: 'Blue highlight' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Highlight colors' }));
  fireEvent.click(screen.getByRole('button', { name: 'Blue highlight' }));
  expect(onHighlight).toHaveBeenCalledTimes(1);
  view.unmount();
  render(makeView());
  fireEvent.click(screen.getByRole('button', { name: 'Highlight' }));
  expect(onHighlight).toHaveBeenLastCalledWith(expect.objectContaining({ color: 'blue', occurrence: 1 }));
});

it('键盘进入工具栏并移动焦点，提问仍传入完整块范围与末行位置', () => {
  const onExplain = vi.fn();
  render(<SelectionAskButton containerRef={containerRef} onExplain={onExplain} />);
  fireEvent.keyDown(document, { key: 'Tab' });
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Explain deeply' }));
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Ask AI' }));
  fireEvent.click(document.activeElement!);
  expect(useUIStore.getState().pendingChatReference?.selection).toEqual({
    quote: 'TBN 基',
    section: '章节一',
    blockStart: 10,
    blockEnd: 42,
  });
  expect(useUIStore.getState().askAiAnchor).toEqual({ x: 180, y: 220 });
  expect(onExplain).not.toHaveBeenCalled();
});

it('复制使用全文，顶部和左边缘处翻转、限位', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  const entire = 'abc'.repeat(2000);
  const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(300);
  const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(40);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    mockSelection.current = selectionInfo({ copyText: entire, rect: { ...rect, left: 1, top: 4 } });
    render(<SelectionAskButton containerRef={containerRef} />);
    const toolbar = screen.getByRole('toolbar');
    expect(parseFloat(toolbar.style.top)).toBeGreaterThanOrEqual(24);
    expect(parseFloat(toolbar.style.left)).toBeGreaterThanOrEqual(158);
    fireEvent.click(screen.getByRole('button', { name: 'Copy selection' }));
    await screen.findByRole('button', { name: 'Copied' });
    expect(writeText).toHaveBeenCalledWith(entire);
  } finally {
    width.mockRestore();
    height.mockRestore();
    Reflect.deleteProperty(navigator, 'clipboard');
  }
});

it('有来源时划词可直接查找原文，传递实际选文而非截断提示', () => {
  const compare = vi.fn();
  mockSelection.current = selectionInfo({ text: 'A…', copyText: 'A longer quotation' });
  render(<SelectionAskButton containerRef={containerRef} onCompare={compare} />);
  fireEvent.click(screen.getByRole('button', { name: 'Find selection in sources' }));
  expect(compare).toHaveBeenCalledWith('A longer quotation');
});

it.each(['Ask AI', 'Explain deeply', 'Highlight'])('正文操作 %s 沿用选取时原始正文版本', (name) => {
  const onExplain = vi.fn(), onHighlight = vi.fn();
  const sourceVersion = 'a'.repeat(64);
  render(<SelectionAskButton containerRef={containerRef} onExplain={onExplain} onHighlight={onHighlight} sourceVersion={sourceVersion} />);
  fireEvent.click(screen.getByRole('button', { name }));
  const selection = name === 'Ask AI' ? useUIStore.getState().pendingChatReference?.selection
    : (name === 'Highlight' ? onHighlight : onExplain).mock.calls[0][0];
  expect(selection).toMatchObject({ sourceVersion, blockStart: 10, blockEnd: 42 });
});
