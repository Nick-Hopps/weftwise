// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { Profiler } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SourceBody, SourcePanel, ComparisonColumns } from '../source-comparison';
import { findSourceRange } from '../source-position';
import type { PageSourceDoc } from '@/lib/contracts';

const text = 'When the wind changes, adjust the sails.';

it('本地阅读不请求外站插图，保留说明，跨度表格以安全的文本显示', () => {
  const doc: PageSourceDoc = {
    id: 'fees', name: 'web.html', format: 'html', added: '2026-12-28',
    sourceUrl: 'https://example.org/a',
    text: '```html\n<table>\n<tr><th colspan="2">费用</th></tr>\n<tr><td>2026</td><td>168</td></tr>\n</table>\n```\n\n![图中 18%](https://example.org/img.png)',
  };
  const { container } = render(<SourceBody source={doc} reader onReader={vi.fn()} />);
  expect(container.textContent).toContain('费用');
  expect(container.textContent).toContain('168');
  expect(container.textContent).toContain('图中 18%');
  expect(container.querySelector('table, img, iframe')).toBeNull();
});

it('网页经过取文与本地阅读仍分开数字、保留结构化公式和可用链接', async () => {
  const { parseHtml } = await import('@/server/sources/parsers/html-parser');
  const html = '<table><tr><td>12<br>34</td></tr></table>' +
    '<math><mfrac linethickness="0"><mn>3</mn><mn>2</mn></mfrac></math>' +
    '<a href="/verify">核对原始记录</a><img alt="图片说明" src="x.png">';
  const sourceUrl = 'https://example.org/';
  const { cleanText } = parseHtml('doc.html', html, sourceUrl);
  const source: PageSourceDoc = { id: 'numbers', name: 'doc.html', format: 'html', added: '2026-12-28', sourceUrl, text: cleanText };
  const { container } = render(<SourceBody source={source} reader onReader={vi.fn()} />);
  expect(container.textContent).toMatch(/12\s+34/);
  expect(container.textContent).toContain('<mn>3</mn><mn>2</mn>');
  expect(container.textContent).toContain('图片说明');
  expect(screen.getByRole('link', { name: '核对原始记录' }).getAttribute('href')).toBe('https://example.org/verify');
  expect(container.querySelector('img,iframe,mfrac')).toBeNull();
});

it.each(['12\\,34', 'x=1\\!2', '\\begin{matrix}1&2\\\\3&4\\end{matrix}'])(
  '本地阅读原样保留公式定界内的转义字符 %s', async formula => {
    const { default: katex } = await import('katex');
    const { parseHtml } = await import('@/server/sources/parsers/html-parser');
    const html = formula === '12\\,34' ? '<math><mn>12</mn><mtext>&nbsp;</mtext><mn>34</mn></math>'
      : katex.renderToString(formula);
    const sourceUrl = 'https://example.org/';
    const { cleanText } = parseHtml('x.html', html, sourceUrl);
    expect(cleanText).toBe('$' + formula + '$');
    const source: PageSourceDoc = { id: 'math', name: 'x.html', format: 'html', added: '2026-12-28', sourceUrl, text: cleanText };
    const { container } = render(<SourceBody source={source} reader onReader={vi.fn()} />);
    const article = container.querySelector('[data-source-text]')!;
    expect(article.textContent).toBe(cleanText);
    expect(article.querySelector('img,iframe,math,svg,.katex')).toBeNull();
  },
);

it.each(['\\(x_i=5\\)', '\\[x=1\\!2\\]', '甲 \\(x * y\\) 与 $x\\,y$，乙', '甲 \\[x_i=1\\] 乙'])(
  '网页来源阅读按原始位置保留原生公式定界符 %s', value => {
    const source: PageSourceDoc = {
      id: 'native', name: 'x.html', format: 'html', added: '2026-12-28', sourceUrl: 'https://example.org/', text: value,
    };
    const { container } = render(<SourceBody source={source} reader onReader={vi.fn()} />);
    const article = container.querySelector('[data-source-text]')!;
    expect(article.textContent).toBe(value);
    expect(article.querySelector('img,iframe,math,svg,.katex')).toBeNull();
  },
);

