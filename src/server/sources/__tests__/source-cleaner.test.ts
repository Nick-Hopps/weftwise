import { describe, expect, it } from 'vitest';
import { cleanSourceText, cleanerKindFor } from '../source-cleaner';

describe('cleanerKindFor', () => {
  it('按扩展名分流', () => {
    expect(cleanerKindFor('a.md')).toBe('markdown');
    expect(cleanerKindFor('a.mdx')).toBe('markdown');
    expect(cleanerKindFor('a.HTML')).toBe('markdown');
    expect(cleanerKindFor('a.pdf')).toBe('pdf');
    expect(cleanerKindFor('a.txt')).toBe('text');
    expect(cleanerKindFor('a.unknown')).toBe('text');
  });
});

describe('cleanSourceText: markdown（最小清洗）', () => {
  it('保留标题/代码块结构，仅归一化行尾与过量空行', () => {
    const raw = '# Title\r\n\r\n```js\nconst  a = 1;\n```\n\n\n\n\nTail';
    const out = cleanSourceText(raw, 'markdown');
    expect(out).toContain('# Title');
    expect(out).toContain('const  a = 1;'); // 代码块内空格不动
    expect(out).not.toContain('\r');
    expect(out).not.toMatch(/\n{3,}/);
  });
});

describe('cleanSourceText: text', () => {
  it('NFKC 归一化 + 空白归一化', () => {
    // 全角 Ａ → A；连续空格折叠
    const out = cleanSourceText('Ａbc   def', 'text');
    expect(out).toBe('Abc def');
  });

  it('text 分流保留全角标点但归一化全角字母', () => {
    expect(cleanSourceText('Ａbc（注）', 'text')).toBe('Abc（注）');
  });

  it('text 分支归一化 CRLF', () => {
    const out = cleanSourceText('hello\r\nworld', 'text');
    expect(out).not.toContain('\r');
    // text 分支保留行结构（软换行合并是 pdf 链的职责），故换行保留为 \n
    expect(out).toBe('hello\nworld');
  });
});

describe('cleanSourceText: pdf 完整清洗链', () => {
  it('剥软连字符 U+00AD', () => {
    expect(cleanSourceText('soft\u00ADhyphen', 'pdf')).toBe('softhyphen');
  });

  it('合并行尾连字符断词', () => {
    expect(cleanSourceText('inter-\nnational', 'pdf')).toBe('international');
  });

  it('合并软换行：行尾非句末标点则并入上一行', () => {
    const out = cleanSourceText('first line\nsecond line', 'pdf');
    expect(out).toBe('first line second line');
  });

  it('CJK 行合并不插入空格', () => {
    const out = cleanSourceText('这是第一行\n这是第二行', 'pdf');
    expect(out).toBe('这是第一行这是第二行');
  });

  it('行尾全角括号与下一行汉字合并不插空格', () => {
    expect(cleanSourceText('（注释内容）\n继续正文', 'pdf')).toBe('（注释内容）继续正文');
  });

  it('假名行合并不插空格', () => {
    expect(cleanSourceText('カタカナの行\nひらがなの行', 'pdf')).toBe('カタカナの行ひらがなの行');
  });

  it('行尾是句末标点则保留换行（段落边界）', () => {
    const out = cleanSourceText('第一句。\n第二段开头', 'pdf');
    expect(out).toContain('第一句。\n');
  });

  it('空行保留为段落边界', () => {
    const out = cleanSourceText('para one\n\npara two', 'pdf');
    expect(out).toBe('para one\n\npara two');
  });

  it('剥除控制字符但保留换行', () => {
    const out = cleanSourceText('a\u0000b\u0007c\n\nnext para.', 'pdf');
    expect(out).toContain('abc');
    expect(out).toContain('\n\n');
  });

  it('剥纯页码行与高频重复短行（页眉页脚）', () => {
    const page = (n: number) => `Running Header\n正文内容第${n}页，足够长的一行正文。\n${n}`;
    const out = cleanSourceText([page(1), page(2), page(3)].join('\n'), 'pdf');
    expect(out).not.toContain('Running Header');
    expect(out).not.toMatch(/^\d$/m);
    expect(out).toContain('正文内容第1页');
    expect(out).toContain('正文内容第3页');
  });

  it('没有页边证据时保留独立数字、重复符号、短行和单位', () => {
    const row = 'Sample\n√\nd\nk\n1\n20\n256\nmm';
    const out = cleanSourceText([row, row, row].join('\n\n'), 'pdf');
    expect(out).toBe(Array(3).fill('Sample √ d k 1 20 256 mm').join('\n\n'));
  });

  it('保留原本的上下标，避免归一化后把底数与指数拼成新数字', () => {
    const out = cleanSourceText('Ｍodel １０⁻³、m²、W₁、W₂、dₖ，ﬁnal', 'pdf');
    expect(out).toBe('Model 10⁻³、m²、W₁、W₂、dₖ，final');
  });

  it.each([
    ['X Y', '3E+12 0.10', '1e-4', '4e2 17'],
    ['N Y', '1 2.4×10⁻⁷', '3', '4 5'],
    ['X Y', '2 ≤0.5', '3 N/A', '6 11'],
    ['组别 读数', '甲 37°C', '乙', '丙 39°C'],
    ['Run Time', 'A 1.2ms', 'B', 'C 0.9ms'],
  ])('紧凑表中数值格式、单位和缺值标记不改变行界 %s', (header, ...rows) => {
    const raw = [header.replace(' ', '\t'), ...rows].join('\n');
    expect(cleanSourceText(raw, 'pdf').split(/\n+/)).toEqual([header, ...rows]);
  });

  it.each(['[38, 2, 9].', 'arXiv:1607.06450, 2016.', '9(8):1735–1780, 1997.'])(
    '行尾引文 %s 不误判为数字表',
    citation => expect(cleanSourceText('Reference\n' + citation, 'pdf')).toBe('Reference ' + citation),
  );

  it('表头和行名都只有普通空格时，以连续同宽数据确认表格', () => {
    const lines = ['Group Score', 'A', 'B 72.1', 'C 72.9', 'D 73.3'];
    expect(cleanSourceText(lines.join('\n'), 'pdf').split(/\n+/)).toEqual(lines);
  });

  it('紧凑数表含连续缺值行时保留每行，不拆散段落中的年份', () => {
    const raw = 'N\tAcc\n12 .92\n34\n56\n78\n90 .95\nsince\n2009\nin this city';
    expect(cleanSourceText(raw, 'pdf').split(/\n+/)).toEqual([
      'N Acc', '12 .92', '34', '56', '78', '90 .95', 'since 2009 in this city',
    ]);
  });

  it('保留由列间隔标记的表格行界及中间的重复行', () => {
    const raw = 'Results\n1\t0.4\t0.5\n2\t0.4\t0.5\n2\t0.4\t0.5\n2\t0.4\t0.5\nNext paragraph';
    expect(cleanSourceText(raw, 'pdf').split(/\n+/)).toEqual([
      'Results', '1 0.4 0.5', '2 0.4 0.5', '2 0.4 0.5', '2 0.4 0.5', 'Next paragraph',
    ]);
  });
});
