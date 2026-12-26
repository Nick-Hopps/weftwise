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
    const mutations = new MutationObserver(() => {});
    mutations.observe(button, { attributes: true });
    const draw = cy.on.mock.calls.find(([event]) => event === 'render')![1];
    draw();
    expect(mutations.takeRecords().map(record => record.attributeName)).toEqual([]);
    nodes[0].renderedPosition = () => ({ x: 160, y: 90 });
    draw();
    expect(button.style.translate).toBe('140px 110px');
    expect(mutations.takeRecords().map(record => record.attributeName)).toEqual(['style']);
    nodes[0].renderedPosition = () => ({ x: -50, y: 90 });
    draw();
    expect(button.hidden).toBe(true);
    mutations.takeRecords();
    draw();
    expect(mutations.takeRecords().map(record => record.attributeName)).toEqual([]);
    mutations.disconnect();
    view.unmount();
    expect(nodes.removeClass).toHaveBeenCalledWith('fullscreen-title');
  } finally { size.mockRestore(); }
});
