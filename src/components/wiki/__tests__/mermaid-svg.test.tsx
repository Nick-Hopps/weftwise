// @vitest-environment jsdom
import mermaid from 'mermaid';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MermaidSvg } from '../mermaid-svg';
import { MermaidPreview } from '../mermaid-preview';

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async (id: string) => ({ svg: `<svg id="${id}" viewBox="0 0 1110 57" style="max-width:1110px;width:100%"></svg>` })),
  },
}));

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove('dark');
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('预览中从链接内按下保留点击与拖动，普通图形仍由视口捕获', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.mocked(mermaid.render).mockResolvedValueOnce({
    svg: '<svg viewBox="0 0 300 200"><a xlink:href="#next"><g><rect /></g></a><circle /></svg>',
    diagramType: 'flowchart',
  });
  render(<MermaidPreview open code="graph TD; Link-->Other" onClose={vi.fn()} />);
  const svg = await screen.findByRole('img');
  const pane = svg.closest<HTMLElement>('.cursor-grab')!;
  pane.setPointerCapture = vi.fn();
  pane.hasPointerCapture = () => true;
  pane.releasePointerCapture = vi.fn();
  const pointer = (target: EventTarget, type: string, clientY: number) =>
    target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientY }), { pointerId: 5 }));
  pointer(svg.querySelector('a rect')!, 'pointerdown', 110);
  expect(pane.setPointerCapture).not.toHaveBeenCalled();
  pointer(window, 'pointermove', 85);
  pointer(window, 'pointerup', 85);
  expect(pane.scrollTop).toBe(25);
  pointer(svg.querySelector('circle')!, 'pointerdown', 105);
  expect(pane.setPointerCapture).toHaveBeenCalledWith(5);
  pointer(window, 'pointerup', 105);
  expect(pane.releasePointerCapture).toHaveBeenCalledWith(5);
});

it('仅放大预览解除 Mermaid 自带的内联宽度上限，实际图宽跟随缩放', async () => {
  const view = render(<MermaidSvg code="graph LR; A-->B" ariaLabel="flow" naturalSize scale={2} />);
  const svg = await screen.findByRole('img');
  expect(svg.style.width).toBe('2220px');
  expect(svg.style.maxWidth).toBe('none');
  view.rerender(<MermaidSvg code="graph LR; A-->B" ariaLabel="flow" naturalSize scale={1.25} />);
  await waitFor(() => expect(svg.style.width).toBe('1388px'));
  view.rerender(<MermaidSvg code="graph LR; A-->B" ariaLabel="flow" />);
  await waitFor(() => expect(screen.getByRole('img').style.maxWidth).toBe('1110px'));
});

it('正文接近视口后才绘图，离开不卸载；预览立即复用但各自拥有独立 ID', async () => {
  let intersect!: (visible: boolean) => void;
  const observe = vi.fn();
  const disconnect = vi.fn();
  vi.stubGlobal('IntersectionObserver', class {
    constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
      intersect = (visible) => cb([{ isIntersecting: visible }]);
    }
    observe = observe;
    disconnect = disconnect;
  });
  const code = 'graph LR; Near-->View';
  render(<MermaidSvg code={code} ariaLabel="inline" />);
  await act(async () => {});
  expect(observe).toHaveBeenCalledOnce();
  act(() => intersect(false));
  expect(mermaid.render).not.toHaveBeenCalled();
  act(() => intersect(true));
  const inline = await screen.findByRole('img', { name: 'inline' });
  expect(disconnect).toHaveBeenCalled();
  act(() => intersect(false));
  render(<MermaidSvg code={code} ariaLabel="preview" eager />);
  const preview = await screen.findByRole('img', { name: 'preview' });
  expect(inline.isConnected).toBe(true);
  expect(preview.id).not.toBe(inline.id);
  expect(mermaid.render).toHaveBeenCalledOnce();
});

it('暗色首绘只调用一次，切换主题分开缓存，回切复用', async () => {
  document.documentElement.classList.add('dark');
  render(<MermaidSvg code="graph TD; Night-->Day" ariaLabel="theme" />);
  await act(async () => {});
  expect(mermaid.render).toHaveBeenCalledOnce();
  await screen.findByRole('img');
  expect(mermaid.initialize).toHaveBeenCalledWith(expect.objectContaining({
    themeVariables: expect.objectContaining({ background: '#1c1b19' }),
  }));
  await act(async () => { document.documentElement.classList.remove('dark'); });
  await waitFor(() => expect(mermaid.render).toHaveBeenCalledTimes(2));
  await act(async () => { document.documentElement.classList.add('dark'); });
  expect(mermaid.render).toHaveBeenCalledTimes(2);
});

it('暗色绘制失败后回切，亮色缓存恢复图表和就绪状态', async () => {
  const code = 'graph LR; Restore-->Cached';
  const ready = vi.fn();
  render(<MermaidSvg code={code} ariaLabel="restore" onReadyChange={ready} />);
  await screen.findByRole('img', { name: 'restore' });
  vi.mocked(mermaid.render).mockRejectedValueOnce(new Error('render failed'));
  await act(async () => { document.documentElement.classList.add('dark'); });
  expect((await screen.findByText(code)).tagName).toBe('PRE');
  expect(ready).toHaveBeenLastCalledWith(false);
  await act(async () => { document.documentElement.classList.remove('dark'); });
  const restored = await screen.findByRole('img', { name: 'restore' });
  expect(restored.parentElement?.getAttribute('aria-busy')).toBe('false');
  expect(ready).toHaveBeenLastCalledWith(true);
  expect(mermaid.render).toHaveBeenCalledTimes(2);
});

it('超出字符串预算的图仍完整展示，卸载后不缓存', async () => {
  const code = 'graph TD; Large-->Diagram';
  const svg = '<svg><title>Large</title></svg>' + ' '.repeat(2 * 1024 * 1024);
  vi.mocked(mermaid.render).mockResolvedValueOnce({ svg, diagramType: 'flowchart' });
  const view = render(<MermaidSvg code={code} ariaLabel="large" />);
  const first = await screen.findByRole('img', { name: 'large' });
  expect(first.querySelector('title')?.textContent).toBe('Large');
  view.unmount();
  render(<MermaidSvg code={code} ariaLabel="again" />);
  await screen.findByRole('img', { name: 'again' });
  expect(mermaid.render).toHaveBeenCalledTimes(2);
});
