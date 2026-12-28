import { expect, it } from 'vitest';
import katex from 'katex';
import { fillInlineContent, prepareIngest } from '../../services/ingest-prep';
import { parseHtml } from '../parsers/html-parser';
import { loadSourceForIngest } from '../source-loader';
import { fetchUrlSource } from '../url-fetcher';

const render = (html: string) => parseHtml('input.htm', html).cleanText;

it.each([
  ['selected', '', '72.1'], ['', 'selected', '99'], ['selected', 'selected', '99'],
  ['', '', '72.1'], ['disabled', '', '99'], ['label="80" selected', '', '80'], ['label="" selected', '', '72.1'],
])('下拉框使用实际选中的显示文本，绝不拼接候选读数 %s %s', (a, b, expected) => {
  const select = '<select><option value="private" ' + a + '>72.1</option><option ' + b + '>99</option></select>';
  expect(render('<table><tr><td>Score</td><td>' + select + '</td></tr></table>')).toBe('| Score | ' + expected + ' |');
  expect(parseHtml('a.htm', '<h1>' + select + '</h1>').title).toBe(expected);
  expect(render('<pre>' + select + '</pre>')).toContain(expected);
});

it.each([
  '<span style="width:10px; display:inline-block"></span>',
  '<span style="min-width:2em; width:0; display:inline flex"><i hidden>99</i></span>',
  '<span style="width:5%; display:inline-grid"></span>',
  '<button></button>', '<textarea></textarea>', '<select></select>', '<svg></svg>', '<img width="16" alt="">',
  '<svg width="30" height="0"><text>99</text></svg>',
  '<input value="99">', '<input type="number" value="99">', '<input type="password" value="99">',
  '<svg width="18" height="18"><rect width="18" height="18"/></svg>',
  '<svg style="width:18px;height:18px;opacity:0"><text>99</text></svg>',
])('可见占位保留间隔且不读取控件值 %s', gap => {
  const text = '12' + gap + '34.5%';
  expect(render(text)).toBe('12 34.5%');
  expect(render('<table><tr><td>' + text + '</td></tr></table>')).toBe('| 12 34.5% |');
  expect(parseHtml('x.html', '<h1>' + text + '</h1>').title).toBe('12 34.5%');
  expect(render('<pre>' + text + '</pre>')).toContain('\n12 34.5%\n');
  expect(render(gap)).toBe('');
});

it.each([
  '<span style="width:10px"></span>', '<span style="width:10px;max-width:0;display:inline-block"></span>',
  '<span style="width:0;display:inline-block"></span>', '<span style="display:contents;width:20px"></span>',
  '<input type="hidden" value="99">', '<input style="display:none" value="99">',
  '<button style="display:contents"></button>', '<input style="display:contents" value="99">', '<input type="hidden" style="opacity:0" value="99">',
  '<svg width="0" style="opacity:0"><text>99</text></svg>',
  '<svg width="0" height="18"><text>99</text></svg>',
])('不占位的空行内元素不拆开同一个数 %s', gap => {
  expect(render('12' + gap + '34.5%')).toBe('1234.5%');
});

it('预格式化文字与标题保留复选框状态，图像占位不替代原有链接', () => {
  const text = '12<input type="checkbox" checked value="99">34.5%';
  expect(render('<pre>' + text + '</pre>')).toContain('12[x] 34.5%');
  expect(parseHtml('a.html', '<h1>' + text + '</h1>').title).toBe('12[x] 34.5%');
  const image = '12<img width="16" src="/icon.png" alt="">34.5%';
  expect(render(image)).toContain('![](/icon.png)');
  expect(render('<pre>' + image + '</pre>')).toContain('12 34.5%');
});

it.each([
  ['12<span style="margin-left:20px">34.5%</span>', true],
  ['12<span style="padding-left:20px">34.5%</span>', true],
  ['<span style="padding:0 20px 0 0">12</span>34.5%', true],
  ['12<span style="display:inline-block;padding:0 20px"></span>34.5%', true],
  ['12<span style="padding-inline-start:10px"></span>34.5%', true],
  ['12<span style="margin:1em 0;padding:2px 0 3px">34.5%</span>', false],
  ['12<span style="margin-left:0!important;margin:10px">34.5%</span>', false],
  ['12<span style="margin:0 10px;margin-left:0">34.5%</span>', false],
  ['12<span style="display:none;padding:20px">99</span>34.5%', false],
  ['12<span style="display:contents;padding:20px">34.5%</span>', false],
  ['12<span style="padding-left:-20px">34.5%</span>', false],
] as const)('普通行内元素仅在有明确横向边距的一侧分隔 %s', (text, split) => {
  const value = split ? '12 34.5%' : '1234.5%';
  expect(render(text)).toBe(value);
  expect(render('<table><tr><td>' + text + '</td></tr></table>')).toBe('| ' + value + ' |');
  expect(parseHtml('x.html', '<h1>' + text + '</h1>').title).toBe(value);
  expect(render('<pre>' + text + '</pre>').split('\n')[1].trim()).toBe(value);
});

it.each([
  ['12<span style="border-left:10px solid">34.5%</span>', true],
  ['<span style="border-right:solid 2px">12</span>34.5%', true],
  ['12<span style="border-style:solid;border-width:0 10px"></span>34.5%', true],
  ['12<span style="border:solid;border-left:none">34.5%</span>', false],
  ['12<span style="border-right:0 solid"></span>34.5%', false],
  ['12<span style="border-style:solid;border-width:10px 0"></span>34.5%', false],
  ['12<span style="border:12px hidden"></span>34.5%', false],
  ['12<span style="border-left:3px dotted!important;border:0">34.5%</span>', true],
  ['12<span style="border-width:2em">34.5%</span>', false],
  ['12<span style="border-inline-start:4px solid transparent">34.5%</span>', true],
] as const)('有宽度的水平边框分隔两侧读数 %s', (text, split) => {
  const value = split ? '12 34.5%' : '1234.5%';
  expect(render(text)).toBe(value);
  expect(render('<table><tr><td>' + text + '</td></tr></table>')).toBe('| ' + value + ' |');
  expect(parseHtml('x.html', '<h1>' + text + '</h1>').title).toBe(value);
  expect(render('<pre>' + text + '</pre>').split('\n')[1].trim()).toBe(value);
});

it.each(['meter', 'progress'])('原生 %s 控件不读取浏览器不显示的备用文字或内部 value', tag => {
  const bar = '<' + tag + ' max="100" value="72.1"> 99 </' + tag + '>';
  expect(render(bar)).toBe('');
  expect(render('12' + bar + '34.5%')).toBe('12 34.5%');
  expect(render('<table><tr><td>' + bar + '72.1</td></tr></table>')).toBe('| 72.1 |');
  expect(render('<pre>12' + bar + '34.5%</pre>')).toContain('12 34.5%');
  expect(parseHtml('title.html', '<h1>12' + bar + '34.5%</h1>').title).toBe('12 34.5%');
});

it.each(['button', 'textarea', 'select'])('可见的 %s 标签在两侧留下边界，未显示时不拆数位', tag => {
  const inner = tag === 'select' ? '<option>99</option>' : '99';
  const text = '12<' + tag + ' value="secret">' + inner + '</' + tag + '>34.5%';
  expect(render(text)).toBe('12 99 34.5%');
  expect(render('<table><tr><td>' + text + '</td></tr></table>')).toBe('| 12 99 34.5% |');
  expect(render('<pre>' + text + '</pre>')).toContain('\n12 99 34.5%\n');
  expect(parseHtml('x.html', '<h1>' + text + '</h1>').title).toBe('12 99 34.5%');
  expect(render(text.replace('value=', 'hidden value='))).toBe('1234.5%');
});

it.each(['<span hidden> 99 </span>', '<script> 99 </script>', '<span style="display:none"> 99 </span>',
  '<button hidden> 99 </button>'])('隐藏子树首尾的空白不能泄露到数字之间 %s', hidden => {
  expect(render('12' + hidden + '34.5%')).toBe('1234.5%');
  expect(render('<table><tr><td>12' + hidden + '34.5%</td></tr></table>')).toBe('| 1234.5% |');
});

