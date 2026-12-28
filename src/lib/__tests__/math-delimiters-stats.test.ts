/**
 * `normalizeMathDelimitersWithStats` 的计数与幂等契约。
 *
 * 落库侧归一（Saga / ZIP 导入）与 `scripts/repair-math-delimiters.ts` 都依赖这两条：
 * - **计数**：报告里「改了多少处」必须来自归一自身那一趟扫描，另写探测函数必然与保护区规则漂移；
 * - **幂等**：repair 脚本落盘后的复验判据就是「再跑一次 replacements 为 0」。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Root } from 'mdast';
import { createArticleParser } from '../article-toc';
import { normalizeMathDelimiters, normalizeMathDelimitersWithStats, normalizeMathWithOffsets } from '../math-delimiters';

describe('normalizeMathDelimitersWithStats', () => {
  it.each([
    '\\(  25\\%  \\)', '\\[  25\\%  \\]', '\\[\n  - 25\\%\n\\]', '> \\[\n> - 25\\%\n> \\]',
    '$$a\n-25\\%$$', '> $$b\n> a>25\\%$$', '~~~tex\n\\(25\\%\\)\n~~~', '说明 \\[25\\%\\]。',
    '\\(   >25\\% \\)', '> \\[   >25\\% \\]', '25\\[\n2525\\%\n25\\]',
    '> \\[\n>\n> - 25\\%\n>\n> \\]', '前 \\(    \\) 后 25\\%',
  ])('核查投影与写入一致，映回原始文字而非重铺后的偏移 %s', raw => {
    const source = '首句 \\(0\\) ，\\[0\\]。\n\n' + raw + '\n\n结论 \\(1\\) 。';
    const view = normalizeMathWithOffsets(source);
    expect(view.text).toBe(normalizeMathDelimiters(source));
    expect(view.start(view.text.length)).toBe(source.length);
    expect(view.end(view.text.length)).toBe(source.length);
    for (let i = 1; i < view.text.length; i++) expect(view.start(i)).toBeGreaterThanOrEqual(view.start(i - 1));
    for (const part of ['首句', raw.includes('>25') ? '>25\\%' : '25\\%', '结论', '1']) {
      const offset = view.text.indexOf(part);
      const start = source.indexOf(part);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(view.start(offset)).toBe(start);
      expect(view.end(offset + part.length)).toBe(start + part.length);
    }
  });

  it.each(['', '> ', '  '])('原本合规的 CRLF 独立围栏不重铺，保留数值的位置和后文 %j', prefix => {
    const source = ['说明。', '', prefix + '$$', prefix + '- 25\\%', prefix + '$$ \t', '', '下一段。'].join('\r\n');
    expect(normalizeMathDelimitersWithStats(source)).toEqual({ text: source, replacements: 0, reflowed: 0, skipped: 0 });
    const view = normalizeMathWithOffsets(source);
    expect(view.text).toBe(source);
    expect(view.start(view.text.indexOf('- 25'))).toBe(source.indexOf('- 25'));
    expect(view.end(view.text.indexOf('%') + 1)).toBe(source.indexOf('%') + 1);
  });

  it('text 与 normalizeMathDelimiters 逐字节一致', () => {
    const src = '行内 \\(a\\) 与\n\n\\[\nb\n\\]\n';
    expect(normalizeMathDelimitersWithStats(src).text).toBe(normalizeMathDelimiters(src));
  });

  it('行内与块级各计一处', () => {
    expect(normalizeMathDelimitersWithStats('\\(a\\) 和 \\(b\\)').replacements).toBe(2);
    expect(normalizeMathDelimitersWithStats('前\n\n\\[\nx\n\\]\n\n后').replacements).toBe(1);
  });

  it('保护区内的定界符不计数：已有公式体内的 \\( 是合法 KaTeX', () => {
    const src = '$$\n\\text{第 \\(m\\) 行}\n$$';
    const out = normalizeMathDelimitersWithStats(src);
    expect(out.replacements).toBe(0);
    expect(out.text).toBe(src);
  });

  it('保护区内的定界符不计数：代码块与行内代码', () => {
    const src = '```tex\n\\(a\\)\n```\n\n行内 `\\(b\\)` 不动。';
    expect(normalizeMathDelimitersWithStats(src).replacements).toBe(0);
  });

  it('未闭合定界符不计数（流式半截内容原样保留）', () => {
    expect(normalizeMathDelimitersWithStats('正在推导 \\[ a^2 +').replacements).toBe(0);
  });

  it('幂等：归一后的产物再跑一次为零改动', () => {
    const src = [
      '一个 \\(m\\times n\\) 矩阵',
      '',
      '\\[',
      'A=(a_{ij})',
      '\\]',
      '',
      '其中 \\(i\\) 是行下标，且 $j$ 已经是 $ 形式。',
    ].join('\n');

    const once = normalizeMathDelimitersWithStats(src);
    expect(once.replacements).toBe(3);

    const twice = normalizeMathDelimitersWithStats(once.text);
    expect(twice.replacements).toBe(0);
    expect(twice.text).toBe(once.text);
  });
});

/**
 * 形态 A：跨行 `$$` 块、任一围栏行带内容。remark-math 把开栏 `$$` 同行的文字当 meta 丢弃，
 * 闭合 `$$` 不独占行则块开到文末（2026-09-16 `cramers-rule-and-adjugate` 后半篇因此消失）。
 * 见 `docs/specs/2026-09-16-math-fence-reflow-and-lint.md`。
 */
