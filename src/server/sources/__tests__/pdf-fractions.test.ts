import { describe, expect, it } from 'vitest';
import { fillInlineContent, prepareIngest } from '../../services/ingest-prep';
import { parseSourceAsync } from '../parser-registry';
import { needsFractionBars } from '../parsers/pdf-fractions';
import { cleanSourceText } from '../source-cleaner';
import { makePdfWithDrawing, makePdfWithRepeatedDrawing } from './pdf-fixture';

type Runs = Parameters<typeof makePdfWithDrawing>[1];

type Crop = Parameters<typeof makePdfWithDrawing>[3];
async function material(
  drawing: string, items: Runs, resources?: string, crop?: Crop, missing?: number,
  type3?: Parameters<typeof makePdfWithDrawing>[5], mappedSpace?: Parameters<typeof makePdfWithDrawing>[6],
  vertical = false,
) {
  const bytes = makePdfWithDrawing(drawing, items, resources, crop, missing, type3, mappedSpace);
  if (vertical) {
    // 使用同长度的竖排 CMap 名称，保持 PDF 交叉引用和流长度。
    const start = bytes.indexOf('/UniGB-UCS2-H');
    expect(start).toBeGreaterThan(0);
    bytes.write('/UniGB-UCS2-V', start, 'ascii');
  }
  return inlineMaterial(bytes);
}

function accentMaterial(drawing: string, rows: Runs = [], name = 'Atilde') {
  const bytes = makePdfWithDrawing(drawing, rows, '', undefined, 65);
  const start = bytes.indexOf('/.notdef');
  expect(start).toBeGreaterThan(0);
  bytes.write(('/' + name).padEnd(8), start, 'ascii');
  return inlineMaterial(bytes);
}

async function inlineMaterial(bytes: Buffer) {
  const original = Buffer.from(bytes);
  const filename = 'fraction.pdf';
  const doc = await parseSourceAsync(filename, '', bytes);
  expect(bytes).toEqual(original);
  const prep = prepareIngest([{ sourceId: 'a', filename, cleanText: doc.cleanText }]);
  const out = fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content;
  expect(out).toBe(prep.chunksBySource.a[0].text);
  return out;
}

const ratio: Runs = [[60, 600, 'R ='], [80, 606.5, 'a+b'], [81.5, 593.5, 'c-d'], [100, 600, '+ e']];
const stroke = '0.4 w 80 602.5 m 97 602.5 l S';

