// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PageActions } from '@/components/wiki/page-actions';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: React.ComponentProps<'a'>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

afterEach(cleanup);

/**
 * 动作条贴着正文右缘。`.tip::after` 气泡是 nowrap、居中绝对定位、opacity 0 的伪元素，
 * 透明但仍计入滚动宽度：最右侧控件的居中气泡会伸出正文右内边距，让 main 可横滚
 * （1024 宽实测 6px）。贴右缘的控件必须用向左生长的 `tip-br`（见 globals.css 注释）。
 */
describe('PageActions 气泡方向', () => {
  it('有来源时最右侧的「来源」按钮用 tip-br，不得居中', () => {
    const { container } = render(
      <PageActions editHref="/edit" sourceCount={5} splitOn={false} onToggleSplit={() => {}} />,
    );
    const tips = Array.from(container.querySelectorAll('.tip'));
    expect(tips).toHaveLength(2);
    const last = tips.at(-1)!;
    expect(last.classList.contains('tip-br')).toBe(true);
    expect(last.classList.contains('tip-b')).toBe(false);
  });

  it('无来源时唯一的「编辑」链接就是最右侧控件，同样用 tip-br', () => {
    const { container } = render(
      <PageActions editHref="/edit" sourceCount={0} splitOn={false} onToggleSplit={() => {}} />,
    );
    const tips = Array.from(container.querySelectorAll('.tip'));
    expect(tips).toHaveLength(1);
    expect(tips[0].classList.contains('tip-br')).toBe(true);
  });
});