describe('normalizeMathDelimitersWithStats — 跨行 $$ 围栏重铺（形态 A）', () => {
  const runStats = (src: string) => normalizeMathDelimitersWithStats(src);

  it('子形态 1：开头与闭合都带内容 → 首尾各拆一行', () => {
    const src = '前\n\n$$\\begin{aligned}\na&=1\\\\\nb&=2\n\\end{aligned}$$\n\n后';
    const out = runStats(src);
    expect(out.text).toBe('前\n\n$$\n\\begin{aligned}\na&=1\\\\\nb&=2\n\\end{aligned}\n$$\n\n后');
    expect(out.reflowed).toBe(1);
    expect(out.replacements).toBe(0);
    expect(out.skipped).toBe(0);
  });

  it('子形态 2：开头带内容、闭合独占行 → 开头内容下移一行（否则被当 meta 丢弃）', () => {
    const src = '$$\\begin{aligned}\na&=1\n\\end{aligned}\n$$';
    const out = runStats(src);
    expect(out.text).toBe('$$\n\\begin{aligned}\na&=1\n\\end{aligned}\n$$');
    expect(out.reflowed).toBe(1);
  });

  it('子形态 3：开头独占行、闭合带内容 → 闭合上移一行', () => {
    const src = '$$\nA_1=1,\\quad\nA_2=2.$$';
    const out = runStats(src);
    expect(out.text).toBe('$$\nA_1=1,\\quad\nA_2=2.\n$$');
    expect(out.reflowed).toBe(1);
  });

  it('列表缩进：逐行重铺前缀，容器不撕裂', () => {
    const src = '- 项目\n\n  $$\\begin{aligned}\n  a&=1\n  \\end{aligned}$$\n\n- 下一项';
    const out = runStats(src);
    expect(out.text).toBe('- 项目\n\n  $$\n  \\begin{aligned}\n  a&=1\n  \\end{aligned}\n  $$\n\n- 下一项');
    expect(out.reflowed).toBe(1);
  });

  it('blockquote（enricher callout 形态）：`> ` 前缀重铺，不拼进公式', () => {
    const src = '> [!quiz] 自测\n> $$\\begin{aligned}\n> a&=1\n> \\end{aligned}$$\n> 答';
    const out = runStats(src);
    expect(out.text).toBe('> [!quiz] 自测\n> $$\n> \\begin{aligned}\n> a&=1\n> \\end{aligned}\n> $$\n> 答');
    expect(out.reflowed).toBe(1);
  });

  it('混合前缀：拒绝重铺、原样保留、计入 skipped', () => {
    const src = '  $$\\begin{aligned}\na&=1\n  \\end{aligned}$$';
    const out = runStats(src);
    expect(out.text).toBe(src);
    expect(out.skipped).toBe(1);
    expect(out.reflowed).toBe(0);
  });

  it('形态 B（单行 $$…$$）不治：逐字节不变、零计数', () => {
    const src = '前\n\n$$x_k=1. \\tag{$\\ast$}$$\n\n后';
    const out = runStats(src);
    expect(out.text).toBe(src);
    expect(out.reflowed).toBe(0);
    expect(out.skipped).toBe(0);
  });

  it('已合规围栏块（含块内单 $ 与 \\\\ 换行）逐字节不变、零计数', () => {
    const src = '$$\n\\begin{aligned}\na&=1\\\\\nb&=\\text{第 $m$ 行}\n\\end{aligned}\n$$';
    const out = runStats(src);
    expect(out.text).toBe(src);
    expect(out.reflowed).toBe(0);
  });

  it('块内单个 $（\\tag{$\\ast$}）不影响闭合判定', () => {
    const src = '$$x_k=1\n+2. \\tag{$\\ast$}$$\n\n后文 $y$';
    const out = runStats(src);
    expect(out.text).toBe('$$\nx_k=1\n+2. \\tag{$\\ast$}\n$$\n\n后文 $y$');
    expect(out.reflowed).toBe(1);
  });

  it('闭合 $$ 之后同行还有正文（`$$ tail`）：多行块无安全铺法 → 原样保留、计 skipped（评审 Important 1）', () => {
    // remark-math 实测：`$$\nx\n$$ tail\n\npara` 解析为一个 math 节点，value 一直到文末——与本次事故同一失败类别。
    const src = '$$\nx\ny\n$$ tail\n\n后文';
    const out = runStats(src);
    expect(out.text).toBe(src);
    expect(out.skipped).toBe(1);
    expect(out.reflowed).toBe(0);
  });

  it('闭合 $$ 之后带正文但块内只有一行：收成行内 `$$x$$ tail`，内容不丢', () => {
    const out = runStats('$$\nx\n$$ tail\n\n后文');
    expect(out.text).toBe('$$x$$ tail\n\n后文');
    expect(out.reflowed).toBe(1);
  });

  it('全篇无闭合 $$：原样保留、零计数', () => {
    const src = '$$\\begin{aligned}\na&=1\n后文一直没有闭合';
    const out = runStats(src);
    expect(out.text).toBe(src);
    expect(out.reflowed).toBe(0);
    expect(out.skipped).toBe(0);
  });

  it('幂等：重铺产物再归一零改动', () => {
    const src = '$$\\begin{aligned}\na&=1\n\\end{aligned}$$\n\n> $$x\n> y$$';
    const once = runStats(src);
    expect(once.reflowed).toBe(2);
    const twice = runStats(once.text);
    expect(twice.reflowed).toBe(0);
    expect(twice.text).toBe(once.text);
  });

  it('真实回归：cramers-rule 修复前原文 → 5 处重铺、0 拒绝，形态 B 那一条不动', () => {
    const before = readFileSync(join(__dirname, 'fixtures/cramers-rule-before.md'), 'utf8');
    const out = runStats(before);
    expect(out.reflowed).toBe(5);
    expect(out.skipped).toBe(0);
    expect(out.replacements).toBe(0);
    // 归一后不再有「以 $$ 开头且同行带内容、又不在同行闭合」的行，也没有「以 $$ 结尾且行首不是 $$」的行
    const lines = out.text.split('\n');
    const openBad = lines.filter((l) => /^\s*(?:>\s*)*\$\$\S/.test(l) && !/\$\$.*\$\$/.test(l));
    const closeBad = lines.filter((l) => /\S\$\$\s*$/.test(l) && !/^\s*(?:>\s*)*\$\$/.test(l));
    expect(openBad).toEqual([]);
    expect(closeBad).toEqual([]);
    expect(out.text).toContain('$$x_k=\\frac{1}{\\det(A)}\\sum_{j=1}^{n} b_j\\,C_{jk}. \\tag{$\\ast$}$$');
  });
});