it.each(['pre', 'pre-wrap', 'break-spaces', 'preserve', 'preserve nowrap', 'preserve wrap'])(
  '显式保留空白的网页代码在分块后仍保留缩进和字符串空行 %s', value => {
    const code = 'def f():\n    return """1\n\n\n4"""';
    const source = (tag: string) => '<' + tag + ' style="white-space:' + value + '">' + code + '</' + tag + '>';
    for (const html of [source('code'), source('div'), source('span'), '<table><tr><td>' + source('code') + '</td></tr></table>',
      '<table style="white-space:' + value + '"><tr><td>' + code + '</td></tr></table>',
      '<div style="white-space:' + value + '"><code>' + code + '</code></div>']) {
      const cleanText = render(html);
      const prep = prepareIngest([{ sourceId: 's', filename: 'code.html', cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content).toContain(code);
    }
  },
);

it('网页空白样式优先级、分段代码、围栏和相邻普通数字互不干扰', () => {
  const code = 'print("a  b")\n    print("c")';
  expect(render('<div style="white-space:pre!important;white-space:normal">' + code + '</div>')).toContain(code);
  expect(render('<div style="white-space:pre;white-space:normal">' + code + '</div>')).toBe('print("a b") print("c")');
  expect(render('<div style="white-space:pre"><span>print</span>("a  b")<br>    print("c")</div>')).toContain(code);
  expect(render('<div style="white-space-collapse:preserve">' + code + '</div>')).toContain(code);
  expect(render('<div style="white-space:pre-line">a  b\nc d</div>')).toContain('a b\nc d');
  expect(render('12<span style="white-space:pre">34</span>.5%')).toBe('1234.5%');
  expect(render('<code class="language-py" style="white-space:pre-wrap">' + code + '</code>')).toContain('```py\n' + code);
  expect(render('<span style="white-space:pre"> <i hidden>99</i> </span>')).toBe('');
});

it.each(['div', 'span', 'code', 'p', 'section'])('继承空白样式时保留 %s 旁的独立链接、段落和内部覆盖', tag => {
  const body = 'def f():\n    return """1\n\n\n4"""';
  const root = '<section style="white-space:pre"><a href="/ref">Source</a>';
  const html = root + '<' + tag + '>' + body + '</' + tag + '><p>End</p></section>';
  const text = render(html);
  expect(text).toContain('[Source](/ref)');
  expect(text).toContain(body);
  expect(text.endsWith('\n\nEnd')).toBe(true);
  expect(render(root + '<' + tag + ' style="white-space:normal">' + body + '</' + tag + '></section>'))
    .toContain('def f(): return """1 4"""');
});

it('显式设置 white-space 的相邻块不并入同一个代码段，无直接声明的表格按文档模式继承', () => {
  const table = '<section style="white-space:pre"><table><tr><td>A\n    B</td></tr></table></section>';
  expect(render(table)).toContain('A B');
  expect(render('<!doctype html>' + table)).toContain('A\n    B');
  expect(render('<div style="white-space:pre">A\n    B<p>End</p></div>').endsWith('\n\nEnd')).toBe(true);
});

it.each(['code', 'span style="white-space:pre"', 'span style="white-space:break-spaces"'])(
  '连续行内片段共用外层保留的缩进与换行 %s', tag => {
    const part = (text: string) => '<' + tag + '>' + text + '</' + tag.split(' ')[0] + '>';
    const lines = part('if x:') + '\n    ' + part('print(1)') + '\n' + part('else:') + '\n    ' + part('print(2)');
    const expected = 'if x:\n    print(1)\nelse:\n    print(2)';
    for (const html of ['<div style="white-space:pre-wrap">' + lines + '</div>',
      '<table><tr><td style="white-space:pre">' + lines + '</td></tr></table>']) {
      const cleanText = render(html);
      const prep = prepareIngest([{ sourceId: 's', filename: 'code.html', cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content).toContain(expected);
    }
  },
);

it.each(['del', 'strike', 's'])('原生与样式预格式化内容保留 %s 与新增值的各自边界', tag => {
  const value = 'Score:\n    <' + tag + '>99</' + tag + '><ins>72.1</ins>';
  for (const html of ['<pre>' + value + '</pre>', '<div style="white-space:pre-wrap">' + value + '</div>',
    '<pre><code>' + value + '</code></pre>', '<table><tr><td style="white-space:pre">' + value + '</td></tr></table>']) {
    expect(render(html)).toContain('Score:\n    ~~99~~<ins>72.1</ins>');
  }
  expect(render('<pre><' + tag + '><i hidden>99</i></' + tag + '>72.1</pre>')).toContain('\n72.1\n');
});

it.each(['pre-wrap', 'pre', 'break-spaces'])('跨样式与链接仍保留外层 %s 的纯空白片段', mode => {
  const outer = (s: string) => '<div style="white-space:' + mode + '">' + s + '</div>';
  const spans = '<span style="white-space:normal">if  x:</span>\n    <span style="white-space:normal">print(1)</span>';
  const links = '<a href="ref">if x:</a>\n    <a href="ref">print(1)</a>';
  const input = (html: string, baseUrl?: string) => {
    const { cleanText } = parseHtml('test.htm', html, baseUrl);
    const prep = prepareIngest([{ sourceId: 's', filename: 'test.htm', cleanText }]);
    return fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content;
  };
  expect(input(outer(spans))).toContain('if x:\n    print(1)');
  expect(input(outer(links))).toContain('[if x:](ref)\n    [print(1)](ref)');
  expect(input(outer(links), 'https://example.org/a/b')).toContain('[if x:](https://example.org/a/ref)\n    [print(1)](https://example.org/a/ref)');
  expect(input('print("a<span style="white-space:' + mode + '">  </span>b")')).toContain('print("a  b")');
});

it('混排行内片段不能截断程序，内层普通模式只折叠自身的空白', () => {
  const program = 'def f():\n    <span style="white-space:normal">return  </span>"""1\n\n\n4"""';
  for (const tag of ['div', 'pre', 'code']) {
    const body = render('<' + tag + ' style="white-space:pre">' + program + '</' + tag + '>');
    expect(body).toContain('def f():\n    return """1\n\n\n4"""');
  }
});

it('混排的代码片段不复制隐藏元素的属性，不引入内嵌链接中的认证信息', () => {
  expect(render('<div style="white-space:pre"><code hidden>99</code>if x:\n    p()</div>'))
    .toBe('```\nif x:\n    p()\n```');
  for (const ref of ['https://a:secret@example.org/', 'javascript:secret']) {
    expect(render('<div style="white-space:pre"><a href="' + ref + '">if x:</a>\n    p()</div>'))
      .toBe('```\nif x:\n    p()\n```');
  }
  expect(render('<div style="white-space:pre"><a href="/ref" title="A">if x:</a>\n    p()</div>'))
    .toContain('[if x:](/ref "A")\n    p()');
  expect(render('<section style="white-space:pre"><a href="/ref">Source</a><code>def f():\n    pass</code></section>'))
    .toBe('[Source](/ref)\n\n```\ndef f():\n    pass\n```');
});

it('相邻的普通空白子片段合并空格，保留代码本身和 pre-line 的换行', () => {
  const text = '<span style="white-space:normal">x </span><span style="white-space:normal"> y</span>';
  expect(render('<div style="white-space:pre">A' + text + '\n    B</div>')).toContain('Ax y\n    B');
  expect(render('<span style="white-space:pre-line">X <br>   A\n\n\n B</span>')).toContain('X\nA\n\n\nB');
});

it.each([
  '<code>if x:\n    </code><a href="x">p()</a>',
  '<a href="x">if x:</a><code>\n    p()</code>',
  '<a href="x">if x:</a><code>\n    </code><a href="x">p()</a>',
  '<code>if x:</code>\n    <a href="x">p</a><code>()\nx</code>',
])('链接与代码节点的首尾空白不可被代码围栏隔开 %s', program => {
  const text = render('<div style="white-space:pre">' + program + '</div>');
  expect(text).toContain('](x)');
  expect(text.replace(/\[([^\]]+)\]\(x\)/g, '$1')).toContain('if x:\n    p()');
});

it('pre-line 的单行代码也按声明合并空格', () => {
  expect(render('<code style="white-space:pre-line">a  <span>   b</span></code>')).toBe('`a b`');
});

it.each(['button', 'div', 'textarea', 'pre', 'p', 'select', 'section', 'table'])(
  '隐藏的 %s 不分隔字符串或代码中的空行和缩进', tag => {
    const inner = tag === 'table' ? '<tr><td>99</td></tr>' : tag === 'select' ? '<option>99</option>' : '99';
    const hidden = '<' + tag + ' hidden>' + inner + '</' + tag + '>';
    for (const blank of [' ', '    ', '        ', '\n    ', '\t', '\n\n\n']) {
      const code = 'print("a' + hidden + blank + hidden + 'b")';
      for (const html of ['<div style="white-space:pre-wrap">' + code + '</div>',
        '<table><tr><td style="white-space:pre">' + code + '</td></tr></table>']) {
        const cleanText = render(html);
        const prep = prepareIngest([{ sourceId: 's', filename: 'test.html', cleanText }]);
        const content = fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content;
        expect(content).not.toContain('99');
        expect(content).toContain('print("a' + blank + 'b")');
      }
    }
  },
);

it('HTML 解析器把非法表格裸文本移到表前时按实际可见范围保留', () => {
  expect(render('<div style="white-space:pre-wrap">A<table hidden>99</table>B</div>')).toBe('A99B');
});

it.each(['div', 'p', 'section', 'article'])('按 %s 分行的程序首尾只有一个空格时仍保留', tag => {
  const line = (s: string) => '<' + tag + '>' + s + '</' + tag + '>';
  for (const trailing of [' b = 93', 'b = 93']) {
    const program = ['if x:', ' a = 72.1 ', trailing];
    const source = '<div style="white-space:pre-wrap">' + program.map(line).join('') + '</div>';
    expect(render(source)).toContain(program.join(tag === 'p' ? '\n\n' : '\n'));
  }
});

it.each([' x', 'x ', ' x '])('单段和单元格都保留显式的首尾空白 %s', text => {
  const markup = '<span style="white-space:pre">' + text + '</span>';
  expect(render(markup)).toContain('\n' + text + '\n');
  expect(render('<table><tr><td>' + markup + '</td></tr></table>')).toContain('\n' + text + '\n');
});

it.each(['', '<!-- row -->', '\n', '\n\n\n', '\n    ', ' ', '\n<!-- row -->\n', '<br>'])(
  '分行字符串保留块之间的原始空白和行界，不插入代码围栏 %j', separator => {
    const lines = ['s = """a', '    b"""', 'print(s)'];
    for (const tag of ['div', 'p']) {
      const code = lines.map(s => '<' + tag + '>' + s + '</' + tag + '>').join(separator);
      const between = separator.replace('<!-- row -->', '').replace('<br>', '\n');
      const edge = tag === 'p' ? '\n\n' : '\n';
      const expected = lines.join(between ? edge + between + edge : edge);
      for (const html of ['<div style="white-space:pre-wrap">' + code + '</div>',
        '<table><tr><td style="white-space:pre">' + code + '</td></tr></table>',
        '<pre style="white-space:pre">' + code + '</pre>']) {
        const cleanText = render(html);
        const prep = prepareIngest([{ sourceId: 's', filename: 'lines.html', cleanText }]);
        expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content).toContain(expected);
      }
    }
  },
);

it.each(['', '\n', '\n\n\n', '\n    ', '<!-- -->'])('混排行内片段和块级程序行保留原始行界 %j', separator => {
  const gap = separator && !separator.includes('<!--') ? '\n' + separator + '\n' : '\n';
  const markup = '<div>s="""a</div>' + separator + '<div>    b"""</div>';
  for (const [start, end] of [['', '<span>print(s)</span>'], ['<b>import json</b>', ''],
    ['<span>import json</span>', '<code>print(s)</code>']]) {
    const expected = (start ? 'import json\n' : '') + 's="""a' + gap + '    b"""' + (end ? '\nprint(s)' : '');
    for (const tag of ['div', 'td', 'pre']) {
      const body = '<' + tag + ' style="white-space:pre-wrap">' + start + markup + end + '</' + tag + '>';
      const cleanText = render(tag === 'td' ? '<table><tr>' + body + '</tr></table>' : body);
      const prep = prepareIngest([{ sourceId: 's', filename: 'mixed.html', cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content).toContain(expected);
    }
  }
});

it.each(['\t', ' ', '    ', '\n    '])('块后缩进 %j 与行内文字之间不重复分行', gap => {
  const code = '<div>s="""a</div>' + gap + '<em>    b"""</em><div>print(s)</div>';
  for (const body of ['<pre>' + code + '</pre>', '<div style="white-space:pre-wrap">' + code + '</div>']) {
    expect(render(body)).toContain('s="""a\n' + gap + '    b"""\nprint(s)');
  }
});

it.each(['div', 'span', 'code', 'section'])('嵌套的 %s 不改变程序的实际行界', tag => {
  const wrap = (line: string) => '<' + tag + '>' + line + '</' + tag + '>';
  const first = '<div>s="""a</div>';
  const next = '<div>    b"""</div>';
  const expected = 's="""a\n\n\n    b"""\nprint(s)';
  for (const row of [wrap(first) + '\n' + wrap(next), wrap(first + '\n' + next)]) {
    const html = '<div style="white-space:pre-wrap">' + row + '<span>print(s)</span></div>';
    expect(render(html)).toBe('```\n' + expected + '\n```');
  }
});

it.each(['pre', 'span style="white-space:pre-wrap"', 'code style="white-space:pre"'])(
  '在 %s 中以 display 分行时也计算原生换行', tag => {
    const line = (s: string) => '<span style="display:block">' + s + '</span>';
    const html = '<' + tag + '>' + line('s="""a') + '\n' + line('    b"""') + '</' + tag.split(' ')[0] + '>';
    expect(render(html)).toContain('s="""a\n\n\n    b"""');
  },
);

it.each(['main', 'output', 'address', 'nav', 'var', 'data', 'sample-box', 'time', 'abbr', 'small'])(
  '在 %s 内部及两端传递实际块边界，不粘连数字', tag => {
    const lines = '<span style="display:block">01</span><span style="display:block">12</span>';
    const block = '<' + tag + '>' + lines + '</' + tag + '>';
    for (const html of ['<div style="white-space:pre-wrap">7' + block + '<span>34.5%</span></div>',
      '<pre>7' + block + '34.5%</pre>', '<table><tr><td style="white-space:pre">7' + block + '34.5%</td></tr></table>']) {
      const prep = prepareIngest([{ sourceId: 's', filename: 'tags.html', cleanText: render(html) }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content).toContain('7\n01\n12\n34.5%');
    }
  },
);

it.each([
  ['a href="/src"', '[12\n34.5%](/src)'], ['ins', '<ins>12\n34.5%</ins>'], ['del', '~~12\n34.5%~~'],
  ['sup', '^{12\n34.5%}'], ['sub', '_{12\n34.5%}'], ['main', '12\n34.5%'],
])('在 %s 的内部保留分行，语义标记留在块内', (tag, expected) => {
  const content = '<' + tag + '><div>12</div><div>34.5%</div></' + tag.split(' ')[0] + '>';
  expect(render('<div style="white-space:pre-wrap">7' + content + '<span>done</span></div>'))
    .toContain('7\n' + expected + '\ndone');
});

it.each(['normal', 'nowrap', 'pre-line', 'initial', 'collapse'])(
  '分行标签内的 %s 不折叠兄弟节点的换行和缩进', mode => {
    const block = (s: string) => '<span style="display:block;white-space:' + mode + '">' + s + '</span>';
    for (const separator of ['', '\n', '\n\n\n', '\n    ', '\t']) {
      const code = block('  s="""a  ') + separator + block('  b"""  ');
      const expected = 's="""a\n' + (separator ? separator + '\n' : '') + 'b"""';
      for (const html of ['<div style="white-space:pre-wrap">' + code + '</div>',
        '<table><tr><td style="white-space:pre">' + code + '</td></tr></table>', '<pre>' + code + '</pre>']) {
        const prep = prepareIngest([{ sourceId: 's', filename: 'spaces.html', cleanText: render(html) }]);
        expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content).toContain(expected);
      }
    }
  },
);

it.each(['normal', 'pre-line'])('仅按子段落自身的 %s 折叠内部空白，不丢弃段落间隔', mode => {
  const paragraph = (s: string) => '<p style="white-space:' + mode + '">' + s + '</p>';
  const html = '<table><tr><td style="white-space:pre-wrap">' + paragraph(' a  \n   b  ') + paragraph(' c   d ') + '</td></tr></table>';
  expect(render(html)).toContain((mode === 'normal' ? 'a b' : 'a\nb') + '\n\nc d');
});

it('折叠外层普通空白不会裁掉内层显式保留的行首和行尾空格', () => {
  const block = '<div style="white-space:normal">  <span style="white-space:pre">    a  </span>  </div>';
  const html = '<div style="white-space:pre-wrap"><section>' + block + '</section><div>done</div></div>';
  expect(render(html)).toContain('\n    a  \ndone\n');
});

it.each(['div', 'p', 'code', 'span', 'section'])('继承 pre-line 的 %s 不将普通结尾段落当成代码', tag => {
  const source = '<section style="white-space:pre-line"><a href="/ref">Source</a><' + tag
    + '>x=1\n    y=2\n\n\nprint(x, y)</' + tag + '><p>End</p></section>';
  const text = render(source);
  expect(text).toContain('[Source](/ref)');
  expect(text).toContain('x=1\ny=2\n\n\nprint(x, y)');
  expect(text.endsWith('\n\nEnd')).toBe(true);
});

it.each(['div', 'span', 'code', 'p', 'b'])('多行程序按 %s 实际的 display 留出行界', tag => {
  const lines = ['s = """a', '    b"""', 'print(s)'];
  for (const display of ['inline', 'inline flow', 'block', 'block flow']) {
    const code = lines.map(s => '<' + tag + ' style="display:' + display + '">' + s + '</' + tag + '>').join('\n');
    const edge = tag === 'p' ? '\n\n' : display.includes('inline') ? '' : '\n';
    expect(render('<div style="white-space:pre-wrap">' + code + '</div>')).toContain(lines.join(edge + '\n' + edge));
  }
});

it('引语和注音不与相邻数位连写，回退注音括号不重复', () => {
  for (const [source, expected] of [
    ['12<q>99</q>34.5%', '12“99”34.5%'],
    ['12<q>A<q>99</q></q>34', '12“A‘99’”34'],
    ['<ruby>12<rt>99</rt></ruby>34', '12〔99〕34'],
    ['<ruby>字<rp>(</rp><rt>zì</rt><rp>)</rp></ruby>', '字〔zì〕'],
    ['12<q hidden>99</q>34', '1234'],
  ]) {
    expect(render(source)).toBe(expected);
    expect(render('<pre>' + source + '</pre>')).toContain('\n' + expected + '\n');
    expect(render('<table><tr><td>' + source + '</td></tr></table>')).toBe('| ' + expected + ' |');
    expect(parseHtml('x.html', '<h1>' + source + '</h1>').title).toBe(expected);
  }
  expect(render('<q><i hidden>99</i></q>')).toBe('');
});

it('行内表格遵守外层表格的水平边距，实际有宽度时才留空', () => {
  const cell = '<tr><td>12<span style="display:inline-table;width:0"></span>34.5%</td></tr></table>';
  expect(render('<table>' + cell)).toBe('| 12 34.5% |');
  expect(render('<table cellspacing="0">' + cell)).toBe('| 1234.5% |');
  expect(render('<table style="border-spacing:0 2px">' + cell)).toBe('| 1234.5% |');
});

it.each(['dialog', 'div popover', 'span popover="manual"'])('默认关闭的弹层 %s 不参与正文与表格读数', tag => {
  const name = tag.split(' ')[0];
  const item = '<' + tag + '>99</' + name + '>';
  expect(render(item)).toBe('');
  expect(render('<table><tr><td>' + item + '72.1</td></tr></table>')).toBe('| 72.1 |');
  expect(render('<' + tag + ' style="display:block">99</' + name + '>')).toBe('99');
  expect(render('<' + tag + ' style="display:revert">99</' + name + '>')).toBe('');
});

it.each(['details', 'details open'])('可手动展开的 %s 保留标题与详细数据的行界', tag => {
  const item = '<' + tag + '><summary>72.1</summary>99</details>';
  expect(render('<table><tr><td>' + item + '</td></tr></table>')).toBe('| 72.1<br>99 |');
  expect(render('<pre>' + item + '</pre>')).toContain('72.1\n99');
  expect(render('34' + item + '18').split(/\n+/)).toEqual(['34', '72.1', '99', '18']);
  expect(render('<dialog open>99</dialog>72.1').split(/\n+/)).toEqual(['99', '72.1']);
});

it.each(['display:block', 'display: flex', 'display: block flow', 'display:block!important;display:inline'])(
  '连续的独立块在表格、预格式化内容和标题中保留行界 %s', style => {
    const values = '<span style="' + style + '">12</span><span style="' + style + '">34.5%</span>';
    expect(render('<table><tr><td>' + values + '</td></tr></table>')).toBe('| 12<br>34.5% |');
    expect(render('<pre>' + values + '</pre>')).toContain('12\n34.5%');
    expect(parseHtml('x.html', '<h1>' + values + '</h1>').title).toBe('12 34.5%');
    expect(render(values).split(/\s+/)).toEqual(['12', '34.5%']);
  },
);

it.each([
  '12<span style="display:block">34.5%</span>',
  '<span style="display:block">12</span>34.5%',
  '<span style="display:block">12</span><i hidden>99</i><span style="display:block">34.5%</span>',
  '<span><span style="display:block">12</span></span>34.5%',
  '12<span><span style="display:block">34.5%</span></span>',
  '12<!-- x --><span style="display:grid">34.5%</span>',
  '<span>12</span><span style="display:block">34.5%</span>',
  '<span style="display:block">12</span><span>34.5%</span>',
])('独立块与相邻的可见读数之间保留行界 %s', values => {
  expect(render('<table><tr><td>' + values + '</td></tr></table>')).toBe('| 12<br>34.5% |');
  expect(render('<pre>' + values + '</pre>')).toContain('12\n34.5%');
  expect(parseHtml('x.html', '<h1>' + values + '</h1>').title).toBe('12 34.5%');
  expect(render('<p>' + values + '</p>').split(/\s+/)).toEqual(['12', '34.5%']);
});

it.each(['display:grid', 'display:inline-grid', 'display:block grid', 'display:flex;flex-direction:column',
  'display:inline-flex;flex-flow:wrap column', 'display:flex;flex-flow:column!important;flex-direction:row'])(
  '独立布局的子项之间保留间隔 %s', style => {
    for (const text of ['<span>12</span><span>34.5%</span>', '12<i hidden>99</i><span>34.5%</span>']) {
      const values = '<span style="' + style + '">' + text + '</span>';
      expect(render('<table><tr><td>' + values + '</td></tr></table>')).toBe('| 12<br>34.5% |');
      expect(render('<pre>' + values + '</pre>')).toContain('12\n34.5%');
      expect(parseHtml('x.html', '<h1>' + values + '</h1>').title).toBe('12 34.5%');
      expect(render(values).split(/\s+/)).toEqual(['12', '34.5%']);
    }
  },
);

it.each(['flex', 'flex;flex-direction:column;flex-flow:wrap', 'inline-flex;flex-direction:row!important;flex-flow:column'])(
  '普通横向排列不强行换行 %s', style => {
    expect(render('<span style="display:' + style + '"><span>12</span><span>34.5%</span></span>')).toBe('1234.5%');
  },
);

it.each(['list-item', 'block list-item', 'table', 'table-row'])('显式 %s 保留独立行界', display => {
  const values = '12<span style="display:' + display + '">34.5%</span>7';
  expect(render('<table><tr><td>' + values + '</td></tr></table>')).toBe('| 12<br>34.5%<br>7 |');
  expect(render('<pre>' + values + '</pre>')).toContain('12\n34.5%\n7');
  expect(parseHtml('x.html', '<h1>' + values + '</h1>').title).toBe('12 34.5% 7');
});

it.each([
  'grid', 'inline-grid', 'flex;flex-direction:column', 'inline-flex;flex-flow:column',
])('显式 contents 继续沿用 %s 的子项边界', layout => {
  const values = '<span style="display:' + layout + '"><span style="display:contents">' +
    '<span style="display:contents"><span>12</span><i hidden>99</i><span>34.5%</span></span></span></span>';
  expect(render('<table><tr><td>' + values + '</td></tr></table>')).toBe('| 12<br>34.5% |');
  expect(render('<pre>' + values + '</pre>')).toContain('12\n34.5%');
  expect(parseHtml('x.html', '<h1>' + values + '</h1>').title).toBe('12 34.5%');
  expect(render('<p>' + values + '</p>').split(/\s+/)).toEqual(['12', '34.5%']);
  expect(render(values.replace('display:' + layout, 'display:inline'))).toBe('1234.5%');
});

it('内联样式声明的表格单元各自保留读数', () => {
  const values = '<span style="display:table"><span style="display:table-cell;width:100px">12</span>'
    + '<span style="display:table-cell">34.5%</span></span>';
  expect(render('<table><tr><td>' + values + '</td></tr></table>')).toBe('| 12<br>34.5% |');
  expect(render('<pre>' + values + '</pre>')).toContain('12\n34.5%');
  expect(parseHtml('x.html', '<h1>' + values + '</h1>').title).toBe('12 34.5%');
  expect(render('<p>' + values + '</p>').split(/\s+/)).toEqual(['12', '34.5%']);
});

it('采集网址不跟随内嵌文档，也不把其回退原文当成正文', async () => {
  const id = 'https://example.org/article';
  const ref = { id: 'u', subjectId: 's', filename: 'saved.html', parsedAt: null, contentHash: 'test',
    metadataJson: JSON.stringify({ kind: 'url', originUrl: id }) };
  const calls: string[] = [];
  const load = (text: string) => loadSourceForIngest(ref, 'general', {
    fetchUrlSource: url => fetchUrlSource(url, {
      resolver: async () => [{ address: '93.184.216.34', family: 4 }],
      transport: async () => {
        calls.push(url);
        return { status: 200, headers: { 'content-type': 'text/html' },
          body: (async function* () { yield Buffer.from(text); })(), close() {} };
      },
    }),
  });
  const iframe = '<iframe src="report.html"><div data-k="local">Old reading 99</div></iframe>';
  await expect(load(iframe)).rejects.toThrow(/正文/);
  const result = await load('<table><tr><td>' + iframe + '72.1</td><td><video>99</video>52</td></tr></table>');
  expect(result.cleanText).toBe('| 72.1 | 52 |');
  expect(calls).toEqual([id, id]);
});

it('隐藏的媒体不引入字距，画布或播放器保留占位，图注照常保留', () => {
  expect(render('12<iframe hidden>99</iframe><audio>99</audio>34')).toBe('1234');
  expect(render('12<video style="display:none">99</video>34')).toBe('1234');
  expect(render('12<canvas>99</canvas>34')).toBe('12 34');
  expect(render('<figure><audio controls>99</audio><figcaption>72.1</figcaption></figure>')).toBe('72.1');
});

it.each(['iframe', 'video', 'audio', 'canvas', 'noembed', 'noframes'])(
  '媒体与嵌入区域 %s 的回退文本不能污染标题和读数', tag => {
    const hidden = '<' + tag + ' src="report.html"><h1>Old 99</h1><div data-k="local">99</div></' + tag + '>';
    const doc = parseHtml('input.html', hidden + '<h1>72.1</h1>', 'https://example.org/notes');
    expect(doc.title).toBe('72.1');
    expect(doc.cleanText).toBe('# 72.1');
    expect(render(hidden)).toBe('');
    const numeric = '<' + tag + '>99</' + tag + '>';
    expect(render('<table><tr><td>' + numeric + '72.1</td></tr></table>')).toBe('| 72.1 |');
    expect(render('<pre>' + numeric + '72.1</pre>')).not.toContain('99');
    expect(render('<p>72.1</p>' + hidden)).toBe('72.1');
  },
);

it.each(['gap:20px', 'column-gap:2em', 'gap:0 20px', 'gap:20px!important;column-gap:0', 'column-gap:2%;gap:0 10px'])(
  '横向排列有明确列距时保留独立读数 %s', gap => {
    const values = '<span style="display:inline-flex;' + gap + '"><span>12</span><span>34.5%</span></span>';
    expect(render('<table><tr><td>' + values + '</td></tr></table>')).toBe('| 12<br>34.5% |');
    expect(render('<pre>' + values + '</pre>')).toContain('12\n34.5%');
    expect(parseHtml('x.html', '<h1>' + values + '</h1>').title).toBe('12 34.5%');
    expect(render(values).split(/\s+/)).toEqual(['12', '34.5%']);
  },
);

it.each(['row-gap:20px', 'gap:20px 0', 'column-gap:0px!important;gap:20px', 'gap:20px;column-gap:normal'])(
  '横向无列距不拆开连续读数 %s', gap => {
    expect(render('<span style="display:flex;' + gap + '"><span>12</span><span>34.5%</span></span>')).toBe('1234.5%');
  },
);

it.each(['width="0"', 'height="0"', 'width="0%"', 'height="0px"', 'style="width:0"', 'style="height:0em"'])(
  '零尺寸 SVG 不贡献读数，可见区域仍能引用其定义 %s', attrs => {
    const svg = '<svg ' + attrs + '><text id="origin" x="1" y="22">99</text></svg>';
    expect(render(svg)).toBe('');
    expect(render('<table><tr><td>' + svg + '72.1</td></tr></table>')).toBe('| 72.1 |');
    expect(render(svg + '<svg width="60" height="40"><use href="#origin"/></svg>')).toBe('99');
  },
);

it('SVG 根视口允许内联尺寸覆盖属性，use 的宽高只影响创建视口的引用', () => {
  const text = '<text x="1" y="20">99</text>';
  expect(render('<svg width="0" style="width:60px">' + text + '</svg>')).toBe('99');
  expect(render('<svg width="60" style="width:0!important;width:60px">' + text + '</svg>')).toBe('');
  for (const tag of ['symbol', 'svg', 'g']) {
    const image = '<svg><defs><' + tag + ' id="p">' + text + '</' + tag + '></defs><use width="0" href="#p"/></svg>';
    expect(render(image)).toBe(tag === 'g' ? '99' : '');
  }
});

it('零宽视口与简单数值标签的右边界以实际可见区域为准', () => {
  const image = (tag: string, attrs = '') => render('<svg width="72" height="40" ' + attrs + '>' + tag + '</svg>');
  const label = '<text x="72" y="22">99</text>';
  expect(image(label)).toBe('');
  expect(image(label, 'overflow="visible"')).toBe('99');
  expect(image(label, 'viewBox="0 0 180 54"')).toBe('99');
  expect(image(label, 'viewBox="0 0 0 54"')).toBe('');
  expect(image(label, 'text-anchor="end"')).toBe('99');
  expect(image(label, 'style="width:120px"')).toBe('99');
  expect(image('<text x="75" y="22" dx="-28">99</text>')).toBe('99');
  expect(image('<text x="75" y="22"><tspan x="3">99</tspan></text>')).toBe('99');
  expect(image('<text x="5" y="22">99</text>', 'style="max-width:0"')).toBe('');
  expect(render('<svg width="0" style="min-width:80px"><text x="1" y="22">99</text></svg>')).toBe('99');
});

it.each(['', '<i hidden>99</i>', '<!--note-->', '<span style="display:none">99</span>'])(
  '独立空块保留两侧读数的行界 %s', inside => {
    const values = '12<span style="display:block;height:10px">' + inside + '</span>34.5%';
    expect(render('<table><tr><td>' + values + '</td></tr></table>')).toBe('| 12<br>34.5% |');
    expect(render('<pre>' + values + '</pre>')).toContain('12\n34.5%');
    expect(parseHtml('x.html', '<h1>' + values + '</h1>').title).toBe('12 34.5%');
    expect(render('<p>' + values + '</p>').split(/\s+/)).toEqual(['12', '34.5%']);
    expect(render(values.replace('display:block', 'display:none'))).toBe('1234.5%');
    expect(render(values.replace('display:block', 'display:inline'))).toBe('1234.5%');
  },
);

it('标题与预格式化文字内的原生空块不会合并相邻读数', () => {
  expect(render('<pre>12<div></div>34.5%</pre>')).toContain('12\n34.5%');
  expect(parseHtml('x.html', '<h1>12<div></div>34.5%</h1>').title).toBe('12 34.5%');
});

it('预格式化块内连续的原生段落有行界，连续的行内数字不加间隔', () => {
  expect(render('<pre><div>12</div><div>34.5%</div></pre>')).toContain('12\n34.5%');
  // Chromium 的 innerText 同时保留原生换行及其两侧的块界。这里逐字核对，避免吞掉中间的空白行。
  expect(render('<pre><div>12</div>\n<div>34.5%</div></pre>')).toBe('```\n12\n\n\n34.5%\n```');
  expect(render('<pre><div style="display:inline">12</div><div style="display:inline">34.5%</div></pre>'))
    .toContain('1234.5%');
  expect(render('<span>12</span><span>34.5%</span>')).toBe('1234.5%');
});

it('自动补全候选不参与表格读数、标题、代码和正文存在性判断', () => {
  const items = '<datalist id="suggest"><option>99</option><option>75</option></datalist>';
  expect(render(items)).toBe('');
  expect(render('<table><tr><td>A</td><td>' + items + '72.1</td></tr></table>')).toBe('| A | 72.1 |');
  expect(parseHtml('x.html', '<h1>' + items + '72.1</h1>').title).toBe('72.1');
  expect(render('<pre>' + items + '72.1</pre>')).not.toContain('99');
});

it('选项分组、多个可见条目和连续控件不能把不同读数拼成一个值', () => {
  const options = '<optgroup disabled><option>0</option></optgroup><option>1</option><option>2</option>';
  expect(render('<select>' + options + '</select>')).toBe('1');
  expect(render('<select><option>1</option></select><select><option>2</option></select>')).toBe('1 2');
  for (const attr of ['multiple', 'size="4"']) {
    const list = '<select ' + attr + '><option>72.1</option><option selected value="private">99</option></select>';
    expect(render(list)).toBe('☐ 72.1 ☑ 99');
    expect(render(list.replace('<option>', '<option style="display:none">'))).toBe('☑ 99');
  }
  expect(render('<select><option disabled>72.1</option></select>')).toBe('');
  expect(render('<select hidden><option>72.1</option></select>')).toBe('');
  expect(render('<select><option>72<script>99</script>.1</option></select>')).toBe('72.1');
});

it.each(['font-size:0', 'font-size:0px', 'font-size:0%', 'font-size:0em', 'font: italic 0px/1 serif'])(
  '字号为零的数字不占字距，后代可显式恢复文字 %s', style => {
    const span = (body: string) => '<span style="' + style + '">' + body + '</span>';
    expect(render(span('99') + '72.1')).toBe('72.1');
    expect(render('7' + span('99') + '2.1')).toBe('72.1');
    expect(render(span('99<span style="font-size:120%">98</span><b style="font-size:12px">72.1</b>'))).toBe('**72.1**');
    expect(render(span('99<span style="font:1rem serif">72.1</span>'))).toBe('72.1');
    expect(render('<pre>' + span('99') + '72.1</pre>')).not.toContain('99');
  },
);

it('按声明优先级核对字号，不能把行高为零当成零字号', () => {
  expect(render('<span style="font:12px/0 serif">72.1</span>')).toBe('72.1');
  expect(render('<span style="font-size:0!important;font:16px serif">99</span>72.1')).toBe('72.1');
  expect(render('<span style="font-size:0;font:16px serif">72.1</span>')).toBe('72.1');
  expect(render('<svg><text font-size="0">99</text><text>72.1</text></svg>')).toBe('72.1');
});

it.each(['<hr>', '<img src="x">', '<html><body hidden>72.9</body></html>', '<html hidden><body>72.9</body></html>'])(
  '没有可见正文的整页不能从格式标记推断数据 %s',
  html => expect(parseHtml('page.html', html, 'https://example.org/a').cleanText).toBe(''),
);

it.each([
  'display:none/*old*/', 'display:none ! important', 'display/**/: /*old*/none !important',
  'color; display:none', 'display:none; display:invalid', 'display:inline; display:none',
  'display:none !important; display:block', 'visibility:visible; VISIBILITY: HIDDEN ! IMPORTANT',
  'display:n\\6f ne', 'd\\69splay:none',
])('内联声明隐藏的旧数值不进入正文 %s', style => {
  expect(render('<span style="' + style + '">12</span><span>34</span>')).toBe('34');
});

it.each(['display:block!important;display:none', 'display:none!important;display:grid ! important'])(
  '内联优先级令块级读数可见，必须与下一行分隔 %s', style => {
    expect(render('<span style="' + style + '">12</span><span>34</span>')).toBe('12  \n34');
    const nested = '<span style="' + style + '">';
    expect(render(nested + '12<span>34</span></span>')).toBe(style.includes('grid') ? '12  \n34' : '1234');
    expect(render(nested + '<span>12<span>34</span></span></span>')).toBe('1234');
  },
);

it.each([
  'display:none; display:inline', 'visibility:hidden;visibility:visible',
  'display:none;all:initial', 'display:no/**/ne', 'display:none !unknown',
  "content:'example;display:none;';color:blue",
])('先后顺序、优先级与声明中的字符串不误删可见数据 %s', style => {
  expect(render('<span style="' + style + '">12</span><span>34</span>')).toBe('1234');
});

it.each([
  ['div', 'content-visibility:hidden', false],
  ['span', 'content-visibility:hidden', true],
  ['div', 'display:inline;content-visibility:hidden', true],
  ['span', 'display:inline-block;content-visibility:hidden', false],
  ['div', 'content-visibility:hidden;content-visibility:visible', true],
  ['div', 'content-visibility:hidden!important;content-visibility:visible', false],
  ['span', 'opacity:0', false],
  ['div', 'opacity:0%', false],
  ['div', 'opacity:0.001', true],
  ['div', 'opacity:0;opacity:1', true],
] as const)('内联 %s 的 %s 符合浏览器的子项可见性', (tag, style, visible) => {
  const html = '<' + tag + ' style="' + style + '"><span>123</span></' + tag + '>';
  expect(render(html)).toBe(visible ? '123' : '');
});

it.each([
  'inline flow-root', 'flow-root inline', 'inline flex', 'flex inline', 'inline grid', 'grid inline',
  'block flow', 'flow', 'inline list-item flow-root', 'table-cell', 'inherit',
])('显式 display:%s 的独立容器尊重内容隐藏', display => {
  expect(render('<div><span style="display:' + display + ';content-visibility:hidden">99</span></div>')).toBe('');
});

it.each(['inline flow', 'list-item inline', 'inline list-item', 'block table', 'inline table', 'contents'])(
  '显式 display:%s 的非独立内容保持可见', display => {
    expect(render('<span style="display:' + display + ';content-visibility:hidden">34</span>')).toBe('34');
  },
);

it('显式 visibility 覆盖只恢复子项，display:none 仍然隐藏整棵子树', () => {
  const nested = '<b style="visibility:visible">34</b>';
  expect(render('<div style="visibility:hidden">12' + nested + '56</div>')).toBe('**34**');
  expect(render('<div style="display:none">12' + nested + '56</div>')).toBe('');
});

it.each(['opacity:0', 'visibility:hidden'])('隐藏但占位的 %s 保留数值间隔与条目编号', style => {
  const hole = '<span style="' + style + '">0000</span>';
  expect(render('<p>12' + hole + '34</p>')).toBe('12 34');
  expect(render('<p>12<em>' + hole + '</em>34</p>')).toBe('12 34');
  expect(render('<pre>12' + hole + '34</pre>')).toContain('12 34');
  const list = (attrs: string, extra = '') => render('<ol ' + attrs + '><li>甲</li><li style="' + style + '"' + extra
    + '>乙</li><li>丙</li></ol>');
  expect(list('reversed start="5"')).toBe('5.  甲\n3.  丙');
  expect(list('reversed')).toBe('3.  甲\n1.  丙');
  expect(list('start="5"', ' value="9"')).toBe('5.  甲\n10.  丙');
  expect(render('<p>12<span style="display:none;' + style + '">0000</span>34</p>')).toBe('1234');
});

it('倒序列表的默认起点与占位项的实际递减分别核对', () => {
  function list(style: string, attrs = 'reversed') {
    return render('<ol ' + attrs + '><li>甲</li><li style="' + style + '">乙</li><li>丙</li></ol>');
  }
  expect(list('content-visibility:hidden')).toBe('2.  甲\n0.  丙');
  expect(list('content-visibility:hidden', 'reversed start="5"')).toBe('5.  甲\n3.  丙');
  expect(list('visibility:hidden')).toBe('3.  甲\n1.  丙');
  expect(list('display:none')).toBe('2.  甲\n1.  丙');
  for (const display of ['block', 'inline', 'flex']) {
    expect(list('display:' + display)).toBe('2.  甲\n乙\n1.  丙');
  }
});

it('列表跳过显示隐藏且另设了编号的条目', () => {
  const html = '<ol><li>甲</li><li style="display:none" value="90">乙</li><li>丙</li></ol>';
  expect(render(html)).toBe('1.  甲\n2.  丙');
});

it('有完整的可见副本时不采用缺少操作数的分式', () => {
  const html = '<span class="katex"><span class="katex-mathml"><math><mfrac><mn hidden>99</mn><mn>10</mn>' +
    '</mfrac></math></span><span class="katex-html">2/10</span></span>';
  expect(render(html)).toBe('2/10');
});

it.each([
  '<msqrt><mn hidden>99</mn></msqrt>',
  '<msqrt></msqrt>',
  '<semantics><mn hidden>9</mn></semantics>',
  '<semantics><mphantom><mn>9</mn></mphantom></semantics>',
  '<semantics><mrow></mrow></semantics>',
  '<mrow></mrow>',
  '<mspace width="10em"/>',
  '<mo>-</mo>',
  '<mrow><mo>−</mo><mspace width="1em"/></mrow>',
  '<mrow><mi>a</mi><mo>+</mo></mrow>',
  '<mrow><mo>+</mo><mn></mn></mrow>',
  '<mrow><mo>+</mo><mphantom><mn>9</mn></mphantom></mrow>',
  '<mfrac><mn>2</mn><mrow><mo>-</mo><mn hidden>99</mn></mrow></mfrac>',
  '<msub><mi>v</mi><mrow><mn>1</mn><mn hidden>99</mn></mrow></msub>',
  '<mrow><mo>+</mo><mn hidden>99</mn></mrow>',
])('配有可见副本时，隐藏的数学片段不能导致空根式或残留运算符 %s', expression => {
  const html = '<span class="katex"><span class="katex-mathml"><math><mi>x</mi><mo>=</mo>' +
    expression + '</math></span><span class="katex-html">x=√10</span></span>';
  expect(render(html)).toBe('x=√10');
});

it.each([false, true])('预格式化块也保留指数、下标、分式和可见副本，表格内 %s', inTable => {
  const html = '<pre><code>  12<sup>3</sup><br>5<sub>4</sub>\n\n\n' +
    '<math><mfrac><mn>1</mn><mn>2</mn></mfrac></math>\n' +
    '<span class="katex"><span class="katex-mathml"><math><mn>77</mn></math></span>' +
    '<span class="katex-html">77</span></span></code></pre>';
  const text = render(inTable ? '<table><tr><td>' + html + '</td></tr></table>' : html);
  expect(text).toContain('  12^{3}\n5_{4}\n\n\n$\\frac{1}{2}$\n$77$\n');
});

it('根式中的数字文本和无配对公式的可见数字保留', () => {
  expect(render('<math><msqrt>10</msqrt></math>')).toBe('$\\sqrt{10}$');
  expect(render('<math><mn>72.1</mn><mn hidden>72.9</mn></math>')).toBe('$72.1$');
});

it.each([
  '<mi>x</mi><mo>=</mo><mn>2</mn><mo>+</mo><mrow></mrow><mo>.</mo>',
  '<mi>x</mi><mo>=</mo><mn>2</mn><mo>+</mo><mrow></mrow><mo>。</mo>',
  '<mi>x</mi><mo>=</mo><mn>2</mn><mo>+</mo><mrow></mrow><mo>)</mo>',
  '<mi>x</mi><mo>=</mo><mn>2</mn><mo>+</mo><mrow></mrow><mtext> kg</mtext>',
])('公式结尾的标点和单位不能补足丢失的数字 %s', expression => {
  const html = '<span class="katex"><span class="katex-mathml"><math><mrow>' + expression + '</mrow></math></span>' +
    '<span class="katex-html">x=2+7.</span></span>';
  expect(render(html)).toBe('x=2+7.');
});

it.each(['x=(2+y)', 'x=2+y+3', 'x=2+y+y', 'x=(2+y)+z', 'x=2+f+3'])(
  'KaTeX 的 MathML 缺少中间变量时使用完整可见式 %s',
  source => {
    const html = katex.renderToString(source).replace(/<annotation\b[^>]*>[\s\S]*?<\/annotation>/g, '');
    const partial = html.replace(/<mi>[yf]<\/mi>/, '<mrow></mrow>');
    expect(partial).not.toBe(html);
    expect(render(html)).toBe('$' + source + '$');
    expect(render(partial).replace(/\\=/g, '=')).toBe(source);
  },
);

it('保留完整 KaTeX 分式、希腊字母和上标，不把可见排版顺序当成数学顺序', () => {
  const source = 'x=\\frac{\\alpha}{y^2}';
  const html = katex.renderToString(source);
  expect(render(html)).toBe('$' + source + '$');
  expect(render(html.replace(/<annotation\b[^>]*>[\s\S]*?<\/annotation>/g, '')))
    .toBe('$x=\\frac{α}{y^{2}}$');
});

it.each(['x=\\frac{2+y}{3}', 'x=\\frac{2}{y+3}', 'x=2+y^3', 'x=\\sqrt{2+y}', 'x=y_3'])(
  'KaTeX 复杂排版缺少可靠语义时不能把定位内容当成线性文字 %s',
  source => {
    const original = katex.renderToString(source);
    const presentation = original.replace(/<annotation\b[^>]*>[\s\S]*?<\/annotation>/g, '');
    const broken = presentation.replace('<mi>y</mi>', '<mrow></mrow>');
    expect(broken).not.toBe(presentation);
    expect(render(original)).toBe('$' + source + '$');
    expect(render(presentation)).toContain('y');
    expect(() => render('<p>正文 15</p>' + broken)).toThrow(/公式/);
    expect(() => render(presentation.replace(/<math\b[\s\S]*?<\/math>/, ''))).toThrow(/公式/);
    const lost = original.replace('<mi>y</mi>', '<mrow></mrow>');
    expect(render(lost)).toBe('$' + source + '$');
  },
);

it.each(['x=\\frac{2+y}{3}', 'x=\\frac{2}{y+3}', 'x=2+y^3', 'x=2+y+3'])(
  'KaTeX 注解漏变量时仍可核对并保留完整展示树 %s',
  source => {
    const html = katex.renderToString(source);
    const damaged = html.replace(source + '</annotation>', source.replace('y', '') + '</annotation>');
    expect(damaged).not.toBe(html);
    expect(render(damaged)).toBe(render(html.replace(/<annotation\b[^>]*>[\s\S]*?<\/annotation>/g, '')));
  },
);

it.each(['x_2=', '\\tilde{x}_2=', 'i^*', 'j^*', 'x=\n\\frac{1}{2}', 'a\\text{  b  c}'])(
  '与排版相符的 TeX 注解逐字保留 %s',
  source => {
    const html = katex.renderToString(source, { displayMode: true });
    expect(render(html)).toBe('$$' + source + '$$');
  },
);

it('TeX 注解中百分号注释的终止换行不能在 HTML 清洗时丢失', () => {
  const source = 'x=1 % 说明\n+2';
  expect(render(katex.renderToString(source))).toBe('$' + source + '$');
});

it.each([
  ['x=-2', '<mo>−</mo>', '', 'x=−2'],
  ['x=2+3', '<mo>+</mo>', '', 'x=2+3'],
  ['x=27.3', '27.3', '273', 'x=27.3'],
  ['x=27.3', '27.3', '72.3', 'x=27.3'],
  ['x=2+3', '<mo>+</mo>', '<mo>−</mo>', 'x=2+3'],
])('真实 KaTeX 线性公式的符号、次序和小数点按可见副本核对 %s %s', (source, target, replacement, expected) => {
  const html = katex.renderToString(source).replace(/<annotation\b[^>]*>[\s\S]*?<\/annotation>/g, '');
  const partial = html.replace(target, replacement);
  expect(partial).not.toBe(html);
  expect(render(partial).replace(/\\=/g, '=')).toBe(expected);
});

it('无内部排版标签的线性公式也按完整可见值核对', () => {
  const html = '<span class="katex"><span class="katex-mathml"><math><mi>x</mi><mo>=</mo><mn>273</mn></math></span>' +
    '<span class="katex-html">x=27.3</span></span>';
  expect(render(html)).toBe('x=27.3');
});

it.each([
  ['x=\\frac{2}{13}', 'x=\\frac{32}{1}'],
  ['x=10^{12}', 'x=10^{1}2'],
  ['x=\\sqrt{25}', 'x=\\sqrt{2}5'],
  ['x=2^{34}+5', 'x=23^{4}+5'],
])('KaTeX 相同文字位于不同的分子分母、根式或上下标时区分布局 %s', (source, wrong) => {
  const html = katex.renderToString(source);
  const changed = katex.renderToString(wrong);
  const broken = html.replace(source + '</annotation>', wrong + '</annotation>');
  expect(broken).not.toBe(html);
  expect(render(broken)).toBe(render(html.replace(/<annotation\b[^>]*>[\s\S]*?<\/annotation>/g, '')));
  const badTree = changed.replace(/<annotation\b[^>]*>[\s\S]*?<\/annotation>/g, '').match(/<math\b[\s\S]*?<\/math>/)![0];
  expect(() => render(html.replace(/<math\b[\s\S]*?<\/math>/, badTree))).toThrow(/公式/);
});

it.each(['<mphantom><mn>000</mn></mphantom>', '<mn style="opacity:0">99</mn>',
  '<mn style="visibility:hidden">99</mn>', '<mn style="color:transparent">99</mn>',
  '<mstyle mathcolor="transparent"><mn>99</mn></mstyle>', '<mspace width="2em"/>'])(
  'MathML 保留占位间隔，不采纳隐藏内容 %s', gap => {
    const math = '<math><mn>12</mn>' + gap + '<mn>34</mn></math>';
    expect(render('<p>R=' + math + '</p>')).toMatch(/^R=\$12\\(?:,|quad | )34\$$/);
    expect(render('<math>' + gap + '</math>')).toBe('');
  },
);

it.each(['1\\phantom{0}2', '1\\hphantom{00}2', '1\\quad 2'])('KaTeX 丢失注解时仍区分可见数字 %s', tex => {
  const math = katex.renderToString(tex);
  const bare = math.replace(/<annotation\b[^>]*>[\s\S]*?<\/annotation>/g, '');
  expect(render(bare)).toMatch(/^(?:\$1\\(?:,|quad | )2\$|1 2)$/);
  const damaged = math.replace(tex + '</annotation>', '12</annotation>');
  expect(render(damaged)).toBe(render(bare));
});

it('KaTeX 同一字符的粗体标记与数学含义保留', () => {
  const tex = '\\mathbf{v}+v';
  const html = katex.renderToString(tex).replace(tex + '</annotation>', 'v+v</annotation>');
  expect(render(html)).toBe('$' + tex + '$');
});

it.each([
  ['rgba(0, 0, 0, 0)', true], ['rgb(20 20 20 / 0%)', true], ['hsl(200 0% 0% / 0%)', true],
  ['#fff0', true], ['#00aa1100', true], ['#000', false], ['#000001', false], ['#fff1', false],
  ['rgb(0,0,0)', false], ['rgb(20 20 20 / 0.1)', false], ['#00000001', false],
] as const)('显式颜色的透明通道 %s 只在完全透明时留空', (color, empty) => {
  const value = '<span style="color:' + color + '">99</span>';
  expect(render('<p>12' + value + '34</p>')).toBe(empty ? '12 34' : '129934');
  expect(render('<p style="color:transparent">' + value + '</p>')).toBe(empty ? '' : '99');
  const math = '<math><mn>12</mn><mn mathcolor="' + color + '">99</mn><mn>34</mn></math>';
  expect(render(math)).toBe(empty ? '$12\\,34$' : '$129934$');
});

it('透明文字子项仍能恢复颜色，普通文字也不能带入透明的旧读数', () => {
  expect(render('<p>12<span style="color:transparent">99</span>34</p>')).toBe('12 34');
  expect(render('<p style="color:transparent">旧值 0 <span style="color:red">新值 34</span></p>')).toBe('新值 34');
});

it.each([
  ['A\\xrightarrow{k}B', 'A\\xleftarrow{k}B'],
  ['\\overrightarrow{AB}', '\\overleftarrow{AB}'],
  ['\\widehat{x}', '\\widetilde{x}'],
  ['x\\cancel{y}', 'x\\bcancel{y}'],
  ['\\xrightarrow{}', '\\xleftarrow{}'],
])('保留 KaTeX 图形表达的符号，方向与几何不同时不能采用注解 %s', (source, wrong) => {
  const html = katex.renderToString(source);
  expect(render(html)).toBe('$' + source + '$');
  expect(() => render(html.replace(source + '</annotation>', wrong + '</annotation>'))).toThrow(/公式/);
});

it.each(['<mphantom><mn>99</mn></mphantom>', '<mn style="opacity:0">99</mn>', '<mspace width="2em"/>',
  '<mtext>&nbsp;</mtext>', '<mtext> </mtext>', '<mrow><mtext> </mtext></mrow>'])(
  '纯占位 MathML 不会成为正文，行文中和组合公式中仍保留边界 %s', gap => {
    expect(render('<math>' + gap + '</math>')).toBe('');
    expect(render('<p>12<math>' + gap + '</math>34</p>')).toBe('12 34');
    expect(render('<p><math><mn>12</mn>' + gap + '<mn>34</mn></math></p>')).toBe('$12\\,34$');
  },
);

it.each(['<mn>12</mn><mtext>&nbsp;34</mtext>', '<mtext>12 </mtext><mn>34</mn>', '<mtext>12 34</mtext>'])(
  '有文字的 MathML 文本节点也保留读数之间的空白 %s',
  body => expect(render('<math>' + body + '</math>')).toBe('$12\\,34$'),
);

it.each([
  ['12 34', '1234'], ['12 34', '1 234'], ['1 234', '12 34'], ['1234', '1 234'], ['10 kg', '10kg'],
])('KaTeX 文字内的空格位置不同不能采用损坏注解 %s → %s', (value, wrong) => {
  const tex = '\\text{' + value + '}';
  const html = katex.renderToString(tex);
  const changed = html.replace(tex + '</annotation>', '\\text{' + wrong + '}</annotation>');
  expect(render(html)).toBe('$' + tex + '$');
  expect(render(changed).replace(/\u00a0/g, ' ')).toBe(value);
});

it('KaTeX 隐藏间隔仍有完整展示树时保留公式格式', () => {
  const math = katex.renderToString('1\\phantom{0}2').replace(/<annotation\b[^>]*>[\s\S]*?<\/annotation>/g, '');
  expect(render(math)).toBe('$1\\,2$');
});

it.each(['\\phantom{0}', '\\hphantom{00}', '\\textcolor{transparent}{0}'])(
  '分式和根式的透明片段 %s 只表示间隔，隐藏内容不进入公式',
  blank => {
    for (const pattern of ['\\frac{1GAP2}{3}', '\\sqrt{1GAP2}']) {
      const html = katex.renderToString(pattern.replace('GAP', blank));
      const expected = '$' + pattern.replace('GAP', '\\,') + '$';
      expect(render(html)).toBe(expected);
      expect(render(html.replace(/<annotation\b[^>]*>[\s\S]*?<\/annotation>/g, ''))).toBe(expected);
    }
  },
);

it.each(['\\phantom{72.9}', '\\hphantom{72.9}', '\\textcolor{transparent}{72.9}', '\\qquad', '\\text{ }', '\\;'])(
  '只有占位的 KaTeX 公式 %s 不能用隐藏注解充当正文或拼接数字', tex => {
    const html = katex.renderToString(tex);
    for (const source of [html, html.replace(/<annotation\b[^>]*>[\s\S]*?<\/annotation>/g, '')]) {
      expect(render(source)).toBe('');
      expect(render('<p>12' + source + '34</p>')).toBe('12 34');
    }
  },
);

it.each(['\\phantom{72.9}', '\\hphantom{72.9}', '\\textcolor{transparent}{72.9}', '\\qquad', '\\text{ }', '\\;'])(
  '只含 MathML 的 %s 也不能从空展示树重新引入注解', tex => {
    const math = katex.renderToString(tex, { output: 'mathml' });
    expect(render(math)).toBe('');
    expect(render('<p>12' + math + '34</p>')).toBe('12 34');
    expect(render(math.replace(tex + '</annotation>', '99</annotation>'))).toBe('');
  },
);

it('原生 MathML 的空展示树、占位和嵌套注解都不提供正文', () => {
  const ghost = '<semantics><mphantom><mn>99</mn></mphantom><annotation encoding="application/x-tex">99</annotation></semantics>';
  expect(render('<math>' + ghost + '</math>')).toBe('');
  expect(render('<math><mn>12</mn>' + ghost + '<mn>34</mn></math>')).toBe('$12\\,34$');
  expect(render('<math><semantics><mrow/><annotation encoding="application/x-tex">99</annotation></semantics></math>')).toBe('');
});

it.each(['P(A|B)=0.72', 'x=1 % comment\n+2', '\\left|x\\right|', '\\begin{array}{c|c}1&2\\\\3&4\\end{array}'])(
  '表格内的数学竖线和注释换行采用完整原文 %s', source => {
    const formula = katex.renderToString(source);
    for (const span of ['', ' colspan="2"']) {
      const result = render('<table><tr><td>score</td><td' + span + '>' + formula + '</td></tr></table>');
      expect(result).toContain('$' + source + '$');
      expect(result).toContain('score');
    }
  },
);

it.each(['defs', 'symbol', 'desc', 'metadata', 'clipPath', 'mask', 'pattern', 'marker'])(
  'SVG 的说明与未引用的定义 %s 不能作为可见读数', tag => {
    const internal = '<' + tag + '><text>99</text></' + tag + '>';
    expect(render('<svg>' + internal + '</svg>')).toBe('');
    expect(render('<svg>' + internal + '<text>34</text></svg>')).toBe('34');
    expect(render('<svg>' + internal + '<text>12</text><text x="100">34</text></svg>')).toMatch(/^12\s+34$/);
  },
);

it('SVG 内直接说明与隐藏值不混入读数，独立定位的文本仍可分辨', () => {
  expect(render('<svg><desc>99</desc><text>34</text></svg>')).toBe('34');
  expect(render('<svg><text>12<tspan>3</tspan><tspan x="99">45</tspan></text></svg>')).toMatch(/^123\s+45$/);
  expect(render('<svg><text style="display:none">99</text><text>34</text></svg>')).toBe('34');
});

it.each(['href', 'xlink:href'])('SVG 引用本页文字 %s 时按出现次序读取，不重复读取定义区', attr => {
  const html = '<svg><title>99</title><defs><text id="score">92.5</text><text>77</text></defs>' +
    '<symbol id="label"><desc>88</desc><text>完成率</text></symbol><use ' + attr + '="#label"/>' +
    '<use ' + attr + '="#score"/><use ' + attr + '="https://example.org/external.svg#score"/></svg>';
  const page = parseHtml('chart.htm', html);
  expect(page.cleanText).toMatch(/^完成率\s+92\.5$/);
  expect(page.title).toBe('chart');
  expect(page.metadata.webTitle).toBeUndefined();
});

it('SVG 引用只取可见文字，隐藏项和循环引用都不会拼进读数', () => {
  const svg = '<svg><defs><g id="label"><text>42</text><text style="display:none">99</text></g>' +
    '<g id="loop"><use href="#loop"/></g></defs><use href="#label"/><use href="#loop"/></svg>';
  expect(render(svg)).toBe('42');
});

it.each(['display="none"', 'opacity="0"', 'visibility="hidden"', 'fill-opacity="0"', 'fill="none"', 'fill="transparent"'])(
  'SVG 自带的显示属性 %s 在文字和父容器上均生效', attrs => {
    const hidden = '<g ' + attrs + '><text>99</text></g>';
    expect(render('<svg>' + hidden + '</svg>')).toBe('');
    expect(render('<svg><text ' + attrs + '>99</text><text>34</text></svg>')).toBe('34');
    expect(render('<svg>' + hidden + '<text>34</text></svg>')).toBe('34');
  },
);

it('SVG 内联样式可覆盖属性，use 直接引用的分段文字和独立显示时相同', () => {
  const text = '<text id="a">12<tspan x="60">34</tspan></text>';
  const copied = render('<svg><defs>' + text + '</defs><use href="#a"/></svg>');
  expect(copied).toBe(render('<svg>' + text + '</svg>'));
  expect(copied).toMatch(/^12\s+34$/);
  expect(render('<svg><text display="none" style="display:block">77</text></svg>')).toBe('77');
  expect(render('<svg><text fill="none" stroke="red">77</text></svg>')).toBe('77');
  expect(render('<svg><g fill="none"><text fill="blue">77</text></g></svg>')).toBe('77');
});

it.each(['$P(A|B)=0.72$', '$x_i=2$', '$x=1 % comment\n+2$', '$$A|B$$', '\\(x_i=5\\)', '\\[x=2\\]'])(
  '原始 HTML 文本内已定界的 TeX 在表格和行内保持逐字符一致 %s', tex => {
    expect(render('<p>得分 ' + tex + '。</p>')).toBe('得分 ' + tex + '。');
    expect(render('<table><tr><td>' + tex + '</td></tr></table>')).toContain(tex);
    expect(render('<pre>' + tex + '</pre>')).toContain(tex);
  },
);

it.each([
  ['<mi>x</mi><mo>=</mo><mn>72.1</mn><mo>%</mo><mo>+</mo><mn>10</mn>', 'x=72.1\\%+10'],
  ['<mfrac><mrow><mn>80</mn><mo>%</mo></mrow><mn>2</mn></mfrac>', '\\frac{80\\%}{2}'],
  ['<mtext>#1_A&amp;B</mtext>', '\\#1\\_A\\&B'],
  ['<mo>{</mo><mi>x</mi><mo>}</mo>', '\\{x\\}'],
] as const)('MathML 字面符号需要在 TeX 中保持可见 %s', (xml, expected) => {
  const result = render('<math>' + xml + '</math>');
  expect(result).toBe('$' + expected + '$');
  expect(() => katex.renderToString(result.slice(1, -1))).not.toThrow();
});

it('分式排版顺序不同或可见副本含隐藏旧值，仍使用完整的 MathML', () => {
  const html = '<span class="katex"><span class="katex-mathml"><math><mfrac><mn>3</mn><mn>7</mn></mfrac></math></span>' +
    '<span class="katex-html"><span hidden>1988</span>73</span></span>';
  expect(render(html)).toBe('$\\frac{3}{7}$');
});

it.each(['<mn hidden>99</mn>', '<mn style="display:none">99</mn>',
  '<mrow style="display:none"><mn>99</mn></mrow>', '<mrow><mn hidden>99</mn></mrow>', '<mrow/>'])(
  '明确隐藏或留空的展示树不回填注解和替代文本 %s', body => {
    const tex = '<semantics>' + body + '<annotation encoding="application/x-tex">2 &lt; 3</annotation></semantics>';
    expect(render('<math><mstyle mathvariant="normal">' + tex + '</mstyle></math>')).toBe('');
    const old = '<semantics>' + body + '<annotation encoding="application/x-tex">88</annotation></semantics>';
    for (const tree of [old, body]) {
      expect(render('<math alttext="77">' + tree + '</math>')).toBe('');
      expect(render('<math alttext="77"><mn>72.1</mn>' + tree + '</math>')).toBe('$72.1$');
    }
  },
);

it('明确缺席展示树时可保留 TeX 或 alttext', () => {
  expect(render('<math alttext="77"><semantics><annotation encoding="application/x-tex">72.1</annotation></semantics></math>'))
    .toBe('$72.1$');
  expect(render('<math alttext="72.1"></math>')).toBe('$72.1$');
});

it('结构化数学的子树也保留语义节点中的数字和可见 TeX 注解', () => {
  const value = '<semantics><mn>3</mn></semantics>';
  const fraction = render('<math><mfrac linethickness="0">' + value + '<mn>2</mn></mfrac></math>');
  expect(fraction).toContain('<mn>3</mn><mn>2</mn>');
  expect(render('<math><mstyle mathvariant="normal">' + value + '</mstyle></math>')).toContain('<mn>3</mn>');
  const tex = '<semantics><annotation-xml><mn hidden>99</mn></annotation-xml>' +
    '<annotation encoding="application/x-tex">2 &lt; 3</annotation></semantics>';
  const result = render('<math><mstyle mathvariant="normal">' + tex + '</mstyle></math>');
  expect(result).toContain('2 &lt; 3');
  expect(result).not.toContain('99');
});

it.each([
  ['<msubsup><mn>10</mn><mrow></mrow><mn>2</mn></msubsup>', '10^{2}'],
  ['<msubsup><mi>v</mi><mn>1</mn><mrow></mrow></msubsup>', 'v_{1}'],
  ['<msup><mn>10</mn><mrow></mrow></msup>', '10'],
  ['<msub><mi>v</mi><mrow></mrow></msub>', 'v'],
  ['<semantics><mn>72.1</mn><annotation encoding="application/x-tex">72.9</annotation></semantics>', '72.1'],
  ['<semantics><mfrac><mn>2</mn><mn>13</mn></mfrac><annotation encoding="text/tex">\\frac{32}{1}</annotation></semantics>', '\\frac{2}{13}'],
])('原生 MathML 按可见表达式取值，空脚标不消除其余结构 %s', (body, expected) => {
  expect(render('<p>Result = <math>' + body + '</math> kg</p>')).toBe('Result = $' + expected + '$ kg');
});

it.each(['<mfrac><mn>10</mn><mrow></mrow></mfrac>', '<mfrac><mn>10</mn></mfrac>',
  '<mroot><mn>10</mn><mrow></mrow></mroot>'])('原生 MathML 运算数不完整时明确拒绝，不能无声抹去 %s', body => {
  expect(() => render('<p>Result = <math>' + body + '</math> kg</p>')).toThrow(/公式/);
});

it('可见的 TeX 注解仍能说明展示树缺少操作数的公式', () => {
  const html = '<math><semantics><mfrac><mn hidden>99</mn><mn>10</mn></mfrac>' +
    '<annotation encoding="application/x-tex">\\frac{2}{10}</annotation></semantics></math>';
  expect(render(html)).toBe('$\\frac{2}{10}$');
});

it.each([
  '<mi>x</mi><mo>=</mo><mfrac><mn hidden>99</mn><mn>10</mn></mfrac>',
  '<mrow><mi>x</mi><mo>=</mo><mrow><mfrac><mn>2</mn><mn hidden>99</mn></mfrac></mrow></mrow>',
  '<mrow><mi>x</mi><mo>=</mo><mfrac><mn>2</mn><mrow><mn hidden>99</mn></mrow></mfrac></mrow>',
])('公式前缀或嵌套结构不能掩盖缺失的操作数 %s', expression => {
  const html = '<span class="katex"><span class="katex-mathml"><math>' + expression + '</math></span>' +
    '<span class="katex-html">x=2/10</span></span>';
  expect(render(html)).toBe('x=2/10');
});

it.each(['del', 'h1', 'pre', 'a', 'ins'])('隐藏单元格的外层 %s 不能凭空产生正文', tag => {
  const empty = '<' + tag + ' href="a"><span hidden>78</span></' + tag + '>';
  expect(parseHtml('a.html', '<table><tr><td>' + empty + '</td></tr></table>', 'https://example.org/').cleanText).toBe('');
  expect(render(empty)).toBe('');
});

it.each([
  '<mfrac><mn hidden>7</mn><mn hidden>9</mn></mfrac>',
  '<mphantom><mn>72.9</mn></mphantom>',
])('不可见的公式结构 %s 不能把可见副本当重复项', structure => {
  const html = '<span class="katex"><span class="katex-mathml"><math>' + structure + '</math></span>' +
    '<span class="katex-html">72.1</span></span>';
  expect(render(html)).toBe('72.1');
});

it('全空表格不生成虚假的正文，空列与有数据的表格标题保留', () => {
  expect(render('<table><tr><td hidden>78</td><td style="display:none">91</td></tr></table>')).toBe('');
  expect(render('<table><tr><td rowspan="2" hidden>78</td><td></td></tr></table>')).toBe('');
  expect(render('<table><caption>空缺记录</caption><tr><td></td><td></td></tr></table>')).toContain('空缺记录');
  expect(render('<table><tr><td></td><td>0</td></tr></table>')).toBe('|  | 0 |');
});

it('表格内代码的缩进、竖线和连续空行保留', () => {
  const code = 'if ok:\n    print(1 | 2)\n\n\n    print(2)';
  expect(render('<table><tr><td>代码</td><td><pre>' + code + '</pre></td></tr></table>')).toContain(code);
});

it('隐藏的 MathML 副本不抹去可见公式，也不采纳隐藏的 TeX 旧值', () => {
  const html = '<span class="katex"><span class="katex-mathml" style="display:none"><math><mn>72.9</mn></math></span>' +
    '<span class="katex-html">72.1</span></span>';
  expect(render(html)).toBe('72.1');
  expect(render('<math><semantics><mn>72.1</mn><annotation hidden encoding="application/x-tex">72.9</annotation></semantics></math>'))
    .toBe('$72.1$');
});

it('同一符号的粗体和普通体含义不被合并', () => {
  expect(render('<math><mi mathvariant="bold">v</mi><mo>≠</mo><mi>v</mi></math>')).toContain('\\mathbf{v}≠v');
});

it('复合底数不能把指数移到最后一项，替代公式和图片文字可读', () => {
  expect(render('<math><msup><mrow><mi>a</mi><mo>+</mo><mi>b</mi></mrow><mn>2</mn></msup></math>'))
    .toContain('{a+b}^{2}');
  expect(render('<p><math alttext="a/b"></math></p>')).toContain('a/b');
  expect(render('<p><img alt="曲线终点 0.81"></p>')).toContain('曲线终点 0.81');
});

it('清单勾选状态保留，显式隐藏的过期值与表单秘密不进入资料', () => {
  const result = render('<ul><li><input type="checkbox" checked>甲</li><li><input type="checkbox">乙</li></ul>' +
    '<p>费用 <span hidden>99</span><span style="display: none">78</span>28</p><input type="hidden" value="secret">');
  expect(result).toMatch(/\[x\] 甲/);
  expect(result).toMatch(/\[ \] 乙/);
  expect(result).toContain('费用 28');
  expect(result).not.toMatch(/99|78|secret/);
  expect(render('<table><tr><td>0</td><td hidden>12</td><td>78</td></tr></table>'))
    .toBe('| 0 |  | 78 |');
});

it('上标、下标、负数和增删关系保留含义', () => {
  const result = render('<p>10<sup>-3</sup>，H<sub>2</sub>O，10<sup>2</sup></p>' +
    '<p><s>旧</s> <del>温度 30℃</del><ins>温度 -2℃</ins> <strike>80%</strike></p>');
  expect(result).toContain('10^{-3}，H_{2}O，10^{2}');
  expect(result).toContain('~~旧~~');
  expect(result).toContain('~~温度 30℃~~');
  expect(result).toContain('<ins>温度 -2℃</ins>');
  expect(result).toContain('~~80%~~');
});

it('表格保留标题、行、空列、内联标记、转义竖线和单元格换行', () => {
  const result = render('<table><caption>指标</caption><thead><tr><th>组</th><th>率</th><th>量</th></tr></thead>' +
    '<tbody><tr><td>甲</td><td>-1.5</td><td>3.2 m<sup>2</sup></td></tr>' +
    '<tr><td>乙</td><td></td><td>94.9</td></tr>' +
    '<tr><td>丙|丁</td><td>高<br>低</td><td></td></tr></tbody></table>');
  expect(result).toContain('指标');
  expect(result).toContain('| 组 | 率 | 量 |');
  expect(result).toContain('| 甲 | -1.5 | 3.2 m^{2} |\n| 乙 |  | 94.9 |\n| 丙\\|丁 | 高<br>低 |  |');
});

it('跨行列保留跨度，不假造缺失数据或把事件处理器当正文', () => {
  const result = render('<table><tr><th rowspan="2">年</th><th onclick="BAD" colspan="2">费用</th></tr>' +
    '<tr><td>低</td><td>高</td></tr><tr><td>2026</td><td></td><td>168</td></tr></table>');
  expect(result).toContain('<th rowspan="2">年</th><th colspan="2">费用</th>');
  expect(result).toContain('<td>2026</td><td></td><td>168</td>');
  expect(result.startsWith('```html\n<table>')).toBe(true);
  expect(result.endsWith('</table>\n```')).toBe(true);
  expect(result).not.toContain('BAD');
});

it('MathML 保留分式、根号、上下标，TeX 注解和可见副本只读一次', () => {
  const result = render('<math><mfrac><mn>1</mn><mn>2</mn></mfrac></math> ' +
    '<math><msqrt><msubsup><mi>x</mi><mn>1</mn><mn>2</mn></msubsup></msqrt></math> ' +
    '<span class="katex"><span class="katex-mathml"><math><semantics><mrow><mi>a</mi><mi>b</mi></mrow>' +
    '<annotation encoding="application/x-tex">\\frac{a}{b}</annotation></semantics></math></span>' +
    '<span class="katex-html" aria-hidden="true">ba</span></span>');
  expect(result).toContain('\\frac{1}{2}');
  expect(result).toContain('\\sqrt{x_{1}^{2}}');
  expect(result).toContain('\\frac{a}{b}');
  expect(result).not.toMatch(/ab|ba/);
});

it('不能可靠线性化的公式保留结构，不把无横线组合数写成除法或连写的数字', () => {
  const result = render('<math><mfrac linethickness="0" style="BAD"><mn>3</mn><mn>2</mn></mfrac></math>');
  expect(result).not.toMatch(/\\frac|BAD|32/);
  expect(result).toContain('linethickness="0"');
  expect(result).toContain('<mn>3</mn><mn>2</mn>');
});

it('带起点、重编号、倒序的列表按文档顺序编号', () => {
  const result = render('<ol start="5"><li>五</li><li value="14">十四</li><li>十五</li></ol>' +
    '<ol reversed><li>二</li><li>一</li><li value="-1">负一</li></ol>');
  expect(result).toMatch(/5\.\s+五\s+14\.\s+十四\s+15\.\s+十五/);
  expect(result).toMatch(/3\.\s+二\s+2\.\s+一\s+-1\.\s+负一/);
});

it('预格式化段落的缩进与连续空行不受围栏、样式、脚本和换行标签干扰', () => {
  const result = render('<pre>    if x &gt; 0:<br>        print("a  b")\n\n\n```\n<script>BAD()</script></pre>');
  expect(result).toContain('````\n    if x > 0:\n        print("a  b")\n\n\n```\n````');
  expect(result).not.toContain('BAD');
});

it('用重定向后的路径及有效 base 解析相对引用，不带临时签名，不额外抓取', async () => {
  const id = 'https://example.org/x';
  let visits = 0;
  const ref = { id: 'u', subjectId: 's', filename: 'saved.html', parsedAt: null, contentHash: 'test',
    metadataJson: JSON.stringify({ kind: 'url', originUrl: id }) };
  const loaded = await loadSourceForIngest(ref, 'general', {
    fetchUrlSource: url => fetchUrlSource(url, {
      resolver: async () => [{ address: '93.184.216.34', family: 4 }],
      transport: async () => ({
        status: ++visits === 1 ? 302 : 200,
        headers: { location: 'https://example.org/news/2026/p?sig=BAD', 'content-type': 'text/html' },
        body: (async function* () {
          yield Buffer.from('<base href="ref/"><p><a href="../r?q=12">来源</a> <img src="chart.svg" alt="值 9"></p>');
        })(), close() {},
      }),
    }),
  });
  expect(visits).toBe(2);
  expect(loaded.cleanText).toContain('[来源](https://example.org/news/2026/r?q=12)');
  expect(loaded.cleanText).toContain('![值 9](https://example.org/news/2026/ref/chart.svg)');
  expect(loaded.cleanText).not.toContain('BAD');
});

it.each(['dx="60"', 'dy="40"', 'dx="8em"', 'dy="-10.25px"', 'dx="0, 12 0"', 'x="40"', 'y="24"'])(
  'SVG 的定位文字在直接展示和 use 中保留边界 %s', shift => {
    const label = '<text y="20" id="lab">12<tspan ' + shift + '>34</tspan></text>';
    for (const html of [label, '<defs>' + label + '</defs><use href="#lab"/>']) {
      expect(render('<svg>' + html + '</svg>')).toMatch(/^12\s+34$/);
    }
  },
);

it.each(['', 'dx="0" dy="0"', 'dx="+0.0em" dy="-0px"', 'dx="0, 0"'])(
  'SVG 文字无位移时不在连续的数位之间插入空格 %s', shift => {
    const label = '<text id="lab">12<tspan ' + shift + '>34</tspan></text>';
    expect(render('<svg>' + label + '</svg>')).toBe('1234');
    expect(render('<svg><defs>' + label + '</defs><use href="#lab"/></svg>')).toBe('1234');
  },
);

it.each([
  '$ P(A|B)=0.72 $', '$ x_i=2 $', '$ x_i=2$', '$x_i=2 $', '$ x_i=2 $ 和 $ y_j=4 $',
  '单价 $5，令 \\(P(A|B)=.3\\)', '单价 $5，令 \\[x_i=5\\]', '单价 $5，令 $$x_i=5$$',
  '单价 $5，令 $x_i=5$', '单价 $5，令 $ x_i=5 $', '左括号 \\( 后面是 $ x_i=5 $',
  '\\(\\text{价格 $5} + x_i\\)', '单价 $5，令 \\(x_i=1\\)，费用 $7',
])('表格和普通段落中的 TeX 允许分隔符内侧空白，不受前面孤立定界符影响 %s', sample => {
  const formula = sample.slice(sample.indexOf('令 ') >= 0 ? sample.indexOf('令 ') + 2 : sample.startsWith('左括号') ? sample.indexOf('$') : 0);
  expect(render('<p>' + sample + '</p>')).toContain(formula);
  expect(render('<table><tr><td>' + sample + '</td></tr></table>')).toContain(formula);
});

it.each(['display="none"', 'opacity="0"', 'visibility="hidden"', 'style="opacity:0"', 'stroke="red" stroke-width="0" fill="none"'])(
  'SVG 引用重新核对被引用文字自己的显隐，不继承定义区的隐藏状态 %s', attrs => {
    for (const container of ['defs', 'symbol', 'g']) {
      const label = '<text id="label" ' + attrs + '>99</text><text id="show">72</text>';
      const html = '<' + container + ' display="none">' + label + '</' + container + '>';
      expect(render('<svg>' + html + '<text>34</text><use href="#label"/><use href="#show"/></svg>')).toMatch(/^34\s+72$/);
    }
  },
);

it('SVG 引用中的文字可以覆盖 use 的画笔，定义区外的绘制属性不能借引用传入', () => {
  const t = '<defs fill="none"><g id="x"><text>12</text><text fill="blue">34</text></g></defs>';
  expect(render('<svg>' + t + '<use href="#x"/></svg>')).toMatch(/^12\s+34$/);
  expect(render('<svg>' + t + '<use href="#x" fill="none"/></svg>')).toBe('34');
});

it.each(['0', '0px', '0%', '0em'])('SVG 零宽描边 %s 不能显示未填充文字，内联非零宽度可以恢复显示', width => {
  const prefix = '<svg><g stroke-width="' + width + '" fill="none" stroke="red">';
  expect(render(prefix + '<text>99</text></g></svg>')).toBe('');
  expect(render(prefix + '<text style="stroke-width:1px">34</text></g></svg>')).toBe('34');
});

it.each(['99', '<g>99</g>', '<rect>99</rect>', '<tspan>99</tspan>', '<use>99</use>', '<a>99</a>'])(
  'SVG 文字标签外的裸文本不是图中读数 %s', invalid => {
    expect(render('<svg>' + invalid + '</svg>')).toBe('');
    expect(render('<svg>' + invalid + '<text>12<a>34</a></text></svg>')).toBe('1234');
  },
);

it('SVG 本地引用大量重复同一标签时明确停止，不截断后继续采集', () => {
  const label = '<defs><text id="repeat">' + 'x'.repeat(65_536) + '</text></defs>';
  expect(() => render('<svg>' + label + '<use href="#repeat"/>'.repeat(100) + '</svg>')).toThrow(/SVG/);
});

it('多处 TeX 之间的普通文字不因定界而被解释为链接', () => {
  const body = render('<p>$ x_i=1 $ [not-a-link](more) $ y_i=0 $</p>');
  expect(body).toContain('$ x_i=1 $');
  expect(body).toContain('\\[not-a-link\\]');
  expect(body).toContain('$ y_i=0 $');
});

it.each(['a', 'tspan', 'textPath'])('SVG 文字中的 %s 没有填色或描边时不读入，允许子项恢复颜色', tag => {
  for (const reference of [true, false]) {
    const extract = (outer: string, attrs: string) => {
      const path = tag === 'textPath' ? '<defs><path id="curve" d="M10,20H80"/></defs>' : '';
      const location = path ? 'href="#curve" ' : '';
      const t = '<text id="s" ' + outer + '><' + tag + ' ' + location + attrs + '>99</' + tag + '></text>';
      return render('<svg>' + path + (reference ? '<defs>' + t + '</defs><use href="#s"/>' : t) + '</svg>');
    };
    expect(extract('fill="none"', '')).toBe('');
    expect(extract('', 'fill="none"')).toBe('');
    expect(extract('fill="none"', 'fill="red"')).toBe('99');
  }
});

it.each([' ', '\t', '\n', '<br>', '<span style="visibility:hidden">99</span>',
  '<span style="opacity:0">99</span>', '<span class="mspace" style="margin-right:1em"></span>',
  '<span class="mspace" style="margin-right:1em"></span><span></span>'])(
  '精简的数学展示副本也不能被没有间隔的 1234 覆盖 %s', gap => {
    const pair = (text: string) => '<span class="katex"><span class="katex-mathml"><math><mn>1234</mn></math></span>' +
      '<span class="katex-html">' + text + '</span></span>';
    for (const html of ['12' + gap + '34', '<span>12</span>' + gap + '<span>34</span>']) {
      expect(render(pair(html))).toMatch(/^12\s+34$/);
    }
    expect(render(pair('1234'))).toBe('$1234$');
  },
);

it.each(['x="60"', 'y="40"', 'dx="40"', 'dy="60"'])('SVG 定位只移动起点，未定位的尾数不引入新间距 %s', attr => {
  for (const [after, expected] of [['4.5%', '12 34.5%'], ['<tspan>.4</tspan>', '12 3.4'], ['<tspan>4</tspan>%', '12 34%']]) {
    const label = '<text id="score">12<tspan ' + attr + '>3</tspan>' + after + '</text>';
    for (const body of [label, '<defs>' + label + '</defs><use href="#score"/>']) {
      expect(render('<svg>' + body + '</svg>')).toBe(expected);
      expect(render('<pre><svg>' + body + '</svg></pre>')).toContain(expected);
    }
  }
});

it.each([
  ['102', '10^2'], ['102', '10_2'], ['132', '\\frac{2}{13}'],
  ['1234', '12\\quad34'], ['723', '72\\phantom{00}3'], ['723', '\\mathbf{723}'],
])('精简的数学副本不能用相同字符的错误注解改写实际读数 %s %s', (digits, annotation) => {
  const ann = '<annotation encoding="application/x-tex">' + annotation + '</annotation>';
  for (const presentation of ['<mn>' + digits + '</mn>', '<mrow><mn>' + digits + '</mn></mrow>']) {
    const pair = '<span class="katex"><span class="katex-mathml"><math><semantics>' + presentation + ann +
      '</semantics></math></span><span class="katex-html">' + digits + '</span></span>';
    expect(render(pair)).toBe('$' + digits + '$');
  }
});

it('精简副本保留与顺序相符的分式，拒绝字符相同但分子分母不同的注解', () => {
  const html = '<span class="katex"><span class="katex-mathml"><math><semantics>' +
    '<mfrac><mn>2</mn><mn>13</mn></mfrac>' +
    '<annotation encoding="application/x-tex">\\frac{32}{1}</annotation></semantics></math></span>' +
    '<span class="katex-html">132</span></span>';
  expect(render(html)).toBe('$\\frac{2}{13}$');
});

it.each(['20', '20.0', '20px'])('SVG 相同的纵坐标不会分隔连续数字 %s', y => {
  for (const reference of [false, true]) {
    const extract = (y: string) => {
      const t = '<text id="lab" x="20" y="20">12<tspan y="' + y + '">3</tspan>4.5%</text>';
      return render('<svg>' + (reference ? '<defs>' + t + '</defs><use href="#lab"/>' : t) + '</svg>');
    };
    expect(extract(y)).toBe('1234.5%');
    expect(extract('40')).toBe('12 34.5%');
  }
});

it.each(['#', '<pre>#</pre>', '<pre><code>#</code></pre>', '<table><tr><td><pre>#</pre></td></tr></table>',
  '<code>#</code>', '<h1>#</h1>', '<pre><strong>#</strong></pre>'])('图中独立标签的读数不受外部容器影响 %s', wrap => {
  const label = '<g id="values"><text x="10" y="20">12</text><text x="100" y="20">34</text></g>';
  for (const html of [label, '<defs>' + label + '</defs><use href="#values"/>']) {
    const page = parseHtml('chart.html', wrap.replace('#', '<svg>' + html + '</svg>'));
    expect(page.cleanText).toMatch(/12\s+34/);
    if (wrap.includes('<pre>')) expect(page.cleanText).toContain('\n12\n34\n');
    if (wrap.includes('<h1>')) expect(page.title).toBe('12 34');
  }
});

it.each(['<mrow></mrow>', '<mn hidden>99</mn>'])('原生 MathML 的补全不改变仍可见的操作数 %s', missing => {
  const math = (value: string) => '<math><semantics><mfrac>' + missing + '<mn>10</mn></mfrac>' +
    '<annotation encoding="application/x-tex">' + value + '</annotation></semantics></math>';
  expect(render(math('\\frac{2}{10}'))).toBe('$\\frac{2}{10}$');
  for (const wrong of ['\\frac{99}{33}', '72.9', '\\frac{10}{2}', '\\frac{2}{100}', '\\frac{2}{10}+1', '\\unknown{10}']) {
    expect(() => render(math(wrong))).toThrow(/公式/);
  }
});

it.each([
  ['<mrow><mi>x</mi><mo>=</mo><mfrac><mrow></mrow><mn>10</mn></mfrac></mrow>', 'x=\\frac{2}{10}', 'y=\\frac{2}{10}'],
  ['<mroot><mn>10</mn><mrow></mrow></mroot>', '\\sqrt[3]{10}', '\\sqrt[3]{100}'],
  ['<mfrac><mrow><mn>2</mn><mo>+</mo><mi>x</mi></mrow><mrow></mrow></mfrac>', '\\frac{2+x}{3}', '\\frac{x+2}{3}'],
  ['<mfrac><mrow></mrow><msup><mi>x</mi><mn>2</mn></msup></mfrac>', '\\frac{3}{x^2}', '\\frac{3}{x_2}'],
])('核对补全注解的操作数顺序与嵌套结构 %s', (body, correct, wrong) => {
  const pair = (tex: string) => '<math><semantics>' + body +
    '<annotation encoding="application/x-tex">' + tex + '</annotation></semantics></math>';
  expect(render(pair(correct))).toBe('$' + correct + '$');
  expect(() => render(pair(wrong))).toThrow(/公式/);
});
