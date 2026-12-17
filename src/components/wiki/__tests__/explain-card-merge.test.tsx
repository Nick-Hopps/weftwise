// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExplainCardView } from '@/components/wiki/explain-card';
import type { ExplainCard } from '@/lib/contracts';

// 并入是终态：正文写入成功后卡片被删除，卡片上不再有「已并入正文」这类留存态。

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
  createdAt: '2026-09-04T00:00:00.000Z',
  updatedAt: '2026-09-04T00:00:00.000Z',
};

const noop = async () => {};
const mergeButton = () => screen.getByRole('button', { name: /merge/i });

afterEach(cleanup);

describe('ExplainCardView 并入正文', () => {
  it('确认文案明说卡片会被删除（并入即终态）', () => {
    render(
      <ExplainCardView card={baseCard} onPatch={vi.fn(noop)} onRemove={vi.fn(noop)} onMerge={vi.fn(noop)} />,
    );
    fireEvent.click(mergeButton());
    expect(mergeButton().textContent).toContain('Merge and remove card');
  });

  it('armed 后再点击才调用 onMerge', () => {
    const onMerge = vi.fn(noop);
    render(<ExplainCardView card={baseCard} onPatch={vi.fn(noop)} onRemove={vi.fn(noop)} onMerge={onMerge} />);
    fireEvent.click(mergeButton());
    expect(onMerge).not.toHaveBeenCalled();
    fireEvent.click(mergeButton());
    expect(onMerge).toHaveBeenCalledTimes(1);
    expect(onMerge).toHaveBeenCalledWith('card-1');
  });

  it('并入失败时错误可见，卡片留在原地（服务端也不会删卡）', async () => {
    const onMerge = vi.fn(async () => {
      throw new Error('锚点已失配');
    });
    render(<ExplainCardView card={baseCard} onPatch={vi.fn(noop)} onRemove={vi.fn(noop)} onMerge={onMerge} />);
    fireEvent.click(mergeButton());
    fireEvent.click(mergeButton());
    expect(await screen.findByText('锚点已失配')).toBeTruthy();
    expect(screen.getByTestId('explain-card-delete')).toBeTruthy();
  });
});

it('两次点击之间卡片更新后，先撤下对旧内容的确认', () => {
  const onMerge = vi.fn(noop);
  const show = (contentMd: string) => (
    <ExplainCardView
      card={{ ...baseCard, contentMd }}
      onPatch={vi.fn(noop)}
      onRemove={vi.fn(noop)}
      onMerge={onMerge}
    />
  );
  const view = render(show('初稿'));
  fireEvent.click(mergeButton());
  view.rerender(show('新版'));
  fireEvent.click(mergeButton());
  expect(onMerge).not.toHaveBeenCalled();
  fireEvent.click(mergeButton());
  expect(onMerge).toHaveBeenCalledOnce();
});