describe('块公式的行界与核查坐标', () => {
  it.each(['\n', '\r\n', '\r'])('容器、围栏、代码和公式均按实际行尾解析 %j', eol => {
    for (const prefix of ['', '> ', '  ', '>   ']) {
      const code = ['~~~tex', '\\[123\\]', '~~~'].join(eol);
      const before = [code, '', '说明 \\(2\\)', '', prefix].join(eol);
      const after = [' \t', '', '后文 \\(3\\) 结束'].join(eol);
      for (const [open, close, formula] of [
        ['\\[', '\\]', ['-1.5\\%']],
        ['\\[', '\\]', ['x=42', '+6']],
        ['$$-1.5\\%', '$$', []],
        ['$$x=42', '+6$$', []],
      ] as const) {
        const raw = [open, ...formula, close].join(eol + prefix);
        const terms = raw.includes('42') ? ['x=42', '+6'] : ['-1.5\\%'];
        const source = before + raw + after;
        const expected = before.replace('\\(2\\)', '$2$') + ['$$', ...terms, '$$'].join(eol + prefix) +
          after.replace('\\(3\\)', '$3$');
        const result = normalizeMathDelimitersWithStats(source);
        expect(result).toEqual({
          text: expected, skipped: 0, replacements: open === '\\[' ? 3 : 2, reflowed: open === '\\[' ? 0 : 1,
        });
        expect(normalizeMathDelimitersWithStats(expected)).toEqual({
          text: expected, skipped: 0, replacements: 0, reflowed: 0,
        });
        const view = normalizeMathWithOffsets(source);
        expect(view.text).toBe(expected);
        expect(view.start(expected.length)).toBe(source.length);
        for (const term of ['说明', ...terms, '后文', '结束']) {
          const at = expected.indexOf(term);
          expect(source.slice(view.start(at), view.end(at + term.length))).toBe(term);
        }
        for (let i = 1; i < expected.length; i++) expect(view.start(i)).toBeGreaterThanOrEqual(view.start(i - 1));
      }
    }
  });

  it('保留混合行尾、后文和段落中的已有行内公式', () => {
    const raw = '见 $$1\r+2$$。\n\n> \\[\r\n> a=-10\r> b=12\n> \\]\r\n\r\n下文';
    const view = normalizeMathWithOffsets(raw);
    expect(view.text).toBe('见 $$1\r+2$$。\n\n> $$\r\n> a=-10\r> b=12\n> $$\r\n\r\n下文');
    for (const term of ['a=-10', 'b=12', '下文']) {
      expect(view.start(view.text.indexOf(term))).toBe(raw.indexOf(term));
    }
  });

  it('单行原生块沿用相邻换行，已落库的 CR 开栏内容可再次识别', () => {
    expect(normalizeMathDelimiters('正文\r\n\r\n\\[a\\]\r\n结束')).toBe('正文\r\n\r\n$$\r\na\r\n$$\r\n结束');
    expect(normalizeMathDelimitersWithStats('$$-1.5\\%\r$$\r\n')).toEqual({
      text: '$$\r-1.5\\%\r$$\r\n', reflowed: 1, replacements: 0, skipped: 0,
    });
    expect(normalizeMathDelimiters('前文\r\\[a\\]')).toBe('前文\r$$\ra\r$$');
  });
});

it.each(['\r\n', '\r', '\n'])('带缩进、引用与不同长度标记的围栏里保留原始 LaTeX %j', eol => {
  for (const [open, prefix] of [['> ````tex', '> '], ['  ~~~tex', '  '], ['- ````tex', '  ']]) {
    const fence = open.includes('~~~') ? '~~~' : '````';
    const code = [open, prefix + '```', prefix + '\\[', prefix + '-10', prefix + '\\]', prefix + fence].join(eol);
    const source = [code, '', '正文 \\(x\\)'].join(eol);
    expect(normalizeMathDelimiters(source)).toBe([code, '', '正文 $x$'].join(eol));
  }
});

it.each(['\n', '\r', '\r\n'])('引用中的自测分隔线本身不能变成公式 %j', eol => {
  const raw = ['> [!quiz] Q', '>', '> \\[', '>', '> ---', '>', '> \\]', '> 答案'].join(eol);
  expect(normalizeMathDelimitersWithStats(raw)).toEqual({ text: raw, skipped: 1, replacements: 0, reflowed: 0 });
});

it.each(['\n', '\r\n', '\r'])('页头里的原始标记与多反引号代码不参与公式归一 %j', eol => {
  const header = ['---', "title: '能量 \\(x\\)'", "summary: '单价 $$ 及 \\[x\\]'", '---', ''].join(eol);
  const code = '例子 ``\\(x\\) 和 ` 原样``。';
  const body = [code, '正文 \\(y\\)', ''].join(eol);
  const raw = header + body;
  const expected = header + [code, '正文 $y$', ''].join(eol);
  expect(normalizeMathDelimitersWithStats(raw)).toEqual({ text: expected, replacements: 1, skipped: 0, reflowed: 0 });
  const view = normalizeMathWithOffsets(raw);
  expect(view.text).toBe(expected);
  expect(view.start(view.text.indexOf('正文'))).toBe(raw.indexOf('正文'));
  expect(normalizeMathDelimiters(body)).toBe(expected.slice(header.length));
});

describe('代码围栏随实际容器开启和结束', () => {
  it.each([
    ['~~~md', '    ~~~', 'code \\(x\\)', '~~~'],
    ['~~~md', '\t~~~', 'code \\(x\\)', '~~~'],
    ['> ~~~md', '>     ~~~', '> code \\(x\\)', '> ~~~'],
    ['- ~~~tex', '  \\(code\\)'],
    ['- > ~~~tex', '  > \\(code\\)', '  > ~~~'],
    ['> 1. > \x60\x60\x60tex', '>    > \\(code\\)', '>    > \x60\x60\x60'],
    ['- - ~~~', '    \\(code\\)', '    ~~~'],
    ['1. 示例', '', '   ~~~', '       ~~~', '   \\(code\\)', '   ~~~'],
    ['- > ~~~', '  > \\(code\\)', '', '  列表正文'],
    ['1. > - ~~~', '   >   \\(code\\)', '2. 同级项目'],
    ['- ~~~', '  \\(code\\)', '- 下一项'],
    ['~~~', '   ~~~  '],
  ])('代码与后文使用各自的定界符 %j', (...rows) => {
    for (const eol of ['\n', '\r', '\r\n']) {
      const code = rows.join(eol);
      const source = [code, '', '正文 \\(y\\)'].join(eol);
      const expected = [code, '', '正文 $y$'].join(eol);
      expect(normalizeMathDelimitersWithStats(source)).toEqual({
        text: expected, replacements: 1, reflowed: 0, skipped: 0,
      });
      expect(normalizeMathDelimiters(expected)).toBe(expected);
      const view = normalizeMathWithOffsets(source);
      expect(view.text).toBe(expected);
      expect(view.start(view.text.lastIndexOf('y'))).toBe(source.lastIndexOf('y'));
    }
  });
});

