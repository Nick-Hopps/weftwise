// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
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
  return render(
    <ExplainCardView card={card} onPatch={vi.fn(noop)} onRemove={vi.fn(noop)} />,
  );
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
      <ExplainCardView
        card={{ ...baseCard, collapsed: true }}
        onPatch={vi.fn(noop)}
        onRemove={vi.fn(noop)}
      />,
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