describe('PDF 分式的横线与相邻文字共同决定除法', () => {
  it.each([
    stroke,
    '0.4 w 97 602.5 m 80 602.5 l S',
    'q 1 0 0 1 80 602.5 cm [] 0 d 0.4 w 0 0 m 17 0 l S Q',
    'q 2 0 0 2 80 600 cm 0.2 w 0 1.25 m 8.5 1.25 l S Q',
    '80 602.3 17 0.4 re f',
    '97 602.7 -17 -0.4 re f*',
  ])('组合完整分子、分母并保留后续运算 %s', async drawing => {
    expect(await material(drawing, ratio)).toBe('R = (a+b)/(c-d) + e');
  });

  it('横线右边有等号时，分数可以是公式的第一项', async () => {
    expect(await material('0.4 w 80 602.5 m 85.56 602.5 l S', [
      [80, 606.5, '1'], [80, 593.5, '2'], [88, 600, '= 0.5'],
    ])).toBe('1/2 = 0.5');
  });

  it('一行有两条实线，分式中的上下标、括号和减号保持各自的归属', async () => {
    const items: Runs = [
      [60, 600, 'R ='], [80, 606.5, 'x'], [85, 610, '2', 7],
      [80, 593.5, 'y'], [85, 592, 'j', 7], [92, 600, '-'],
      [98, 606.5, '1'], [98, 593.5, '2'], [106, 600, '.'],
    ];
    expect(await material('0.4 w 80 602.5 m 89 602.5 l S 98 602.3 5.56 0.4 re f', items))
      .toBe('R = x^2/y_j - 1/2.');
  });

  it('小字号分式保留内层除号、求和下标和换行后的文字，符号压线则沿用原取文', async () => {
    const numerator: Runs = [
      [60, 600, 'p ='], [83.5, 604.8, 'g(', 7], [89.73, 604.8, 'x', 7], [93.23, 603.8, 'i', 5],
      [94.84, 604.8, '/T)', 7],
    ];
    const line = 'q 1 0 0 1 80 602.5 cm 0.4 w 0 0 m 26.9 0 l S Q';
    // 夹具的 Symbol 字体从基线向上绘制，原论文从顶端向下绘制，不能照搬同一原点。
    const clear: Runs = [
      ...numerator, [80, 597.4, '∑', 6], [84.28, 593.3, 'j', 5],
      [87, 594.6, 'g(x', 7], [96.73, 593.6, 'j', 5], [98.34, 594.6, '/T)', 7],
      [60, 583, 'where T is positive.'],
    ];
    const out = await material(line, clear);
    expect(out).toBe('p = (g(x_i/T))/(∑_j g(x_j/T)) where T is positive.');
    const overlap: Runs = [
      ...numerator, [80, 601.8, '∑', 7], [84.99, 594.3, 'j', 5],
      [87, 596.6, 'g(x', 7], [96.73, 595.6, 'j', 5], [98.34, 596.6, '/T)', 7],
      [60, 585, 'where T is positive.'],
    ];
    expect(await material(line, overlap)).toBe(await material('', overlap));
  });

  it.each([['∑', 0.713], ['∏', 0.823]] as const)('按 %s 的实际笔画核实分数线，不套用字体的名义升部', async (sign, width) => {
    for (const overlap of [false, true]) {
      const size = overlap ? 7 : 6;
      const right = 80 + width * size, x = Math.max(87, right + 1.9), end = x + 3.9;
      const items: Runs = [
        [60, 600, 'p ='], [(80 + end - 7.784) / 2, 604.8, 'ab', 7],
        [80, overlap ? 601.8 : 597.4, sign, size], [right, overlap ? 594.3 : 593.3, 'j', 5],
        [x, overlap ? 596.6 : 594.6, 'a', 7],
      ];
      const line = 'q 0.4 w 80 602.5 m ' + end + ' 602.5 l S Q';
      const control = await material('', items);
      expect(control).not.toContain('/');
      expect(await material(line, items)).toBe(overlap ? control : 'p = (ab)/(' + sign + '_j a)');
    }
  });

  it('已能从原排版识别的根式不重加括号或改变块内容', async () => {
    const items: Runs = [
      [60, 607, 'f('], [67, 614, 'QK'], [81.5, 617.6, 'T', 7],
      [69, 607.3, '√'], [74.5, 599.5, 'd'], [80.1, 598, 'k', 7], [87, 607, ')'],
    ];
    const baseline = await material('', items);
    expect(baseline).toMatch(/QK\^T\/√d_k/);
    expect(await material('0.4 w 67 609.5 m 86 609.5 l S', items)).toBe(baseline);
  });

  it.each([
    '1 G ' + stroke, '1 g 80 602.3 17 0.4 re f', stroke + ' ' + stroke,
    '', '80 602.5 m 97 602.5 l n', '0.4 w 80 602.5 m 97 602.5 l f',
    '[2 1] 0 d ' + stroke, '0.4 w 80 602.5 m 97 603 l S', '0.4 w 80 602.5 m 80 619.5 l S',
    '0.4 w 80 602.5 m 85 604 90 599 97 602.5 c S', '80 602.3 17 0.4 re S',
    '0.4 w 10 602.5 m 200 602.5 l S', '0.4 w 81 603 m 98 603 l 98 575 l S',
    '4 w 80 602.5 m 97 602.5 l S', '80 602 17 4 re f', '0.4 w 80 604.5 m 97 604.5 l S',
    '0.4 w 80 599 m 97 599 l S', '0.4 w 80 592 m 97 592 l S', '0.4 w 80 602.5 m 86 602.5 l S',
    '0.4 w 78 602.5 m 95 602.5 l S', 'q 0 0 10 10 re W n ' + stroke + ' Q',
    'q 0 1 -1 0 682.5 520 cm 0.4 w 0 0 m 0 -17 l S Q',
  ])('无可靠分数线，保持原取文 %s', async drawing => {
    expect(await material(drawing, ratio)).toBe('R = a+b c-d + e');
  });

  it.each([
    '60 590 45 26 re S 79 590 m 79 616 l S 92 590 m 92 616 l S 92 602.5 m 105 602.5 l S',
    '79 590 m 79 616 l S 92 590 m 92 616 l S',
    '92 602.5 m 105 602.5 l S',
    '79 590 13 26 re S',
    'q 1 0 0 1 79 590 cm 0 0 m 0 26 l 13 26 l 13 0 l S Q',
  ])('有跨行符号的数表按列绘制，分隔线连接表框或相邻线段 %s', async edges => {
    const items: Runs = [[68, 600, '+'], [80, 606.5, '12'], [80, 593.5, '34'], [93, 606.5, '56'], [93, 593.5, '78']];
    const line = '79 602.5 m 92 602.5 l S';
    const original = await material('', items);
    expect(original).toBe('+ 12 34\n\n56 78');
    for (const path of [edges + ' ' + line, line + ' ' + edges]) {
      expect(await material('0.4 w ' + path, items)).toBe(original);
    }
  });

  it.each([
    '79 602.5 m 92 602.5 l S',
    '79 602.5 m 92 602.5 l S 92.8 602.5 m 105.8 602.5 l S',
  ])('分隔线之间留有间隙，右侧还有上下对齐的两格读数 %s', async paths => {
    const items: Runs = [[68, 600, '+'], [80, 606.5, '12'], [80, 593.5, '34'], [94, 606.5, '56'], [94, 593.5, '78']];
    expect(await material('0.4 w ' + paths, items)).toBe(await material('', items));
  });

  it.each([
    [94, '56', '--'], [94, 'N/A', '78'], [102, '56', '78'], [120, 'ok', 'no'],
  ] as const)('按列绘制的表格，右列起点 %i、取值 %s 和 %s', async (x, top, bottom) => {
    const line = '0.4 w 79 602.5 m 92 602.5 l S 93 602.5 m 106 602.5 l S';
    const values: Runs = [[80, 606.5, '12'], [80, 593.5, '34'], [x, 606.5, top], [x, 593.5, bottom]];
    for (const prefix of [[68, 600, '+'], [60, 600, 'R =']] as Runs) {
      const rows = [prefix, ...values];
      expect(await material(line, rows)).toBe(await material('', rows));
    }
  });

  it.each([
    ['12', '56', '34', '78'], ['12', '--', '34', '78'], ['ab', 'cd', 'ef', 'gh'],
  ])('按行绘制的两列不能拼成一个分式 %s %s %s %s', async (a, b, c, d) => {
    const cells: Runs = [[80, 606.5, a], [94, 606.5, b], [80, 593.5, c], [94, 593.5, d]];
    for (const prefix of [[68, 600, '+'], [60, 600, 'R =']] as Runs) {
      const rows = [prefix, ...cells];
      expect(await material('0.4 w 79 602.5 m 106 602.5 l S', rows)).toBe(await material('', rows));
    }
  });

  it.each([
    [94, '--', '--', 101], [94, '.4', '.5', 103], [92, '56', '78', 103], [92, '.4', '.5', 100.5],
    [94, '+3', '+6', 105.4], [92, 'xy', 'ab', 103],
  ] as const)('表头和上下两行在同一位置分列，起点 %i 两格 %s 和 %s', async (x, a, b, right) => {
    for (const op of [[68, 600, '+'], [60, 600, 'R =']] as Runs) {
      const items: Runs = [
        [80, 620, 'A'], [x, 620, 'B'], op, [80, 606.5, '12'], [x, 606.5, a], [80, 593.5, '34'], [x, 593.5, b],
      ];
      expect(await material('0.4 w 79 602.5 m ' + right + ' 602.5 l S', items)).toBe(await material('', items));
    }
  });

  it.each([2.2, 4.7, -2.2])('表头和有符号的列值以不同方式对齐，偏移 %s', async shift => {
    const items: Runs = [[80 + shift, 620, 'A'], [94 + shift, 620, 'B'], [60, 600, 'R ='],
      [80, 606.5, '12'], [94, 606.5, '+3'], [80, 593.5, '34'], [94, 593.5, '+6']];
    expect(await material('0.4 w 79 602.5 m 105.4 602.5 l S', items)).toBe(await material('', items));
  });

  it.each([false, true])('左右表头逆序绘制也能核对带符号和远距离稀疏两列，前置表头 %s', async before => {
    const signed: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [92, 606.5, '+3'], [80, 593.5, '34'], [92, 593.5, '+6']];
    const sparse: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'], [210, 606.5, '56']];
    for (const [rows, x, end] of [[signed, 90, 103.4], [sparse, 208, 92]] as const) {
      const header: Runs = [[x, 620, 'B'], [78, 620, 'A']];
      const items = before ? [...header, ...rows] : [...rows, ...header];
      expect(await material('0.4 w 79 602.5 m ' + end + ' 602.5 l S', items)).toBe(await material('', items));
    }
  });

  it.each([606.5, 593.5])('按列绘制的表格右列只有一项，基线 %s', async y => {
    const items: Runs = [[82, 620, 'A'], [96, 620, 'B'], [60, 600, 'R ='],
      [80, 606.5, '12'], [80, 593.5, '34'], [94, y, '56']];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe(await material('', items));
  });

  it.each(['-', '+'])('相邻列都只有符号 %s，不能作为缺少操作数的表达式', async sign => {
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [94, 606.5, sign], [80, 593.5, '34'], [94, 593.5, sign]];
    const edge = sign === '-' ? 97.3 : 99.8;
    expect(await material('0.4 w 80 602.5 m ' + edge + ' 602.5 l S', items)).toBe(await material('', items));
  });

  it.each(['--', '++', '==', '---', '>='])('行标 %s 不能单独证明有除法', async marker => {
    const items: Runs = [[65, 600, marker], [80, 606.5, '12'], [80, 593.5, '34']];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe(await material('', items));
  });

  it.each<[Runs]>([
    [[]], [[[80, 580, '56'], [94, 580, '78']]], [[[94, 605.5, '56'], [94, 592.5, '78']]],
    [[[94, 607.5, '56'], [94, 594.5, '78']]],
  ])('相邻完整行支持分列，右列两格都空或基线偏移 %#', async rest => {
    const items: Runs = [[82, 620, 'A'], [96, 620, 'B'], [60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'], ...rest];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe(await material('', items));
  });

  it('前面只有孤立符号的上下读数不能确证为除法', async () => {
    const items: Runs = [[68, 600, '+'], [80, 606.5, '12'], [80, 593.5, '34']];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe(await material('', items));
  });

  it('单个跨列长标题不能充当两个表头', async () => {
    const items: Runs = [[80, 625, 'Example'], [60, 600, 'R ='],
      [80, 606.5, '12'], [94, 606.5, '+3'], [80, 593.5, '45'], [94, 593.5, '+6']];
    expect(await material('0.4 w 80 602.5 m 105.4 602.5 l S', items)).toContain('R = (12 +3)/(45 +6)');
  });

  it('按行绘制的两个复合项有明确运算符，保留内部运算', async () => {
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [94, 606.5, '+3'], [80, 593.5, '45'], [94, 593.5, '+6']];
    expect(await material('0.4 w 80 602.5 m 105.4 602.5 l S', items)).toBe('R = (12 +3)/(45 +6)');
  });

  it('页框和未画出的路径没有触碰横线，不影响页内公式', async () => {
    expect(await material('0 0 600 800 re S 80 590 17 26 re n ' + stroke, ratio)).toBe('R = (a+b)/(c-d) + e');
  });

  it.each([
    'q 1 g 79 602 19 1 re f Q',
    'q 1 G 1 w 79 602.5 m 98 602.5 l S Q',
    'q 1 g 2 0 0 2 97 603 cm 0 0 -9 -0.5 re f* Q',
    'q 1 g 0 0 600 800 re W n 79 602 19 1 re f Q',
    'q 1 g 1 0 0 -1 0 800 cm 79 197 19 1 re f Q',
    'q 1 g 0 1 -1 0 98 602 cm 0 0 1 19 re f Q',
  ])('实线随后被白色图形遮盖，不能作为除法依据 %s', async mask => {
    expect(await material(stroke + ' ' + mask, ratio)).toBe(await material('', ratio));
    expect(await material(mask + ' ' + stroke, ratio)).toBe('R = (a+b)/(c-d) + e');
  });

  it('图形状态字典与线宽指令都可以指定白色遮挡范围，恢复后不影响后画的线', async () => {
    const resources = '/ExtGState << /GSCover << /Type /ExtGState /LW 4 >> >>';
    for (const width of ['4 w', '/GSCover gs']) {
      const cover = 'q 1 G ' + width + ' 79 603.5 19 5 re S Q';
      expect(await material(stroke + ' ' + cover, ratio, resources)).toBe(await material('', ratio));
      expect(await material(cover + ' ' + stroke, ratio, resources)).toBe('R = (a+b)/(c-d) + e');
    }
  });

  it('旋转文字只能否决与它重叠的横线，不影响远处公式', async () => {
    const draw = (x: number) => 'BT /F1 10 Tf 0 1 -1 0 ' + x + ' 593 Tm (ABC) Tj ET';
    expect(await material(draw(86) + ' ' + stroke, ratio)).toBe(await material(draw(86), ratio));
    expect(await material(draw(300) + ' ' + stroke, ratio)).toContain('R = (a+b)/(c-d) + e');
  });

  it.each([598.15, 598.25])('按小字号分母的实际挂接关系检查压线的上标 %s', async y => {
    const items: Runs = [[60, 600, 'R ='], [80, 605, '123', 6], [80.2, 597.5, 'xx', 6],
      [86.2, y, 'H', 5], [93, 600, '+ e']];
    expect(await material('0.4 w 80 601.5 m 90 601.5 l S', items)).toBe(await material('', items));
  });

  it.each([4, 5, 6, 7])('文字轮廓裁剪状态 %i 下的绘图不作横线证据', async mode => {
    const clip = 'q BT /F1 10 Tf ' + mode + ' Tr 30 710 Td (A) Tj ET ';
    expect(await material(clip + stroke + ' Q', ratio)).toBe(await material(clip + 'Q', ratio));
    expect(await material(clip + 'Q ' + stroke, ratio)).toContain('R = (a+b)/(c-d) + e');
  });

  it.each<[Runs]>([
    [[[80, 606.5, 'x+y'], ...ratio]],
    [[...ratio, [81.5, 593.5, 'x+y']]],
    [[...ratio, [84, 590, '3']]],
    [[[80, 606.5, 'i', 7], ...ratio]],
    [[...ratio, [80, 606.5, 'i', 7]]],
    [[...ratio, [95.4, 606.5, 'i', 7]]],
    [[ratio[0], ratio[1], ratio[2], [95.4, 600, 'i', 7], ratio[3]]],
    [[ratio[0], ratio[1], ratio[2], [95, 598.5, 'i', 6], ratio[3]]],
    [[[80, 587, 'OVERLAP', 18], ...ratio]],
    [[...ratio, [80, 587, 'OVERLAP', 18]]],
    [[...ratio, [80, 616, 'gap', 18]]],
  ])('上下两项叠有第三段，和绘制次序无关 %#', async items => {
    expect(await material(stroke, items)).toBe(await material('', items));
  });

  it('运算符紧贴小字号分式时，只有确证的分数线才阻止挂成上下标', async () => {
    const bar = '0.4 w 80 602.5 m 83.9 602.5 l S';
    const digits: Runs = [[80, 604.8, '1', 7], [80, 596.5, '2', 7]];
    const items: Runs = [[65, 600, 'p ='], ...digits, [87, 600, '+ e']];
    expect(await material('', items)).toBe('p =^1_2 + e');
    expect(await material(stroke, items)).toBe('p =^1_2 + e');
    expect(await material(bar, items)).toBe('p = 1/2 + e');
    expect(await material(bar, [[73, 600, 'f('], ...digits, [85, 600, ')']])).toBe('f(1/2)');
  });

  it.each<[Runs]>([
    [[ratio[0], ratio[1], [95.5, 606.5, 'i'], ratio[2], ratio[3]]],
    [[ratio[0], ratio[1], ratio[2], [94, 594.75, 'i', 7], ratio[3]]],
  ])('即使文字层或上下标已合并，仍排除内部两次绘制叠印的候选 %#', async items => {
    expect(await material(stroke, items)).toBe(await material('', items));
  });

  it('分母主体不能压住横线', async () => {
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [80, 596, '34']];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe(await material('', items));
  });

  it.each<[string, Runs, string]>([
    ['0.4 w 79 602.5 m 92 602.5 l S', [[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'], [92, 605, '2', 7]],
      'R = (12/34)^2'],
    [stroke, [...ratio.slice(0, 3), [98, 605, '2', 7]], 'R = ((a+b)/(c-d))^2'],
  ])('挂到整条分式的上标不能只改变分母 %#', async (line, items, expected) => {
    expect(await material(line, items)).toBe(expected);
  });

  it.each<[Runs]>([
    [[[60, 606.5, 'X'], [68, 600, '+'], [80, 606.5, '12'], [80, 593.5, '34']]],
    [[[60, 606.5, 'A'], [60, 593.5, 'B'], [68, 600, '+'], [80, 606.5, '12'], [80, 593.5, '34']]],
    [[[82, 620, 'A'], [96, 621, 'B'], [60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34']]],
    [[[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'], [96, 607.5, '56', 8], [96, 594.5, '78', 8]]],
    [[[60, 600, 'R ='], [80, 606.5, '12'], [80.5, 593.5, '...']]],
  ])('错位的运算项、邻列的小字号与纯标点不能充当除法证据 %#', async items => {
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe(await material('', items));
  });

  it('字符映射得到的破折号不能充当分母', async () => {
    const text = 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (12) Tj 0.5 -13 Td (\\320) Tj ET';
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S ' + text, [])).toBe(await material(text, []));
  });

  it.each([0, 0.1, 0.2, 0.25])('文字矩阵的基线偏移 %f 时，仍能识别紧凑列和叠印', async shift => {
    const commands = (items: Runs) => items.map(([x, y, text]) =>
      'BT /F1 10 Tf 1 0 0 1 ' + x + ' ' + (y + shift) + ' Tm (' + text + ') Tj ET').join(' ');
    const grid = commands([[80, 620, 'A'], [92, 620, 'B'], [60, 600, 'R ='],
      [80, 606.5, '12'], [92, 606.5, '56'], [80, 593.5, '34'], [92, 593.5, '78']]);
    const overprint = commands([[60, 600, 'R ='], [80, 606.5, '12'], [89.7, 606.5, 'i'], [80, 593.5, '34']]);
    for (const [text, edge] of [[grid, 103], [overprint, 92]] as const) {
      expect(await material('0.4 w 79 602.5 m ' + edge + ' 602.5 l S ' + text, [])).toBe(await material(text, []));
    }
    expect(await material(stroke + ' ' + commands(ratio), [])).toBe('R = (a+b)/(c-d) + e');
  });

  it.each(['(12) Tj [142 (i)] TJ', '[(12) 142 (i)] TJ'])('同一文字对象内回退叠印，保留原取文 %s', async show => {
    const text = 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td ' + show + ' 0 -13 Td (34) Tj ET';
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S ' + text, [])).toBe(await material(text, []));
  });

  it('普通轻微字偶微调保留分式', async () => {
    const text = 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td [(1) 12 (2)] TJ 0 -13 Td (34) Tj ET';
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S ' + text, [])).toBe('R = 12/34');
  });

  it.each([0.7, 1, 2.5])('紧凑两列基线错开 %f 点，文字层合并仍不能新增除法', async dy => {
    const cells: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [92, 606.5 + dy, '56'],
      [80, 593.5, '34'], [92, 593.5 + dy, '78']];
    for (const header of [[], [[80, 620, 'A'], [92, 620, 'B']]] as Runs[]) {
      const items = [...header, ...cells];
      expect(await material('0.4 w 79 602.5 m 103 602.5 l S', items)).toBe(await material('', items));
    }
  });

  it('与主基线略微错开的叠印，文字层已吞并的字仍要核对', async () => {
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [89.7, 607.5, 'i'], [80, 593.5, '34']];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe(await material('', items));
  });

  it.each([0.6, 1.5])('小字号脚标本身含独立绘制的字串，间距 %f', async gap => {
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, 'x'], [85, 610, 'i', 7],
      [85 + gap, 610, 'j', 7], [80, 593.5, 'yy']];
    const out = await material('0.4 w 80 602.5 m 90 602.5 l S', items);
    if (gap === 0.6) expect(out).toBe(await material('', items));
    else expect(out).toBe('R = x^{ij}/(yy)');
  });

  it('字形回退发生在脚标内部，也不拿含叠印的表达式拼分子', async () => {
    const text = 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (x) Tj /F1 7 Tf 5 3.5 Td [(i) 136 (j)] TJ '
      + '/F1 10 Tf -5 -16.5 Td (yy) Tj ET';
    expect(await material('0.4 w 80 602.5 m 90 602.5 l S ' + text, [])).toBe(await material(text, []));
  });

  it.each([['+3', '67'], ['67', '+3'], ['+3', 'xy'], ['xy', '+3']])('紧凑列只有一行含运算符 %s %s', async (a, b) => {
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [92, 606.5, a], [80, 593.5, '34'], [92, 593.5, b]];
    expect(await material('0.4 w 79 602.5 m 103.4 602.5 l S', items)).toBe(await material('', items));
  });

  it.each<[Runs]>([
    [[[60, 600, 'A'], [67, 604, '+', 7], [80, 606.5, '12'], [80, 593.5, '34']]],
    [[[60, 600, 'A'], [67, 602.5, '+'], [80, 606.5, '12'], [80, 593.5, '34']]],
    [[[80, 606.5, '12'], [80, 593.5, '34'], [95, 600, '='], [101, 602.5, 'X']]],
    [[[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'], [94, 609, '56'], [94, 596, '78']]],
  ])('验证两侧运算符与同基线项，排除上标或整体错位的邻列 %#', async items => {
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe(await material('', items));
  });

  it.each([
    '20 6.5 Td 3 Tr (12) Tj 0 Tr 0 -13 Td (34) Tj',
    '20 6.5 Td 7 Tr (12) Tj 0 Tr 0 -13 Td (34) Tj',
    '20 6.5 Td (12) Tj 0 -13 Td 3 Tr (34) Tj 0 Tr',
    '20 6.5 Td 1 g (12) Tj 0 g 0 -13 Td (34) Tj',
    '20 6.5 Td (1) Tj 3 Tr (2) Tj 0 Tr 0 -13 Td (34) Tj',
  ])('未实际绘制或白色的字形不参与分式 %s', async commands => {
    const text = 'BT /F1 10 Tf 60 600 Td (R =) Tj ' + commands + ' ET';
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S ' + text, [])).toBe(await material(text, []));
  });

  it.each([
    [98.5, '20 6.5 Td (123) Tj 0 -13 Td (34) Tj 2.5 Ts (H) Tj 0 Ts'],
    [103, '20 6.5 Td (12) Tj 2.5 Ts (56) Tj 0 Ts 0 -13 Td (34) Tj 2.5 Ts (78) Tj 0 Ts'],
  ] as const)('同一个词内的实际基线有变，保留原取文 %s', async (right, commands) => {
    const text = 'BT /F1 10 Tf 60 600 Td (R =) Tj ' + commands + ' ET';
    expect(await material('0.4 w 79 602.5 m ' + right + ' 602.5 l S ' + text, [])).toBe(await material(text, []));
  });

  it.each(['3 Tr', '7 Tr', '1 g'])('不可见的右括号不能用于配对 %s', async hidden => {
    const text = 'BT /F1 10 Tf 75 600 Td <28> Tj 5 6.5 Td (12) Tj 0 -13 Td (34) Tj '
      + hidden + ' 14 6.5 Td <29> Tj ET';
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S ' + text, [])).toBe(await material(text, []));
  });

  it.each(['78 604 16 11 re f', '78 591 16 11 re f', '57 598 21 11 re f',
    '12 w 78 609 m 94 609 l S', '0 0 600 800 re W n 78 604 16 11 re f'])(
    '白色图形在文字之后只盖住一项或运算符，不能用于除法 %s', async command => {
      const prefix = '0.4 w 79 602.5 m 92 602.5 l S ';
      const text = 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (12) Tj 0 -13 Td (34) Tj ET ';
      const cover = 'q 1 G 1 g ' + command + ' Q ';
      expect(await material(prefix + text + cover, [])).toBe(await material(text + cover, []));
      expect(await material(prefix + cover + text, [])).toBe('R = 12/34');
    },
  );

  it.each(['(A   B) Tj', '(A  B) Tj', '[(A) -834 (B)] TJ', '(A) Tj 15.01 0 Td (B) Tj'])(
    '表头内有对齐的两处起点，按同一字串或分开绘制都不能新增除法 %s', async heading => {
      const header = 'BT /F1 10 Tf 80 620 Td ' + heading + ' ET';
      const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [94, 606.5, '+3'], [80, 593.5, '45'], [94, 593.5, '+6']];
      expect(await material('0.4 w 80 602.5 m 105.4 602.5 l S ' + header, items)).toBe(await material(header, items));
    },
  );

  it.each(['--', '++', '==', '---', '+', '-'])('两组对齐数据间的孤立标记 %s 不能排除表格', async sep => {
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'],
      [93, 600, sep], [120, 606.5, '56'], [120, 593.5, '78']];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe(await material('', items));
  });

  it.each(['--', '++', '==', '---'])('左侧缺值符号 %s 旁边有字母也不是运算符', async sep => {
    const items: Runs = [[55, 600, 'Q'], [65, 600, sep], [80, 606.5, '12'], [80, 593.5, '34']];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe(await material('', items));
  });

  it.each(['3 Tr', '7 Tr', '1 g'])('不可见的运算符不能隔开两组读数 %s', async hidden => {
    const middle = 'q BT /F1 10 Tf ' + hidden + ' 94 600 Td (+) Tj ET Q';
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'], [120, 606.5, '56'], [120, 593.5, '78']];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S ' + middle, items)).toBe(await material(middle, items));
  });

  it.each(['57 605 55 11 re f', '57 591 55 11 re f', '25 598 51 10 re f', '10 w 50 610 m 120 610 l S'])(
    '长宽比相似的深色遮挡不等于本项的分数线 %s', async command => {
      const text = 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (12) Tj 0 -13 Td (34) Tj ET q 0 g ' + command + ' Q';
      expect(await material('0.4 w 79 602.5 m 92 602.5 l S ' + text, [])).toBe(await material(text, []));
    },
  );

  it.each(['3 Tr', '7 Tr', '1 g'])('整式的第二个外层脚标也须核实可见性 %s', async hidden => {
    const text = 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (12) Tj 0 -13 Td (34) Tj ET '
      + 'BT /F1 7 Tf 92 605 Td (2) Tj ' + hidden + ' 0 -6.5 Td (j) Tj ET';
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S ' + text, [])).toBe(await material(text, []));
  });

  it.each([false, true])('运算符被错位文字叠印，先画干扰文字 %s', async first => {
    const base: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34']];
    const mark: Runs = [[69, 601.5, 'X']];
    const items = first ? [...mark, ...base] : [...base, ...mark];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe(await material('', items));
  });

  it.each<[Runs]>([
    [[[54, 600, 'A'], [66, 600, '+'], [80, 606.5, '12'], [80, 593.5, '34'], [55, 601, 'i']]],
    [[[75, 600, '('], [80, 606.5, '12'], [80, 593.5, '34'], [94, 600, ')'], [94, 601, 'X']]],
    [[[80, 606.5, '12'], [80, 593.5, '34'], [94, 600, '= 0.5'], [96, 601.5, 'X']]],
  ])('作证的运算项或右侧符号叠印也会影响判断 %#', async items => {
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe(await material('', items));
  });

  it('上下两个脚标均可核对时，仍能挂到整条分式', async () => {
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'], [92, 605, '2', 7], [92, 598.5, 'j', 7]];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe('R = (12/34)^2_j');
  });

  it.each([0.8, 1.2, 1.6])('相邻窄字回退 %f 点，字串内外应同样处理', async gap => {
    const line = '0.4 w 80 602.5 m 99.2 602.5 l S ';
    for (const top of ['(1+) Tj ' + (11.4 - gap) + ' 0 Td (i1) Tj ' + (gap - 11.4) + ' -13 Td',
      '[(1+) ' + gap * 100 + ' (i1)] TJ 0 -13 Td']) {
      const text = 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td ' + top + ' (346) Tj ET';
      expect(await material(line + text, [])).toBe(await material(text, []));
    }
  });

  it.each([597.5, 596, 595])('整式中下标在 %f，已核实的成对脚标不算作邻列', async y => {
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'], [92, 605, '2', 7], [92, y, 'j', 7]];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe('R = (12/34)^2_j');
  });

  it.each([606.5, 593.5])('远处另一栏的文字不应抵消邻近空列的证据 %f', async y => {
    const items: Runs = [[82, 620, 'A'], [96, 620, 'B'], [60, 600, 'R ='], [80, 606.5, '12'],
      [80, 593.5, '34'], [80, 580, '56'], [94, 580, '78'], [345, y, 'Note']];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe(await material('', items));
  });

  it.each([6, 7, 8])('上下两行等高的紧邻读数不能充当双脚标 %i', async size => {
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'],
      [92, 606.5, '56', size], [92, 593.5, '78', size]];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe(await material('', items));
  });

  it.each(['2 w', '3 w'])('黑色填充后用白色描边 %s 覆盖分子', async width => {
    const line = '0.4 w 79 602.5 m 92 602.5 l S ';
    const text = (outline: string) => 'BT /F1 10 Tf 60 600 Td (R =) Tj ET q ' + outline
      + ' 0 g BT /F1 10 Tf 2 Tr 80 606.5 Td (12) Tj ET Q BT /F1 10 Tf 80 593.5 Td (34) Tj ET';
    const erased = text('1 G ' + width);
    expect(await material(line + erased, [])).toBe(await material(erased, []));
    expect(await material(line + text('0 G 0.2 w'), [])).toBe('R = 12/34');
  });

  it('同栏内已核实的复合表达式旁有其他正文时，不虚构空白表列', async () => {
    const items: Runs = [[80, 625, 'Equation'], [132, 625, 'where'], [60, 600, 'R ='],
      [80, 606.5, '12'], [94, 606.5, '+3'], [80, 593.5, '45'], [94, 593.5, '+6']];
    expect(await material('0.4 w 80 602.5 m 105.4 602.5 l S', items)).toContain('R = (12 +3)/(45 +6)');
  });

  it.each([106, 160, 210, 280])('多行完整数据确认的空列不能受更远文字影响，次列起点 %i', async x => {
    const items: Runs = [[82, 620, 'A'], [x + 2, 620, 'B'], [60, 600, 'R ='], [80, 606.5, '12'],
      [80, 593.5, '34'], [80, 580, '56'], [x, 580, '78'], [80, 567, '90'], [x, 567, '11'], [345, 606.5, 'Note']];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe(await material('', items));
  });

  it.each<[Runs, string]>([
    [[[58, 600, 'x'], [63, 603.5, '2', 7], [70, 600, '='], [80, 606.5, '12'], [80, 593.5, '34']], 'x^2 = 12/34'],
    [[[58, 600, 'x'], [63, 597, 'j', 7], [70, 600, '='], [80, 606.5, '12'], [80, 593.5, '34']], 'x_j = 12/34'],
    [[[80, 606.5, '12'], [80, 593.5, '34'], [94, 600, '='], [103, 600, 'x'], [108, 603.5, '2', 7]], '12/34 = x^2'],
    [[[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'], [94, 600, '+ x'], [107.62, 603.5, '2', 7]], 'R = 12/34 + x^2'],
    [[[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'], [94, 600, '+'], [103, 600, 'x'], [108, 603.5, '2', 7]], 'R = 12/34 + x^2'],
  ])('核对运算项附带的脚标，不能把它当作相邻一格 %#', async (items, expected) => {
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe(expected);
  });

  it.each([[6, 595], [7, 595], [6, 595.5], [7, 595.5], [7, 596.5]])(
    '横线右端外层脚标按自身高低挂到整式，不依赖绘制顺序 %i %f', async (size, y) => {
      const line = '0.4 w 79 602.5 m 92 602.5 l S';
      const base: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34']];
      for (const x of [92, 93]) {
        const pair: Runs = [[x, 605, '2', size], [92, y, 'j', size]];
        expect(await material(line, [...base, ...pair])).toBe('R = (12/34)^2_j');
        expect(await material(line, [...base, ...pair.reverse()])).toBe('R = (12/34)_j^2');
      }
    },
  );

  it.each([[92, 92, 'R = (12/34)_j'], [91.12, 93.4, 'R = 12/34^j']] as const)(
    '单个小字在横线右端内外决定归属，起点 %f，右端 %f', async (x, right, expected) => {
      const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'], [x, 595, 'j', 6]];
      expect(await material('0.4 w 79 602.5 m ' + right + ' 602.5 l S', items)).toBe(expected);
    },
  );

  it.each([91.8, 92, 92.2, 92.6])('两脚标同在分式右侧，横线末端 %f 的微调不应把下标变成分母指数', async stop => {
    const line = '0.4 w 79 602.5 m ' + stop + ' 602.5 l S';
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'], [91.12, 595, 'j', 6], [92, 605, '2', 6]];
    expect(await material(line, items)).toBe('R = (12/34)_j^2');
  });

  it.each([['34', 79.5], ['xy', 80.56]] as const)(
    '分子可能决定分数线的右端，先画整式下标不能挂到较短的分母 %s', async (denominator, x) => {
      const line = '0.4 w 79 602.5 m 92.5 602.5 l S';
      const base: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [x, 593.5, denominator]];
      const low: Runs = [[92.5, 595, 'j', 6]], high: Runs = [[93.3, 605, '2', 6]];
      const term = denominator === 'xy' ? '(12/(xy))' : '(12/34)';
      expect(await material(line, [...base, ...low])).toBe('R = ' + term + '_j');
      expect(await material(line, [...base, ...low, ...high])).toBe('R = ' + term + '_j^2');
      expect(await material(line, [...base, ...high, ...low])).toBe('R = ' + term + '^2_j');
    },
  );

  it.each(['', '93 602.5 m 102.5 602.5 l S'])('第二列数字小且基线不同，有居中表头时不是脚标 %s', async extra => {
    const items: Runs = [[80, 620, 'A'], [89, 620, 'Avg'], [60, 600, 'R ='], [80, 606.5, '12'],
      [80, 593.5, '34'], [93, 605.5, '56', 8], [93, 594.5, '78', 8]];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S ' + extra, items)).toBe(await material('', items));
  });

  it.each<[Runs]>([
    [[[60, 600, 'R ='], [80, 606.5, '...'], [88.34, 610, '1', 7], [80, 593.5, '34']]],
    [[[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '...'], [88.34, 592, '1', 7]]],
    [[[80, 606.5, '12'], [80, 593.5, '34'], [95, 600, '='], [103, 600, '...'], [111.34, 603.5, '1', 7]]],
    [[[80, 606.5, '12'], [80, 593.5, '34'], [95, 600, '='], [103, 600, '*'], [106.89, 603.5, '1', 7]]],
  ])('只有脚注含数字，不能把纯标点当作运算项 %#', async items => {
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe(await material('', items));
  });

  it('相邻两组小字号读数有各自的同轴实线，即使没有表头也不能当作外层脚标', async () => {
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'],
      [93, 605.5, '56', 8], [93, 594.5, '78', 8]];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S 93 602.5 m 102.5 602.5 l S', items))
      .toBe(await material('', items));
  });

  it.each([601.5, 602, 602.4, 602.5, 602.6, 603])('两脚标分处整式基线上下，上标高度 %f 不以横线代替整式基线', async y => {
    const line = '0.4 w 79 602.5 m 92 602.5 l S';
    const base: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34']];
    const low: Runs = [[91.9, 595, 'j', 6]], high: Runs = [[92.4, y, '2', 6]];
    expect(await material(line, [...base, ...low, ...high])).toBe('R = (12/34)_j^2');
    expect(await material(line, [...base, ...high, ...low])).toBe('R = (12/34)^2_j');
  });

  it.each([false, true])('右栏文字不应拆开基线相近的两列表头，右栏先画 %s', async first => {
    const main: Runs = [[82, 620, 'A'], [95, 621, 'B', 8], [60, 600, 'R ='],
      [80, 606.5, '12'], [80, 593.5, '34'], [93, 605.5, '56', 8], [93, 594.5, '78', 8]];
    const note: Runs = [[320, 618, 'Note']];
    const items = first ? [...note, ...main] : [...main, ...note];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe(await material('', items));
  });

  it('独立的轴向底色填充可能遮住已经画出的横线或字形', async () => {
    const resources = '/Shading << /Erase << /ShadingType 2 /ColorSpace /DeviceGray /Coords [0 0 600 0] '
      + '/Function << /FunctionType 2 /Domain [0 1] /C0 [1] /C1 [1] /N 1 >> /Extend [true true] >> >>';
    const line = '0.4 w 79 602.5 m 92 602.5 l S ';
    const text = 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (12) Tj 0 -13 Td (34) Tj ET ';
    const fill = 'q /Erase sh Q ';
    const mask = 'q 78 604 16 11 re W n /Erase sh Q ';
    expect(await material(line + fill + text, [], resources)).toBe(await material(fill + text, [], resources));
    expect(await material(text + mask + line, [], resources)).toBe(await material(text + mask, [], resources));
    expect(await material(fill + line + text, [], resources)).toBe('R = 12/34');
  });

  it.each([true, false])('单列文字有等距横线和连续读数，不必连接外框也能证明是表格，带表框 %s', async boxed => {
    const items: Runs = [[80, 619.5, 'ID'], [65, 600, 'A+'], [80, 606.5, '12'], [80, 593.5, '34'],
      [80, 580.5, '56'], [80, 567.5, '78']];
    const frame = boxed ? '54 563.5 40 65 re S 77.5 563.5 m 77.5 628.5 l S 54 615.5 m 94 615.5 l S ' : '';
    const bars = '79 602.5 m 92 602.5 l S 79 589.5 m 92 589.5 l S 79 576.5 m 92 576.5 l S';
    expect(await material('0.4 w ' + frame + bars, items)).toBe(await material('', items));
  });

  it.each([
    '79 589.5 m 92 589.5 l 79 576.5 m 92 576.5 l S',
    '79 589.5 m 86 589.5 l 92 589.5 l 79 576.5 m 86 576.5 l 92 576.5 l S',
    '86 589.5 m 92 589.5 l S 79 589.5 m 86 589.5 l S 79 576.5 m 85 576.5 l S 85 576.5 m 92 576.5 l S',
    '77.5 589.5 m 94 589.5 l S 77.5 576.5 m 94 576.5 l S',
    '94 589.5 m 77.5 589.5 l 77.5 576.5 m 94 576.5 l S',
    '77.5 589.3 16.5 0.4 re 77.5 576.3 16.5 0.4 re f',
  ])('同一表格的相邻分隔线可合在一条路径内或连接外框 %s', async bars => {
    const items: Runs = [[80, 619.5, 'ID'], [65, 600, 'A+'], [80, 606.5, '12'], [80, 593.5, '34'],
      [80, 580.5, '56'], [80, 567.5, '78']];
    const frame = '0.4 w 54 563.5 40 65 re S 77.5 563.5 m 77.5 628.5 l S 54 615.5 m 94 615.5 l S ';
    expect(await material(frame + '79 602.5 m 92 602.5 l S ' + bars, items)).toBe(await material('', items));
  });

  it.each([
    '93 602.5 m 102.5 602.5 l 93 589.5 m 102.5 589.5 l S',
    '93 602.5 m 98 602.5 l 102.5 602.5 l S',
    '98 602.5 m 102.5 602.5 l S 93 602.5 m 98 602.5 l S',
    '98 602.5051 m 102.5 602.5051 l S 93 602.5049 m 98 602.5049 l S',
    '93 602.5 m 102.5 602.5 l S 102.5 590 m 102.5 615 l S',
    '93 602.3 9.5 0.4 re 93 589.3 9.5 0.4 re f',
  ])('相邻小字号数据的分隔线也可能连接表框或同在一条路径内 %s', async extra => {
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'],
      [93, 605.5, '56', 8], [93, 594.5, '78', 8]];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S ' + extra, items)).toBe(await material('', items));
  });

  it.each([
    '1 J 93 602.5 m 98 602.5 l S 98.2 602.5 m 102.5 602.5 l S',
    '2 J 93 602.5 m 98 602.5 l S 98.2 602.5 m 102.5 602.5 l S',
    '93 602.5 m 96 602.5 100 602.5 102.5 602.5 c S',
    '93 602.5 m 102.5 602.6 l S',
  ])('线帽相接、共线曲线或略斜的邻列分隔线也要排除 %s', async extra => {
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'],
      [93, 605.5, '56', 8], [93, 594.5, '78', 8]];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S ' + extra, items)).toBe(await material('', items));
  });

  it.each([
    '54 589.5 23.5 26 re S 77.5 589.5 16.5 26 re S',
    '77.5 589.5 m 77.5 615.5 l S',
    '77.5 589.5 m 77.6 615.5 l S',
    '77.5 589.5 m 77.5 601 l 77.5 615.5 l S',
    '77.5 589.5 m 77.5 601 l S 77.5 601 m 77.5 615.5 l S',
    '77.5 615.5 m 77.5 603 l S 77.5 599.5 m 77.5 589.5 l S',
    '77.4 589.5 0.2 11.5 re 77.4 601 0.2 14.5 re f',
    '77.3 589.5 0.4 26 re f',
  ])('跨行符号与读数之间有竖向间隔线，留白不允许跨格组合 %s', async frame => {
    const items: Runs = [[63.5, 600, 'A+'], [80, 606.5, '12'], [80, 593.5, '34']];
    expect(await material('0.4 w ' + frame + ' 79 602.5 m 92 602.5 l S', items)).toBe(await material('', items));
  });

  it.each(['93.5 590 m 93.5 615 l S', '93.5 590 m 93.5 601 l 93.5 615 l S'])(
    '运算符在右侧时也要核对竖向间隔线 %s', async line => {
      const items: Runs = [[80, 606.5, '12'], [80, 593.5, '34'], [95, 600, '= 0.5']];
      expect(await material('0.4 w ' + line + ' 79 602.5 m 92 602.5 l S', items)).toBe(await material('', items));
    },
  );

  it.each([80, 77.22, 74.44])('同列读数位数变化时核对左端、居中与右端对齐，起点为 %s', async x => {
    const items: Runs = [[80, 619.5, 'ID'], [63.5, 600, 'A+'], [80, 606.5, '12'], [80, 593.5, '34'],
      [x, 580.5, '123'], [x, 567.5, '456']];
    const bars = '0.4 w 79 602.5 m 92 602.5 l S 79 589.5 m 92 589.5 l S 79 576.5 m 92 576.5 l S';
    expect(await material(bars, items)).toBe(await material('', items));
  });

  it.each([11, 15, 17])('同列近邻行距变为 %s 时仍保留原读数', async spacing => {
    const items: Runs = [[63.5, 600, 'A+'], [80, 606.5, '12'], [80, 593.5, '34'],
      [80, 593.5 - spacing, '56'], [80, 593.5 - 2 * spacing, '78']];
    const y = 602.5 - spacing;
    const bars = '0.4 w 79 602.5 m 92 602.5 l S 79 ' + y + ' m 92 ' + y + ' l S';
    expect(await material(bars, items)).toBe(await material('', items));
  });

  it.each([
    '79 603.5 m 85 603.5 l 92 603.5 l S',
    '79 604 m 92 604 l S',
    '79 599 13 0.3 re f',
    '79 603.5 m 85 603.5 l S 85.2 603.5 m 92 603.5 l S',
  ])('上下项之间有第二道横线时不能只认其中一道 %s', async other => {
    const items: Runs = [[63.5, 600, 'A+'], [80, 606.5, '12'], [80, 593.5, '34']];
    const line = '79 602.5 m 92 602.5 l S';
    const original = await material('', items);
    expect(await material('0.4 w ' + line + ' ' + other, items)).toBe(original);
    expect(await material('0.4 w ' + other + ' ' + line, items)).toBe(original);
  });

  it.each([597, 604.5])('邻列分隔线高度 %i 与主线不同时，也不把两格当作脚标', async y => {
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'],
      [93, 605.5, '56', 8], [93, 594.5, '78', 8]];
    const lines = '0.4 w 79 602.5 m 92 602.5 l S 93 ' + y + ' m 102.5 ' + y + ' l S';
    for (const header of [[], [[80, 620, 'A'], [93, 623, 'B', 8]]] as Runs[]) {
      const rows = [...header, ...items];
      expect(await material(lines, rows)).toBe(await material('', rows));
    }
  });

  it.each([
    ['[12', '34]', 94], ['(12', '34)', 94.5], ['(1]', '[2)', 92], ['[1)', '(2]', 92],
    ['/12', '345', 95.2], ['345', '/12', 95.2], ['*12', '34*', 95.2], ['*12', '345', 95.2],
    ['=12', '345', 97], ['1//2', '3//4', 96.7], ['(1+)', '(+2)', 98], ['1()', '2()', 92.2],
  ] as const)('两项须分别有操作数并闭合括号 %s 和 %s', async (a, b, end) => {
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, a], [80, 593.5, b]];
    expect(await material('0.4 w 79 602.5 m ' + end + ' 602.5 l S', items)).toBe(await material('', items));
  });

  it.each([
    ['(1)', '[2]', 92.2, 'R = ((1))/([2])'],
    ['-12', '+34', 97, 'R = (-12)/(+34)'],
    ['1/2', '3/4', 94, 'R = (1/2)/(3/4)'],
  ] as const)('保留完整的括号、一元正负号和内层除法 %s 与 %s', async (a, b, end, out) => {
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, a], [80, 593.5, b]];
    expect(await material('0.4 w 79 602.5 m ' + end + ' 602.5 l S', items)).toBe(out);
  });

  it.each([2.1, 2.5, 4, -2.5, -4])('其他行的同两列有稳定基线差 %f 时，右列小字不能充当上下标', async dy => {
    const items: Runs = [[79, 620, 'ID'], [93, 620 + dy, 'No'], [63.5, 600, 'A+'], [80, 606.5, '12'],
      [80, 593.5, '34'], [93, 605.5, '56', 8], [93, 594.5, '78', 8], [80, 580.5, '13'],
      [93, 580.5 + dy, '57'], [80, 567.5, '35'], [93, 567.5 + dy, '79']];
    const frame = '0.4 w 54 562 56 70 re S ';
    expect(await material(frame + '79 602.5 m 92 602.5 l S', items)).toBe(await material(frame, items));
  });

  it.each([
    ['[1 100] 20 d', 1, false],
    ['[1 100] 20 d [] 0 d', 1, true],
    ['q [1 100] 20 d Q', 1, true],
    ['[1 100] 20 d q [] 0 d Q', 1, false],
    ['[1 100] 20 d', 0, true],
    ['[1 100] 20 d', 2, true],
  ] as const)('虚线空隙可能使描边文字不可见，核对绘制状态 %s 和模式 %i', async (dash, mode, visible) => {
    const line = '0.4 w 79 602.5 m 92 602.5 l S ';
    const text = 'BT /F1 10 Tf 60 600 Td (R =) Tj ET q ' + dash
      + ' 0.4 w BT /F1 10 Tf ' + mode + ' Tr 80 606.5 Td (12) Tj ET Q BT /F1 10 Tf 80 593.5 Td (34) Tj ET';
    expect(await material(line + text, [])).toBe(visible ? 'R = 12/34' : await material(text, []));
  });

  it.each([2.5, -2.5, 4, -4])('空白邻列仍可从其他行稳定的基线差 %f 和相同列位核实', async dy => {
    const items: Runs = [[79, 620, 'ID'], [125, 620 + dy, 'No'], [63.5, 600, 'A+'], [80, 606.5, '12'],
      [80, 593.5, '34'], [80, 580.5, '13'], [125, 580.5 + dy, '57'], [80, 567.5, '35'], [125, 567.5 + dy, '79']];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items)).toBe(await material('', items));
  });

  it.each([2.1, 2.5, -2.5, 3.5, -3.5])('正负读数也核对上下错位的独立表列 %f', async dy => {
    const items: Runs = [[80, 620, 'ID'], [94, 620 + dy, 'No'], [63.5, 600, 'A+'],
      [80, 606.5, '12'], [94, 606.5, '+3'], [80, 593.5, '45'], [94, 593.5, '+6'],
      [80, 580.5, '13'], [94, 580.5 + dy, '+7'], [80, 567.5, '35'], [94, 567.5 + dy, '+9']];
    expect(await material('0.4 w 80 602.5 m 105.4 602.5 l S', items)).toBe(await material('', items));
  });

  it('分子在纸张边界外时，不能只凭文字层添加除号', async () => {
    const items: Runs = [[60, 793.5, 'R ='], [80, 800, '12'], [80, 787, '34']];
    expect(await material('0.4 w 79 796 m 92 796 l S', items)).toBe(await material('', items));
  });

  it.each<[Crop]>([
    [[50, 580, 120, 606.5]], [[50, 601, 120, 620]], [[78, 580, 120, 620]],
    [[50, 580, 91.5, 620]], [[50, 580, 85, 620]], [[50, 580, 120, 610]],
  ])('页面可见范围 %j 裁到横线、上下文字或运算符时沿用原取文', async crop => {
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34']];
    const plain = await material('', items, '', crop);
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', items, '', crop)).toBe(plain);
  });

  it('页面裁边未影响同一分式，保留除法与完整脚标', async () => {
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'], [92, 605, '2', 7]];
    const line = '0.4 w 79 602.5 m 92 602.5 l S';
    expect(await material(line, items, '', [50, 580, 120, 620])).toBe('R = (12/34)^2');
    const crop: Crop = [50, 580, 94, 620];
    expect(await material(line, items, '', crop)).toBe(await material('', items, '', crop));
  });

  it.each([26, 26.1, 26.5, 39, 52, 65])('同列多行一组，横线间隔 %f 时仍保留逐行读数', async spacing => {
    const items: Runs = [[80, 619.5, 'ID'], [63.5, 600, 'A+'], [80, 606.5, '12'], [80, 593.5, '34']];
    for (let i = 1; i <= 10; i++) items.push([80, 593.5 - 13 * i, String(34 + i)]);
    const lines = [0, 1, 2].map(i => {
      const y = 602.5 - spacing * i;
      return '79 ' + y + ' m 92 ' + y + ' l S';
    });
    expect(await material('0.4 w ' + lines.join(' '), items)).toBe(await material('', items));
  });

  it.each([0, 15, -15])('核对多行 TJ 的相同起点，保留邻列，横向微调 %i', async shift => {
    const line = '0.4 w 79 602.5 m 92 602.5 l S ';
    const header = 'BT /F1 8 Tf 80 620 Td [(US) ' + (-261 + shift) + ' (UK)] TJ ET ';
    const rows = 'BT /F1 10 Tf 63.5 600 Td (A+) Tj 16.5 6.5 Td (12) Tj 0 -13 Td (34) Tj '
      + '/F1 8 Tf 13.2 12 Td (56) Tj 0 -11 Td (78) Tj ET ';
    const later = 'BT /F1 8 Tf 80 580.5 Td [(OK) ' + (-205 - shift) + ' (NO)] TJ 0 -14 Td [(NO) -150 (OK)] TJ ET ';
    for (const data of [header + rows + later, rows + later, later + rows + header]) {
      expect(await material(line + data, [])).toBe(await material(data, []));
    }
  });

  it.each([13, 14, 16, 18, 20, 21])('分组线另一边的首行距线 %i，允许行距变化', async gap => {
    const line = '0.4 w 79 602.5 m 92 602.5 l S 79 563.5 m 92 563.5 l S';
    const items: Runs = [[63.5, 600, 'A+'], [80, 606.5, '12'], [80, 593.5, '34'],
      [80, 580.5, '56'], [80, 567.5, '78'], [80, 563.5 - gap, '90'], [80, 550.5 - gap, '11']];
    expect(await material(line, items)).toBe(await material('', items));
  });

  it('相距较远且中间没有同列读数的横线不妨碍真实分式', async () => {
    const line = '0.4 w 79 602.5 m 92 602.5 l S 79 563.5 m 92 563.5 l S';
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'], [80, 549.5, '90']];
    expect(await material(line, items)).toContain('R = 12/34');
  });

  it.each([77.5, 78, 82, 82.5])('紧凑 TJ 标题与数据左端不同时复核覆盖范围 %f', async x => {
    const line = '0.4 w 79 602.5 m 92 602.5 l S ';
    const header = 'BT /F1 8 Tf ' + x + ' 620 Td [(US) -261 (UK)] TJ ET ';
    const rows = 'BT /F1 10 Tf 63.5 600 Td (A+) Tj 16.5 6.5 Td (12) Tj 0 -13 Td (34) Tj '
      + '/F1 8 Tf 13.2 12 Td (56) Tj 0 -11 Td (78) Tj ET ';
    const later = 'BT /F1 8 Tf ' + x + ' 580.5 Td [(OK) -205 (NO)] TJ 0 -14 Td [(NO) -150 (OK)] TJ ET ';
    for (const data of [header + rows + later, rows + later, later + rows + header]) {
      expect(await material(line + data, [])).toBe(await material(data, []));
    }
  });

  it('合词前的两格由各自投影印证有符号的两列', async () => {
    const line = '0.4 w 80 602.5 m 105.4 602.5 l S ';
    const table = 'BT /F1 7.5 Tf 77.85 620 Td [(USA) -190 (UK)] TJ 0 -39.5 Td [(USA) -190 (UK)] TJ ET ';
    const items: Runs = [[63.5, 600, 'A+'], [80, 606.5, '12'], [94, 606.5, '+3'], [80, 593.5, '45'], [94, 593.5, '+6']];
    expect(await material(line + table, items)).toBe(await material(table, items));
  });

  it.each([68.8, 70.8, 72.8])('同一个 TJ 里还有一列行标时，也核对后续两格 %f', async x => {
    const line = '0.4 w 79 602.5 m 92 602.5 l S ';
    const rows = 'BT /F1 10 Tf 63.5 600 Td (A+) Tj 16.5 6.5 Td (12) Tj 0 -13 Td (34) Tj '
      + '/F1 8 Tf 13.2 12 Td (56) Tj 0 -11 Td (78) Tj ET ';
    const table = 'BT /F1 8 Tf ' + x + ' 620 Td [(ID) -150 (US) -261 (UK)] TJ '
      + '0 -39.5 Td [(ID) -150 (OK) -205 (NO)] TJ 0 -14 Td [(ID) -150 (NO) -150 (OK)] TJ ET ';
    expect(await material(line + table + rows, [])).toBe(await material(table + rows, []));
  });

  it('近邻正文只有投影相交时不把词间空格当作稳定列位', async () => {
    const text = 'BT /F1 10 Tf 55 553 Td [(Read) -250 (in) -250 (notes)] TJ 2.6 -12 Td [(Read) -250 (in) -250 (class)] TJ ET ';
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [94, 606.5, '+3'], [80, 593.5, '45'], [94, 593.5, '+6']];
    expect(await material('0.4 w 80 602.5 m 105.4 602.5 l S ' + text, items)).toContain('R = (12 +3)/(45 +6)');
  });

  it.each([99.84, 100.2, 101.3])('独立绘制的正负号与数字要一起核对列位 %f', async x => {
    const line = '0.4 w 80 602.5 m 105.4 602.5 l S ';
    const heading = 'BT /F1 7.5 Tf 77.85 620 Td [(USA) -190 (UK)] TJ 0 -39.5 Td [(USA) -190 (UK)] TJ ET ';
    for (const split of ['top', 'both', 'bottom']) {
      const row = (y: number, n: string, combined: boolean): Runs =>
        combined ? [[94, y, '+' + n]] : [[94, y, '+'], [x, y, n]];
      const items: Runs = [[63.5, 600, 'A+'], [80, 606.5, '12'], ...row(606.5, '3', split === 'bottom'),
        [80, 593.5, '45'], ...row(593.5, '6', split === 'top')];
      expect(await material(line + heading, items)).toBe(await material(heading, items));
      expect(await material(line, items)).toContain('/');
    }
  });

  it.each([80, 81, 82])('上下文字合词前的两列仍能与独立表头和后续行核对 %f', async x => {
    const line = '0.4 w 80 602.5 m 108.7 602.5 l S ';
    const data = 'BT /F1 10 Tf ' + x + ' 620 Td (A) Tj 14.8 0 Td (B) Tj -14.8 -39.5 Td (C) Tj 14.8 0 Td (D) Tj ET '
      + 'BT /F1 10 Tf 63.5 600 Td (A+) Tj 16.5 6.5 Td [(US) -90 (UK)] TJ 0 -13 Td [(NO) -90 (OK)] TJ ET';
    expect(await material(line + data, [])).toBe(await material(data, []));
  });

  it.each([['123', 'N/A'], ['N/A', '123'], ['123', '456']])('单列连续读数 %s 与 %s 之间只有一条横线仍不能猜测分式', async (a, b) => {
    const items: Runs = [[80, 619.5, 'ID'], [63.5, 600, 'A+'], [80, 606.5, a], [80, 593.5, b],
      [80, 580.5, '456'], [80, 567.5, '789']];
    const line = '0.4 w 79 602.5 m 96.7 602.5 l S';
    expect(await material(line, items)).toBe(await material('', items));
    expect(await material(line, items.slice(1, 4))).toBe('A+ ' + (a === 'N/A' ? '(N/A)' : a) + '/' + (b === 'N/A' ? '(N/A)' : b));
  });

  it.each([
    ['1 G 14 w', 1], ['1 G 14 w 1 g', 2], ['/Thick gs 1 G', 1], ['0 G 14 w', 1],
  ] as const)('后绘制的描边文字可能越过字框遮住横线与上下项 %s %i', async (style, mode) => {
    const line = '0.4 w 80 602.5 m 85.56 602.5 l S ';
    const body = 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (1) Tj 0 -13 Td (2) Tj ET ';
    const mark = (x: number, pen: string) =>
      'q ' + pen + ' BT /F1 10 Tf ' + mode + ' Tr ' + x + ' 600 Td (I) Tj ET Q ';
    const resources = '/ExtGState << /Thick << /Type /ExtGState /LW 14 >> >>';
    const wide = mark(86, style);
    for (const content of [body + wide, wide + body]) {
      expect(await material(line + content, [], resources)).toBe(await material(content, [], resources));
    }
    expect(await material(wide + line + body, [], resources)).toContain('1/2');
    expect(await material(line + body + mark(86, '1 G 0.1 w'), [], resources)).toContain('1/2');
    expect(await material(line + body + mark(120, style), [], resources)).toContain('1/2');
  });

  it.each(([
    [[80, 'N/'], [90, 'A']], [[80, 'N'], [87.22, '/A']], [[80, 'N'], [87.22, '/'], [90, 'A']],
  ] as [number, string][][]).map(pieces => ({ pieces })))('分段定位的缺值也属于连续单列 %j', async ({ pieces }) => {
    const missing = (y: number): Runs => pieces.map(([x, text]) => [x, y, text]);
    const line = '0.4 w 79 602.5 m 96.7 602.5 l S';
    for (const y of [606.5, 593.5, 580.5, 567.5]) {
      const items: Runs = [[80, 619.5, 'ID'], [63.5, 600, 'A+']];
      for (const [base, value] of [[606.5, '123'], [593.5, '321'], [580.5, '456'], [567.5, '789']] as const) {
        if (base === y) items.push(...missing(y));
        else items.push([80, base, value]);
      }
      expect(await material(line, items)).toBe(await material('', items));
    }
    expect(await material(line, [[63.5, 600, 'A+'], [80, 606.5, '123'], ...missing(593.5)])).toBe('A+ 123/(N/A)');
  });

  it.each([
    '10 Tf 300 Tz 94 600 Td', '10 Tf -100 Tz 89 600 Td',
    '10 Tf 0.25 0 0 1 83 625 Tm', '10 Tf 1 0 0 4 83 625 Tm',
  ])('文字缩放后的描边越过字框 %s', async transform => {
    const line = '0.4 w 80 602.5 m 85.56 602.5 l S ';
    const mark = 'q 1 G 16 w BT 1 Tr /F1 ' + transform + ' (I) Tj ET Q ';
    const body = 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (1) Tj 0 -13 Td (2) Tj ET ';
    expect(await material(line + mark + body, [])).toBe(await material(mark + body, []));
    expect(await material(mark + line + body, [])).toContain('1/2');
  });

  it.each([1.8, 2.3])('缺值片段之间的排版空白不改变同列判断 %f', async gap => {
    const line = '0.4 w 79.75 602.5 m ' + (96.7 + gap) + ' 602.5 l S';
    const x = 80 + gap / 2;
    const items: Runs = [[63.5, 600, 'A+'], [80, 606.5, 'N/'], [90 + gap, 606.5, 'A'],
      [x, 593.5, '321'], [x, 580.5, '789'], [x, 567.5, '654']];
    expect(await material(line, items)).toBe(await material('', items));
  });

  it.each([1, 2, 3, 4, 6])('单列内 %i 位数与分开绘制的缺值宽度不同时，先合并缺值再核对列位', async digits => {
    const width = 5.56 * digits;
    const line = '0.4 w 79 602.5 m ' + (80 + width) + ' 602.5 l S';
    for (const offset of [0, (width - 16.68) / 2, width - 16.68]) {
      const x = 80 + offset;
      const head: Runs = [[80, 619.5, 'ID'], [63.5, 600, 'A+'], [80, 606.5, '1'.repeat(digits)],
        [80, 593.5, '3'.repeat(digits)]];
      for (const parts of [
        [[x, 580.5, 'N'], [x + 7.22, 580.5, '/A']],
        [[x, 580.5, 'N/'], [x + 10, 580.5, 'A']],
        [[x, 580.5, 'N'], [x + 7.22, 580.5, '/'], [x + 10, 580.5, 'A']],
      ] as Runs[]) {
        const items: Runs = [...head, ...parts, [80, 567.5, '7'.repeat(digits)]];
        expect(await material(line, items)).toBe(await material('', items));
      }
    }
  });

  it.each([92, 92.5, 92.6, 92.8])('远栏注释不能把分母的指数改成整式下标，线端 %f', async right => {
    const line = '0.4 w 79 602.5 m ' + right + ' 602.5 l S';
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '12'], [80, 593.5, '34'], [91.12, 595, 'j', 6]];
    expect(await material(line, items)).toBe('R = 12/34^j');
    // 近处仍可能是带空格的邻列，沿用无线原文。远栏不影响本栏的除法与指数。
    const near: Runs = [...items, [120, 605, 'Note', 6]];
    expect(await material(line, near)).toBe(await material('', near));
    for (const x of [200, 320]) {
      expect(await material(line, [...items, [x, 605, 'Note', 6]])).toBe('R = 12/34^j Note');
    }
    expect(await material(line, [...items, [92, 605, '2', 6]])).toBe('R = (12/34)_j^2');
  });

  it.each([
    'BT /F1 10 Tf 1 Tr 94 600 Td (<) Tj ET',
    '114 610.5 m 94 602.5 l 114 594.5 l S',
  ])('尖角连接可能伸出笔宽并完全盖住实线 %s', async path => {
    const line = '0.4 w 80 602.5 m 85.56 602.5 l S ';
    const body = 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (1) Tj 0 -13 Td (2) Tj ET ';
    const resources = '/ExtGState << /Sharp << /Type /ExtGState /LJ 0 /ML 3 >> /Flat << /Type /ExtGState /LJ 2 /ML 10 >> >>';
    const mark = (style: string) => 'q 1 G 14 w ' + style + ' ' + path + ' Q ';
    for (const mode of ['', '0 j 3 M', '1 j 2 M /Sharp gs']) {
      const ink = mark(mode);
      expect(await material(line + ink + body, [], resources)).toBe(await material(ink + body, [], resources));
      expect(await material(line + body + ink, [], resources)).toBe(await material(body + ink, [], resources));
      expect(await material(ink + line + body, [], resources)).toContain('1/2');
    }
    for (const mode of ['1 j', '2 j', '0 j 2 M', '/Flat gs']) {
      expect(await material(line + mark(mode) + body, [], resources)).toContain('1/2');
    }
  });

  it.each([-2.5, -1, -0.8, 0.8, 1, 1.5, 2.5])('同格缺值的字形基线相差 %f，不能把上下读数误拼成除法', async dy => {
    const line = '0.4 w 79 602.5 m 96.7 602.5 l S';
    const pair: Runs = [[63.5, 600, 'A+'], [80, 606.5, '123'], [80, 593.5, '321']];
    for (const y of [580.5, 619.5]) {
      const parts: Runs = [[80, y, 'N/'], [90, y + dy, 'A']];
      const items: Runs = y < 600 ? [[80, 619.5, 'ID'], ...pair, ...parts, [80, 567.5, '789']]
        : [[80, 632.5, '789'], ...parts, ...pair];
      expect(await material(line, items)).toBe(await material('', items));
      // 一格即使绘制在两个高度，也不能独自当成两行读数。
      expect(await material(line, [...pair, ...parts])).toContain('123/321');
    }
  });

  it.each([1, 2])('图形状态指定字体和笔宽也会遮挡先前的线，文字模式 %i', async mode => {
    const resources = '/ExtGState << /WhitePen << /Type /ExtGState /Font [3 0 R 10] /LW 18 >> >>';
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '1'], [80, 593.5, '2']];
    const line = '0.4 w 80 602.5 m 85.56 602.5 l S ';
    for (const font of ['', '/F1 10 Tf']) {
      const mark = 'q 1 G 1 g /WhitePen gs BT ' + font + ' ' + mode + ' Tr 86 600 Td (I) Tj ET Q ';
      expect(await material(line + mark, items, resources)).toBe(await material(mark, items, resources));
      expect(await material(mark + line, items, resources)).toContain('1/2');
    }
  });

  it.each(['(56)', '...', 'N/A*', 'N.A.', 'na**', '[56]', 'N/A (1)', '$56', 'n.d.', 'nil', 'TBD', 'ok', 'N/S'])(
    '上下同列另有短读数或缺值 %s 时，完整记号不能漏掉', async mark => {
      const items: Runs = [[80, 619.5, 'ID'], [63.5, 600, 'A+'], [80, 606.5, '12'], [80, 593.5, '34'],
        [80, 580.5, mark], [80, 567.5, '78']];
      const line = '0.4 w 79 602.5 m 92 602.5 l S';
      expect(await material(line, items)).toBe(await material('', items));
    },
  );

  it('会计括号和普通公式按同列旁证区分，不能仅凭括号否决', async () => {
    const line = '0.4 w 79 602.5 m 98 602.5 l S';
    const pair: Runs = [[63.5, 600, 'A+'], [80, 606.5, '(12)'], [80, 593.5, '(34)']];
    const items: Runs = [...pair, [80, 580.5, '(56)'], [80, 567.5, '(78)']];
    expect(await material(line, items)).toBe(await material('', items));
    expect(await material(line, pair)).toBe('A+ ((12))/((34))');
  });

  it.each([0, 1, -1])('缺值的尾片段内有排版空格，偏移 %f', async dy => {
    const line = '0.4 w 79 602.5 m 96.7 602.5 l S';
    const items: Runs = [[80, 619.5, 'ID'], [63.5, 600, 'A+'], [80, 606.5, '123'], [80, 593.5, '321'],
      [80, 580.5, 'N '], [90, 580.5 + dy, '/ A'], [80, 567.5, '789']];
    expect(await material(line, items)).toBe(await material('', items));
  });

  it.each(['1', '2', 'R', '='])('字体缺失 %s 的字形时，保留的 Unicode 不能作为分式证据', async ch => {
    const line = '0.4 w 80 602.5 m 85.56 602.5 l S';
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '1'], [80, 593.5, '2']];
    const read = (rule: string, letter: string) => material(rule, items, '', undefined, letter.charCodeAt(0));
    expect(await read(line, ch)).toBe(await read('', ch));
    expect(await read(line, ' ')).toBe('R = 1/2');
    expect(await read(line, 'X')).toBe('R = 1/2');
  });

  it.each([
    ['(1,234)', '(2,345)', 111.68],
    ['($123.45)', '($456.78)', 122.8],
    ['(1,234,567.89)', '(2,345,678.90)', 145.04],
    ['(USD 1,234)', '(USD 2,345)', 135.57],
    ['[1,234]', '[2,345]', 110.58],
  ] as const)('会计读数 %s 和 %s 的货币、小数与分组符保留在本行', async (a, b, right) => {
    const label: Runs = [[63.5, 600, 'A+']];
    const tail: Runs = [[80, 580.5, a], [80, 567.5, b]];
    for (const [top, bottom, x] of [[a, b, right], ['12', '34', 92]] as const) {
      const items: Runs = [...label, [80, 606.5, top], [80, 593.5, bottom], ...tail];
      expect(await material('0.4 w 79 602.5 m ' + x + ' 602.5 l S', items)).toBe(await material('', items));
    }
  });

  it.each(['absent', 'empty', 'mark'] as const)('Type3 字形的自定义绘制程序 %s 不作为分式证据', async type3 => {
    const line = '0.4 w 80 602.5 m 85.56 602.5 l S ';
    const body = 'BT /F1 10 Tf 60 600 Td (R =) Tj /F4 10 Tf 20 6.5 Td (1) Tj /F1 10 Tf 0 -13 Td (2) Tj ET ';
    const read = (s: string) => material(s, [], '', undefined, undefined, type3);
    expect(await read(line + body)).toBe(await read(body));
    // 另一处使用这种字体时不影响普通字形的分式。
    const footer = 'BT /F4 10 Tf 200 80 Td (1) Tj ET ';
    expect(await read(line + body.replace('/F4', '/F1') + footer)).toContain('R = 1/2');
  });

  it.each([
    ['$(1,234.56)', 131.14], ['USD(1,234.56)', 146.69], ['USD (1,234.56)', 149.47],
    ['-$ (1,234.56)', 137.25], ['R$(1,234.56)', 138.36], ['C$(1,234.56)', 138.36],
    ['(1,234.56)USD', 146.69], ['(1,234.56)$', 131.14], ['(USD1,234.56)', 146.69],
  ] as const)('完整会计金额 %s 内外可带币种、符号和排版间隔', async (amount, right) => {
    const items: Runs = [[80, 619.5, 'Amount'], [63.5, 600, 'A+']];
    [606.5, 593.5, 580.5, 567.5].forEach((y, i) => items.push([80, y, amount.replace('1', String(i + 1))]));
    expect(await material('0.4 w 79 602.5 m ' + right + ' 602.5 l S', items)).toBe(await material('', items));
    const first: Runs = [[63.5, 600, 'A+'], [80, 606.5, '12'], [80, 593.5, '34'], ...items.slice(-2)];
    expect(await material('0.4 w 79 602.5 m 92 602.5 l S', first)).toBe(await material('', first));
  });

  it.each(['10 Tf 1000 Tz 86 600 Td <be>', '120 Tf 98.3 600 Td <a4>'])(
    '完整填充轮廓可越过字框盖住横线 %s', async mark => {
      const line = '0.4 w 80 602.5 m 85.56 602.5 l S ';
      const body = 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (1) Tj 0 -13 Td (2) Tj ET ';
      for (const color of ['1 g', '0.7 g', '0 g']) {
        const ink = 'q ' + color + ' BT /F2 ' + mark + ' Tj ET Q ';
        for (const text of [ink + body, body + ink]) {
          expect(await material(line + text, [])).toBe(await material(text, []));
        }
        expect(await material(ink + line + body, [])).toContain('1/2');
      }
    },
  );

  it.each([
    'BT /F2 120 Tf -100 Tz 67.26 600 Td <a4> Tj ET',
    'BT /F2 120 Tf -1 0 0 1 67.26 600 Tm <a4> Tj ET',
    'BT /F2 120 Tf -1 0 0 1 0 0 Tm -67.26 600 Td <a4> Tj ET',
    '-1 0 0 1 165.56 0 cm BT /F2 120 Tf 98.3 600 Td <a4> Tj ET',
    'BT /F2 120 Tf -1 0 0 -1 67.26 605 Tm <a4> Tj ET',
  ])('反向文字实际填充覆盖了先画的横线 %s', async draw => {
    const line = '0.4 w 80 602.5 m 85.56 602.5 l S ';
    const body = 'BT /F1 10 Tf 80 606.5 Td (1) Tj 0 -13 Td (2) Tj 8 6.5 Td (= X) Tj ET ';
    for (const color of ['1 g', '0.75 g', '0 g']) {
      const ink = 'q ' + color + ' ' + draw + ' Q ';
      for (const text of [ink + body, body + ink]) {
        expect(await material(line + text, [])).toBe(await material(text, []));
      }
      expect(await material(ink + line + body, [])).toContain('1/2');
      expect(await material(line + body + 'q 1 0 0 1 300 0 cm ' + ink + 'Q', [])).toContain('1/2');
    }
  });

  it.each(['3', '0.5', '.5', ',5', '3x', '100%'])('主行紧邻的 %s 不能直接并入分母', async tail => {
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '1'], [80, 593.5, '2'], [86.5, 600, tail]];
    expect(await material('0.4 w 80 602.5 m 85.56 602.5 l S', items)).toBe(await material('', items));
  });

  it.each([
    ['%', '(1/2)%'], ['x', '(1/2)x'], ['kg', '(1/2)kg'], ['(x)', '(1/2)(x)'],
    ['.', '1/2.'], [')', '1/2)'], ['+3', '1/2+3'], ['=X', '1/2=X'],
  ])('保留整式与紧邻后文 %s 的边界', async (tail, expected) => {
    const items: Runs = [[60, 600, 'R ='], [80, 606.5, '1'], [80, 593.5, '2'], [86.5, 600, tail]];
    expect(await material('0.4 w 80 602.5 m 85.56 602.5 l S', items)).toBe('R = ' + expected);
  });

  it.each([
    ['242', '2032'], ['242', '0027'], ['242', '2019'], ['242', '02B9'],
    ['262', '2033'], ['262', '0022'], ['262', '201D'], ['262', '02BA'],
  ])('同位置的导数符号 %s 映射为 U+%s 时始终修饰整式', async (glyph, code) => {
    const drawing = 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (x) Tj 0 -13 Td (y) Tj '
      + '5.6 6.5 Td /F2 10 Tf (\\' + glyph + ') Tj ET';
    const read = (line: string) => {
      const bytes = makePdfWithDrawing(line + drawing, [], '', undefined, undefined, undefined, 'symbol');
      const at = bytes.indexOf('<A4> <0020>');
      expect(at).toBeGreaterThan(0);
      bytes.write((glyph === '242' ? '<A2> <' : '<B2> <') + code + '>', at, 'ascii');
      return inlineMaterial(bytes);
    };
    const mark = String.fromCodePoint(parseInt(code, 16));
    expect(await read('')).toBe('R = x y ' + mark);
    expect(await read('0.4 w 80 602.5 m 85 602.5 l S ')).toBe('R = (x/y)' + mark);
  });

  it.each([
    ['(\\251) Tj', "(x/y)'"], ['(\\047) Tj', '(x/y)’'], ['(\\042) Tj', '(x/y)"'],
    ['(|z|) Tj', '(x/y)|z|'], ['({z}) Tj', '(x/y){z}'],
    ['/F2 10 Tf (\\326) Tj /F1 10 Tf (z) Tj', '(x/y)√z'],
    ['/F2 10 Tf (\\362) Tj /F1 10 Tf (z) Tj', '(x/y)∫z'],
    ['/F2 10 Tf (\\264) Tj /F1 10 Tf (z) Tj', 'x/y×z'],
    ['/F2 10 Tf (\\243) Tj /F1 10 Tf (z) Tj', 'x/y≤z'],
  ])('主行的后缀或相邻因子 %s 不能并入分母', async (op, expected) => {
    const row = 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (x) Tj 0 -13 Td (y) Tj 5.6 6.5 Td ' + op + ' ET';
    expect(await material('0.4 w 80 602.5 m 85 602.5 l S ' + row, [])).toBe('R = ' + expected);
  });

  it.each([[605, '^'], [597, '_']] as const)('整式脚标在 %i 后另有主行撇号时仍保留作用范围', async (y, sign) => {
    const row = '0.4 w 80 602.5 m 85 602.5 l S BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (x) Tj 0 -13 Td (y) Tj '
      + '/F1 6 Tf 1 0 0 1 85.5 ' + y + ' Tm (i) Tj /F1 10 Tf 1 0 0 1 87.6 600 Tm ';
    expect(await material(row + '(\\251) Tj ET', [])).toBe('R = ((x/y)' + sign + "i)'");
    expect(await material(row + '(|z|) Tj ET', [])).toBe('R = ((x/y)' + sign + 'i)|z|');
    expect(await material(row + '(+z) Tj ET', [])).toBe('R = (x/y)' + sign + 'i+z');
  });

  it.each(['2032', '0027', '02B9', '02BC'])('整式数字上标后 U+%s 的撇号仍作用于整式', async code => {
    const bytes = makePdfWithDrawing('0.4 w 80 602.5 m 85 602.5 l S BT /F1 10 Tf 60 600 Td (R =) Tj '
      + '20 6.5 Td (x) Tj 0 -13 Td (y) Tj /F1 6 Tf 5.5 11.5 Td (2) Tj /F2 10 Tf 3.9 -5 Td (\\242) Tj ET',
      [], '', undefined, undefined, undefined, 'symbol');
    const at = bytes.indexOf('<A4> <0020>');
    expect(at).toBeGreaterThan(0);
    bytes.write('<A2> <' + code + '>', at, 'ascii');
    expect(await inlineMaterial(bytes)).toBe('R = ((x/y)^2)' + String.fromCodePoint(parseInt(code, 16)));
  });

  it.each(['3', '.5', '35%', '3x'])('主行的 %s 也不能拼到整式上标或下标', async tail => {
    const line = '0.4 w 80 602.5 m 85.56 602.5 l S';
    const base: Runs = [[60, 600, 'R ='], [80, 606.5, '1'], [80, 593.5, '2']];
    for (const y of [605, 597]) {
      const script: Runs = [...base, [86, y, '2', 6]];
      expect(await material(line, script)).toBe('R = (1/2)' + (y > 600 ? '^2' : '_2'));
      for (const size of [8, 10]) {
        const items: Runs = [...script, [89.8, 600, tail, size]];
        expect(await material(line, items)).toBe(await material('', items));
      }
    }
  });

  it.each(['overhang', 'mirrored', 'unknown'] as const)('自绘字形的覆盖范围 %s 不能只用字宽估计', async mode => {
    const line = '0.4 w 80 602.5 m 85.56 602.5 l S ';
    const body = 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (1) Tj 0 -13 Td (2) Tj ET ';
    const read = (raw: string) => material(raw, [], '', undefined, undefined, mode);
    for (const color of ['1 g', '0 g']) {
      const ink = 'q ' + color + ' BT /F4 10 Tf 86 600 Td (1) Tj ET Q ';
      for (const text of [ink + body, body + ink]) expect(await read(line + text)).toBe(await read(text));
      expect(await read(ink + line + body)).toContain('1/2');
      if (mode !== 'unknown') expect(await read(line + body + 'q 1 0 0 1 300 0 cm ' + ink + 'Q')).toContain('1/2');
    }
  });

  it.each([
    '37.26 600 Td 3 Tr [( ) 500] TJ',
    '7.26 600 Td 3 Tr [500] TJ',
    '7.26 600 Td 3 Tr [(1) 1000] TJ',
    '7.26 600 Td 3 Tr [200] TJ [300] TJ',
    '7.26 600 Td 3 Tr (1) Tj [1000] TJ',
  ])('反向不可见文字也会移动之后的填充 %s', async draw => {
    const line = '0.4 w 80 602.5 m 85.56 602.5 l S ';
    const body = 'BT /F1 10 Tf 80 606.5 Td (1) Tj 0 -13 Td (2) Tj 8 6.5 Td (= X) Tj ET ';
    const ink = 'q 1 g BT /F2 120 Tf -100 Tz ' + draw + ' 0 Tr <a4> Tj ET Q ';
    for (const text of [ink + body, body + ink]) {
      expect(await material(line + text, [])).toBe(await material(text, []));
    }
    expect(await material(ink + line + body, [])).toContain('1/2');
    expect(await material(line + body + 'q 1 0 0 1 300 0 cm ' + ink + 'Q', [])).toContain('1/2');
  });

  it.each([7, 8, 11.5, 12])('不同字号分开绘制的小数点和 %i 点数字不能并入分母或脚标', async size => {
    const line = '0.4 w 80 602.5 m 85.56 602.5 l S';
    const base: Runs = [[60, 600, 'R ='], [80, 606.5, '1'], [80, 593.5, '2']];
    for (const point of ['.', ',']) for (const y of [undefined, 605, 597]) {
      const text: Runs = y ? [...base, [86, y, '2', 6]] : base;
      const x = y ? 89.8 : 86.5;
      const items: Runs = [...text, [x, 600, point], [x + 2.78, 600, '5', size]];
      expect(await material(line, items)).toBe(await material('', items));
      expect(await material(line, [...text, [x, 600, point]])).toContain('1/2');
    }
  });

  it.each([12, 14, 16, 18])('整行最大字号 %i 参与核对紧邻的主行数字和单位', async size => {
    const line = '0.4 w 80 602.5 m 85.56 602.5 l S';
    const base: Runs = [[55, 600, 'R', size], [70, 600, '='], [80, 606.5, '1'], [80, 593.5, '2']];
    for (const ch of ['3', '.5', '0.5']) for (const y of [undefined, 605, 597]) {
      const items: Runs = y ? [...base, [86, y, '2', 6], [90.9, 600, ch, size]] : [...base, [87.1, 600, ch, size]];
      expect(await material(line, items)).toBe(await material('', items));
    }
    for (const ch of ['%', 'x', 'kg']) {
      expect(await material(line, [...base, [87.1, 600, ch, size]])).toContain('(1/2)' + ch);
    }
  });

  it.each([
    '10 Tc ( ) Tj 0 Tc',
    '10 Tw ( ) Tj 0 Tw',
    '25 Tc 3 Tr (0) Tj 0 Tc 0 Tr',
    '25 Tc [(0) 100 (0)] TJ 0 Tc',
  ])('零字号的普通文字和自绘文字都不按字距推进 %s', async movement => {
    const line = '0.4 w 80 602.5 m 85.56 602.5 l S ';
    for (const reverse of [true, false]) for (const font of ['/F2', '/F4']) {
      const body = reverse ? 'BT /F1 10 Tf 80 606.5 Td (1) Tj 0 -13 Td (2) Tj 8 6.5 Td (= X) Tj ET '
        : 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (1) Tj 0 -13 Td (2) Tj ET ';
      const start = reverse ? '-100 Tz 67.26 600 Td ' : '98.3 600 Td ';
      const ink = 'q 1 g BT ' + start + font + ' 0 Tf ' + movement + ' /F2 120 Tf <a4> Tj ET Q ';
      const read = (s: string) => material(s, [], '', undefined, undefined, 'mark');
      expect(await read(line + ink + body)).toBe(await read(ink + body));
      expect(await read(ink + line + body)).toContain('1/2');
      expect(await read(line + body + 'q 1 0 0 1 300 0 cm ' + ink + 'Q')).toContain('1/2');
    }
  });

  it.each([[-0.4, 0.4, 12], [0.4, -0.4, 12], [0.6, -0.6, 10], [0.6, -0.5, 8]])(
    '分开画的点号偏移 %s、数字偏移 %s 时按整条基线判断小数', async (a, b, size) => {
      const line = '0.4 w 80 602.5 m 85.56 602.5 l S';
      const base: Runs = [[60, 600, 'R ='], [80, 606.5, '1'], [80, 593.5, '2']];
      for (const y of [undefined, 605, 597]) for (const point of ['.', ',']) {
        const x = y ? 89.8 : 86.5;
        const text: Runs = y ? [...base, [86, y, '2', 6]] : base;
        const items: Runs = [...text, [x, 600 + a, point], [x + 2.78, 600 + b, '5', size]];
        expect(await material(line, items)).toBe(await material('', items));
        expect(await material(line, [...items.slice(0, -1), [x + 2.78, 570, '5', size]])).toContain('1/2');
      }
    },
  );

  it.each([87.1, 87.5, 89, 92, 92.55])(
    '点号在 %s，标点前省略空格时也不能改变分母', async x => {
      const line = '0.4 w 80 602.5 m 85.56 602.5 l S';
      const base: Runs = [[60, 600, 'R ='], [80, 606.5, '1'], [80, 593.5, '2']];
      for (const y of [undefined, 605, 597]) for (const point of ['.', ',']) {
        const edge = y ? x + 3.776 : x;
        const text: Runs = y ? [...base, [86, y, '2', 6]] : base;
        const items: Runs = [...text, [edge, 600.4, point], [edge + 2.78, 599.6, '5', 12]];
        expect(await material(line, items)).toBe(await material('', items));
        const separate: Runs = [...text, [edge + 15, 600.4, point], [edge + 17.78, 599.6, '5', 12]];
        expect(await material(line, separate)).toContain('1/2');
        expect(await material(line, separate)).not.toContain('2' + point + '5');
      }
    },
  );

  it.each([
    ['symbol', '1 g BT /F2 120 Tf 98.3 600 Td <a4> Tj'],
    ['symbol', '1 g BT /F2 120 Tf -100 Tz 67.26 600 Td <a4> Tj'],
    ['letter', '1 G 1 g 16 w BT /F1 10 Tf 1 Tr 86 600 Td (I) Tj'],
    ['letter', '1 G 1 g 16 w BT /F1 10 Tf 2 Tr 86 600 Td (I) Tj'],
  ] as const)('Unicode 为空格的 %s 仍可能实际绘制遮挡 %s', async (mapping, op) => {
    const line = '0.4 w 80 602.5 m 85.56 602.5 l S ';
    const body = op.includes('-100 Tz')
      ? 'BT /F1 10 Tf 80 606.5 Td (1) Tj 0 -13 Td (2) Tj 8 6.5 Td (= X) Tj ET '
      : 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (1) Tj 0 -13 Td (2) Tj ET ';
    const read = (s: string) => material(s, [], '', undefined, undefined, undefined, mapping);
    const ink = 'q ' + op + ' ET Q ';
    const blank = ink.replace(/<a4>|\(I\)/u, '( )');
    for (const text of [ink + body, body + ink]) expect(await read(line + text)).toBe(await read(text));
    expect(await read(ink + line + body)).toContain('1/2');
    expect(await read(line + blank + body)).toContain('1/2');
    expect(await read(line + body + 'q 1 0 0 1 300 0 cm ' + ink + 'Q')).toContain('1/2');
  });

  it.each(['\\000', '\\001', '\\177'])('清洗后消失的 %s 不能使分式后文粘连', async hidden => {
    const line = '0.4 w 80 602.5 m 85.56 602.5 l S ';
    const body = 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (1) Tj 0 -13 Td (2) Tj ET ';
    for (const y of [undefined, 605, 597]) {
      const script = y ? 'BT /F1 6 Tf 86 ' + y + ' Td (2) Tj ET ' : '';
      const x = y ? 89.8 : 86;
      for (const part of ['3', '.5', '%', 'kg']) {
        const text = body + script + 'BT /F1 10 Tf ' + x + ' 600 Td [(' + hidden + ') 50 (' + part + ')] TJ ET';
        const actual = await material(line + text, []);
        const term = y ? '(1/2)' + (y === 605 ? '^2' : '_2') : '1/2';
        if (part === '3' || part === '.5') expect(actual).toBe(await material(text, []));
        else expect(actual).toBe('R = ' + (y ? term : '(1/2)') + part);

        // 分开定位时，PDF.js 在控制字符后另有一段真实空白。清洗不能消除这个间隔。
        const separated = body + script + 'BT /F1 10 Tf ' + x + ' 600 Td (' + hidden
          + ') Tj 0.3 0 Td (' + part + ') Tj ET';
        expect(await material(line + separated, [])).toBe('R = ' + term + ' ' + part);
      }
    }
  });

  it('分式无把握时从原片段重新挂接左侧运算符和脚标，不丢同页其他分式', async () => {
    const nearby: Runs = [[65, 600, 'p ='], [80, 604.8, '1', 7], [80, 596.5, '2', 7], [84.5, 600, '3']];
    const other: Runs = [[60, 450, 'R ='], [80, 456.5, '7'], [80, 443.5, '8']];
    const bar = '0.4 w 80 602.5 m 83.9 602.5 l S ';
    const clear = '0.4 w 80 452.5 m 85.56 452.5 l S ';
    expect(await material(bar, nearby)).toBe(await material('', nearby));
    for (const text of [[...nearby, ...other], [...other, ...nearby]]) {
      expect(await material(bar + clear, text)).toBe(await material(clear, text));
      expect(await material(bar + clear, text)).toContain('7/8');
    }
  });

  it.each([
    ['1', 80, 606.5, undefined], ['2', 80, 591.5, undefined], ['=', 70, 600, undefined],
    ['1', 80, 606.5, 'Tahoma'], ['2', 80, 591.5, 'Tahoma'], ['=', 70, 600, 'Tahoma'],
    ['1', 80, 606.5, 'Geneva'], ['2', 80, 591.5, 'Geneva'], ['=', 70, 600, 'Geneva'],
  ] as const)('真实空格映射为 %s 时不能证明存在笔画，位置 %i %f，回退字体 %s', async (ch, x, y, fallback) => {
    const line = '0.4 w 80 602.5 m 85.56 602.5 l S ';
    const fixed = (left: number, base: number, text: string) =>
      'BT /F1 10 Tf 0 Tr 100 Tz ' + left + ' ' + base + ' Td (' + text + ') Tj ET ';
    for (const mode of [1, 2, 0]) {
      const text = (blank: boolean) => {
        const scale = fallback ? (blank ? 200 : 100) : blank ? 220 : ch === '=' ? 100 : 110;
        const item = 'BT /F2 10 Tf ' + mode + ' Tr ' + scale + ' Tz ' + x + ' ' + y
          + ' Td (' + (blank ? ' ' : ch) + ') Tj ET ';
        return '1 j 0.1 w ' + (ch === '=' ? fixed(60, 600, 'R') + item : fixed(60, 600, 'R ='))
          + (ch === '1' ? item : fixed(80, 606.5, '1')) + (ch === '2' ? item : fixed(80, 593.5, '2'));
      };
      const read = (s: string) => material(s, [], '', undefined, undefined, undefined,
        fallback ? { fallback, character: ch } : ch);
      expect(await read(text(true))).toBe('R = 1 2');
      expect(await read(line + text(true))).toBe(await read(text(true)));
      expect(await read(line + text(false))).toBe('R = 1/2');
    }
  });

  it.each([0.3, 1, 3, 4.6, 5, 6.2])('用 Tc 留出 %f 点间隔时，按两行列位与表头排除误读', async gap => {
    const line = '0.4 w 80 602.5 m ' + (102.52 + gap).toFixed(3) + ' 602.5 l S ';
    const width = (11.12 + gap).toFixed(3);
    const headers = [
      '(A) Tj ' + width + ' 0 Td (B) Tj',
      (4.45 + gap).toFixed(3) + ' Tc (A) Tj 0 Tc (B) Tj',
      '[(A) -' + Math.round((4.45 + gap) * 100) + ' (B)] TJ',
    ];
    const left = 'BT /F1 10 Tf 63.5 600 Td (A+) Tj ET ';
    for (const extra of [0, 1]) {
      const next = (a: number, b: number, c: number) => '(' + a + ') Tj ' + (gap + extra)
        + ' Tc (' + b + ') Tj 0 Tc ' + (extra ? '[100 (+' + c + ')] TJ' : '(+' + c + ') Tj');
      const rows = left + 'BT /F1 10 Tf 80 606.5 Td ' + next(1, 2, 3) + ' 0 -13 Td ' + next(4, 5, 6) + ' ET ';
      for (const header of headers) {
        const body = 'BT /F1 10 Tf 82 620 Td ' + header + ' ET ' + rows;
        expect(await material(line + body, [])).toBe(await material(body, []));
      }
      if (gap === 5) expect(await material(line + rows, [])).toBe('A+ (12 +3)/(45 +6)');
    }
  });

  it.each([
    [10, 78.615, 2.78, 96.53], [12, 77.226, 1.472, 98],
  ] as const)('只有一行 %i 点居中表头时，两列完整读数也不能拼成分式', async (size, x, space, column) => {
    const line = '0.4 w 80 602.5 m ' + (column + 11.4).toFixed(3) + ' 602.5 l S ';
    const rows: Runs = [[63.5, 600, 'A+'], [80, 606.5, '12'], [column, 606.5, '+3'],
      [80, 593.5, '45'], [column, 593.5, '+6']];
    const ops = [
      '(U) Tj ' + space + ' Tc (S) Tj 0 Tc (UK) Tj',
      '[(US) -' + (space * 1000 / size).toFixed(7) + ' (UK)] TJ',
      '(US) Tj ' + (space + 1.389 * size).toFixed(3) + ' 0 Td (UK) Tj',
    ];
    if (size === 10) ops.push('(US UK) Tj');
    for (const op of ops) {
      const title = 'BT /F1 ' + size + ' Tf ' + x + ' 620 Td ' + op + ' ET ';
      expect(await material(line + title, rows)).toBe(await material(title, rows));
    }
    expect(await material(line, rows)).toContain('(12 +3)/(45 +6)');
  });

  it.each(['Tahoma', 'Geneva'] as const)('缺 %s 字体时按分母自身描边核对压线，保留细描边对照', async fallback => {
    const line = 'q 0.4 w 80 602.5 m 85.56 602.5 l S Q ';
    const read = (s: string) => material(s, [], '', undefined, undefined, undefined, { fallback, character: '1' });
    for (const mode of [1, 2]) {
      const draw = (base: number, pen: number) => 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 8.5 Td (1) Tj '
        + '/F2 10 Tf 1 0 0 1 80 ' + base + ' Tm 1 j ' + mode + ' Tr ' + pen + ' w (2) Tj ET ';
      const heavy = draw(593, 6), thin = draw(591.5, 0.1);
      expect(await read(heavy)).toBe('R = 1 2');
      for (const first of [true, false]) {
        const withLine = (text: string) => first ? line + text : text + line;
        expect(await read(withLine(heavy))).toBe(await read(heavy));
        expect(await read(withLine(thin))).toBe('R = 1/2');
      }
    }
  });

  it.each(['Tahoma', 'Geneva'] as const)('缺 %s 字体时用实际绘制字符判断空白和遮挡', async fallback => {
    const line = '0.4 w 80 602.5 m 85.56 602.5 l S ';
    const body = 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (1) Tj 0 -13 Td (2) Tj ET ';
    const read = (s: string) => material(s, [], '', undefined, undefined, undefined, { fallback, character: 'I' });
    const mask = 'q 1 g BT /F2 100 Tf 70 600 Td (I) Tj ET Q ';
    expect(await read(line + body + mask)).toBe(await read(body + mask));
    expect(await read(line + mask + body)).toBe(await read(mask + body));
    expect(await read(mask + line + body)).toContain('1/2');
    expect(await read(line + body + mask.replace('(I)', '( )'))).toContain('1/2');
    expect(await read(line + body + mask.replace('70 600', '320 600'))).toContain('1/2');
  });

  it.each([
    ['[1000] TJ', 660], ['<0020> Tj', 660], ['[600] TJ [400] TJ', 660],
    ['20 Tc <0020> Tj 0 Tc', 640], ['[500 <0020>] TJ', 690], ['150 Tz [1000] TJ 100 Tz', 660],
  ] as const)('竖排 %s 移动后切回横排，按实际纵向位置核对遮挡', async (op, y) => {
    const line = '0.4 w 80 602.5 m 85.56 602.5 l S ';
    const body = 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (1) Tj 0 -13 Td (2) Tj ET ';
    const read = (s: string) => material(s, [], '', undefined, undefined, undefined, 'symbol', true);
    const mark = (x: number, dy = 0, reset = '') => 'q 1 g BT /F3 60 Tf 3 Tr ' + x + ' ' + (y + dy) + ' Td '
      + op + ' 0 Tr /F2 120 Tf ' + reset + '<a4> Tj ET Q ';
    const ink = mark(98.3);
    for (const s of [body + ink, ink + body]) expect(await read(line + s)).toBe(await read(s));
    expect(await read(ink + line + body)).toContain('1/2');
    for (const other of [mark(300), mark(98.3, 60), mark(98.3, 0, '0 0 Td ')]) {
      expect(await read(line + body + other)).toContain('1/2');
    }
  });

  it.each([
    '[(U) -80 (S) -345 (U) -80 (K)] TJ',
    '0.8 Tc (U) Tj 3.45 Tc (S) Tj 0.8 Tc (UK) Tj 0 Tc',
    '[(U) -80 (S)] TJ 18.14 0 Td [(U) -80 (K)] TJ',
    '0.8 Tc (US) Tj 18.14 0 Td (UK) Tj 0 Tc',
  ])('居中表头内部字距小于列间隔时，按完整列名核对 %s', async op => {
    const rows: Runs = [[63.5, 600, 'A+'], [80, 606.5, '12'], [98, 606.5, '+3'],
      [80, 593.5, '45'], [98, 593.5, '+6']];
    const title = 'BT /F1 10 Tf 78.215 620 Td ' + op + ' ET ';
    const line = '0.4 w 80 602.5 m 109.4 602.5 l S ';
    expect(await material(line + title, rows)).toBe(await material(title, rows));
    expect(await material(line, rows)).toContain('(12 +3)/(45 +6)');
  });

  it.each([0.1, 0.3, 0.6, 0.8, 1])('读数内部有 %f 点字距也按整格与居中列名对齐', async space => {
    const title = 'BT /F1 12 Tf ' + (77.226 + space / 2) + ' 620 Td [(US) -122.6666667 (UK)] TJ ET ';
    const line = '0.4 w 80 602.5 m ' + (109.4 + space) + ' 602.5 l S ';
    const cell = (x: number, y: number, digits: string) => 'BT /F1 10 Tf ' + x + ' ' + y + ' Td '
      + space + ' Tc (' + digits[0] + ') Tj 0 Tc (' + digits[1] + ') Tj ET ';
    const rows = 'BT /F1 10 Tf 63.5 600 Td (A+) Tj ET ' + cell(80, 606.5, '12') + cell(98, 606.5, '+3')
      + cell(80, 593.5, '45') + cell(98, 593.5, '+6');
    for (const body of [title + rows, rows + title]) {
      expect(await material(line + body, [])).toBe(await material(body, []));
    }
    expect(await material(line + rows, [])).toContain('(12 +3)/(45 +6)');
  });

  it.each([
    ['a', [], 86.5, '1/a'], ['2', [[86, 605, 'i', 6]], 87.92, '(1/2)^i'],
    ['2', [[86, 597, 'i', 6]], 87.92, '(1/2)_i'],
  ] satisfies [string, Runs, number, string][])('分母 %s 或整式脚标后的行末减号不能按英文断词删除', async (den, scripts, x, expected) => {
    const rows: Runs = [[60, 600, 'R ='], [80, 606.5, '1'], [80, 593.5, den],
      ...scripts, [x, 600, '-'], [60, 583, 'b + c']];
    expect(await material('0.4 w 80 602.5 m 85.56 602.5 l S', rows)).toBe('R = ' + expected + ' - b + c');
    expect(await material('', [[60, 600, 'An inter-'], [60, 583, 'esting result.']])).toBe('An interesting result.');
  });

  it.each([
    ['ff41', 'a'], ['ff21', 'A'], ['ff51', 'q'],
  ])('全角分母 %s 折叠后仍保留换行前的减号', async (code, letter) => {
    for (const size of [8, 9]) {
      const end = 80 + size;
      const row = 'BT /F1 10 Tf 60 600 Td (R =) Tj 21 6.5 Td (1) Tj /F3 ' + size
        + ' Tf 1 0 0 1 80 593.5 Tm <' + code + '> Tj /F1 10 Tf 1 0 0 1 ' + (end + 0.5)
        + ' 600 Tm (-) Tj 1 0 0 1 60 583 Tm (b + c) Tj ET';
      expect(await material(row, [])).toBe('R = 1 ' + letter + ' - b + c');
      expect(await material('0.4 w 80 602.5 m ' + end + ' 602.5 l S ' + row, [])).toBe('R = 1/' + letter + ' - b + c');
    }
  });

  it.each([
    [605, '1', 85.56, '(1/2)^i'], [597, '1', 85.56, '(1/2)_i'], [595.5, '11', 92, '11/2^i'],
  ] as const)('全角脚标在 %f 时减号仍属于整式', async (y, numerator, end, expected) => {
    const row = 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (' + numerator + ') Tj 0 -13 Td (2) Tj ET '
      + 'BT /F3 6 Tf 86 ' + y + ' Td <ff49> Tj ET BT /F1 10 Tf 92.5 600 Td (-) Tj -52.5 -17 Td (b + c) Tj ET';
    expect(await material('0.4 w 80 602.5 m ' + end + ' 602.5 l S ' + row, [])).toBe('R = ' + expected + ' - b + c');
  });

  it.each([
    '[(US) -304.3333 (UK)] TJ', '(US) Tj 15.24 0 Td (UK) Tj', '(U) Tj 2.739 Tc (S) Tj 0 Tc (UK) Tj',
  ])('异宽读数的对齐方式可与列名不同 %s', async op => {
    const title = 'BT /F1 9 Tf 82.0895 620 Td ' + op + ' ET ';
    const line = '0.4 w 80 602.5 m 109.28 602.5 l S ';
    for (const x of [80, 82.78, 85.56]) {
      const rows: Runs = [[63.5, 600, 'A+'], [80, 606.5, '123'], [97.88, 606.5, '+3'],
        [x, 593.5, '45'], [97.88, 593.5, '+6']];
      expect(await material(line + title, rows)).toBe(await material(title, rows));
    }
  });

  it.each([1, 2])('水平拉伸时按线帽 %i 在两端的实际外伸量核对长度', async cap => {
    const rows: Runs = [[60, 600, 'R ='], [80, 606.5, '1'], [80, 593.5, '2']];
    const draw = (sx: number, path: string) => 'q ' + cap + ' J 0.4 w ' + sx + ' 0 0 1 80 602.5 cm ' + path + ' S Q';
    for (const path of ['0 0 m 0.139 0 l', '0.139 0 m 0 0 l']) {
      expect(await material(draw(40, path), rows)).toBe(await material('', rows));
    }
    expect(await material(draw(10, '0.2 0 m 0.356 0 l'), rows)).toBe('R = 1/2');
    expect(await material('q 2 J 80 602.3 5.56 0.4 re f Q', rows)).toBe('R = 1/2');
  });

  it.each([
    '82.0895 620 Td [(US) -365.5 (UK)] TJ',
    '82.0895 620 Td (U) Tj 3.2895 Tc (S) Tj 0 Tc (UK) Tj',
    '82.0895 620 Td (US) Tj 15.7905 0 Td (UK) Tj',
    '70.3895 620 Td [(ID) -300 (US) -365.5 (UK)] TJ',
    '82.0895 620 Td [(US) -365.5 (UK) -300 (EU)] TJ',
  ])('同一行标题里一列居中另一列左对齐，另有行标或空列时仍按整格核对 %s', async op => {
    const line = '0.4 w 80 602.5 m 114.84 602.5 l S ';
    const title = 'BT /F1 9 Tf ' + op + ' ET ';
    const rows: Runs = [[63.5, 600, 'A+'], [80, 606.5, '123'], [97.88, 606.5, '+37'],
      [80, 593.5, '456'], [97.88, 593.5, '+63']];
    expect(await material(line + title, rows)).toBe(await material(title, rows));
    expect(await material(line, rows)).toBe('A+ (123 +37)/(456 +63)');
  });

  it.each([
    '61.626 620 Td [(ID) -300 (US) -342.1666667 (UK)] TJ',
    '61.626 620 Td (I) Tj 3.6 Tc (D) Tj 0 Tc (U) Tj 4.106 Tc (S) Tj 0 Tc (UK) Tj',
    '61.626 620 Td (ID) Tj 15.6 0 Td (US) Tj 20.774 0 Td (UK) Tj',
  ])('较宽列名各自对齐时，列外行标不会使两格读数成为复合分式 %s', async op => {
    const title = 'BT /F1 12 Tf ' + op + ' ET ';
    const line = '0.4 w 80 602.5 m 109.4 602.5 l S ';
    const rows: Runs = [[63.5, 600, 'A+'], [80, 606.5, '12'], [98, 606.5, '+3'],
      [80, 593.5, '45'], [98, 593.5, '+6']];
    expect(await material(line + title, rows)).toBe(await material(title, rows));
    expect(await material(line, rows)).toBe('A+ (12 +3)/(45 +6)');
  });

  it.each([
    '[(ID) -125 (U) -125 (S) -279.6666667 (UK)] TJ',
    '(I) Tj 1.5 Tc (DU) Tj 3.356 Tc (S) Tj 0 Tc (UK) Tj',
    '(ID) Tj 13.5 0 Td (U) Tj 10.164 0 Td (S) Tj 11.36 0 Td (UK) Tj',
  ])('列外行标的间隔等于列名的内部字距时，仍按数据列之间的间隔核对 %s', async op => {
    const line = '0.4 w 80 602.5 m 109.4 602.5 l S ';
    const title = 'BT /F1 12 Tf 62.976 620 Td ' + op + ' ET ';
    const rows: Runs = [[63.5, 600, 'A+'], [80, 606.5, '12'], [98, 606.5, '+3'],
      [80, 593.5, '45'], [98, 593.5, '+6']];
    expect(await material(line + title, rows)).toBe(await material(title, rows));
    expect(await material(line, rows)).toBe('A+ (12 +3)/(45 +6)');
  });

  it.each([2, 3, 4])('相连的 %i 项中末项拼接有歧义时，撤回互相作证的整组并保留同页独立分式', async count => {
    const items: Runs = [[63.5, 600, 'A+']];
    let bars = '0.4 w ';
    for (let i = 0; i < count; i++) {
      const x = 80 + 22 * i;
      bars += x + ' 602.5 m ' + (x + 11.12) + ' 602.5 l S ';
      items.push([x, 606.5, ['12', '56', '22', '44'][i]], [x, 593.5, ['34', '78', '33', '55'][i]]);
      if (i + 1 < count) items.push([x + 14, 600, '-']);
    }
    const separate = '0.4 w 80 452.5 m 85.56 452.5 l S ';
    const other: Runs = [[60, 450, 'P ='], [80, 456.5, '7'], [80, 443.5, '8']];
    const raw: Runs = [...items, [80 + 22 * (count - 1) + 12, 600, '9'], ...other];
    const expected = await material(separate, raw);
    expect(expected.match(/\d+\/\d+/g)).toEqual(['7/8']);
    expect(await material(bars + separate, raw)).toBe(expected);
    expect((await material(bars, items)).match(/\d+\/\d+/g)).toEqual(['12/34', '56/78', '22/33', '44/55'].slice(0, count));
  });

  it.each([
    '[(USD) -330 (EUR)] TJ', '(US) Tj 3.96 Tc (D) Tj 0 Tc (EUR) Tj', '(USD) Tj 29.292 0 Td (EUR) Tj',
  ])('两行按小数点对齐且各有居中列名时不还原成分式 %s', async op => {
    const line = '0.4 w 80 602.5 m 137.232 602.5 l S ';
    const title = 'BT /F1 12 Tf 79.844 620 Td ' + op + ' ET ';
    for (const d of ['.', ',']) {
      const rows: Runs = [[63.5, 600, 'A+'], [80, 606.5, '12' + d + '3'], [106.372, 606.5, '+56' + d + '78'],
        [85.56, 593.5, '4' + d + '56'], [106.372, 593.5, '+78' + d + '9']];
      expect(await material(line + title, rows)).toBe(await material(title, rows));
      expect(await material(line, rows)).toBe('A+ (12.3 +56.78)/(4.56 +78.9)'.replaceAll('.', d));
    }
  });

  it.each([-3.6, 2.2])('两格列名带相同留白时仍须核对两列的中心间距 %s', async dx => {
    const line = '0.4 w 80 602.5 m 137.232 602.5 l S ';
    const data = 'BT /F1 10 Tf 63.5 600 Td (A+) Tj 16.5 6.5 Td (12.3) Tj 26.372 0 Td (+56.78) Tj ET '
      + 'BT /F1 10 Tf 85.56 593.5 Td (4.56) Tj 20.812 0 Td (+78.9) Tj ET ';
    for (const op of ['[(USD) -330 (EUR)] TJ', '(US) Tj 3.96 Tc (D) Tj 0 Tc (EUR) Tj', '(USD) Tj 29.292 0 Td (EUR) Tj']) {
      const title = 'BT /F1 12 Tf ' + (79.844 + dx) + ' 620 Td ' + op + ' ET ';
      expect(await material(line + data + title, [])).toBe(await material(data + title, []));
    }
    expect(await material(line + data, [])).toBe('A+ (12.3 +56.78)/(4.56 +78.9)');
  });

  it.each([
    '[(USD) -163.333333 (EUR)] TJ', '(US) Tj 1.96 Tc (D) Tj 0 Tc (EUR) Tj', '(USD) Tj 27.292 0 Td (EUR) Tj',
  ])('两格完整列名留白不同时分别核实与各自读数的覆盖 %s', async op => {
    const line = '0.4 w 80 602.5 m 137.232 602.5 l S ';
    const title = 'BT /F1 12 Tf 81.844 620 Td ' + op + ' ET ';
    const rows: Runs = [[63.5, 600, 'A+'], [80, 606.5, '12.3'], [106.372, 606.5, '+56.78'],
      [85.56, 593.5, '4.56'], [106.372, 593.5, '+78.9']];
    expect(await material(line + title, rows)).toBe(await material(title, rows));
    expect(await material(line, rows)).toBe('A+ (12.3 +56.78)/(4.56 +78.9)');
  });

  it.each([
    '[(USD) -400 (EUR)] TJ', '(US) Tj 4 Tc (D) Tj 0 Tc (EUR) Tj', '(USD) Tj 25.11 0 Td (EUR) Tj',
  ])('窄列名在各自的宽金额列内靠边时不还原为分式 %s', async op => {
    const line = '0.4 w 80 602.5 m 182.36 602.5 l S ';
    const title = 'BT /F1 10 Tf 108.93 620 Td ' + op + ' ET ';
    const rows: Runs = [[63.5, 600, 'A+'], [80, 606.5, '123,456.78'], [132.04, 606.5, '+76,543.21'],
      [80, 593.5, '223,456.78'], [132.04, 593.5, '+86,543.21']];
    expect(await material(line + title, rows)).toBe(await material(title, rows));
    expect(await material(line, rows)).toBe('A+ (123,456.78 +76,543.21)/(223,456.78 +86,543.21)');
  });

  it.each([
    '[(USD) -400 (EUR)] TJ', '(US) Tj 4 Tc (D) Tj 0 Tc (EUR) Tj', '(USD) Tj 25.11 0 Td (EUR) Tj',
  ])('金额内部有微小字距时仍按完整两列和窄标题核对 %s', async op => {
    const line = '0.4 w 80 602.5 m 182.36 602.5 l S ';
    const title = 'BT /F1 10 Tf 108.93 620 Td ' + op + ' ET ';
    const row = (y: number, first: number, second: number) => 'BT /F1 10 Tf 80 ' + y + ' Td '
      + '0.1 Tc (' + first + ') Tj 0 Tc (23,456.78) Tj 52.04 0 Td (+' + second + '6,543.21) Tj ET ';
    const data = 'BT /F1 10 Tf 63.5 600 Td (A+) Tj ET ' + row(606.5, 1, 7) + row(593.5, 2, 8);
    expect(await material(line + title + data, [])).toBe(await material(title + data, []));
    expect(await material(line + data, [])).toBe('A+ (123,456.78 +76,543.21)/(223,456.78 +86,543.21)');
  });

  it.each([-2.5, -1, 1, 2.5, 6.5, 9, 10.5, 13])('金额内部有字距、两个标题相差 %f 点时仍按完整列宽核对', async dy => {
    const line = '0.4 w 80 602.5 m 182.36 602.5 l S ';
    const title = 'BT /F1 10 Tf 108.93 620 Td (USD) Tj 25.11 ' + dy + ' Td (EUR) Tj ET ';
    const row = (y: number, n: number, op: string) => 'BT /F1 10 Tf 80 ' + y + ' Td '
      + op.replace('#', String(n)) + ' (+' + (n + 6) + '6,543.21) Tj ET ';
    for (const op of ['0.1 Tc (#) Tj 0 Tc (23,456.78) Tj 52.04 0 Td', '[(#) -10 (23,456.78)] TJ 52.04 0 Td',
      '(#) Tj 5.66 0 Td (23,456.78) Tj 46.38 0 Td', '0.1 Tc (#) Tj 0 Tc (23,456.7) Tj 1.9 Tc (8) Tj 0 Tc']) {
      const data = 'BT /F1 10 Tf 63.5 600 Td (A+) Tj ET ' + row(606.5, 1, op) + row(593.5, 2, op);
      expect(await material(line + title + data, [])).toBe(await material(title + data, []));
    }
  });

  it.each(['Tahoma', 'Geneva'])('缺少 %s 的轮廓时，填充的重音也可能压线', async fallback => {
    const line = 'q 0.4 w 80 602.5 m 85.56 602.5 l S Q ';
    const read = (y: number, ch: string, rule: string) => {
      const accent = ch === 'Ã';
      const body = 'BT /F1 10 Tf 61 600 Td (R =) Tj 19 8.5 Td (1) Tj 1 0 0 1 80 ' + y
        + ' Tm 0 Tr (' + (accent ? 'A' : ch) + ') Tj ET ';
      const bytes = makePdfWithDrawing(rule.replace('#', body), [], '', undefined, accent ? 65 : undefined);
      bytes.write(('/' + fallback).padEnd(10), bytes.indexOf('/Helvetica'), 'ascii');
      if (accent) bytes.write('/Atilde ', bytes.indexOf('/.notdef'), 'ascii');
      return inlineMaterial(bytes);
    };
    expect(await read(593, 'Ã', '#')).toBe('R = 1 Ã');
    for (const rule of [line + '#', '#' + line]) {
      expect(await read(593, 'Ã', rule)).toBe('R = 1 Ã');
      expect(await read(591.5, 'Ã', rule)).toBe('R = 1/Ã');
      expect(await read(593, 'A', rule)).toBe('R = 1/A');
      expect(await read(593, '2', rule)).toBe('R = 1/2');
    }
  });

  it.each([
    ['Atilde', 'Ã'], ['Aacute', 'Á'], ['Agrave', 'À'], ['Aring', 'Å'], ['Ntilde', 'Ñ'], ['Eacute', 'É'],
  ])('分母的 %s 在字号内但真实重音压线时保留原文', async (name, letter) => {
    const line = '0.4 w 80 602.5 m 85.56 602.5 l S ';
    const read = (rule: string, y: number) =>
      accentMaterial(rule, [[60, 600, 'R ='], [80, 606.5, '1'], [80, y, 'A']], name);
    expect(await read('', 594)).toBe('R = 1 ' + letter);
    expect(await read(line, 594)).toBe(await read('', 594));
    expect(await read(line, 593.5)).toBe('R = 1/' + letter);
    expect(await material(line, [[60, 600, 'R ='], [80, 606.5, '1'], [80, 594, 'A']])).toBe('R = 1/A');
  });

  it.each(['[(X) -30 (A)] TJ', '0.3 Tc (X) Tj 0 Tc (A) Tj'])(
    '分母合词后仍检查后一个字母的重音 %s', async op => {
      const line = '0.4 w 80 602.5 m 93.34 602.5 l S ';
      const read = (rule: string, y: number) => accentMaterial(rule
        + 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td (XX) Tj 1 0 0 1 80 ' + y + ' Tm ' + op + ' ET');
      expect(await read('', 594)).toBe('R = XX XÃ');
      expect(await read(line, 594)).toBe(await read('', 594));
      expect(await read(line, 593.5)).toBe('R = (XX)/(XÃ)');
    },
  );

  it.each([1, 2])('实绘描边的高度与线和文字的绘制顺序无关，模式 %i', async mode => {
    const line = 'q 0.4 w 80 602.5 m 85.56 602.5 l S Q ';
    const draw = (y: number, pen: number, glyph: string) => 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 8.5 Td (1) Tj '
      + '1 0 0 1 80 ' + y + ' Tm ' + mode + ' Tr ' + pen + ' w (' + glyph + ') Tj ET ';
    for (const first of [true, false]) {
      const withLine = (data: string) => first ? line + data : data + line;
      expect(await material(withLine(draw(594, 3.6, '2')), [])).toBe('R = 1 2');
      expect(await material(withLine(draw(594, 0.1, '2')), [])).toBe('R = 1/2');
      expect(await accentMaterial(withLine(draw(594, 0.1, 'A')))).toBe('R = 1 Ã');
      expect(await accentMaterial(withLine(draw(593, 0.1, 'A')))).toBe('R = 1/Ã');
    }
  });

  it.each([['\\256', 'fi'], ['\\257', 'fl']])('连字 %s 展开后仍按复合项和多字符脚标分组', async (ligature, letters) => {
    const small = '0.4 w 80 602.5 m 85.56 602.5 l S ';
    const wide = '0.4 w 80 602.5 m 91.12 602.5 l S ';
    const read = (line: string, run: string) => material(line + 'BT /F1 10 Tf 60 600 Td (R =) Tj 20 6.5 Td ' + run + ' ET', []);
    for (const value of [ligature, letters]) {
      const pair = '(1) Tj 0 -13 Td (' + value + ') Tj';
      expect(await read('', pair)).toBe('R = 1 ' + letters);
      expect(await read(small, pair)).toBe('R = 1/(' + letters + ')');
      expect(await read(small, '(' + value + ') Tj 0 -13 Td (2) Tj')).toBe('R = (' + letters + ')/2');
      expect(await read(wide, '(1) Tj /F1 6 Tf 6 3 Td (' + value + ') Tj /F1 10 Tf -6 -16 Td (22) Tj'))
        .toBe('R = 1^{' + letters + '}/22');
      expect(await read(wide, '(11) Tj 0 -13 Td (2) Tj /F1 6 Tf 6 3 Td (' + value + ') Tj'))
        .toBe('R = 11/2^{' + letters + '}');
      for (const [rise, sign] of [[11.5, '^'], [3.5, '_']] as const) {
        expect(await read(small, '(1) Tj 0 -13 Td (2) Tj /F1 6 Tf 6 ' + rise + ' Td (' + value + ') Tj'))
          .toBe('R = (1/2)' + sign + '{' + letters + '}');
      }
    }
  });

  it('片段与 Worker 一样只清洗一次，保留被控制字符隔开的段落空格', async () => {
    const data = '0.4 w 80 649.5 m 85.56 649.5 l S BT /F1 10 Tf 60 700 Td (Body.) Tj '
      + '240 -40 Td (\\000) Tj -240 -13 Td (R =) Tj 20 6.5 Td (1) Tj 0 -13 Td (2) Tj ET';
    const doc = await parseSourceAsync('sample.pdf', '', makePdfWithDrawing(data, []));
    expect(cleanSourceText(doc.cleanText, 'pdf')).toBe('Body.\n\n R = 1/2');
    expect(await material(data, [])).toBe('Body.\n\n R = 1/2');
  });

  it.each([738, 61].flatMap(y => [true, false].map(left => ({ y, left }))))(
    '三页相同分式在页边 y=$y，左侧带等号 $left，仍保留正文并清理页眉与页码', async ({ y, left }) => {
      const terms: Runs = [[80, y + 6.5, 'ab'], [80, y - 6.5, 'cd']];
      const formula: Runs = left ? [[60, y, 'R ='], ...terms] : [...terms, [93, y, '= R']];
      const pages = [1, 2, 3].map((n): Runs => [
        [50, 784, 'Journal section'], ...formula, [50, y - 18, 'Result of example ' + n + '.'], [260, 15, String(n)],
      ]);
      const line = '0.4 w 80 ' + (y + 2.5) + ' m 91.12 ' + (y + 2.5) + ' l S';
      const expected = left ? 'R = (ab)/(cd)' : '(ab)/(cd) = R';
      for (const n of [2, 3]) {
        const text = await inlineMaterial(makePdfWithRepeatedDrawing(line, ...pages.slice(0, n)));
        expect(text.split(expected)).toHaveLength(n + 1);
        expect(text.match(/Result of example \d\./gu)).toHaveLength(n);
        expect(text).not.toMatch(/^\d+$/mu);
        if (n === 3) expect(text).not.toContain('Journal section');
      }
      const plain = await inlineMaterial(makePdfWithRepeatedDrawing('', ...pages));
      expect(plain).not.toContain('/');
      expect(plain.match(/ab cd/gu)).toHaveLength(3);
    },
  );

  it.each([756, 43])('分式上下两项的原位置保护同样重复的相邻正文 %i', async y => {
    const pages = [1, 2, 3].map((n): Runs => {
      const terms: Runs = [[80, y + 6.5, 'ab'], [80, y - 6.5, 'cd']];
      const result: Runs = [[50, y > 400 ? 656 : 125, 'Result of example ' + n + '.']];
      return y > 400
        ? [[60, y, 'R ='], ...terms, [50, y - 18, 'Follow the rule.'], ...result]
        : [[50, y + 18, 'Follow the rule.'], ...terms, [93, y, '= R'], ...result];
    });
    const line = '0.4 w 80 ' + (y + 2.5) + ' m 91.12 ' + (y + 2.5) + ' l S';
    for (const drawing of ['', line]) {
      const text = await inlineMaterial(makePdfWithRepeatedDrawing(drawing, ...pages));
      expect(text.split('Follow the rule.')).toHaveLength(4);
      expect(text.split('(ab)/(cd)')).toHaveLength(drawing ? 4 : 1);
    }
  });

  it('普通段落和行内算式不为分式读取绘图指令', () => {
    const text = (str: string, x: number, y: number) => ({
      str, width: 8, height: 10, dir: 'ltr', transform: [10, 0, 0, 10, x, y],
    });
    expect(needsFractionBars([text('first', 60, 715), text('second', 60, 700)])).toBe(false);
    expect(needsFractionBars([text('ratio =', 60, 715), text('1/2', 80, 715)])).toBe(false);
    expect(needsFractionBars([text('ratio =', 60, 715), text('1', 80, 721), text('2', 80, 708)])).toBe(true);
  });

  it('被分隔线分开的上下读数、无横线的二项式和缺失一项的公式不增加除法', async () => {
    const cases: [string, Runs][] = [
      ['80 602.3 5.56 0.4 re f', [[80, 606.5, '1'], [80, 593.5, '2']]],
      [stroke, [[60, 600, '('], [65, 606, 'n'], [65, 594, 'k'], [73, 600, ')']]],
      [stroke, [ratio[0], ratio[1], ratio[2], [84, 590, '3'], ratio[3]]],
      [stroke, [[60, 600, 'A ('], ratio[1], ratio[2], [100, 600, ']']]],
      [stroke, [[60, 600, 'A ('], ratio[1], ratio[2], [330, 600, ')']]],
      [stroke, ratio.filter((_, i) => i !== 2)],
      [stroke, ratio.filter((_, i) => i !== 1)],
      [stroke, [ratio[0], ratio[1], [86, 593.5, 'c-d'], ratio[3]]],
      [stroke, [ratio[0], ratio[1], [81.5, 575, 'c-d'], ratio[3]]],
    ];
    for (const [drawing, items] of cases) expect(await material(drawing, items)).toBe(await material('', items));
  });
});