it.each(['    ', '\t'])('围栏外的缩进代码和真正的段落续行要区分 %j', indent => {
  const code = indent + '原样 \\(x\\)';
  for (const eol of ['\n', '\r\n', '\r']) {
    const after = ['', '正文 \\(y\\)'];
    const src = [code, ...after].join(eol);
    expect(normalizeMathDelimiters(src)).toBe([code, '', '正文 $y$'].join(eol));
    expect(normalizeMathDelimiters(['正文', code].join(eol))).toBe(['正文', indent + '原样 $x$'].join(eol));
    const closed = ['> ~~~', '> 代码', '', code, ...after];
    expect(normalizeMathDelimiters(closed.join(eol))).toBe(closed.slice(0, -1).concat('正文 $y$').join(eol));
  }
});

it.each(['\n', '\r\n', '\r'])('块公式中的空行和缩进不遮住闭栏与后文 %j', eol => {
  const term = '    + 2';
  for (const prefix of ['', '> ']) {
    const join = (lines: string[]) => lines.map(line => prefix + line).join(eol);
    const block = ['$$', 'a = 1', '', term, '$$'];
    for (const lines of [block, ['$$a = 1', '', term + '$$'], ['\\[', 'a = 1', '', term, '\\]']]) {
      const source = join([...lines, '正文 \\(b\\)']);
      const expected = join([...block, '正文 $b$']);
      const view = normalizeMathWithOffsets(source);
      expect(normalizeMathDelimiters(source)).toBe(expected);
      expect(view.text).toBe(expected);
      expect(view.start(expected.indexOf('2'))).toBe(source.indexOf('2'));
      expect(view.start(expected.lastIndexOf('b'))).toBe(source.lastIndexOf('b'));
      expect(normalizeMathDelimiters(expected)).toBe(expected);
    }
  }
});

it.each([
  '标题\n===', '标题\n-', '标题\n--', '$$\nx\n$$', '* * *', '- - -', '  *  *   *   *',
  '<!-- 一段说明 -->', '<pre>\nx\n</pre>', 'A | B\n---|---\n1 | 2', '普通段落', '*_-',
])('代码范围服从 Markdown 结构，前置内容 %j', head => {
  for (const eol of ['\n', '\r\n', '\r']) {
    const rows = [...head.split('\n'), '    示例 \\(x\\)', '', '正文 \\(y\\)'];
    const source = rows.join(eol);
    const { children }: Root = createArticleParser(true).parse(source);
    const protectedCode = children.some(node => node.type === 'code' && node.value === '示例 \\(x\\)');
    expect(protectedCode).toBe(!['普通段落', '*_-'].includes(head));
    const expected = source.replace('\\(y\\)', '$y$').replace('\\(x\\)', protectedCode ? '\\(x\\)' : '$x$');
    const view = normalizeMathWithOffsets(source);
    expect(view.text).toBe(expected);
    expect(view.start(expected.lastIndexOf('y'))).toBe(source.lastIndexOf('y'));
    expect(normalizeMathDelimiters(expected)).toBe(expected);
  }
});

it.each(['--- yaml', '--- yml', '---yaml', '---yml', '---    YAML', '--- YML'])(
  '只在打开页头识别时保护 %s 的标题与摘要', heading => {
    for (const nl of ['\r\n', '\n', '\r']) {
      const head = ['\uFEFF' + heading, "title: '保留 \\(old\\)'", "summary: '示例 \\[abc\\]'", '---', ''].join(nl);
      const raw = head + '正文 \\(new\\)';
      const view = normalizeMathWithOffsets(raw);
      expect(view.text).toBe(head + '正文 $new$');
      expect(view.start(view.text.indexOf('new'))).toBe(raw.indexOf('new'));
      expect(normalizeMathWithOffsets(raw, { frontmatter: false }).text).toContain('保留 $old$');
    }
  },
);

it.each([
  ['~~~', '代码 \\(old\\)', '~~~'], ['\x60\x60\x60', '代码 \\(old\\)', '\x60\x60\x60'],
  ['    代码 \\(old\\)'], ['\x60代码 \\(old\\)\x60'],
])('不合规的跨行美元公式重铺后，后文代码仍然保留 %j', (...lines) => {
  const code = lines.join('\n');
  for (const open of ['$$', '$$x=1']) {
    const src = [open, '+1', '+2$$', '', code, '', '正文 \\(new\\)'].join('\n');
    const result = normalizeMathDelimitersWithStats(src);
    expect(result.reflowed).toBe(1);
    expect(result.replacements).toBe(1);
    expect(result.text).toContain(code);
    expect(result.text).toMatch(/正文 \$new\$$/);
    expect(normalizeMathDelimiters(result.text)).toBe(result.text);
    const view = normalizeMathWithOffsets(src);
    expect(view.start(view.text.indexOf('old'))).toBe(src.indexOf('old'));
  }
});

