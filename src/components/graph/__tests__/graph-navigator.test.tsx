// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import cytoscape from 'cytoscape';
import { GraphNavigator } from '../graph-navigator';
import { buildGraphElements } from '../graph-data';

const nodes = ['intro', 'a', 'b', 'other'].map((id) => ({
  id,
  label: id === 'a' || id === 'b' ? 'Attention' : id,
  summary: 'Real summary ' + id,
  tags: ['Layer'],
  linkCount: 0,
}));
function setup() {
  const { elements } = buildGraphElements({
    nodes,
    edges: [
      { source: 'a', target: 'b' },
      { source: 'b', target: 'a' },
      { source: 'a', target: 'intro' },
    ],
  });
  const cy = cytoscape({ headless: true, elements });
  const tap = vi.fn();
  cy.on('tap', 'node', (e) => tap(e.target.id()));
  const center = vi.spyOn(cy, 'center');
  const close = vi.fn();
  const tree = render(
    <GraphNavigator cy={cy} selected="a" subjectSlug="scope" mastery={false} onClose={close} />,
  );
  return { cy, tap, close, tree, center };
}
afterEach(cleanup);
it('全屏检索按同名节点身份切换，键盘定位只聚焦，不打开文章，Esc 先清搜索', () => {
  const { tap, close, center, cy } = setup();
  const field = screen.getByRole('combobox', { name: 'Find a node' });
  fireEvent.change(field, { target: { value: 'attention' } });
  const options = screen.getAllByRole('option');
  expect(options).toHaveLength(2);
  expect(options[1].textContent).toContain('b');
  fireEvent.keyDown(field, { key: 'ArrowDown' });
  fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
  expect(tap).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(tap).toHaveBeenLastCalledWith('b');
  expect(center).toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: 'not there' } });
  expect(screen.getByText('No matching nodes')).toBeTruthy();
  expect(fireEvent.keyDown(field, { key: 'Escape' })).toBe(false);
  expect((field as HTMLInputElement).value).toBe('');
  cy.destroy();
});
it('结构面板显示真实摘要及去重邻居，切换关联只定位，明确打开才关闭，掌握度面板不重复展示', () => {
  const { cy, tap, close, tree } = setup();
  const preview = screen.getByRole('region', { name: 'Page preview' });
  expect(within(preview).getByText('Real summary a')).toBeTruthy();
  expect(within(preview).getAllByRole('button')).toHaveLength(2);
  fireEvent.click(within(preview).getByRole('button', { name: /Explore Attention/ }));
  expect(tap).toHaveBeenLastCalledWith('b');
  const link = screen.getByRole('link', { name: 'Open page' });
  expect(link.getAttribute('href')).toBe('/wiki/a?s=scope');
  link.addEventListener('click', (e) => e.preventDefault());
  fireEvent.click(link, { metaKey: true });
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(link);
  expect(close).toHaveBeenCalledOnce();
  tree.rerender(<GraphNavigator cy={cy} selected="b" subjectSlug="scope" mastery onClose={close} />);
  expect(screen.queryByRole('region', { name: 'Page preview' })).toBeNull();
  expect(screen.getByRole('combobox', { name: 'Find a node' })).toBeTruthy();
  cy.destroy();
});
