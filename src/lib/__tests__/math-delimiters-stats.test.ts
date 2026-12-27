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