describe('公式中的 TeX 注释与列表首行', () => {
  it.each(['\n', '\r\n', '\r'])('闭栏候选在注释中时，保留后续算式、坐标和正文 %j', nl => {
    for (const prefix of ['', '> ', '  ']) {
      for (const [open, close] of [['$$', '$$'], ['\\[', '\\]']]) {
        for (const term of ['z=42 % ', 'z=42\\% % ', 'z=42\\\\% ']) {
          const values = [term + close, '-15'];
          const join = (lines: string[]) => lines.map(line => prefix + line).join(nl);
          const raw = join([open, ...values, close]) + nl + '后文 \\(x\\)';
          const expected = join(['$$', ...values, '$$']) + nl + '后文 $x$';
          const view = normalizeMathWithOffsets(raw);
          expect(view.text).toBe(expected);
          expect(view.start(expected.indexOf('-15'))).toBe(raw.indexOf('-15'));
          expect(view.start(expected.indexOf('后文'))).toBe(raw.indexOf('后文'));
          expect(normalizeMathDelimitersWithStats(expected)).toEqual({
            text: expected, replacements: 0, reflowed: 0, skipped: 0,
          });
        }
      }
    }
  });

  it.each([
    ['- ', '  '], ['1. ', '   '], ['> 1. ', '>    '], ['- > ', '  > '], ['+ - ', '    '],
  ])('列表标记只出现在公式的首行 %j', (first, next) => {
    for (const nl of ['\r', '\n', '\r\n']) {
      const expected = [first + '$$', next + '-1.5\\%', next + '$$', '', '后文 $x$'].join(nl);
      for (const [open, close] of [['$$', '$$'], ['\\[', '\\]']]) {
        for (const [a, b] of [['-1.5\\%', ''], ['', '-1.5\\%']]) {
          const raw = [first + open + a, next + b + close, '', '后文 \\(x\\)'].join(nl);
          const view = normalizeMathWithOffsets(raw);
          expect(view.text).toBe(expected);
          expect(normalizeMathDelimiters(expected)).toBe(expected);
          expect(view.start(view.text.indexOf('-1.5'))).toBe(raw.indexOf('-1.5'));
        }
      }
    }
  });

  it('列表首行的公式不能吞掉下个条目', () => {
    const text = '- $$x=1\n- y=2$$\n\n后文';
    expect(normalizeMathDelimitersWithStats(text)).toEqual({ text, replacements: 0, skipped: 1, reflowed: 0 });
  });
});

it.each(['\n', '\r\n', '\r'])('不把价格、原生公式首行的注释、行末的百分号误当成后文公式 %j', nl => {
  const normalize = (lines: string[]) => normalizeMathDelimiters(lines.join(nl));
  const expected = (lines: string[]) => lines.join(nl);
  expect(normalize(['价格 \\$5。正文 \\(x\\) 与 $y$。'])).toBe('价格 \\$5。正文 $x$ 与 $y$。');
  expect(normalize(['\\[z=42 % \\]', '-15', '\\]', '正文 \\(x\\)'])).toBe(
    expected(['$$', 'z=42 % \\]', '-15', '$$', '正文 $x$']),
  );
  for (const [open, close] of [['$$', '$$'], ['\\[', '\\]']]) {
    for (const term of ['p=15%', 'p=15\\%', 'p=15\\% % 旧值']) {
      const raw = [open, term + close, '', '正文 \\(x\\)'];
      const fixed = ['$$', term, '$$', '', '正文 $x$'];
      expect(normalize(raw)).toBe(expected(fixed));
      expect(normalize(raw.concat(['', '$$', 'n=2', '$$']))).toBe(expected(fixed.concat(['', '$$', 'n=2', '$$'])));
    }
  }
});

it.each(['\r', '\r\n', '\n'])('注释后的空行仍在公式内，后面的第二个公式独立 %j', nl => {
  const raw = ['$$', 'z=42 % $$', '', '-15', '$$', '', '段落', '', '$$', 'a=3', '$$', '', '尾句 \\(b\\)'].join(nl);
  expect(normalizeMathDelimiters(raw)).toBe(raw.replace('\\(b\\)', '$b$'));
});

it.each(['\n', '\r\n', '\r'])('真实闭栏前也可以留空行，不能借用相邻公式的闭栏 %j', nl => {
  for (const prefix of ['', '> ', '  ']) {
    for (const gap of [[], [''], ['', '']]) {
      const first = ['$$', 'z=42 % $$', '-15', ...gap, '$$'].map(row => prefix + row);
      for (const next of [['$$', 'a=3', '$$'], ['$$a=3$$'], ['正文 $a=3$']]) {
        const raw = [...first, '', '后文', '', ...next, '', '尾句 \\(b\\)'].join(nl);
        const expected = raw.replace('\\(b\\)', '$b$');
        const view = normalizeMathWithOffsets(raw);
        expect(view.text).toBe(expected);
        expect(normalizeMathDelimiters(expected)).toBe(expected);
        expect(view.start(expected.indexOf('后文'))).toBe(raw.indexOf('后文'));
      }
    }
  }
});

it.each(['\n', '\r\n', '\r'])('后一公式不合规或未闭合，不影响前一个已经闭合的公式 %j', nl => {
  const intro = ['$$', 'z=42 % $$', '-15', '', '$$', '', '后文', ''].join(nl) + nl;
  for (const [raw, expected] of [
    [['$$', 'a=3$$'], ['$$', 'a=3', '$$']],
    [['$$a=3', '+4$$', '尾句 \\(b\\)'], ['$$', 'a=3', '+4', '$$', '尾句 $b$']],
    [['$$', 'a=3'], ['$$', 'a=3']],
    [['$$'], ['$$']],
  ]) {
    expect(normalizeMathDelimiters(intro + raw.join(nl))).toBe(intro + expected.join(nl));
  }
});

it.each(['\n', '\r\n', '\r'])('注释里的行内标记不能让前面注释中的闭栏生效 %j', nl => {
  for (const mark of ['\x601999\x60', '<i>1999</i>', '\x60\\] 1999\x60', '<b>x</b> \x601999\x60', '<span title="\\]">1999</span>']) {
    for (const prefix of ['', '> ', '  ']) {
      const comment = ['z=42 % \\]', '% ' + mark, '-15'];
      const formula = (open: string, close: string) => [open, ...comment, close].map(s => prefix + s);
      const input = [...formula('\\[', '\\]'), '', '后文 \\(x\\)'].join(nl);
      const expected = [...formula('$$', '$$'), '', '后文 $x$'].join(nl);
      const view = normalizeMathWithOffsets(input);
      expect(view.text).toBe(expected);
      expect(view.start(view.text.indexOf('-15'))).toBe(input.indexOf('-15'));
      expect(view.start(view.text.indexOf('后文'))).toBe(input.indexOf('后文'));
      expect(normalizeMathDelimiters(expected)).toBe(expected);
    }
  }
});

