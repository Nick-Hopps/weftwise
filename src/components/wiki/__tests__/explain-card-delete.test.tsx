// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExplainCardView } from '@/components/wiki/explain-card';
import type { ExplainCard } from '@/lib/contracts';

// 删除是不可撤销的物理删除（卡片 + 图片资产），与同卡「并入正文」一样走 armed 两步确认。

const baseCard: ExplainCard = {
  id: 'card-1',
  subjectId: 'subj-1',
  pageSlug: 'page',
  anchor: { start: 0, end: 10, markdown: '原文段落', prefix: '', suffix: '', quote: '原文段落', section: null },
  quote: '原文段落',
  section: null,
  contentMd: '这里是深入解释的正文。',
  status: 'ready',
  collapsed: false,
  createdAt: '2026-09-03T00:00:00.000Z',
  updatedAt: '2026-09-03T00:00:00.000Z',
};

const noop = async () => {};
const deleteButton = () => screen.getByTestId('explain-card-delete');

afterEach(cleanup);

describe('ExplainCardView 删除两步确认', () => {
  it('第一次点击只 arm、不调用 onRemove，并显式提示确认', () => {
    const onRemove = vi.fn(noop);
    render(<ExplainCardView card={baseCard} onPatch={vi.fn(noop)} onRemove={onRemove} />);
    fireEvent.click(deleteButton());
    expect(onRemove).not.toHaveBeenCalled();
    expect(deleteButton().textContent).toContain('Confirm delete');
  });

  it('armed 后再点击才真正删除', () => {
    const onRemove = vi.fn(noop);
    render(<ExplainCardView card={baseCard} onPatch={vi.fn(noop)} onRemove={onRemove} />);
    fireEvent.click(deleteButton());
    fireEvent.click(deleteButton());
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledWith('card-1');
  });

  it('armed 后失焦复位，再点击回到 arm 而非删除', () => {
    const onRemove = vi.fn(noop);
    render(<ExplainCardView card={baseCard} onPatch={vi.fn(noop)} onRemove={onRemove} />);
    fireEvent.click(deleteButton());
    fireEvent.blur(deleteButton());
    expect(deleteButton().textContent).not.toContain('Confirm delete');
    fireEvent.click(deleteButton());
    expect(onRemove).not.toHaveBeenCalled();
  });
});
