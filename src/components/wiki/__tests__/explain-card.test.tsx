// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { useUIStore } from '@/stores/ui-store';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExplainCardView } from '@/components/wiki/explain-card';
import type { ExplainCard } from '@/lib/contracts';

// 展开/收起过渡的核心前提是：收起时正文**留在 DOM 里**由容器裁剪高度，
// 而不是卸载——卸载了就没有可动画的起点/终点。这组测试锁住这个结构约束。

const baseCard: ExplainCard = {
  id: 'card-1',
  subjectId: 'subj-1',
  pageSlug: 'page',
  anchor: {
    start: 0,
    end: 10,
    markdown: '原文段落',
    prefix: '',
    suffix: '',
    quote: '原文段落',
    section: null,
  },
  quote: '原文段落',
  section: null,
  contentMd: '这里是深入解释的正文。',
  status: 'ready',
  collapsed: false,
  createdAt: '2026-09-03T00:00:00.000Z',
  updatedAt: '2026-09-03T00:00:00.000Z',
};

const noop = async () => {};

function renderCard(card: ExplainCard) {
  return render(<ExplainCardView card={card} onPatch={vi.fn(noop)} onRemove={vi.fn(noop)} />);
}

const body = () => document.querySelector('[data-explain-card-body]');

afterEach(cleanup);

describe('ExplainCardView 展开/收起过渡', () => {
  it('展开态：正文可见，容器处于 1fr 终态且不对 AT 隐藏', () => {
    renderCard(baseCard);
    const el = body();
    expect(el).not.toBeNull();
    expect(el!.className).toContain('grid-rows-[1fr]');
    expect(el!.getAttribute('aria-hidden')).toBe('false');
    expect(el!.textContent).toContain('这里是深入解释的正文。');
  });

  it('从展开切到收起：正文仍挂载（可动画），容器切到 0fr 并对 AT 隐藏', () => {
    const { rerender } = renderCard(baseCard);
    expect(body()!.textContent).toContain('这里是深入解释的正文。');

    rerender(
      <ExplainCardView card={{ ...baseCard, collapsed: true }} onPatch={vi.fn(noop)} onRemove={vi.fn(noop)} />,
    );

    const el = body();
    expect(el!.className).toContain('grid-rows-[0fr]');
    expect(el!.getAttribute('aria-hidden')).toBe('true');
    // 关键：没有被卸载，否则 grid-template-rows 过渡没有内容可收缩。
    expect(el!.textContent).toContain('这里是深入解释的正文。');
  });

  it('初始即收起：正文不预渲染，首次展开前不付出 markdown 渲染成本', () => {
    renderCard({ ...baseCard, collapsed: true });
    const el = body();
    expect(el!.className).toContain('grid-rows-[0fr]');
    expect(el!.textContent).not.toContain('这里是深入解释的正文。');
  });

  it('流式态：强制展开，正文显示增量文本', () => {
    render(
      <ExplainCardView
        card={{ ...baseCard, collapsed: true, status: 'generating' }}
        streamingText="增量文本"
        onPatch={vi.fn(noop)}
        onRemove={vi.fn(noop)}
      />,
    );
    const el = body();
    expect(el!.className).toContain('grid-rows-[1fr]');
    expect(el!.textContent).toContain('增量文本');
    expect(screen.getByRole('button', { expanded: true })).toBeDefined();
  });
});

describe('ExplainCardView 头部在窄容器内不撑宽页面', () => {
  // flex 子项默认 min-width:auto，引文 span 的 truncate 只在按钮允许收缩时才生效；
  // 否则 390 宽视口下头部整行顶出正文（实测 main 横向溢出 83px）。
  it('折叠按钮与引文都允许收缩', () => {
    renderCard({ ...baseCard, quote: '一段足够长的引文'.repeat(8) });
    const toggle = screen.getByRole('button', { expanded: true });
    expect(toggle.className).toContain('min-w-0');
    const quote = toggle.querySelector('span.truncate');
    expect(quote).not.toBeNull();
    expect(quote!.className).toContain('min-w-0');
  });
});

it('生成可停止，停止后在原卡重试，没有可并入正文的半成品', async () => {
  const stop = vi.fn(),
    retry = vi.fn(noop);
  const actions = { onPatch: noop, onRemove: noop, onMerge: noop, onStop: stop, onRetry: retry };
  const view = render(
    <ExplainCardView card={{ ...baseCard, status: 'generating' }} streamingText="部分" {...actions} />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Stop generating' }));
  expect(stop).toHaveBeenCalledOnce();
  expect(screen.queryByText('Merge into page')).toBeNull();
  view.rerender(
    <ExplainCardView card={{ ...baseCard, status: 'failed', contentMd: '' }} stopped {...actions} />,
  );
  expect(screen.getByText('Generation stopped')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(retry).toHaveBeenCalledWith(baseCard.id);
});

it('追问引用选中文字和解释，不伪造可直接用于改写的正文选区', () => {
  renderCard({ ...baseCard, quote: '长'.repeat(4100), section: '章节' });
  fireEvent.click(screen.getByRole('button', { name: 'Follow up' }));
  const ref = useUIStore.getState().pendingChatReference!;
  expect(useUIStore.getState().askAiOpen).toBe(true);
  expect(ref.section).toBe('章节');
  expect(ref.text).toContain('长长');
  expect(ref.text).toContain(baseCard.contentMd);
  expect(ref.text.length).toBeLessThanOrEqual(4001);
  expect(ref.selection).toBeUndefined();
});

it('单张折叠保存失败有可见反馈', async () => {
  render(
    <ExplainCardView
      card={baseCard}
      onPatch={vi.fn().mockRejectedValue(new Error('offline'))}
      onRemove={noop}
    />,
  );
  expect(screen.getByRole('button', { name: 'Follow up' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { expanded: true }));
  expect((await screen.findByRole('alert')).textContent).toContain('offline');
});

it('另一窗口完成重试后编辑仍用打开时的基准，保存冲突保留手写内容', async () => {
  const onPatch = vi.fn().mockRejectedValue(new Error('conflict'));
  const props = { onPatch, onRemove: noop };
  const view = render(<ExplainCardView card={{ ...baseCard, status: 'failed', contentMd: '' }} {...props} />);
  fireEvent.click(screen.getByTitle('Edit'));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'manual' } });
  view.rerender(<ExplainCardView card={baseCard} {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect((await screen.findByRole('alert')).textContent).toContain('conflict');
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('manual');
  expect(onPatch).toHaveBeenCalledWith(baseCard.id, {
    contentMd: 'manual',
    base: { status: 'failed', contentMd: '', pageSlug: baseCard.pageSlug },
  });
});

it('只有服务端确认已超时的非本地生成允许手动结束，点击不会直接发起重试', () => {
  const onPatch = vi.fn(noop);
  const onRetry = vi.fn(noop);
  const card = { ...baseCard, status: 'generating' as const };
  const props = { card, onPatch, onRetry, onRemove: noop };
  const view = render(<ExplainCardView {...props} />);
  expect(screen.queryByText('End stalled generation')).toBeNull();
  const old = { ...card, recoverable: true };
  view.rerender(<ExplainCardView {...props} card={old} streamingText="ongoing" onStop={noop} />);
  expect(screen.queryByText('End stalled generation')).toBeNull();
  view.rerender(<ExplainCardView {...props} card={old} />);
  fireEvent.click(screen.getByRole('button', { name: 'End stalled generation' }));
  expect(onPatch).toHaveBeenCalledWith(card.id, { releaseGeneration: card.updatedAt });
  expect(onRetry).not.toHaveBeenCalled();
});
