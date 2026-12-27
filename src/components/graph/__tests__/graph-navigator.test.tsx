// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import cytoscape from 'cytoscape';
import { GraphNavigator } from '../graph-navigator';
import { FullscreenGraph } from '../fullscreen-graph';

vi.mock('../graph-labels', () => ({ GraphLabels: () => null }));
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
it('点按全屏图谱的清空按钮不先移走焦点，保留结果区且不导航', () => {
  const { cy, tap } = setup();
  try {
    const input = screen.getByRole<HTMLInputElement>('combobox');
    act(() => input.focus());
    fireEvent.change(input, { target: { value: 'other' } });
    const clear = screen.getByRole('button', { name: 'Clear node search' });
    // 未阻止浏览器的默认行为时，输入框会在 click 前失焦并收起浮层。
    if (fireEvent.mouseDown(clear)) act(() => input.blur());
    expect(document.activeElement).toBe(input);
    fireEvent.click(clear);
    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);
    expect(screen.getAllByRole('option')).toHaveLength(nodes.length);
    expect(tap).not.toHaveBeenCalled();
  } finally {
    cy.destroy();
  }
});

it.each([false, true])('选择节点后仅在软键盘压缩视口时释放输入焦点（缩短 %s）', (reduced) => {
  const { cy, tap, close } = setup();
  if (reduced) document.documentElement.dataset.viewportReduced = 'overlay';
  try {
    const field = screen.getByRole('combobox');
    act(() => field.focus());
    fireEvent.change(field, { target: { value: 'other' } });
    fireEvent.click(screen.getByRole('option'));
    expect(tap).toHaveBeenLastCalledWith('other');
    expect(document.activeElement === field).toBe(!reduced);
    expect(close).not.toHaveBeenCalled();
  } finally {
    delete document.documentElement.dataset.viewportReduced;
    cy.destroy();
  }
});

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

it('同名选中的预览和关联读屏名均带 slug，唯一标题不重复', () => {
  const { cy, tree, close } = setup();
  const preview = () => within(screen.getByRole('region', { name: 'Page preview' }));
  expect(preview().getByText('a')).toBeTruthy();
  expect(preview().getByRole('button', { name: 'Explore Attention · b' })).toBeTruthy();
  tree.rerender(
    <GraphNavigator cy={cy} selected="intro" subjectSlug="scope" mastery={false} onClose={close} />,
  );
  expect(preview().getAllByText('intro')).toHaveLength(1);
  cy.destroy();
});

it('同名节点切换到掌握度仍可核对具体页面身份', async () => {
  const { cy, tree, close } = setup();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ mastery: { state: 'unknown', confidence: 'none', recent: [] } })),
  );
  try {
    const panel = (slug: string) => (
      <FullscreenGraph
        cy={cy}
        currentSlug="a"
        selectedSlug={slug}
        fullscreenRef={{ current: null }}
        graphRef={{ current: cy }}
        mode="mastery"
        masteryDist={null}
        masteryError={null}
        onCloseInspector={close}
        onRecenter={close}
        onModeChange={vi.fn()}
        onClose={close}
        hasCurrent
        stats={{ nodes: 4, edges: 3, orphans: 1 }}
      />
    );
    tree.rerender(panel('b'));
    const evidence = () => within(screen.getByLabelText('Mastery evidence'));
    await evidence().findByText('No evidence recorded for this page yet.');
    expect(evidence().getByText('Attention')).toBeTruthy();
    expect(evidence().getByText('b')).toBeTruthy();
    expect(evidence().getByRole('link').getAttribute('href')).toMatch(/^\/wiki\/b(?:\?|$)/);
    tree.rerender(panel('intro'));
    await evidence().findByText('No evidence recorded for this page yet.');
    expect(evidence().getAllByText('intro')).toHaveLength(1);
    expect(evidence().queryByText('b')).toBeNull();
  } finally {
    tree.unmount();
    cy.destroy();
    vi.unstubAllGlobals();
  }
});