it.each(['\x60示例 \\]\x60', '~~~tex\n\\]\n~~~'])('紧贴百分号的闭栏不能借用后文示例 %s 的标记', code => {
  const input = ['\\[', 'p=15%\\]', '', code, '', '正文 \\(x\\)'].join('\n');
  expect(normalizeMathDelimiters(input)).toBe(['$$', 'p=15%', '$$', '', code, '', '正文 $x$'].join('\n'));
});

it.each([
  ['- $$', '  a=42', '$$'], ['> $$', '> a=42', '$$'], ['> $$', '> a=42', '>     $$'],
  ['$$', 'a=42', '    $$'], ['$$', 'a=42', '\t$$'], ['$$', 'a=42', '> $$'],
  ['- 说明', '  $$', '  a=42', '$$'], ['> - $$', '>   a=42', '> $$'],
  ['> $$', '> a=42', '', '> $$'], ['> > $$', '> > a=42', '', '> > $$'],
  ['- $$a=42', '$$'], ['- \\[', '  a=42', '\\]'], ['> \\[', '> a=42', '\\]'],
])('块级闭栏必须在阅读器承认的容器内，保留并报告 %j', (...rows) => {
  for (const nl of ['\r', '\n', '\r\n']) {
    for (const after of [[], ['后文']]) {
      const text = [...rows, ...after].join(nl);
      expect(normalizeMathDelimitersWithStats(text)).toEqual({ text, skipped: 1, replacements: 0, reflowed: 0 });
      expect(normalizeMathWithOffsets(text).text).toBe(text);
    }
  }
});

it.each([
  ['  $$', '  a=42', '$$'], ['$$', '  a=42', '   $$'], ['> $$', '> a=42', '>    $$'],
  ['- $$', '  a=42', '     $$'], ['- 说明', '  $$', '  x', '   $$'], ['> $$', '> a=42', '>$$'],
  ['$$', 'a=42', '    $$', '-15', '$$'],
])('不同缩进仍属于同一块时尊重真实闭栏 %j', (...rows) => {
  for (const nl of ['\r', '\n', '\r\n']) {
    const text = [...rows, '后文'].join(nl);
    expect(normalizeMathDelimitersWithStats(text)).toEqual({ text, skipped: 0, replacements: 0, reflowed: 0 });
  }
});

it.each(['\r', '\n', '\r\n'])('容器中途退出或第二个标记被读成新公式时，报告并保留错误范围 %j', nl => {
  for (const rows of [
    ['> $$', 'a=1', '> $$', '后文'], ['- 介绍', '', '  $$', 'a=1', '  $$', '后文'],
    ['$$', 'x', '    $$', '后文 \\(x\\)'], ['- $$', '  x', '$$', '后文 \\(x\\)'],
  ]) {
    const text = rows.join(nl);
    expect(normalizeMathDelimitersWithStats(text)).toEqual({ text, skipped: 1, replacements: 0, reflowed: 0 });
  }
  const raw = ['  $$x', '$$', '后文'].join(nl);
  expect(normalizeMathDelimiters(raw)).toBe(['  $$', '  x', '  $$', '后文'].join(nl));
});

it.each(['\n', '\r', '\r\n'])('阅读器接受的长美元开闭栏逐字保留 %j', nl => {
  for (const [head, tail] of [['', ''], ['- ', '  '], ['> ', '> '], ['> - ', '>   ']]) {
    for (const [open, close] of [['$$', '$$$'], ['$$', '$$$$'], ['$$$', '$$$'], ['$$$', '$$$$$'], ['$$$$', '$$$$']]) {
      for (const middle of [['z=-15'], ['z=42 % $$', '-15'], ['z=42', '    +15']]) {
        const lines = [head + open, ...middle.map(row => tail + row), tail + close + ' \t', '后文 \\(x\\)'];
        const raw = lines.join(nl);
        const expected = raw.replace('\\(x\\)', '$x$');
        expect(normalizeMathDelimitersWithStats(raw)).toEqual({ text: expected, replacements: 1, reflowed: 0, skipped: 0 });
        const view = normalizeMathWithOffsets(raw);
        expect(view.text).toBe(expected);
        expect(view.start(view.text.indexOf('后文'))).toBe(raw.indexOf('后文'));
        expect(normalizeMathDelimiters(expected)).toBe(expected);
      }
    }
  }
});

it.each(['\n', '\r', '\r\n'])('公式内部相邻的行内美元标记不是闭栏 %j', nl => {
  for (const [open, more] of [['', ''], ['- ', '  '], ['> ', '> '], ['> 1. ', '>    ']]) {
    for (const expression of ['\\text{$a$$b$}', '\\tag{$a$$b$}', '\\textbf{值 $a$$b$}', '\\text{\\{ $a$$b$ \\}}']) {
      const raw = [open + '$$', more + expression, more + '-15', more + '$$', '后文 \\(x\\)'].join(nl);
      const expected = raw.replace('\\(x\\)', '$x$');
      expect(normalizeMathDelimitersWithStats(raw)).toEqual({ text: expected, reflowed: 0, replacements: 1, skipped: 0 });
      expect(normalizeMathDelimiters(expected)).toBe(expected);
      const view = normalizeMathWithOffsets(raw);
      expect(view.text).toBe(expected);
      expect(view.start(view.text.indexOf('-15'))).toBe(raw.indexOf('-15'));
    }
  }
});