it('网页中的公式只保留字面文本，不加载图片或启用原生 HTML', () => {
  const formula = '$$\nA\\\\B\\,C <img src="bad"> [[x]]\n$$';
  const source: PageSourceDoc = {
    id: 'math', name: 'x.html', format: 'html', added: '2026-12-28',
    sourceUrl: 'https://example.org/', text: formula,
  };
  const { container } = render(<SourceBody source={source} reader onReader={vi.fn()} />);
  expect(container.textContent).toContain(formula);
  expect(container.querySelector('img,iframe,math,a,.katex')).toBeNull();
});

it('对照栏明确报告原件编码异常，不能用旧快照代替', () => {
  const source: PageSourceDoc = { ...files[0], format: 'markdown', encodingError: true };
  const { container } = render(<SourceBody source={source} reader onReader={vi.fn()} />);
  expect(screen.getByRole('alert').textContent).toContain('UTF-8');
  expect(container.textContent).not.toContain(text);
});

it('本地阅读保留 HTML 转写的跳号和倒序列表', async () => {
  const { parseHtml } = await import('@/server/sources/parsers/html-parser');
  const html = '<ol start="5"><li>甲</li><li value="14">乙</li><li>丙</li></ol><p>下一组</p>' +
    '<ol reversed><li>一</li><li>二</li><li>三</li></ol>';
  const sourceUrl = 'https://example.org/';
  const { cleanText } = parseHtml('doc.html', html, sourceUrl);
  const source: PageSourceDoc = { id: 'lists', name: 'doc.html', format: 'html', added: '2026-12-28', sourceUrl, text: cleanText };
  const { container } = render(<SourceBody source={source} reader onReader={vi.fn()} />);
  expect(Array.from(container.querySelectorAll('li'), item => item.value)).toEqual([5, 14, 15, 3, 2, 1]);
});

it.each([
  ['---\n数值 72.1\n---\n正文', '72.1'],
  ['10<x>20', '10<x>20'],
  ['示例 <value> 保留', '<value>'],
])('网页本地阅读保留已经取文的分隔线与尖括号术语 %s', (sourceText, expected) => {
  const source: PageSourceDoc = {
    id: 'fetched', name: 'doc.html', format: 'html', added: '2026-12-28', sourceUrl: 'https://example.org/', text: sourceText,
  };
  const { container } = render(<SourceBody source={source} reader onReader={vi.fn()} />);
  expect(container.textContent).toContain(expected);
  expect(container.querySelector('value, x')).toBeNull();
});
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

it.each([false, true])('指定非首份资料时首个可见视图就使用所选来源，异步加载 %s', loading => {
  const props = panel();
  const docs: PageSourceDoc[] = [
    { id: 'first', name: 'first.pdf', format: 'pdf', added: '2026-12-01' },
    { id: 'other', name: 'other.txt', format: 'text', added: '2026-12-02', text: 'Requested' },
  ];
  const committed: string[] = [];
  const frames: string[] = [];
  const ui = (pending: boolean) => (
    <Profiler id="source" onRender={() => {
      const picker = document.querySelector('select');
      if (picker) committed.push(picker.value);
      for (const el of document.querySelectorAll('iframe')) frames.push(el.src);
    }}>
      <SourcePanel {...props} docs={pending ? null : docs} loading={pending} requestedSourceId="other" requestNonce={1} />
    </Profiler>
  );
  const view = render(ui(loading));
  if (loading) view.rerender(ui(false));
  expect({ first: committed[0], frames }).toEqual({ first: 'other', frames: [] });
  expect(new Set(committed)).toEqual(new Set(['other']));
  expect(screen.getByText('Requested')).toBeTruthy();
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
