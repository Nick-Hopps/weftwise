// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SourcePanel, ComparisonColumns } from '../source-comparison';
import { findSourceRange } from '../source-position';
import type { PageSourceDoc } from '@/lib/contracts';

const text = 'When the wind changes, adjust the sails.';
const files: PageSourceDoc[] = [
  { id: 'one', name: 'first.txt', format: 'text', added: '2026-01-01', text: 'Intro. ' + text },
  {
    id: 'two',
    name: 'revised.txt',
    format: 'text',
    added: '2026-02-01',
    text: 'Twice. ' + text + ' Again. ' + text,
  },
];
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const panel = (quote = '', docs = files) => ({
  docs,
  loading: false,
  error: null,
  quote,
  expanded: false,
  close: vi.fn(),
  retry: vi.fn(),
  toggle: vi.fn(),
  onQuote: vi.fn(),
});

it('只匹配当前文件内唯一、完整的可见原句，不跨隐藏标记或重复段落推断位置', () => {
  const el = document.createElement('article');
  el.innerHTML =
    '<p>When the <em>wind</em> changes,  adjust the sails.</p><p hidden>When the wind changes, adjust the sails.</p>';
  expect(findSourceRange(el, text)?.toString()).toBe('When the wind changes,  adjust the sails.');
  expect(findSourceRange(el, 'When')).toBeNull();
  expect(findSourceRange(el, 'When the wind changed')).toBeNull();
  el.append(el.firstElementChild!.cloneNode(true));
  expect(findSourceRange(el, text)).toBeNull();
});

it('只有唯一匹配显示定位；切换到重复、截断或缺失的版本退回文件级，独立恢复滚动和缩放', async () => {
  const props = panel(text, [...files, { ...files[0], id: 'cut', name: 'cut', truncated: true }]);
  const view = render(<SourcePanel {...props} />);
  const select = screen.getByRole('combobox', { name: 'Switch source' });
  expect(await screen.findByText('Selection found in this source')).toBeTruthy();
  const source = () => view.container.querySelector<HTMLElement>('[data-source-scroll]')!;
  source().scrollTop = 182;
  fireEvent.scroll(source());
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in source' }));
  expect(screen.getByRole('button', { name: 'Reset source zoom' }).textContent).toBe('110%');
  fireEvent.change(select, { target: { value: 'two' } });
  expect(await screen.findByText('Source file only')).toBeTruthy();
  expect(source().scrollTop).toBe(0);
  fireEvent.change(select, { target: { value: 'cut' } });
  expect(screen.getByText('Source file only')).toBeTruthy();
  fireEvent.change(select, { target: { value: 'one' } });
  await waitFor(() => expect(source().scrollTop).toBe(182));
  fireEvent.click(screen.getByRole('button', { name: 'Reset source zoom' }));
  expect(screen.getByText('100%')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Expand source' }));
  expect(props.toggle).toHaveBeenCalledTimes(1);
});

it('引用源文选区只把选中原句与文件身份交给问答，文件切换清除选文，来源失败可局部重试', async () => {
  const props = panel();
  const view = render(<SourcePanel {...props} />);
  const btn = () => screen.getByRole('button', { name: 'Ask about selection' }) as HTMLButtonElement;
  expect(btn().disabled).toBe(true);
  const body = screen.getByText('Intro. ' + text);
  const range = document.createRange();
  range.setStart(body.firstChild!, 7);
  range.setEnd(body.firstChild!, text.length + 7);
  document.getSelection()!.removeAllRanges();
  document.getSelection()!.addRange(range);
  fireEvent.pointerUp(body);
  fireEvent.click(btn());
  expect(props.onQuote).toHaveBeenCalledWith(files[0], text);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'two' } });
  expect(btn().disabled).toBe(true);
  view.rerender(<SourcePanel {...props} error="HTTP 503" docs={null} />);
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(props.retry).toHaveBeenCalledTimes(1);
});

it('对照栏按实际容器限制宽度，键盘、拖动和复位均不替换正文，展开还原保留两列实例', () => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, 0, this.hasAttribute('data-source-column') ? 600 : 1200, 750);
  });
  const ui = (expanded = false) => (
    <ComparisonColumns expanded={expanded} source={<span>Source</span>}>
      <div>Body</div>
    </ComparisonColumns>
  );
  const { rerender } = render(ui());
  const body = screen.getByText('Body'),
    source = screen.getByText('Source');
  const divider = screen.getByRole('separator', { name: 'Resize source pane' });
  const current = () => Number(divider.getAttribute('aria-valuenow'));
  expect(current()).toBe(600);
  fireEvent.keyDown(divider, { key: 'ArrowRight' });
  expect(current()).toBe(584);
  fireEvent.keyDown(divider, { key: 'End' });
  expect(current()).toBe(816);
  fireEvent.doubleClick(divider);
  expect(current()).toBe(600);
  fireEvent.pointerDown(divider, { clientX: 600, button: 0 });
  fireEvent.pointerMove(window, { clientX: 690 });
  fireEvent.pointerUp(window);
  expect(current()).toBe(510);
  rerender(ui(true));
  expect(screen.queryByRole('separator')).toBeNull();
  rerender(ui());
  expect(screen.getByText('Body')).toBe(body);
  expect(screen.getByText('Source')).toBe(source);
  expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe('510');
});

it('按完整句子选择唯一候选文件，更新查找时不沿用上一份来源的定位状态', async () => {
  const docs = [{ ...files[1], text: 'An unrelated document.' }, files[0]];
  const view = render(<SourcePanel {...panel(text, docs)} />);
  await screen.findByText('Selection found in this source');
  expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('one');
  view.rerender(<SourcePanel {...panel('An unrelated document.', docs)} />);
  await waitFor(() => expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('two'));
  expect(screen.getByText('Selection found in this source')).toBeTruthy();
});

it('长文件换成短文件时，即使浏览器在卸载前将滚动条夹到顶部也保留最后位置', () => {
  const { container } = render(<SourcePanel {...panel()} />);
  const host = container.querySelector<HTMLElement>('[data-source-scroll]')!;
  const picker = screen.getByRole('combobox');
  host.scrollTop = 458;
  fireEvent.scroll(host);
  // 模拟 React 提交期间已替换子树，短文使 scrollTop 变为 0。
  const get = vi.fn(() => (host.textContent?.includes('Twice.') ? 0 : 458));
  const set = vi.fn();
  Object.defineProperty(host, 'scrollTop', { get, set });
  fireEvent.change(picker, { target: { value: 'two' } });
  fireEvent.change(picker, { target: { value: 'one' } });
  expect(set).toHaveBeenLastCalledWith(458);
});

it('受控目标按 nonce 切换文档，加载完成后生效且不覆盖用户之后的手动切换', () => {
  const props = panel();
  const view = render(<SourcePanel {...props} loading docs={null} requestedSourceId="two" requestNonce={1} />);
  view.rerender(<SourcePanel {...props} requestedSourceId="two" requestNonce={1} />);
  const select = () => screen.getByRole('combobox', { name: 'Switch source' }) as HTMLSelectElement;
  expect(select().value).toBe('two');
  view.rerender(<SourcePanel {...props} requestedSourceId="one" requestNonce={1} />);
  expect(select().value).toBe('two');
  fireEvent.change(select(), { target: { value: 'one' } });
  expect(select().value).toBe('one');
  view.rerender(<SourcePanel {...props} requestedSourceId="two" requestNonce={1} />);
  expect(select().value).toBe('one');
  view.rerender(<SourcePanel {...props} requestedSourceId="two" requestNonce={2} />);
  expect(select().value).toBe('two');
});