it.each(['\n', '\r', '\r\n'])('首行有数值的公式重铺不改变美元标记宽度 %j', nl => {
  for (const [head, tail] of [['', ''], ['- ', '  '], ['> 1. ', '>    ']]) {
    for (const [open, close] of [['$$', '$$$'], ['$$', '$$$$'], ['$$$', '$$$'], ['$$$$', '$$$$$']]) {
      for (const content of [[], [tail + '+2'], [tail + '\\text{$a$$b$}', tail + '+2']]) {
        const lines = [...content, tail + close + ' \t', '', '后文 \\(x\\)'];
        const raw = [head + open + '-1.5\\%', ...lines].join(nl);
        const expected = [head + open, tail + '-1.5\\%', ...lines].join(nl).replace('\\(x\\)', '$x$');
        expect(normalizeMathDelimitersWithStats(raw)).toEqual({ text: expected, reflowed: 1, replacements: 1, skipped: 0 });
        expect(normalizeMathDelimiters(expected)).toBe(expected);
        const view = normalizeMathWithOffsets(raw);
        expect(view.text).toBe(expected);
        for (const token of ['-1.5', '后文', 'x$']) {
          const at = expected.lastIndexOf(token);
          expect(view.start(at)).toBe(raw.lastIndexOf(token === 'x$' ? 'x\\)' : token));
        }
      }
    }
  }
});


it.each(['\n', '\r', '\r\n'])('紧贴末行的较长闭栏也重铺成独立行 %j', nl => {
  for (const [head, tail] of [['', ''], ['- ', '  '], ['> 1. ', '>    ']]) {
    for (const [open, close] of [['$$', '$$$'], ['$$$', '$$$'], ['$$$', '$$$$$']]) {
      for (const opening of ['', 'x']) {
        const ending = ['', '后文 \\(x\\)'];
        const raw = [head + open + opening, tail + '-15' + close + ' ', ...ending].join(nl);
        const expected = [head + open, ...(opening ? [tail + opening] : []), tail + '-15', tail + close + ' ', ...ending].join(nl).replace('\\(x\\)', '$x$');
        expect(normalizeMathDelimitersWithStats(raw)).toEqual({ text: expected, reflowed: 1, replacements: 1, skipped: 0 });
        expect(normalizeMathDelimiters(expected)).toBe(expected);
        const view = normalizeMathWithOffsets(raw);
        expect(view.text).toBe(expected);
        for (const token of ['-15', '后文']) expect(view.start(expected.indexOf(token))).toBe(raw.indexOf(token));
      }
    }
  }
});

it.each([
  ['$$$x', '-15$$', '后文'],
  ['- $$$', '  x+1$$', '后文'],
  ['- $$', '  a=42', '$$$', '后文'],
  ['> $$', '> a=42', '$$$$', '后文'],
  ['$$', 'x', '    $$$', '后文'],
  ['$$', 'x', '$$$ tail', '后文'],
])('较长围栏无法配对时不得报告重铺成功 %#', (...lines) => {
  for (const nl of ['\n', '\r', '\r\n']) {
    const text = lines.join(nl);
    expect(normalizeMathDelimitersWithStats(text)).toEqual({ text, reflowed: 0, replacements: 0, skipped: 1 });
  }
});


it.each(['\n', '\r', '\r\n'])('字面命令里的闭栏不能截断公式或吸收后文 %j', nl => {
  for (const [first, more] of [['', ''], ['- ', '  '], ['> 1. ', '>    ']]) {
    for (const expression of ['\\verb|$$|', '\\verb#$$#', '\\verb*^$$^', '\\verb*B$$B', '\\verb+{$$%+']) {
      const text = [first + '$$', more + expression, more + '-15', more + '$$', '后文 \\(x\\)'].join(nl);
      const expected = text.replace('\\(x\\)', '$x$');
      expect(normalizeMathDelimitersWithStats(text)).toEqual({ text: expected, replacements: 1, reflowed: 0, skipped: 0 });
      expect(normalizeMathDelimiters(expected)).toBe(expected);
      const view = normalizeMathWithOffsets(text);
      expect(view.start(view.text.indexOf('-15'))).toBe(text.indexOf('-15'));
    }
  }
});

it.each(['\\verb|\\]|', '\\verb#\\]#', '\\verb*X\\]X', '\\verb+%\\]+'])('原生公式中的字面结束符 %s', expression => {
  const text = ['\\[', expression, '-15', '\\]', '尾句 \\(x\\)'].join('\n');
  const expected = ['$$', expression, '-15', '$$', '尾句 $x$'].join('\n');
  expect(normalizeMathDelimitersWithStats(text)).toEqual({ text: expected, replacements: 2, reflowed: 0, skipped: 0 });
});

it.each(['\\verb|\\)|', '\\verb*X\\)X', '\\verb#\\)#'])('行内公式中的字面结束符 %s', expression => {
  expect(normalizeMathDelimiters('正文 \\(' + expression + '-15\\) 后文')).toBe('正文 $' + expression + '-15$ 后文');
});


it.each(['\n', '\r\n', '\r'])('无关的孤立美元标记不能启用前一个合法公式的注释闭栏 %j', nl => {
  for (const [head, tail] of [['', ''], ['- ', '  '], ['> ', '> '], ['> 1. ', '>    ']]) {
    for (const note of ['示例($$)', 'TODO:$$', '($$)', '旧值$$', '$$']) {
      const block = [head + '$$', tail + 'z=42 % ' + note, tail + '% 1999', tail + '-15', tail + '$$'];
      for (const rest of [['', '后文。', '', '$$'], ['后文', '$$'], ['后文 \\(x\\)', '$$']]) {
        const text = [...block, ...rest].join(nl);
        const expected = text.replace('\\(x\\)', '$x$');
        expect(normalizeMathDelimitersWithStats(text)).toEqual({
          text: expected, replacements: Number(text !== expected), reflowed: 0, skipped: 0,
        });
        const view = normalizeMathWithOffsets(text);
        expect(view.text).toBe(expected);
        expect(view.start(view.text.indexOf('-15'))).toBe(text.indexOf('-15'));
        expect(normalizeMathDelimiters(view.text)).toBe(expected);
      }
    }
  }
});


