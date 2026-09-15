/**
 * `normalizeMathDelimitersWithStats` 的计数与幂等契约。
 *
 * 落库侧归一（Saga / ZIP 导入）与 `scripts/repair-math-delimiters.ts` 都依赖这两条：
 * - **计数**：报告里「改了多少处」必须来自归一自身那一趟扫描，另写探测函数必然与保护区规则漂移；
 * - **幂等**：repair 脚本落盘后的复验判据就是「再跑一次 replacements 为 0」。
 */
import { describe, expect, it } from 'vitest';
import { normalizeMathDelimiters, normalizeMathDelimitersWithStats } from '../math-delimiters';

describe('normalizeMathDelimitersWithStats', () => {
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
