// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { Core } from 'cytoscape';
import { GraphLabels } from '../graph-labels';

it('标题定位独立于按钮 transform 过渡，退出全图恢复原生标签', () => {
  const nodes = Object.assign([{
    id: () => 'one', data: () => 'One', renderedPosition: () => ({ x: 120, y: 90 }),
    renderedOuterWidth: () => 30, hasClass: () => false,
  }], { addClass: vi.fn(), removeClass: vi.fn() });
  const cy = { nodes: () => nodes, destroyed: () => false, on: vi.fn(), off: vi.fn(), resize: vi.fn(), fit: vi.fn(), zoom: () => 1 };
  const size = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 600));
  try {
    const view = render(<div role="dialog"><GraphLabels cy={cy as unknown as Core} /></div>);
    // 首次显示导航和图例会缩小可用画布。必须先丢弃旧容器尺寸，再适配节点。
    expect(cy.resize).toHaveBeenCalledOnce();
    expect(cy.resize.mock.invocationCallOrder[0]).toBeLessThan(cy.fit.mock.invocationCallOrder[0]);
    const button = screen.getByRole('button', { name: 'One' });
    expect(button.style.translate).toBe('100px 110px');
    expect(button.style.transform).toBe('');
    view.unmount();
    expect(nodes.removeClass).toHaveBeenCalledWith('fullscreen-title');
  } finally { size.mockRestore(); }
});