it.each(['\r', '\n', '\r\n'])('紧接段落的普通编号不能把行内公式变成块级开栏 %j', nl => {
  for (const mark of ['2. ', '3) ', '0. ', '22. ', '02) ']) {
    const pad = ' '.repeat(mark.length);
    for (const prefix of ['', '> ', '> > ']) {
      for (const [left, right] of [['$$', '$$'], ['\\[', '\\]']]) {
        const start = prefix + mark + left + 'x=42';
        const end = prefix + pad + '-15' + right;
        const inline = [prefix + '前文', start, end, '', '后文。'].join(nl);
        expect(normalizeMathDelimitersWithStats(inline)).toEqual({
          text: inline, skipped: left === '$$' ? 0 : 1, replacements: 0, reflowed: 0,
        });
        const list = [prefix + '前文', prefix.trimEnd(), start, end, '', '后文。'].join(nl);
        const target = [prefix + '前文', prefix.trimEnd(), prefix + mark + '$$', prefix + pad + 'x=42',
          prefix + pad + '-15', prefix + pad + '$$', '', '后文。'].join(nl);
        const view = normalizeMathWithOffsets(list);
        expect(view.text).toBe(target);
        expect(view.start(view.text.indexOf('-15'))).toBe(list.indexOf('-15'));
        expect(normalizeMathDelimiters(target)).toBe(target);
      }
    }
  }
});


it.each(['\n', '\r\n', '\r'])('段落缩进续行中已成立的行内公式不重铺 %j', nl => {
  for (const [before, prefix] of [['前文', '    '], ['前文', '\t'], ['> 前文', '>     '], ['- 段落', '      ']]) {
    for (const marker of ['$$', '$']) {
      const text = [before, prefix + marker + 'x=42', prefix + '-15' + marker, '', '后文 \\(x\\)'].join(nl);
      expect(normalizeMathDelimitersWithStats(text)).toEqual({
        text: text.replace('\\(x\\)', '$x$'), replacements: 1, reflowed: 0, skipped: 0,
      });
    }
  }
});


it.each(['\r', '\r\n', '\n'])('引用符号紧贴列表时续行还要保留引用的可选空格 %j', nl => {
  for (const mark of ['2. ', '- ', '1) ', '23. ']) {
    const pad = ' '.repeat(mark.length);
    for (const [left, right] of [['$$', '$$'], ['\\[', '\\]']]) {
      const rows = ['>' + mark + left + 'x=42', '> ' + pad + '-15' + right, '', '后文。'];
      const target = ['>' + mark + '$$', '> ' + pad + 'x=42', '> ' + pad + '-15', '> ' + pad + '$$', '', '后文。'].join(nl);
      const view = normalizeMathWithOffsets(rows.join(nl));
      expect(view.text).toBe(target);
      expect(view.start(view.text.indexOf('-15'))).toBe(rows.join(nl).indexOf('-15'));
      const broken = [rows[0], '>' + pad + '-15' + right, '', '后文。'].join(nl);
      expect(normalizeMathDelimitersWithStats(broken)).toEqual({ text: broken, replacements: 0, reflowed: 0, skipped: 1 });
    }
  }
});

it.each(['    ', '\t', '>     '])('不能把缩进续行 %j 的行内节点报告为已生成的块级公式', prefix => {
  const raw = [prefix.startsWith('>') ? '> 前文' : '前文', prefix + '\\[x=42', prefix + '-15\\]', '', '后文。'].join('\n');
  expect(normalizeMathDelimitersWithStats(raw)).toEqual({ text: raw, replacements: 0, reflowed: 0, skipped: 1 });
});

it.each(['\r', '\r\n', '\n'])('U+2028 和 U+2029 不能代替数学围栏的 Markdown 换行 %j', nl => {
  for (const sep of ['\u2028', '\u2029']) {
    for (const prefix of ['', '> ']) {
      for (const [opening, body, ending, last] of [
        ['$$' + sep + 'x=42', '', '-15', '$$'],
        ['$$' + sep, 'x=42', '-15', '$$'],
        ['$$', 'x=42', '-15' + sep + '$$', ''],
        ['$$', 'x=42', '-15 % 注释' + sep + '$$', ''],
        ['$$', 'x=42', '-15', sep + '$$'],
      ]) {
        const rows = [opening, body, ending, last].filter(Boolean).map(s => prefix + s);
        const raw = [...rows, '', '后文。'].join(nl);
        const target = ['$$', 'x=42', ending.includes('%') ? '-15 % 注释' : '-15', '$$'].map(s => prefix + s);
        const text = [...target, '', '后文。'].join(nl);
        expect(normalizeMathDelimitersWithStats(raw)).toEqual({ text, reflowed: 1, replacements: 0, skipped: 0 });
        const view = normalizeMathWithOffsets(raw);
        expect(view.text).toBe(text);
        for (const part of ['42', '-15', '后文。']) {
          expect(view.start(text.indexOf(part))).toBe(raw.indexOf(part));
          expect(view.end(text.indexOf(part) + part.length)).toBe(raw.indexOf(part) + part.length);
        }
        expect(normalizeMathDelimiters(text)).toBe(text);
      }
      const closed = ['$$', 'x=42', '-15 % 注释' + sep + '$$', '-16', '$$'].map(s => prefix + s);
      const valid = [...closed, '', '后文。'].join(nl);
      expect(normalizeMathDelimitersWithStats(valid)).toEqual({ text: valid, reflowed: 0, replacements: 0, skipped: 0 });
    }
  }
});

it.each(['\n', '\r\n', '\r'])('美元闭栏后的 Unicode 分隔字符不应吞掉后文 %j', nl => {
  for (const sep of ['\u2028', '\u2029']) {
    for (const prefix of ['', '> ']) {
      const block = ['$$', 'x=42', '-15', '$$'].map(s => prefix + s).join(nl);
      const raw = [block + ' ' + sep + '\t', '', '后文。'].join(nl);
      const text = [block + '  \t', '', '后文。'].join(nl);
      expect(normalizeMathDelimitersWithStats(raw)).toEqual({ text, replacements: 0, reflowed: 1, skipped: 0 });
      const view = normalizeMathWithOffsets(raw);
      expect(view.text).toBe(text);
      expect(view.start(text.indexOf('后文。'))).toBe(raw.indexOf('后文。'));
      expect(normalizeMathDelimiters(text)).toBe(text);
      const mixed = [block + sep + '仍有正文。', '', '后文。'].join(nl);
      expect(normalizeMathDelimitersWithStats(mixed)).toEqual({ text: mixed, replacements: 0, reflowed: 0, skipped: 1 });
    }
  }
});
