// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderMarkdown } from '@/lib/markdown-client';
import { visibleTextOf, type TextScanNode } from '@/lib/selection-text';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const options = {
  interactive: { pageSlug: 'page', subjectSlug: 'general' },
  math: true,
  selectionBlocks: true,
};
const text =
  '~~~ts\nconst n = 1;\n~~~\n\n$$\nx^2+1\n$$\n\nBefore $z$ after\n\n![Weights](/api/assets/general/weights.png)';

it('只为阅读上下文增强媒体，复制保留代码换行与公式原文，按钮不进入高亮文本投影', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const view = render(renderMarkdown(text, undefined, options));
  expect(view.container.querySelector('[data-language="ts"]')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
  const copies = screen.getAllByRole('button', { name: 'Copy LaTeX' });
  expect(copies).toHaveLength(2);
  copies.forEach((button) => fireEvent.click(button));
  await waitFor(() => expect(writeText.mock.calls).toEqual([['const n = 1;\n'], ['x^2+1'], ['z']]));
  const para = view.container.querySelector('p')!;
  expect(visibleTextOf(para as unknown as TextScanNode)).toBe('Before z after');
  view.rerender(renderMarkdown(text, undefined, { math: true, selectionBlocks: true }));
  expect(screen.queryByRole('button')).toBeNull();
});

it('图片可用键盘放大、调整、复位、退出并恢复焦点，原图仍用 2x 地址', async () => {
  render(renderMarkdown(text, undefined, options));
  const open = screen.getByRole('button', { name: /Enlarge image/ });
  expect(open.querySelector('img')?.getAttribute('srcset')).toContain('weights.png 2x');
  open.focus();
  fireEvent.click(open);
  expect(await screen.findByRole('dialog')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  expect(screen.getByText('125%')).toBeTruthy();
  fireEvent.click(screen.getAllByRole('button', { name: 'Reset zoom' })[0]);
  expect(screen.getByText('100%')).toBeTruthy();
  fireEvent.keyDown(window, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(document.activeElement).toBe(open);
});

it('链接中的图片和行内公式保持原链接手势，不嵌套按钮', () => {
  const view = render(
    renderMarkdown('[![Caption](/api/assets/general/test.png) $x$](https://example.org)', undefined, options),
  );
  expect(view.container.querySelector('a')).toBeTruthy();
  expect(view.container.querySelector('a button')).toBeNull();
});

it('剪贴板失败明确反馈并允许重试', async () => {
  vi.stubGlobal('navigator', {
    clipboard: { writeText: vi.fn().mockRejectedValueOnce(new Error('blocked')).mockResolvedValue(undefined) },
  });
  render(renderMarkdown(text, undefined, options));
  fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Copy failed. Retry' }));
  expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
});

it('表格、代码、独立公式在顶层保留块定位，批注可以挂在整个容器后', () => {
  const source = '| Query | Key |\n| --- | --- |\n| A | B |\n\n~~~py\nx = 1\n~~~\n\n$$\nx+y\n$$';
  const tree = render(renderMarkdown(source, undefined, options));
  expect(tree.container.querySelector('.reader-table > table')).toBeTruthy();
  const blocks = tree.container.querySelectorAll<HTMLElement>('[data-md-block-start]');
  expect(blocks).toHaveLength(3);
  expect([...blocks].every((block) => block.parentElement === tree.container)).toBe(true);
  expect(
    [...blocks].map((el) => source.slice(Number(el.dataset.mdBlockStart), Number(el.dataset.mdBlockEnd))),
  ).toEqual(source.split('\n\n'));
});

it('在放大图上按下拖动时焦点保持在预览窗口，仍可用 0 复位', async () => {
  render(renderMarkdown(text, undefined, options));
  fireEvent.click(screen.getByRole('button', { name: /Enlarge image/ }));
  const preview = await screen.findByRole('dialog');
  const stage = preview.querySelector('img')!.parentElement!;
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  expect(screen.getByText('125%')).toBeTruthy();
  const pointer = new MouseEvent('pointerdown', { button: 0, bubbles: true, cancelable: true });
  fireEvent(stage, pointer);
  expect(pointer.defaultPrevented).toBe(true);
  expect(preview.contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: '0' });
  expect(screen.getByText('100%')).toBeTruthy();
});

it('Markdown 正在录入的空图片保留替代文字，避免生成空 src 和 React 警告', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const view = render(renderMarkdown('![Pending]()', undefined, { math: true }));
  expect(view.container.textContent).toContain('Pending');
  expect(view.container.querySelector('img')).toBeNull();
  expect(log).not.toHaveBeenCalled();
});

it('同一 TeX 跨正文复用静态叶子，区分排版模式并保留 MathML 和 UTF-16 坐标', async () => {
  const katex = (await import('katex')).default;
  const draw = vi.spyOn(katex, 'renderToString');
  const md = '😀 $v_7$ 和 $v_7$\n\n$$\nv_7\n$$';
  const view = render(renderMarkdown(md, undefined, options));
  view.rerender(renderMarkdown(md + '\n\n新段', undefined, options));
  expect(draw).toHaveBeenCalledTimes(2);
  expect(view.container.querySelectorAll('.katex-mathml annotation[encoding="application/x-tex"]')).toHaveLength(3);
  expect(view.container.querySelectorAll('.katex-display .katex-html')).toHaveLength(1);
  expect(view.container.querySelector('.reader-equation')?.getAttribute('data-md-block-start')).toBe(String(md.indexOf('$$')));
  expect(view.container.querySelector('.reader-equation')?.getAttribute('data-md-block-end')).toBe(String(md.length));
});

it('行内按钮无 SVG 和文本，失败可重试且只更新当前按钮', async () => {
  const writeText = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  render(renderMarkdown('$x$ 和 $y$', undefined, options));
  const [first, second] = screen.getAllByRole('button', { name: 'Copy LaTeX' });
  expect(first.childNodes).toHaveLength(0);
  fireEvent.click(first);
  fireEvent.click(await screen.findByRole('button', { name: 'Copy failed. Retry' }));
  expect(await screen.findByRole('button', { name: 'Copied' })).toBe(first);
  expect(second.getAttribute('title')).toBe('Copy LaTeX');
  expect(writeText.mock.calls).toEqual([['x'], ['x']]);
});

it('链接内仍渲染公式，伪造的叶子和 TeX 内容不能注入 HTML', () => {
  const view = render(renderMarkdown('[$x$](https://example.org) <katexleaf html="bad" /> $\\text{<img src=x>}$', undefined, options));
  expect(view.container.querySelector('a .katex-html')).toBeTruthy();
  expect(view.container.querySelector('a button, img, katexleaf')).toBeNull();
});

it('正文末尾增加段落时，未变的公式保留 MathML 节点和原有选区', () => {
  const md = '计算 $p+q$';
  const view = render(renderMarkdown(md, undefined, options));
  const annotation = view.container.querySelector('.katex-mathml annotation');
  expect(annotation).toBeTruthy();
  const range = document.createRange();
  range.selectNodeContents(view.container.querySelector('.katex-html')!);
  const selected = range.toString();
  expect(selected).toContain('p');
  view.rerender(renderMarkdown(md + '\n\n附注', undefined, options));
  expect(range.toString()).toBe(selected);
  expect(view.container.querySelector('.katex-mathml annotation')).toBe(annotation);
});
