import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { fillInlineContent, prepareIngest } from '../../services/ingest-prep';
import { parseSourceAsync } from '../parser-registry';
import { joinPdfPages, readPdfPage, type PdfTextItem } from '../parsers/pdf-layout';
import { needsTablePositions } from '../parsers/pdf-table-positions';
import { cleanSourceText } from '../source-cleaner';
import { loadSourceForIngest } from '../source-loader';
import { makePdf, makePdfWithImage, makePdfWithTextCommands } from './pdf-fixture';

describe('PDF 文字层 → 清洗 → 采集素材', () => {
  it('离线读取使用内置字符映射的中文表格，不转移原件的底层内存', async () => {
    const bytes = makePdf([
      [60, 704, '中文资料'], [60, 670, '模型'], [150, 670, '得分'],
      [60, 655, '基线'], [150, 655, '84.3'], [60, 640, '对照'], [150, 640, '89.6'],
    ]);
    const copy = Buffer.from(bytes);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('禁止联网'));
    try {
      const doc = await parseSourceAsync('中文.pdf', '', bytes);
      expect(doc.title).toBe('中文资料');
      expect(cleanSourceText(doc.cleanText, 'pdf')).toBe('中文资料\n\n模型 得分\n\n基线 84.3\n\n对照 89.6');
      expect(bytes).toEqual(copy);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('保留十的幂、上下标与叠放的根式，数字不与相邻列相连', async () => {
    const bytes = makePdf([
      [60, 705, 'Measured costs'],
      [60, 685, 'Model'], [170, 685, 'Score'], [270, 685, 'Cost'],
      [60, 670, 'First'], [170, 670, '30.4'], [270, 670, '2.1 x 10'], [306.2, 673.6, '19', 7],
      [60, 655, 'Second'], [170, 655, '31.0'], [270, 655, '5.4 x 10'], [306.2, 658.6, '20', 7],
      [60, 635, 'n'], [65.6, 638.6, '2', 7], [72, 635, '+ W'], [90.2, 633.5, '1', 7],
      [60, 607, 'f('], [67, 614, 'QK'], [81.5, 617.6, 'T', 7],
      [67, 607.3, '√'], [72.5, 599.5, 'd'], [78.1, 598, 'k', 7], [87, 607, ')'],
      [60, 575, 'inter-'], [60, 563, 'national study.'],
    ]);
    const filename = 'proof.PDF';
    const { title, metadata } = await parseSourceAsync(filename, '', bytes);
    expect(title).toBe('Measured costs');
    expect(metadata.numPages).toBe(1);
    const sourceId = 'demo';
    const contentHash = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
    const input = await loadSourceForIngest({
      id: sourceId, subjectId: 'test', filename, contentHash, metadataJson: '{}', parsedAt: null,
    }, 'general', { getRawSourceBuffer: () => bytes, expectedContentHash: contentHash });
    const prep = prepareIngest([{ sourceId, filename, cleanText: input.cleanText }]);
    const out = fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content;
    expect(out).toBe(prep.chunksBySource.demo[0].text);
    expect(out).toMatch(/^First 30\.4 2\.1 x 10\^\{19\}$/m);
    expect(out).toMatch(/^Second 31\.0 5\.4 x 10\^\{20\}$/m);
    expect(out).toContain('n^2 + W_1');
    expect(out).toMatch(/f\(\s*QK\^T\s*\/\s*√d_k\s*\)/);
    expect(out).toContain('international study.');
  });

  it.each([15, 16, 20, 24])('页边已核实的单格行不当作递增页码或重复页眉，行距 %s', async pitch => {
    for (const [slot, y] of [[1, 760], [3, 58]]) for (const value of ['编号', 'ND']) {
      const makeRows = (n: number) => {
        const table = [['A', 'B', 'C'], ['11', '12', '13'], ['21', '22', '23'], ['41', '42', '43']];
        table.splice(slot, 0, [value === 'ND' ? value : String(30 + n)]);
        return table;
      };
      const bytes = makePdf(...[1, 2, 3].map((n): Parameters<typeof makePdf>[number] => [
        ...makeRows(n).flatMap((row, i) => row.map((text, j): [number, number, string] =>
          [50 + j * 30, y + pitch * (slot - i), text])),
        [294, 20, String(100 + n)],
      ]));
      const doc = await parseSourceAsync('edge.pdf', '', bytes);
      const prep = prepareIngest([{ sourceId: 's', filename: 'edge.pdf', cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
        .toEqual([1, 2, 3].flatMap(n => makeRows(n).map(row => row.join(' '))));
    }
  });

  it.each([15, 16, 18, 20, 24])('重复的紧凑表头与非数字行保留，页眉和页码照常清理，行距 %s', async step => {
    for (const slot of [0, 1, 3]) for (const pitch of [16, 17]) {
      const table = [['11', '12', '13'], ['21', '22', '23'], ['31', '32', '33']];
      table.splice(slot, 0, ['ID', 'AC', 'SD']);
      const y = slot === 3 ? 42 + step * slot : 760;
      const bytes = makePdf(...[1, 2, 3].map((n): Parameters<typeof makePdf>[number] => [
        [294, 780, 'Report'],
        ...table.flatMap((row, i) => row.map((text, j): [number, number, string] =>
          [50 + pitch * j, y - step * i, text])),
        [294, 20, String(78 + n)],
      ]));
      const doc = await parseSourceAsync('headers.pdf', '', bytes);
      const prep = prepareIngest([{ sourceId: 's', filename: 'headers.pdf', cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
        .toEqual([1, 2, 3].flatMap(() => table.map(row => row.join(' '))));
    }
  });

  it.each([16, 18, 20, 24])('每列均为独立片段时，页边表头也按右端或中心对齐核对，行距 %s', async step => {
    for (const factor of [0.5, 1]) {
      const table = [['ID', 'AC', 'SD'], ['11', '12', '13'], ['21', '22', '23'], ['31', '32', '33']];
      const columns = [70, 90, 110];
      const bytes = makePdf(...[1, 2, 3].map((n): Parameters<typeof makePdf>[number] => [
        ...table.flatMap((row, i) => row.map((text, j): [number, number, string] =>
          [columns[j] - factor * (i ? 11.12 : [10, 13.89, 13.89][j]), 760 - i * step, text])),
        [294, 20, String(78 + n)],
      ]));
      const doc = await parseSourceAsync('headers.pdf', '', bytes);
      const prep = prepareIngest([{ sourceId: 's', filename: 'headers.pdf', cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
        .toEqual([1, 2, 3].flatMap(() => table.map(row => row.join(' '))));
    }
  });

  it.each([16, 18, 20, 24])('表尾单位行按各列覆盖范围核对，避免坐标微偏时当成页脚，行距 %s', async step => {
    const units = ['cm', 'kg', 'ms'];
    const bytes = makePdf(...[1, 2, 3].map((n): Parameters<typeof makePdf>[number] => [
      ...[11, 21, 31].flatMap((first, i) => [0, 1, 2].map((j): [number, number, string] =>
        [58.88 + 16 * j, 42 + step * (3 - i), String(first + j)])),
      ...units.map((unit, j): [number, number, string] => [[56.42, 75.19, 88.42][j], 42, unit]),
      [294, 20, String(n + 78)],
    ]));
    const doc = await parseSourceAsync('units.pdf', '', bytes);
    const prep = prepareIngest([{ sourceId: 's', filename: 'units.pdf', cleanText: doc.cleanText }]);
    expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
      .toEqual([1, 2, 3].flatMap(() => ['11 12 13', '21 22 23', '31 32 33', 'cm kg ms']));
  });

  it.each([1, 2, 3])('连续多行单位、列名及标记均与相邻独立列相符时保留，读数 %s 行', async total => {
    const units: Record<string, number> = { ID: 10, AC: 13.89, SD: 13.89, ND: 14.44, cm: 13.33, kg: 10.56, ms: 13.33 };
    const values = [['11', '12', '13'], ['21', '22', '23'], ['31', '32', '33']].slice(0, total);
    for (const top of [true, false]) {
      for (const count of [1, 2, 3]) {
        const labels = [['cm', 'kg', 'ms'], ['ID', 'AC', 'SD'], ['ND', 'ND', 'ND']].slice(0, count);
        const rows = top ? labels.concat(values) : values.concat(labels);
        const bytes = makePdf(...[1, 2, 3].map((n): Parameters<typeof makePdf>[number] => [
          ...rows.flatMap((row, i) => row.map((cell, j): [number, number, string] => [
            70 + 16 * j - (units[cell] ? units[cell] + 0.25 : 11.12),
            top ? 766 - 18 * i : 42 + 18 * (rows.length - 1 - i), cell,
          ])),
          [294, 20, String(79 + n)],
        ]));
        const doc = await parseSourceAsync('labels.pdf', '', bytes);
        const prep = prepareIngest([{ sourceId: 's', filename: 'labels.pdf', cleanText: doc.cleanText }]);
        expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
          .toEqual([1, 2, 3].flatMap(() => rows.map(row => row.join(' '))));
      }
    }
  });

  it.each([12, 16, 20, 30])('按整点绘制的居中和靠右单格读数同时保留列号并与页码区分，列距 %s', async pitch => {
    for (const dx of [3, 6]) {
      for (const col of [0, 1, 2]) {
        const rows = [['A', 'B', 'C'], ['11', '12', '13'], ['21', '22', '23']];
        const bytes = makePdf(...[1, 2].map((n): Parameters<typeof makePdf>[number] => [
          ...rows.flatMap((row, i) => row.map((value, j): [number, number, string] =>
            [50 + pitch * j, 96 - 18 * i, value])),
          [50 + col * pitch + dx, 42, String(n + 2)], [294, 20, String(n + 80)],
        ]));
        const doc = await parseSourceAsync('rounded.pdf', '', bytes);
        const prep = prepareIngest([{ sourceId: 's', filename: 'rounded.pdf', cleanText: doc.cleanText }]);
        expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
          .toEqual([3, 4].flatMap(value => ['A B C', '11 12 13', '21 22 23', '\t'.repeat(col) + value]));
      }
    }
  });

  it('取整余量不会将已核实的右侧短表误并到上张表', async () => {
    const doc = await parseSourceAsync('adjacent.pdf', '', makePdf([
      [50, 610, 'A'], [62, 610, 'B'], [74, 610, 'C'],
      [50, 595, '11'], [62, 595, '12'], [74, 595, '13'], [50, 580, '22'],
      [62, 565, 'F'], [77, 565, 'G'], [62, 550, '51'], [77, 550, '52'], [77, 535, '63'],
    ]));
    expect(cleanSourceText(doc.cleanText, 'pdf').split(/\n+/)).toEqual([
      'A B C', '11 12 13', '22', 'F G', '51 52', '\t63',
    ]);
  });

  it('仅文字层合并的短行不算另一张表，居中微偏的各列仍按绘制位置确认', async () => {
    const doc = await parseSourceAsync('rounded.pdf', '', makePdf([
      [52.225, 515, 'A'], [64.225, 515, 'B'], [75.95, 515, 'C'],
      [51.78, 500, '1'], [63.78, 500, '2'],
      [50, 485, '21'], [62, 485, '22'], [74, 485, '23'],
      [50, 470, '31'], [62, 470, '32'], [74, 470, '33'],
    ]));
    expect(cleanSourceText(doc.cleanText, 'pdf').split(/\n+/)).toEqual(['A B C', '1 2', '21 22 23', '31 32 33']);
  });

  it.each([11.25, 12, 12.2, 13])('没有表头，稀疏行分散提供的独立起点仍要触发坐标核对，列距 %s', async pitch => {
    const expected: string[] = [];
    const bytes = makePdf(...[0, 1].map((page): Parameters<typeof makePdf>[number] => {
      const rows = [11, 21, 31].map(n => [0, 1, 2].map(j => String(n + 30 * page + j)));
      expected.push(...rows.map(row => row.join(' ')), '1', '\t\t7', '\t' + (page + 3));
      return [
        ...rows.flatMap((row, i) => row.map((value, j): [number, number, string] =>
          [50 + pitch * j, 132 - 18 * i, value])),
        [50, 78, '1'], [50 + 2 * pitch, 60, '7'], [50 + pitch, 42, String(page + 3)],
        [294, 20, String(page + 80)],
      ];
    }));
    const doc = await parseSourceAsync('untitled.pdf', '', bytes);
    const prep = prepareIngest([{ sourceId: 's', filename: 'untitled.pdf', cleanText: doc.cleanText }]);
    expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/)).toEqual(expected);
  });

  it.each([11.25, 12, 12.2, 13])('仅首页有列名的连续数表用各页实测位置交叉核对，列距 %s', async pitch => {
    const expected: string[] = ['A B C'];
    const bytes = makePdf(...[0, 1, 2].map((page): Parameters<typeof makePdf>[number] => {
      const rows = [11, 21, 31].map(n => [0, 1, 2].map(j => String(n + 30 * page + j)));
      expected.push(...rows.map(row => row.join(' ')), '\t' + (page + 3));
      if (!page) rows.unshift(['A', 'B', 'C']);
      return [
        ...rows.flatMap((row, i) => row.map((value, j): [number, number, string] =>
          [50 + pitch * j, 60 + 18 * (rows.length - i - 1), value])),
        [50 + pitch, 42, String(page + 3)], [294, 20, String(page + 80)],
      ];
    }));
    const doc = await parseSourceAsync('continued.pdf', '', bytes);
    const prep = prepareIngest([{ sourceId: 's', filename: 'continued.pdf', cleanText: doc.cleanText }]);
    expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/)).toEqual(expected);
  });

  it.each([0, 1, 2])('续表以缺少第 %i 列的行起始，仍须核实本页余下各格', async omit => {
    const expected: string[] = [];
    const pdf = makePdf(...[0, 1, 2].map((page): Parameters<typeof makePdf>[number] => {
      const prefix = [0, 1, 2].map(j => omit === j ? '' : String(30 * page + 14 + j));
      const data = [11, 21, 31].map(n => [0, 1, 2].map(j => String(n + 30 * page + j)));
      expected.push(page ? prefix.join(omit === 2 ? ' ' : '\t').trimEnd() : 'A B C', ...data.map(row => row.join(' ')), '\t' + (page + 3));
      return [
        ...[page ? prefix : ['A', 'B', 'C'], ...data].flatMap((row, i) =>
          row.flatMap((value, j): [number, number, string][] => value ? [[50 + 12 * j, 114 - 18 * i, value]] : [])),
        [62, 42, String(page + 3)], [294, 20, String(page + 80)],
      ];
    }));
    const filename = 'continued.pdf';
    const { cleanText } = await parseSourceAsync(filename, '', pdf);
    for (const first of [41, 71]) {
      expect(cleanText).toContain([first, first + 1, first + 2].join('\t'));
      const sparse = [first + 3, first + 4, first + 5].map((n, j) => j === omit ? '' : String(n)).join('\t').trimEnd();
      expect(cleanText).toContain('\n' + sparse + '\n');
    }
    const prep = prepareIngest([{ sourceId: 's', filename, cleanText }]);
    expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/)).toEqual(expected);
  });

  it.each([[760, true], [760, false], [24, true], [24, false]] as const)(
    '页码高度 %i、先绘制 %s 不影响相邻续页的首组读数', async (y, first) => {
      type Page = Parameters<typeof makePdf>[number];
      const expected: string[] = [];
      const pages = [0, 1, 2].map((page): Page => {
        const base = 11 + 30 * page;
        const top = page ? 696 : 96;
        const number: Page[number] = [295, y, String(page + 1)];
        const body: Page = !page ? [[50, 114, 'A'], [62, 114, 'B'], [74, 114, 'C']]
          : page === 1 ? [[50, 714, '34'], [62, 714, '35']] : [];
        if (body.length) expected.push(page ? '34 35' : 'A B C');
        for (let i = 0; i < 3; i++) {
          const row = [0, 1, 2].map(j => String(base + i * 10 + j));
          expected.push(row.join(' '));
          row.forEach((value, j) => body.push([50 + 12 * j, top - 18 * i, value]));
        }
        return first ? [number, ...body] : [...body, number];
      });
      const filename = 'numbered.pdf';
      const { cleanText } = await parseSourceAsync(filename, '', makePdf(...pages));
      const prep = prepareIngest([{ sourceId: 's', filename, cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/)).toEqual(expected);
    },
  );

  it.each([true, false])('同一行的页眉与编号、带符号的页码在表格前绘制 %s，不干扰读数', async first => {
    type Page = Parameters<typeof makePdf>[number];
    for (const prefix of ['Quarterly Report', 'A long report title with more than forty letters', '', '- ']) {
      const expected: string[] = [];
      const pages = [1, 2, 3].map((n): Page => {
        const combined = prefix.length > 2;
        const label = combined ? String(n) : prefix ? '- ' + n + ' -' : '[' + n + ']';
        const margin: Page = combined ? [[50, 760, prefix], [550, 760, label]] : [[295, 760, label]];
        const line = combined ? prefix + ' ' + label : label;
        if (first) expected.push(line);
        const data: Page = [];
        if (n === 1) {
          expected.push('A B C');
          data.push([50, 114, 'A'], [62, 114, 'B'], [74, 114, 'C']);
        }
        for (let i = 0; i < 3; i++) {
          const row = [0, 1, 2].map(j => String(11 + 30 * (n - 1) + i * 10 + j));
          expected.push(row.join(' '));
          row.forEach((s, j) => data.push([50 + 12 * j, (n === 1 ? 96 : 696) - 18 * i, s]));
        }
        if (!first) expected.push(line);
        return first ? [...margin, ...data] : [...data, ...margin];
      });
      const filename = 'mixed-headers.pdf';
      const { cleanText } = await parseSourceAsync(filename, '', makePdf(...pages));
      const prep = prepareIngest([{ sourceId: 's', filename, cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/)).toEqual(expected);
    }
  });

  it('分页时只向相邻、正文连续且重新核实的数表传递列位', async () => {
    type Page = Parameters<typeof makePdf>[number];
    const data = (first: number, x = 50): Page => [0, 1, 2].flatMap(i => [0, 1, 2].map((j): Page[number] =>
      [x + 12 * j, 96 - 18 * i, String(first + 10 * i + j)]));
    const start: Page = [[50, 114, 'A'], [62, 114, 'B'], [74, 114, 'C'], ...data(11)];
    const page = (p: Page, n: number): Page => [[255, 770, 'Quarterly report'], ...p, [294, 20, String(n + 80)]];
    const raw = async (...pages: Page[]) => {
      const parsed = await parseSourceAsync('series.pdf', '', makePdf(...pages));
      return parsed.cleanText.split('\f').at(-2)?.trim();
    };
    const next = data(41);
    const tight = '414243\n\n515253\n\n616263';
    expect(await raw(page(start, 0), page(next, 1), page(data(71), 2))).toBe('71\t72\t73\n\n81\t82\t83\n\n91\t92\t93');
    expect(await raw(start, [], next)).toBe(tight);
    expect(await raw(start, [[50, 310, 'New section.'], ...next])).toMatch(/New section\.\n\n414243\n\n515253\n\n616263$/);
    expect(await raw(start, data(41, 140))).toBe(tight);
    expect(await raw(start, [[50, 114, '34'], [62, 114, '35'], ...next]))
      .toBe('34\t35\n\n41\t42\t43\n\n51\t52\t53\n\n61\t62\t63');
    for (const [x, y] of [[230, 114], [50, 253]]) {
      expect(await raw(start, [[x, y, '34'], [x + 12, y, '35'], ...next])).toBe('3435\n\n' + tight);
    }
    expect(await raw(start, [[50, 132, '34'], [62, 132, '35'], [50, 114, 'Title'], ...next]))
      .toBe('3435\n\nTitle\n\n' + tight);
    expect(await raw(start, [[50, 96, '414243'], [50, 78, '515253'], [50, 60, '616263']])).toBe(tight);
    expect(await raw(start, next.slice(0, 3))).toBe('414243');
    expect(await raw(next)).toBe(tight);
  });

  it('跨页表头和同一位置重复的正文、数字不按页眉页脚删除', async () => {
    const bytes = makePdf(...[1, 2, 3].map((n): Parameters<typeof makePdf>[number] => [
      [293, 37, String(n + 78)], [50, 765, 'Repeating header'],
      [50, 687, 'Case'], [110, 687, 'A'], [180, 687, 'B'], [240, 687, 'C'],
      [50, 675, '50%'], [110, 675, '84.2'], [180, 675, '95.4'], [240, 675, '94.9'],
      [50, 618, 'Value'], [50, 603, '512'], [50, 590, '2'],
      [50, 510, 'A running phrase.'], [50, 495, 'Repeating header'],
      [50, 470, 'End of body.'], [50, 54, 'Shared footer'],
    ]));
    const doc = await parseSourceAsync('table.pdf', '', bytes);
    const out = cleanSourceText(doc.cleanText, 'pdf');
    expect(doc.metadata.numPages).toBe(3);
    expect(out.match(/^Case A B C$/gm)).toHaveLength(3);
    expect(out.match(/^50% 84\.2 95\.4 94\.9$/gm)).toHaveLength(3);
    expect(out.match(/\b512\b/g)).toHaveLength(3);
    expect(out.match(/(?<!\.)\b2\b/g)).toHaveLength(3);
    expect(out.match(/Repeating header/g)).toHaveLength(3);
    expect(out).not.toMatch(/\b(79|80|81)\b|Shared footer/);
  });

  it('保留双栏内容流顺序、拆开的单词、小数以及基线略有偏差的同一行', async () => {
    const doc = await parseSourceAsync('two-columns.pdf', '', makePdf([
      [50, 710, 'Lef'], [64, 710, 't'], [69, 710, 'column.'],
      [50, 696, 'Next line.'], [340, 710, 'Right column.'],
      [340, 696, '9'], [345.56, 696, '.'], [348.34, 696, '0'], [421, 696.1, '13.5'],
    ]));
    const out = cleanSourceText(doc.cleanText, 'pdf');
    expect(out).toMatch(/Left column\.\s+Next line\.\s+Right column\.\s+9\.0 13\.5$/);
  });

  it.each([[68, 10], [62.3, 9.5]])('紧凑表格里省略前导零的相邻小数保留行列，真正的拆分小数仍然拼接 %s / %s', async (x, size) => {
    const doc = await parseSourceAsync('scores.pdf', '', makePdf([
      [50, 710, 'N'], [x, 710, 'Acc'],
      [50, 695, '12'], [x, 695, '.92', size],
      [50, 680, '34'], [x, 680, '.94', size],
      [50, 650, '9'], [55.56, 650, '.'], [58.34, 650, '0'],
    ]));
    const prep = prepareIngest([{ sourceId: 'score', filename: 'scores.pdf', cleanText: doc.cleanText }]);
    expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content)
      .toBe('N Acc\n\n12 .92\n\n34 .94\n\n9.0');
  });

  it('分散的负号、小数点和数字合为同一个上标，下标不跑到指数内', async () => {
    const doc = await parseSourceAsync('powers.pdf', '', makePdf([
      [60, 690, 'v'], [65, 694, '-', 7], [67.4, 694, '0', 7], [71.3, 694, '.', 7],
      [73.2, 694, '5', 7], [65, 688, 'dim', 7], [84, 690, '+ 10'], [104, 694, '-9', 7],
    ]));
    expect(doc.cleanText).toContain('v^{-0.5}_{dim} + 10^{-9}');
  });

  it.each([[9.5, 9], [9, 10], [9.5, 8.5]])('PDF.js 明确给出的空格先于小数点、符号和数字片段的合并 %s / %s', async (point, digit) => {
    const start = 62.3 + point * 0.278;
    const doc = await parseSourceAsync('tight.pdf', '', makePdf([
      [50, 710, 'N'], [62.3, 710, 'Acc'],
      [50, 695, '12'], [62.3, 695, '.', point], [start, 695, '92', digit],
      [50, 680, '34'], [62.3, 680, '.', point], [start, 680, '94', digit],
      [50, 665, '56'], [62.3, 665, '-0.92', 9.5],
      [50, 650, '78'], [62.3, 650, '+', point], [62.3 + point * 0.584, 650, '0.7', digit],
    ]));
    expect(cleanSourceText(doc.cleanText, 'pdf')).toBe('N Acc\n\n12 .92\n\n34 .94\n\n56 -0.92\n\n78 +0.7');
  });

  it.each([65, 67, 70])('紧凑表格的整行被合成一个文字片段时保留缺项和相邻行 %s', async x => {
    const filename = 'rows.pdf';
    const doc = await parseSourceAsync(filename, '', makePdf([
      [50, 710, 'N'], [x, 710, 'Acc'],
      [50, 695, '12'], [x, 695, '.92'],
      [50, 680, '34'],
      [50, 665, '56'], [x, 665, '.94'],
      [50, 650, '78'], [x, 650, '.95'],
    ]));
    const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
    expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
      .toEqual(['N Acc', '12 .92', '34', '56 .94', '78 .95']);
  });

  it('不同缺项位置的紧凑科学计数法表格不可得到相同的规划输入', async () => {
    async function read(rows: string[][]) {
      const filename = 'columns.pdf';
      const data: Parameters<typeof makePdf>[number] = [[50, 710, 'X'], [72, 710, 'Y']];
      rows.forEach((values, i) => values.forEach((value, j) => data.push([50 + j * 22, 695 - 15 * i, value])));
      const doc = await parseSourceAsync(filename, '', makePdf(data));
      const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
      return fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content;
    }
    const a = await read([['1e-2', '1e-3'], ['2e-2'], ['3e-2', '1e-4']]);
    const b = await read([['1e-2', '1e-3'], ['2e-2', '3e-2'], ['1e-4']]);
    expect(a).not.toBe(b);
    expect(a).toBe('X Y\n\n1e-2 1e-3\n\n2e-2\n\n3e-2 1e-4');
    expect(b).toBe('X Y\n\n1e-2 1e-3\n\n2e-2 3e-2\n\n1e-4');
  });

  it('已确认列坐标的表格中，缺失左列、中列和末列得到不同的采集输入', async () => {
    const filename = 'sparse.pdf';
    const read = async (partial: Parameters<typeof makePdf>[number]) => {
      const doc = await parseSourceAsync(filename, '', makePdf([
        [50, 710, 'ID'], [80, 710, 'X'], [110, 710, 'Y'],
        [50, 695, 'A'], [80, 695, '1'], [110, 695, '2'],
        ...partial,
        [50, 665, 'C'], [80, 665, '4'], [110, 665, '5'],
      ]));
      const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
      return fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/)[2];
    };
    const last = await read([[50, 680, 'B'], [80, 680, '3']]);
    const middle = await read([[50, 680, 'B'], [110, 680, '3']]);
    const first = await read([[80, 680, 'B'], [110, 680, '3']]);
    expect(new Set([last, middle, first]).size).toBe(3);
    expect(middle).toBe('B\t\t3');
    expect(first).toBe('\tB\t3');
  });

  it.each([false, true])('前几行稀疏时可以用后面的完整行核对列位置，含单片段表头 %s', async heading => {
    const filename = 'sparse-first.pdf';
    for (const x of [80, 110]) {
      const rows: Parameters<typeof makePdf>[number] = [
        [50, 695, 'A'], [x, 695, '3'],
        [50, 680, 'B'], [80, 680, '1'], [110, 680, '2'],
        [50, 665, 'C'], [80, 665, '4'], [110, 665, '5'],
      ];
      if (heading) rows.unshift([50, 710, 'ID    X      Y']);
      const doc = await parseSourceAsync(filename, '', makePdf(rows));
      const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
      const text = fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content;
      expect(text?.split(/\n+/)).toContain(x === 80 ? 'A 3' : 'A\t\t3');
    }
  });

  it.each([[62.3, 9.5, 10], [61, 10, 9], [65, 9, 10]])('紧凑字母行名和省略前导零的小数列分开 %s / %s', async (x, size, titleSize) => {
    const filename = 'rates.pdf';
    const doc = await parseSourceAsync(filename, '', makePdf([
      [50, 710, 'ID', titleSize], [x, 710, 'Acc'],
      [50, 695, 'A'], [x, 695, '.92', size],
      [50, 680, 'B'], [x, 680, '.94', size],
      [50, 665, 'C'], [x, 665, '.', size], [x + size * 0.278, 665, '95'],
    ]));
    const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
    const text = fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content;
    expect(text?.split(/\n+/)).toEqual(['ID Acc', 'A .92', 'B .94', 'C .95']);
  });

  it('文字层未给出标题词界时不猜拆标题，也不能把首行数据吞入标题', async () => {
    const doc = await parseSourceAsync('rates.pdf', '', makePdf([
      [50, 710, 'ID'], [61, 710, 'Acc'],
      [50, 695, 'A'], [61, 695, '.92'],
      [50, 680, 'B'], [61, 680, '.94'],
      [50, 665, 'C'], [61, 665, '.'], [63.78, 665, '95'],
    ]));
    expect(doc.cleanText.split('\n')[0]).toBe('IDAcc');
    const prep = prepareIngest([{ sourceId: 's', filename: 'rates.pdf', cleanText: doc.cleanText }]);
    expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
      .toEqual(['IDAcc', 'A .92', 'B .94', 'C .95']);
  });

  it.each([62.3, 62.4, 63, 65])('显式空格后的首位数字、符号与行名分隔 %s', async x => {
    const filename = 'values.pdf';
    const doc = await parseSourceAsync(filename, '', makePdf([
      [50, 710, 'ID'], [x, 710, 'Acc'],
      [50, 695, 'aa'], [x, 695, '0.92', 9.5],
      [50, 680, 'bb'], [x, 680, '-0.93', 9.5],
      [50, 665, 'dd'], [x, 665, '+0.94', 9.5],
    ]));
    const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
    expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
      .toEqual(['ID Acc', 'aa 0.92', 'bb -0.93', 'dd +0.94']);
  });

  const grids = [62.3, 62.4, 64, 65, 66, 67, 68].flatMap(column => [9.5, 10].map(size => [column, size]));
  it.each(grids)('紧凑数表的普通空格与制表符能共同确认缺项列 %s / 字号 %s', async (column, size) => {
    const filename = 'mixed-grid.pdf';
    for (const x of [column, 110]) {
      const doc = await parseSourceAsync(filename, '', makePdf([
        [50, 710, 'ID'], [column, 710, 'X'], [110, 710, 'Y'],
        [50, 695, 'aa'], [column, 695, '0.92', size], [110, 695, '0.94', size],
        [50, 680, 'bb'], [x, 680, '0.97', size],
        [50, 665, 'dd'], [column, 665, '0.93', size], [110, 665, '0.95', size],
      ]));
      const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/)).toEqual([
        'ID X Y', 'aa 0.92 0.94', x === column ? 'bb 0.97' : 'bb\t\t0.97', 'dd 0.93 0.95',
      ]);
    }
  });

  it.each(['<0.5', '1.2%', 'N/A', '-', 'P', 'OK'])('同字号紧凑数表里的空位不由缺值或比较符 %s 决定', async value => {
    for (const x of [65, 110]) {
      const filename = 'measure.pdf';
      const doc = await parseSourceAsync(filename, '', makePdf([
        [50, 710, 'ID'], [65, 710, 'X'], [110, 710, 'Y'],
        [50, 695, 'aa'], [65, 695, '0.92'], [110, 695, '0.94'],
        [50, 680, 'bb'], [x, 680, value],
        [50, 665, 'dd'], [65, 665, '0.93'], [110, 665, '0.95'],
      ]));
      const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/)).toEqual([
        'ID X Y', 'aa 0.92 0.94', 'bb' + (x === 65 ? ' ' : '\t\t') + value, 'dd 0.93 0.95',
      ]);
    }
  });

  it.each([65, 67, 68])('PDF.js 合并同字号读数时也区分缺少开头、中间和末尾的列 %s', async x => {
    const filename = 'compact.pdf';
    for (let mask = 1; mask < 7; mask++) {
      const cells = [50, x, 110].filter((_, i) => !(mask & (1 << i)));
      const doc = await parseSourceAsync(filename, '', makePdf([
        [50, 710, 'X'], [x, 710, 'Y'], [110, 710, 'Z'],
        [50, 695, '11'], [x, 695, '12'], [110, 695, '13'],
        ...cells.map((left, i): [number, number, string] => [left, 680, i ? '44' : '33']),
        [50, 665, '21'], [x, 665, '22'], [110, 665, '23'],
      ]));
      const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
      const expected = ['', '\t33\t44', '33\t\t44', '\t\t33', '33 44', '\t33', '33'][mask];
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/)).toEqual([
        'X Y Z', '11 12 13', expected, '21 22 23',
      ]);
    }
  });

  it.each([[0, 0.1, 0.2], [0.2, -0.1, 0.2], [0, 0.3, 0]])(
    '紧凑数表的文字基线存在微小偏差时按同一逻辑行核对 %s/%s/%s', async (a, b, c) => {
      for (const [index, x] of [50, 65, 80].entries()) {
        const filename = 'jitter.pdf';
        const doc = await parseSourceAsync(filename, '', makePdf([
          [50, 710 + a, '11'], [65, 710 + b, '12'], [80, 710 + c, '13'],
          [x, 698, '32'],
          [50, 686 + a, '21'], [65, 686 + b, '22'], [80, 686 + c, '23'],
        ]));
        const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
        expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
          .toEqual(['11 12 13', '\t'.repeat(index) + '32', '21 22 23']);
      }
    },
  );

  it.each([['33', 'ND'], ['33', 'OK'], ['33', 'P'], ['AA', 'BB']])(
    '同行全部单元格合并且含非数字标记 %s %s 时也核对列的实际位置', async (a, b) => {
      for (const x of [50, 65]) {
        const doc = await parseSourceAsync('compact.pdf', '', makePdf([
          [50, 710, '11'], [65, 710, '12'], [80, 710, '13'],
          [x, 695, a], [x + 15, 695, b],
          [50, 680, '21'], [65, 680, '22'], [80, 680, '23'],
        ]));
        const prep = prepareIngest([{ sourceId: 's', filename: 'compact.pdf', cleanText: doc.cleanText }]);
        expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
          .toEqual(['11 12 13', x === 50 ? a + ' ' + b : '\t' + a + '\t' + b, '21 22 23']);
      }
    },
  );

  it.each(['ND', 'OK', 'na', '23'])('完整行含非数字标记时，稀疏行仍保留列位置与行界 %s', async last => {
    for (const [i, x] of [50, 65, 80].entries()) {
      const doc = await parseSourceAsync('flags.pdf', '', makePdf([
        [50, 700, '11'], [65, 700, '12'], [80, 700, 'ND'],
        [x, 686, '32'],
        [50, 672, '21'], [65, 672, '22'], [80, 672, last],
      ]));
      const prep = prepareIngest([{ sourceId: 's', filename: 'flags.pdf', cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
        .toEqual(['11 12 ND', '\t'.repeat(i) + '32', '21 22 ' + last]);
    }
  });

  it.each(['Table 1 2025 2026', 'Report 1 2 3 4', 'Table 2025 2026', 'X Y Z'])(
    '相邻说明行的词数不能改变已核实位置的数表 %s', async title => {
      for (const [i, x] of [50, 65, 80].entries()) {
        for (const titleX of [50, 45]) {
          const filename = 'caption.pdf';
          const doc = await parseSourceAsync(filename, '', makePdf([
            [titleX, 715, title],
            [50, 700, '11'], [65, 700, '12'], [80, 700, 'ND'],
            [x, 685, '32'],
            [50, 670, '21'], [65, 670, '22'], [80, 670, '23'],
          ]));
          const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
          expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
            .toEqual([title, '11 12 ND', '\t'.repeat(i) + '32', '21 22 23']);
        }
      }
    },
  );

  it('表题和注释的词数相同也不能覆盖有独立起点的列', async () => {
    const filename = 'notes.pdf';
    const doc = await parseSourceAsync(filename, '', makePdf([
      [50, 715, 'Table 1 2025 2026'],
      [50, 700, '11'], [65, 700, '12'], [80, 700, 'ND'],
      [80, 685, '32'],
      [50, 670, '21'], [65, 670, '22'], [80, 670, '23'],
      [50, 655, 'Note 1 2025 2026'],
    ]));
    const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
    expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
      .toEqual(['Table 1 2025 2026', '11 12 ND', '\t\t32', '21 22 23', 'Note 1 2025 2026']);
  });

  it.each(['Td', 'TD', 'Tm', 'TL', 'quote'])('相对位置指令 %s 保留同一文字对象内每次独立绘制的列', async mode => {
    const start = mode === 'Tm' ? '1 0 0 1 50 700 Tm' : '50 700 Td';
    const draw = mode === 'TD' ? 'TD' : 'Td';
    for (const [i, dx] of [0, 15, 30].entries()) {
      const first = start + ' (11) Tj 15 0 ' + draw + ' (12) Tj 15 0 ' + draw + ' (13) Tj';
      const move = (dx - 30) + ' -15 ' + draw + ' (32) Tj ' + -dx + ' -15 ' + draw + ' (21) Tj';
      const next = (dx - 30) + ' 0 Td 15 TL ' + (mode === 'quote' ? "(32) '" : 'T* (32) Tj')
        + ' ' + -dx + ' 0 Td T* (21) Tj';
      const bytes = makePdfWithTextCommands([first, mode === 'TL' || mode === 'quote' ? next : move,
        '15 0 Td (22) Tj 15 0 Td (23) Tj'].join(' '));
      const filename = 'relative.pdf';
      const doc = await parseSourceAsync(filename, '', bytes);
      const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
        .toEqual(['11 12 13', '\t'.repeat(i) + '32', '21 22 23']);
    }
  });

  it.each([18.1, 20, 28, 48])('不等行距 %s 不应让表头与读数失去已经确认的独立列位', async gap => {
    for (let slot = 0; slot < 3; slot++) for (const col of [-1, 0, 1, 2]) {
      const cells: Parameters<typeof makePdf>[number] = [];
      let y = 615;
      for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 3; j++) {
          if (i === 3 && col >= 0 && j !== col) continue;
          cells.push([50 + j * 12, y, i === 0 ? 'ABC'[j] : i === 3 && col >= 0 ? '32' : String(i * 10 + j + 1)]);
        }
        y -= i === slot ? gap : 15;
      }
      const filename = 'mixed-spacing.pdf';
      const doc = await parseSourceAsync(filename, '', makePdf(cells));
      const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
        .toEqual(['A B C', '11 12 13', '21 22 23', col < 0 ? '31 32 33' : '\t'.repeat(col) + '32']);
    }
  });

  it.each([15, 18, 18.1, 19, 20, 28, 48])('重复行距 %s 与完整行的列起点共同确认数表', async step => {
    for (const [index, x] of [50, 65, 80].entries()) {
      const filename = 'spaced.pdf';
      const doc = await parseSourceAsync(filename, '', makePdf([
        [50, 700, '11'], [65, 700, '12'], [80, 700, '13'],
        [50, 700 - step, '21'], [65, 700 - step, '22'], [80, 700 - step, '23'],
        [x, 700 - step * 2, '32'],
        [50, 700 - step * 3, '41'], [65, 700 - step * 3, '42'], [80, 700 - step * 3, '43'],
        [50, 700 - step * 4, '51'], [65, 700 - step * 4, '52'], [80, 700 - step * 4, '53'],
      ]));
      const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
        .toEqual(['11 12 13', '21 22 23', '\t'.repeat(index) + '32', '41 42 43', '51 52 53']);
    }
  });

  it.each(['', '0.8 0 0 0.8 10 15 cm'])('文字层保留的小数坐标与 Tm 指令的单精度起点一致 %s', async frame => {
    const bytes = makePdfWithTextCommands([
      '1 0 0 1 65.1 700 Tm (12) Tj 1 0 0 1 80.1 700 Tm (13) Tj',
      '1 0 0 1 50.1 681.9 Tm (21) Tj 1 0 0 1 65.1 681.9 Tm (22) Tj 1 0 0 1 80.1 681.9 Tm (23) Tj',
      '1 0 0 1 50.1 663.8 Tm (31) Tj 1 0 0 1 65.1 663.8 Tm (32) Tj 1 0 0 1 80.1 663.8 Tm (ND) Tj',
    ].join(' '), frame);
    const doc = await parseSourceAsync('coordinates.pdf', '', bytes);
    expect(cleanSourceText(doc.cleanText, 'pdf')).toBe('\t12\t13\n\n21 22 23\n\n31 32 ND');
  });

  it('短间隔的独立数表单元格即使被合并为 ND34 也能核实起点', async () => {
    const bytes = makePdfWithTextCommands([
      '50 700 Td (11) Tj 15 0 Td (12) Tj 15 0 Td (ND) Tj 15 0 Td (14) Tj',
      '-15 -15 Td (23) Tj',
      '-30 -15 Td (31) Tj 15 0 Td (32) Tj 15 0 Td (ND) Tj 15 0 Td (34) Tj',
    ].join(' '));
    const doc = await parseSourceAsync('joined.pdf', '', bytes);
    expect(cleanSourceText(doc.cleanText, 'pdf')).toBe('11 12 ND 14\n\n\t\t23\n\n31 32 ND 34');
  });

  it('相接的数字与小数不能按文字绘制次数拆开，重复的坐标也不能改变原值', async () => {
    const bytes = makePdfWithTextCommands([
      '50 700 Td (11) Tj 11.12 0 Td (.13) Tj 23.88 0 Td (14) Tj',
      '-35 -15 Td (21) Tj 11.12 0 Td (.23) Tj 23.88 0 Td (24) Tj',
      '-35 -15 Td (31) Tj 11.12 0 Td (33) Tj 23.88 0 Td (34) Tj',
    ].join(' '));
    const doc = await parseSourceAsync('decimal.pdf', '', bytes);
    expect(cleanSourceText(doc.cleanText, 'pdf')).toBe('11.13 14\n\n21.23 24\n\n3133 34');
  });

  it.each([12, 12.4, 15])('TJ 数组以字距定位的单元格同样保留词界与缺项，列距 %s', async pitch => {
    for (const [col, x] of [50, 50 + pitch, 50 + 2 * pitch].entries()) {
      const jump = Math.round((11.12 - pitch) * 100);
      const doc = await parseSourceAsync('tj.pdf', '', makePdfWithTextCommands([
        '1 0 0 1 50 515 Tm (A) Tj ' + pitch + ' 0 Td (B) Tj ' + pitch + ' 0 Td (C) Tj',
        '1 0 0 1 50 500 Tm [(11) ' + jump + ' (12) ' + jump + ' (13)] TJ',
        '1 0 0 1 50 485 Tm [(21) ' + jump + ' (22) ' + jump + ' (23)] TJ',
        '1 0 0 1 ' + x + ' 470 Tm (32) Tj',
      ].join(' ')));
      const prep = prepareIngest([{ sourceId: 's', filename: 'tj.pdf', cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
        .toEqual(['A B C', '11 12 13', '21 22 23', '\t'.repeat(col) + '32']);
    }
  });

  it.each([['-', 3.33], ['ND', 14.44], ['OK', 14.45], ['na', 11.12], ['N/A', 16.67]] as const)(
    'TJ 内的缺值 %s 保留独立列位，不改变下行数据的所属列', async (label, width) => {
      const step = Math.max(12, width + 1);
      for (const col of [0, 1, 2]) {
        const a = '1 0 0 1 50 515 Tm (A) Tj 12 0 Td (B) Tj ' + step + ' 0 Td (C) Tj';
        const jump = Math.round((width - step) * 100);
        const doc = await parseSourceAsync('marker.pdf', '', makePdfWithTextCommands([
          a, '1 0 0 1 50 500 Tm [(11) -88 (' + label + ') ' + jump + ' (13)] TJ',
          '1 0 0 1 50 485 Tm [(21) -88 (' + label + ') ' + jump + ' (23)] TJ',
          '1 0 0 1 ' + [50, 62, 62 + step][col] + ' 470 Tm (32) Tj',
        ].join(' ')));
        const prep = prepareIngest([{ sourceId: 's', filename: 'marker.pdf', cleanText: doc.cleanText }]);
        expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
          .toEqual(['A B C', '11 ' + label + ' 13', '21 ' + label + ' 23', '\t'.repeat(col) + '32']);
      }
    },
  );

  it.each(['Td', 'TJ'])('行名和列名不含数字时仍可按多行位置核实边界 %s', async mode => {
    for (const col of [0, 1, 2]) {
      const header = mode === 'Td' ? '(A) Tj 12 0 Td (B) Tj 12 0 Td (C) Tj' : '[(A) -533 (B) -533 (C)] TJ';
      const doc = await parseSourceAsync('labels.pdf', '', makePdfWithTextCommands([
        '1 0 0 1 50 515 Tm ' + header,
        '1 0 0 1 50 500 Tm [(A) -533 (12) -88 (13)] TJ',
        '1 0 0 1 50 485 Tm [(B) -533 (22) -88 (23)] TJ',
        '1 0 0 1 ' + (50 + 12 * col) + ' 470 Tm (32) Tj',
      ].join(' ')));
      const prep = prepareIngest([{ sourceId: 's', filename: 'labels.pdf', cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
        .toEqual(['A B C', 'A 12 13', 'B 22 23', '\t'.repeat(col) + '32']);
    }
  });

  it('有完整独立列名时，连续缺值项也要分开', async () => {
    const doc = await parseSourceAsync('several.pdf', '', makePdfWithTextCommands([
      '1 0 0 1 50 515 Tm [(A) -533 (B) -533 (C)] TJ',
      '1 0 0 1 50 500 Tm [(11) -88 (-) -867 (-)] TJ',
      '1 0 0 1 50 485 Tm [(21) -88 (-) -867 (-)] TJ',
      '1 0 0 1 74 470 Tm (32) Tj',
    ].join(' ')));
    expect(cleanSourceText(doc.cleanText, 'pdf').split(/\n+/)).toEqual(['A B C', '11 - -', '21 - -', '\t\t32']);
  });

  it.each([0, 1, 2])('同一 Tj 的字面空格和相邻的定位片段都保留在实际列位上 %s', async col => {
    const xs = [50, 63.9, 75.9];
    const doc = await parseSourceAsync('space.pdf', '', makePdf([
      [50, 515, 'A'], [63.9, 515, 'B'], [75.9, 515, 'C'],
      [50, 500, '11 12'], [75.9, 500, '13'],
      [50, 485, '21 22'], [75.9, 485, '23'],
      [xs[col], 470, '32'],
    ]));
    const prep = prepareIngest([{ sourceId: 's', filename: 'space.pdf', cleanText: doc.cleanText }]);
    expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
      .toEqual(['A B C', '11 12 13', '21 22 23', '\t'.repeat(col) + '32']);
  });

  it('同一个片段内的普通空格不能把表题的多个年份当成列头', async () => {
    const doc = await parseSourceAsync('caption.pdf', '', makePdf([
      [50, 710, 'Table 1 2025 2026'],
      [50, 695, '11'], [110, 695, '13'],
      [50, 680, '22'], [65, 680, '23'], [110, 680, 'ND'],
      [50, 665, '33'], [65, 665, '34'], [110, 665, 'OK'],
      [50, 650, '44'], [65, 650, '45'], [110, 650, 'ND'],
    ]));
    expect(cleanSourceText(doc.cleanText, 'pdf').split(/\n+/))
      .toEqual(['Table 1 2025 2026', '11\t\t13', '22 23 ND', '33 34 OK', '44 45 ND']);
  });

  it.each([[0.5, 12], [1.5, 13], [1.5, 15], [1.5, 20], [4, 26], [7, 28], [-0.5, 12]])(
    '排版字距 Tc %s 不能计入末字形宽度或拆成额外的列 %s', async (tc, pitch) => {
      for (let col = 0; col < 3; col++) {
        const cells = [['A', 'B', 'C'], ['11', '12', '13'], ['21', '22', '23'], [0, 1, 2].map(i => i === col ? '32' : '')];
        const commands = cells.flatMap((row, i) => row.map((text, j) =>
          text ? '1 0 0 1 ' + (50 + pitch * j) + ' ' + (515 - 15 * i) + ' Tm (' + text + ') Tj' : ''));
        const doc = await parseSourceAsync('spacing.pdf', '', makePdfWithTextCommands(tc + ' Tc ' + commands.join(' ')));
        const prep = prepareIngest([{ sourceId: 's', filename: 'spacing.pdf', cleanText: doc.cleanText }]);
        expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
          .toEqual(['A B C', '11 12 13', '21 22 23', '\t'.repeat(col) + '32']);
      }
    },
  );

  it.each([0, 0.5, 1.5, 2, 4, 7])('孤立短行同样核实字距，保留字面空格与独立读数，Tc %s', async tc => {
    for (const heading of ['', '1 0 0 1 50 720 Tm (Report) Tj']) {
      for (const value of ['Score: 72.1%', 'A 12 13', 'A 1 2 1 3', '1234', '1 234', '12', '1 2', 'AB', 'A B']) {
        const doc = await parseSourceAsync('short.pdf', '', makePdfWithTextCommands(
          heading + ' 1 0 0 1 50 500 Tm ' + tc + ' Tc (' + value + ') Tj'));
        const prep = prepareIngest([{ sourceId: 's', filename: 'short.pdf', cleanText: doc.cleanText }]);
        expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\s+/))
          .toEqual([...(heading ? ['Report'] : []), ...value.split(' ')]);
      }
    }
  });

  it.each([1.5, 2, 7])('孤立短行中途修改字距按前一个字形推进位置，Tc %s', async tc => {
    for (const command of [
      '(Score: ) Tj ' + tc + ' Tc (72.1) Tj 0 Tc (%) Tj',
      '(Score: ) Tj ' + tc + ' Tc (7) Tj 0 Tc (2.1%) Tj',
      '(Score: 72) Tj ' + tc + ' Tc (.1) Tj 0 Tc (%) Tj',
      tc + ' Tc [(Score:) -300 (72.1%)] TJ',
      tc + ' Tc [(Sco) -20 (re: 72) -20 (.1%)] TJ',
      tc + ' Tc [(Score:) -300 (72) -20 (.1%)] TJ',
    ]) {
      const doc = await parseSourceAsync('short.pdf', '', makePdfWithTextCommands('1 0 0 1 50 500 Tm ' + command));
      expect(cleanSourceText(doc.cleanText, 'pdf').trim().split(/\s+/)).toEqual(['Score:', '72.1%']);
    }
  });

  it('局部字偶距叠加 Tc 仍需区分分词、小数和两位数之间的细调', async () => {
    for (const [text, expected] of [
      ['[(12) -20 (34)] TJ', '1234'], ['[(72) -20 (.1%)] TJ', '72.1%'],
      ['[(Test) -300 (Result: 72.1%)] TJ', 'Test Result: 72.1%'],
    ]) {
      for (const spacing of [1.25, 2]) {
        const commands = '80 Tz 1 0 0 1 50 500 Tm ' + spacing + ' Tc ' + text;
        const doc = await parseSourceAsync('kerning.pdf', '', makePdfWithTextCommands(commands));
        expect(cleanSourceText(doc.cleanText, 'pdf').trim()).toBe(expected);
      }
    }
  });

  it.each([0.5, 1.5, 2, 7])('字偶调整与正字距共存时由独立表头确认列界，Tc %s', async tc => {
    const pitch = 12 + 2 * tc;
    const xs = [50, 50 + pitch, 50 + pitch * 2];
    for (const [slot, x] of xs.entries()) {
      const pdf = makePdfWithTextCommands([
        ...xs.map((left, i) => '1 0 0 1 ' + left + ' 515 Tm (' + 'ABC'[i] + ') Tj'), tc + ' Tc',
        '1 0 0 1 50 500 Tm [(11) -88 (12) -88 (13)] TJ',
        '1 0 0 1 50 485 Tm [(21) -88 (22) -88 (23)] TJ',
        '1 0 0 1 ' + x + ' 470 Tm (32) Tj',
      ].join(' '));
      const doc = await parseSourceAsync('columns.pdf', '', pdf);
      const prep = prepareIngest([{ sourceId: 's', filename: 'columns.pdf', cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
        .toEqual(['A B C', '11 12 13', '21 22 23', '\t'.repeat(slot) + '32']);
    }
  });

  it.each([-0.75, 0.25, 1])('连续缺值标记按整行核对微偏表头与各列位置，偏移 %s', async offset => {
    for (const pitch of [15, 18]) for (const [col, x] of [50, 50 + pitch, 50 + 2 * pitch].entries()) {
      const shift = pitch === 15 ? -56 : -356;
      const commands = [
        ...[0, 1, 2].map(i => '1 0 0 1 ' + (50 + pitch * i + offset) + ' 515 Tm (' + 'ABC'[i] + ') Tj'),
        '1 0 0 1 50 500 Tm [(ND) ' + shift + ' (ND) ' + shift + ' (13)] TJ',
        '1 0 0 1 50 485 Tm [(ND) ' + shift + ' (ND) ' + shift + ' (23)] TJ',
        '1 0 0 1 ' + x + ' 470 Tm (32) Tj',
      ].join(' ');
      const doc = await parseSourceAsync('marks.pdf', '', makePdfWithTextCommands(commands));
      const prep = prepareIngest([{ sourceId: 's', filename: 'marks.pdf', cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
        .toEqual(['A B C', 'ND ND 13', 'ND ND 23', '\t'.repeat(col) + '32']);
    }
  });

  it('两条混排行名共用词间距时不能反向把名称拆成列', async () => {
    const doc = await parseSourceAsync('names.pdf', '', makePdfWithTextCommands([
      '1 0 0 1 50 515 Tm (Model) Tj 1 0 0 1 200 515 Tm (A) Tj 1 0 0 1 250 515 Tm (B) Tj',
      '1 0 0 1 50 500 Tm [(#1) -250 (Group) -250 (-) -250 (Alpha)] TJ 1 0 0 1 200 500 Tm (-) Tj 1 0 0 1 250 500 Tm (85) Tj',
      '1 0 0 1 50 485 Tm [(#2) -250 (Group) -250 (-) -250 (Bravo)] TJ 1 0 0 1 200 485 Tm (-) Tj 1 0 0 1 250 485 Tm (86) Tj',
    ].join(' ')));
    expect(doc.cleanText.trim().split('\n')).toEqual(['Model\tA\tB', '#1 Group - Alpha\t-\t85', '#2 Group - Bravo\t-\t86']);
  });

  it('字符间距与字面空格混排时只保留真正的空格', async () => {
    const doc = await parseSourceAsync('tracked.pdf', '', makePdfWithTextCommands([
      '1.5 Tc 1 0 0 1 50 515 Tm (A) Tj 18.4 0 Td (B) Tj 13.12 0 Td (C) Tj',
      '1 0 0 1 50 500 Tm (11 12) Tj 1 0 0 1 81.52 500 Tm (13) Tj',
      '1 0 0 1 50 485 Tm [(21) -428 (22)] TJ 1 0 0 1 81.52 485 Tm (23) Tj',
      '1 0 0 1 81.52 470 Tm (32) Tj',
    ].join(' ')));
    expect(cleanSourceText(doc.cleanText, 'pdf').split(/\n+/)).toEqual(['A B C', '11 12 13', '21 22 23', '\t\t32']);
  });

  it.each([0, 0.5, 1.5, 2, 4, 7])('同一条指令绘制行名和数据时核对字面空格两侧的读数，Tc %s', async tc => {
    const second = 59.45 + 2 * tc, third = 73.35 + 5 * tc;
    for (const offset of [null, -0.5, 0, 0.25]) for (const [col, x] of [50, second, third].entries()) {
      const header = offset === null ? '' : [50, second, third].map((p, i) =>
        '1 0 0 1 ' + (p + offset) + ' 515 Tm (' + 'XYZ'[i] + ') Tj').join(' ');
      const doc = await parseSourceAsync('spacing.pdf', '', makePdfWithTextCommands([
        tc + ' Tc', header, '1 0 0 1 50 500 Tm (A 12 13) Tj', '1 0 0 1 50 485 Tm (B 22 23) Tj',
        '1 0 0 1 ' + x + ' 470 Tm (32) Tj',
      ].join(' ')));
      const prep = prepareIngest([{ sourceId: 's', filename: 'spacing.pdf', cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
        .toEqual([...(header ? ['X Y Z'] : []), 'A 12 13', 'B 22 23', '\t'.repeat(col) + '32']);
    }
  });

  it.each([2, 4, 7])('普通短语中的字距不能拆开单词和小数 %s', async tc => {
    const doc = await parseSourceAsync('sentence.pdf', '', makePdfWithTextCommands([
      tc + ' Tc', '1 0 0 1 50 500 Tm (A 12 13) Tj', '1 0 0 1 50 485 Tm (Results 22.7 pp) Tj',
    ].join(' ')));
    expect(cleanSourceText(doc.cleanText, 'pdf').split(/\s+/)).toEqual(['A', '12', '13', 'Results', '22.7', 'pp']);
  });

  it.each(['TJ0', 'TJ1', 'TJ-1', '分段', '尾空格', '恒等', '平移', '缩放'])(
    '各格有独立起点时核对字距、分段绘制和水平坐标变换 %s', async mode => {
      const paint = (text: string) => mode.startsWith('TJ') ? '[(' + text[0] + ') ' + mode.slice(2) + ' (' + text[1] + ')] TJ'
        : mode === '分段' ? '(' + text[0] + ') Tj (' + text[1] + ') Tj'
        : '(' + text + (mode === '尾空格' ? ' ' : '') + ') Tj';
      const transform = mode === '恒等' ? '1 0 0 1 0 0 cm' : mode === '平移' ? '1 0 0 1 5 10 cm'
        : mode === '缩放' ? '0.8 0 0 0.8 5 10 cm' : '';
      const row = (y: number, n: number) => [50, 65, 80].map((x, j) =>
        '1 0 0 1 ' + x + ' ' + y + ' Tm ' + paint(String(n + j))).join(' ');
      for (const [index, x] of [50, 65, 80].entries()) {
        const bytes = makePdfWithTextCommands([row(700, 11), '1 0 0 1 ' + x + ' 685 Tm (32) Tj', row(670, 21)].join(' '), transform);
        const filename = 'variants.pdf';
        const doc = await parseSourceAsync(filename, '', bytes);
        const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
        expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
          .toEqual(['11 12 13', '\t'.repeat(index) + '32', '21 22 23']);
      }
    },
  );

  it.each(['BT', 'Tm', 'Td'])('同一紧凑读数按数位分别定位时仍保留后续列坐标 %s', async mode => {
    for (const [i, x] of [50, 65, 80].entries()) {
      const first = mode === 'Tm' ? '1 0 0 1 55.56 700 Tm' : '5.56 0 Td';
      const second = mode === 'Tm' ? '1 0 0 1 55.56 670 Tm' : '5.56 0 Td';
      const bytes = mode === 'BT' ? makePdf([
        [50, 700, '1'], [55.56, 700, '1'], [65, 700, '12'], [80, 700, '13'],
        [x, 685, '32'],
        [50, 670, '2'], [55.56, 670, '1'], [65, 670, '22'], [80, 670, '23'],
      ]) : makePdfWithTextCommands([
        '50 700 Td (1) Tj', first, '(1) Tj 9.44 0 Td (12) Tj 15 0 Td (13) Tj',
        '1 0 0 1 ' + x + ' 685 Tm (32) Tj',
        '1 0 0 1 50 670 Tm (2) Tj', second, '(1) Tj 9.44 0 Td (22) Tj 15 0 Td (23) Tj',
      ].join(' '));
      const doc = await parseSourceAsync('digits.pdf', '', bytes);
      expect(cleanSourceText(doc.cleanText, 'pdf')).toBe('11 12 13\n\n' + '\t'.repeat(i) + '32\n\n21 22 23');
    }
  });

  it.each(['Table two: strength and loss', 'Table 2', 'Second', ''])(
    '同页相邻数表各自核对列位置，中间文字为 %s', async caption => {
      for (const [i, x] of [50, 65, 80].entries()) {
        const filename = 'two-tables.pdf';
        const rows: Parameters<typeof makePdf>[number] = [
          [50, 700, '11'], [65, 700, '12'], [80, 700, '13'], [x, 685, '32'],
          [50, 670, '21'], [65, 670, '22'], [80, 670, '23'],
        ];
        if (caption) rows.push([180, 655, caption]);
        const top = caption ? 640 : 655;
        rows.push([150, top, '42'], [165, top, '43'], [180, top, '44'], [x + 100, top - 15, '54'],
          [150, top - 30, '51'], [165, top - 30, '52'], [180, top - 30, '53']);
        const doc = await parseSourceAsync(filename, '', makePdf(rows));
        const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
        const lines = fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content!.split(/\n+/);
        expect(lines).toContain('\t'.repeat(i) + '32');
        expect(lines).toContain('\t'.repeat(i) + '54');
        if (caption) expect(lines.some(line => line.includes(caption))).toBe(true);
      }
    },
  );

  it('第二张表的首行缺项时，向前核对只适用于新表的稀疏行', async () => {
    const doc = await parseSourceAsync('two-tables.pdf', '', makePdf([
      [50, 700, '11'], [65, 700, '12'], [80, 700, '13'],
      [50, 685, '21'], [65, 685, '22'], [80, 685, '23'], [65, 670, '32'],
      [150, 655, 'Table 2'], [180, 640, '53'],
      [150, 625, '61'], [165, 625, '62'], [180, 625, '63'],
      [150, 610, '71'], [165, 610, '72'], [180, 610, '73'],
    ]));
    expect(cleanSourceText(doc.cleanText, 'pdf').split(/\n+/)).toEqual([
      '11 12 13', '21 22 23', '\t32', 'Table 2', '\t\t53', '61 62 63', '71 72 73',
    ]);
  });

  it.each(['.2', '1', '.92', '0%', 'e3'])('很小的正字距不会把首格数字的后缀 %s 拆成新列', async suffix => {
    for (const x of [55.56, 56, 56.25, 56.5]) {
      const filename = 'tracking.pdf';
      const step = suffix === '.92' || suffix === '0%' || suffix === 'e3' ? 25 : 18;
      const doc = await parseSourceAsync(filename, '', makePdf([
        [50, 715, 'A'], [50 + step, 715, 'B'], [50 + 2 * step, 715, 'C'],
        [50, 700, '1'], [x, 700, suffix], [50 + step, 700, '1.3'], [50 + 2 * step, 700, '1.4'],
        [50 + step, 685, '3.2'],
        [50, 670, '2'], [x, 670, suffix], [50 + step, 670, '2.3'], [50 + 2 * step, 670, '2.4'],
      ]));
      const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
        .toEqual(['A B C', '1' + suffix + ' 1.3 1.4', '\t3.2', '2' + suffix + ' 2.3 2.4']);
    }
  });

  it.each([56.67, 57, 57.25, 57.5])('同格的字母数字行名中有细微字距时不开新列 %s', async x => {
    for (const header of [true, false]) {
      const rows: Parameters<typeof makePdf>[number] = [
        [50, 700, 'A'], [x, 700, '1'], [65, 700, '12'], [80, 700, '13'], [65, 685, '32'],
        [50, 670, 'A'], [x, 670, '2'], [65, 670, '22'], [80, 670, '23'],
      ];
      if (header) rows.unshift([50, 715, 'ID'], [65, 715, 'X'], [80, 715, 'Y']);
      const filename = 'row-id.pdf';
      const doc = await parseSourceAsync(filename, '', makePdf(rows));
      const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
        .toEqual([...(header ? ['ID X Y'] : []), 'A1 12 13', '\t32', 'A2 22 23']);
    }
  });

  it.each([true, false])('不同列宽也可用另一行的独立起点核对没有空格的两格，带表头 %s', async header => {
    const rows: Parameters<typeof makePdf>[number] = [
      [50, 700, '11'], [74, 700, '12'], [100, 700, 'ND'], [115, 700, '14'],
      [115, 685, '24'],
      [50, 670, '31'], [74, 670, '32'], [100, 670, 'ND'], [115, 670, '34'],
    ];
    if (header) rows.unshift([50, 715, 'A'], [74, 715, 'B'], [100, 715, 'C'], [115, 715, 'D']);
    const doc = await parseSourceAsync('unequal.pdf', '', makePdf(rows));
    expect(cleanSourceText(doc.cleanText, 'pdf').split(/\n+/)).toEqual([
      ...(header ? ['A B C D'] : []), '11 12 ND 14', '\t\t\t24', '31 32 ND 34',
    ]);
  });

  it.each([0, 1, 2, 3, -1])('不等宽表中其他完整行的独立词界可核对合并格，相邻读数位置 %s', async index => {
    const xs = [50, 74, 100, 115];
    for (const heading of [false, true]) {
      for (const reverse of [false, true]) {
        const data = [['11', '12', '13', '14'], ['21', '22', '23', '24'], ['31', '32', 'ND', '34']];
        if (index >= 0) data[1] = data[1].map((v, i) => index === i ? v : '');
        if (reverse) data.reverse();
        if (heading) data.unshift(['A', 'B', 'C', 'D']);
        const rows: Parameters<typeof makePdf>[number] = [];
        data.forEach((row, y) => row.forEach((text, x) => {
          if (text) rows.push([xs[x], 715 - y * 15, text]);
        }));
        const doc = await parseSourceAsync('unequal.pdf', '', makePdf(rows));
        expect(cleanSourceText(doc.cleanText, 'pdf').split(/\n+/)).toEqual(data.map(row =>
          row[0] ? row.join(' ').trimEnd() : row.join('\t').trimEnd()));
      }
    }
  });

  it.each([61.5, 62, 62.1, 62.2])('重复的独立列起点优先于合为一个片段的连续数字 %s', async x => {
    for (const reverse of [false, true]) {
      const values = [['1', '2', '3'], ['4', '5', '6'], ['11', '32', '33']];
      if (reverse) values.reverse();
      const rows: Parameters<typeof makePdf>[number] = [[50, 715, 'A'], [x, 715, 'B'], [80, 715, 'C']];
      values.forEach((row, i) => row.forEach((text, j) => rows.push([[50, x, 80][j], 700 - 15 * i, text])));
      const doc = await parseSourceAsync('numeric.pdf', '', makePdf(rows));
      expect(cleanSourceText(doc.cleanText, 'pdf').split(/\n+/)).toEqual(['A B C', ...values.map(row => row.join(' '))]);
    }
  });

  it.each([0, 0.6, -0.8])('已确认多行列起点时，首个片段可以是紧贴的两格且前两列均缺项 %s', async shift => {
    for (const first of [true, false]) {
      const xs = [50, 74, 100, 115];
      const rows: Parameters<typeof makePdf>[number] = [];
      const data = [['1', '2', '3', '4'], ['2', '3', '4', '5'], ['', '', 'ND', '25']];
      if (first) data.reverse();
      data.forEach((row, i) => row.forEach((text, j) => {
        if (text) rows.push([xs[j] + (row[0] ? 0 : shift), 700 - i * 15, text]);
      }));
      const doc = await parseSourceAsync('empty-left.pdf', '', makePdf(rows));
      const prep = prepareIngest([{ sourceId: 's', filename: 'empty-left.pdf', cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
        .toEqual(data.map(row => row.join(row[0] ? ' ' : '\t')));
    }
  });

  it.each([2, 3, 4])('只有表头仍有明确词界时也能核对全部紧贴的 %s 列', async width => {
    for (const pitch of [11.2, 11.5, 12, 12.1]) {
      for (const shift of [0, 0.6, -0.8]) {
        const rows: Parameters<typeof makePdf>[number] = [];
        const data = ['ABCD'.slice(0, width).split(''), ...[11, 21, 31].map(first =>
          Array.from({ length: width }, (_, j) => String(first + j)))];
        data.forEach((row, i) => row.forEach((text, j) =>
          rows.push([50 + pitch * j + (i ? shift : 0), 715 - 15 * i, text])));
        const filename = 'all-tight.pdf';
        const doc = await parseSourceAsync(filename, '', makePdf(rows));
        const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
        expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
          .toEqual(data.map(row => row.join(' ')));
      }
    }
  });

  it.each([false, true])('表格前的独立年份不能挡住表头词界，含中间段落 %s', async caption => {
    const rows: Parameters<typeof makePdf>[number] = [[50, 710, '2025']];
    if (caption) rows.push([50, 610, 'Survey']);
    rows.push([50, 515, 'A'], [62, 515, 'B'], [74, 515, 'C'],
      [50, 500, '11'], [62, 500, '12'], [74, 500, '13'],
      [50, 485, '21'], [62, 485, '22'], [74, 485, '23'],
      [50, 470, '31'], [62, 470, '32'], [74, 470, '33']);
    const filename = 'prior.pdf';
    const doc = await parseSourceAsync(filename, '', makePdf(rows));
    const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
    expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
      .toEqual(['2025', ...(caption ? ['Survey'] : []), 'A B C', '11 12 13', '21 22 23', '31 32 33']);
  });

  it.each(['123', 'A2C', 'ABC'])('列起点可由包含文字或数值的完整行 %s 提供', async header => {
    for (const shifts of [[0.25, 0.25, 0.25], [0, 0.5, -0.25]]) {
      for (const anchor of [0, 1, 3]) {
        const rows: Parameters<typeof makePdf>[number] = [];
        const data = [['11', '12', '13'], ['21', '22', '23'], ['31', '32', '33']];
        data.splice(anchor, 0, header.split(''));
        data.forEach((row, i) => row.forEach((value, j) => {
          rows.push([50 + j * 12 + (i === anchor ? 0 : shifts[j]), 515 - i * 15, value]);
        }));
        const filename = 'columns.pdf';
        const doc = await parseSourceAsync(filename, '', makePdf(rows));
        const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
        expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
          .toEqual(data.map(row => row.join(' ')));
      }
    }
  });

  it.each([515, 500, 485, 470, 0])('分栏绘制时只核对本栏的文字，同一基线 %s', async y => {
    type Rows = Parameters<typeof makePdf>[number];
    const table = (x: number, first: number) => {
      const rows: Rows = [];
      const data = [['A', 'B', 'C'], ...[0, 10, 20].map(n => [0, 1, 2].map(j => String(first + n + j)))];
      data.forEach((row, i) => row.forEach((text, j) => rows.push([x + j * 12, 515 - i * 15, text])));
      return { rows, lines: data.map(row => row.join(' ')) };
    };
    const left = table(50, 11);
    const right = y ? { rows: [[300, y, 'text']] as Rows, lines: ['text'] } : table(300, 44);
    for (const [a, b] of [[left, right], [right, left]]) {
      const filename = 'columns.pdf';
      const doc = await parseSourceAsync(filename, '', makePdf([...a.rows, ...b.rows]));
      const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
        .toEqual([...a.lines, ...b.lines]);
    }
  });

  it.each([12, 15, 18])('短表里的字母表头与完整行共同确认缺项的列位，列距 %s', async pitch => {
    for (let mask = 1; mask < 7; mask++) {
      for (const first of [true, false]) {
        const rows: Parameters<typeof makePdf>[number] = [];
        const values = ['31', '32', '33'].map((text, i) => mask & (1 << i) ? text : '');
        const data = [['11', '12', '13'], values];
        if (first) data.reverse();
        data.unshift(['A', 'B', 'C']);
        data.forEach((row, i) => row.forEach((text, j) => {
          if (text) rows.push([50 + j * pitch, 515 - i * 15, text]);
        }));
        const doc = await parseSourceAsync('small.pdf', '', makePdf(rows));
        expect(cleanSourceText(doc.cleanText, 'pdf').split(/\n+/)).toEqual(data.map(row => {
          const text = row.join('\t').trimEnd();
          return text.startsWith('\t') || text.includes('\t\t') ? text : text.replaceAll('\t', ' ');
        }));
      }
    }
  });

  it('所有列均有独立表头和读数位置时，允许不同数据行各缺一格', async () => {
    const doc = await parseSourceAsync('partial.pdf', '', makePdf([
      [50, 515, 'A'], [62, 515, 'B'], [74, 515, 'C'],
      [50, 500, '11'], [62, 500, '12'],
      [50, 485, '21'], [74, 485, '23'],
      [62, 470, '32'], [74, 470, '33'],
    ]));
    expect(cleanSourceText(doc.cleanText, 'pdf').split(/\n+/)).toEqual(['A B C', '11 12', '21\t\t23', '\t32\t33']);
  });

  it.each([11.5, 12, 12.1, 12.5, 15])('相邻短表独立核对各自的文字列头与缺项，列距 %s', async pitch => {
    for (const n of [1, 2]) for (let i = 0; i < 3; i++) {
      const rows: Parameters<typeof makePdf>[number] = [];
      const expected: string[] = [];
      let y = 515;
      for (const x of [50, 150]) {
        const first = x === 50 ? 11 : 41;
        const data = [(x === 50 ? 'ABC' : 'DEF').split(''), ...Array.from({ length: n }, (_, j) =>
          [0, 1, 2].map(k => String(first + 10 * j + k)))];
        for (const row of data) {
          row.forEach((s, j) => rows.push([x + pitch * j, y, s]));
          expected.push(row.join(' '));
          y -= 15;
        }
        const j = x === 50 ? i : 2;
        const value = String(first + 21);
        rows.push([x + j * pitch, y, value]);
        expected.push('\t'.repeat(j) + value);
        y -= 15;
      }
      const filename = 'two-short.pdf';
      const doc = await parseSourceAsync(filename, '', makePdf(rows));
      const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/)).toEqual(expected);
    }
  });

  it.each([
    ['A', 'B', 'C', 'D', 'E', '', true],
    ['1', '2', '3', '1', '2', '', true],
    ['A', '2', 'C', 'A', '2', '', true],
    ['A', 'B', 'C', 'D', 'E', 'Table 2', true],
    ['A', 'B', 'C', 'D', 'E', 'Measurements', true],
    ['1', '2', '3', '2', '3', '', false],
    ['A', 'B', 'C', 'B', 'C', '', false],
    ['1', '2', '3', '6', '7', '', false],
  ] as const)('后续读数只占右两列时须区分换表与前列缺项 %s %s %s / %s %s %s', async (a, b, c, d, e, caption, next) => {
    const rows: Parameters<typeof makePdf>[number] = [
      [50, 515, a], [62, 515, b], [74, 515, c],
      [50, 500, '11'], [62, 500, '12'], [74, 500, '13'], [50, 485, '32'],
    ];
    if (caption) rows.push([62, 470, caption]);
    const y = caption ? 455 : 470;
    rows.push([62, y, d], [74, y, e], [62, y - 15, '41'], [74, y - 15, '42'], [74, y - 30, '62']);
    const doc = await parseSourceAsync('right.pdf', '', makePdf(rows));
    expect(cleanSourceText(doc.cleanText, 'pdf').split(/\n+/)).toEqual([
      [a, b, c].join(' '), '11 12 13', '32', ...(caption ? [caption] : []),
      ...(next ? [d + ' ' + e, '41 42', '\t62'] : ['\t' + d + '\t' + e, '\t41\t42', '\t\t62']),
    ]);
  });

  it.each([12, 15, 18, 30])('按独立的右端和中心位置核实窄读数的缺项，列距 %s', async pitch => {
    const widths = [6.67, 6.67, 7.22];
    for (const alignment of [1, 0.5]) for (const value of ['3', '31']) for (let col = 0; col < 3; col++) {
      const rows: Parameters<typeof makePdf>[number] = [];
      for (let j = 0; j < 3; j++) {
        rows.push([50 + j * pitch + (11.12 - widths[j]) * alignment, 515, 'ABC'[j]]);
      }
      for (const [i, first] of [11, 21].entries()) for (let j = 0; j < 3; j++) {
        rows.push([50 + j * pitch, 500 - i * 15, String(first + j)]);
      }
      rows.push([50 + col * pitch + (11.12 - value.length * 5.56) * alignment, 470, value]);
      const filename = 'right-align.pdf';
      const doc = await parseSourceAsync(filename, '', makePdf(rows));
      const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
        .toEqual(['A B C', '11 12 13', '21 22 23', '\t'.repeat(col) + value]);
    }
  });

  it.each([12, 15, 18, 30])('表头独立排版时按数据行之间的字宽与列位还原缺项，列距 %s', async pitch => {
    for (const head of [0, 0.5, 1]) for (const align of [0, 0.5, 1]) {
      if (align === head) continue;
      for (const first of ['11', '4']) for (let col = 0; col < 3; col++) {
        const cells: Parameters<typeof makePdf>[number] = [6.67, 6.67, 7.22].map((size, j) =>
          [50 + j * pitch + (11.12 - size) * head, 515, 'ABC'[j]]);
        cells.push([50 + (11.12 - first.length * 5.56) * align, 500, first],
          [50 + pitch, 500, '12'], [50 + 2 * pitch, 500, '13'],
          [50, 485, '21'], [50 + pitch, 485, '22'], [50 + 2 * pitch, 485, '23'],
          [50 + pitch * col + 5.56 * align, 470, '3']);
        const filename = 'table.pdf';
        const doc = await parseSourceAsync(filename, '', makePdf(cells));
        const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
        expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
          .toEqual(['A B C', first + ' 12 13', '21 22 23', '\t'.repeat(col) + '3']);
      }
    }
  });

  it('数字列名和右对齐数据按各自位置核实，即使没有一行读数能直接分词', async () => {
    const doc = await parseSourceAsync('header.pdf', '', makePdf([
      [50, 515, '6'], [62, 515, '7'], [74, 515, '8'],
      [55.56, 500, '4'], [62, 500, '12'], [74, 500, '13'],
      [50, 485, '21'], [62, 485, '22'], [74, 485, '23'],
      [67.56, 470, '3'],
    ]));
    expect(cleanSourceText(doc.cleanText, 'pdf').split(/\n+/)).toEqual(['6 7 8', '4 12 13', '21 22 23', '\t3']);
  });

  it('左对齐首列、居中第二列和右对齐末列各自按共同的对齐位置核对', async () => {
    const doc = await parseSourceAsync('align.pdf', '', makePdf([
      [50, 515, 'A'], [64.225, 515, 'B'], [77.9, 515, 'C'],
      [50, 500, '11'], [62, 500, '12'], [74, 500, '13'],
      [64.78, 485, '2'], [79.56, 485, '3'],
      [50, 470, '1'], [79.56, 470, '4'],
    ]));
    expect(cleanSourceText(doc.cleanText, 'pdf').split(/\n+/)).toEqual(['A B C', '11 12 13', '\t2\t3', '1\t\t4']);
  });

  it('独立表头覆盖两行互补的读数时不能误当成两张表', async () => {
    const doc = await parseSourceAsync('pair.pdf', '', makePdf([
      [50, 515, 'A'], [65, 515, 'B'], [80, 515, 'C'], [95, 515, 'D'],
      [50, 500, '11'], [65, 500, '12'], [80, 485, '23'], [95, 485, '24'],
    ]));
    expect(cleanSourceText(doc.cleanText, 'pdf').split(/\n+/)).toEqual(['A B C D', '11 12', '\t\t23\t24']);
  });

  it.each([1, 2])('换栏前有 %s 个完整数据行时保留紧贴的末行及缺项', async count => {
    for (let mask = 1; mask < 8; mask++) {
      const rows: Parameters<typeof makePdf>[number] = [
        [50, 515, 'A'], [62, 515, 'B'], [74, 515, 'C'],
        [50, 500, '11'], [62, 500, '12'], [74, 500, '13'],
      ];
      if (count === 2) rows.push([50, 485, '21'], [62, 485, '22'], [74, 485, '23']);
      const last = 500 - count * 15;
      const values = ['31', '32', '33'].map((text, i) => mask & (1 << i) ? text : '');
      values.forEach((text, i) => { if (text) rows.push([50 + 12 * i, last, text]); });
      rows.push([300, last, 'text']);
      const filename = 'sparse-columns.pdf';
      const doc = await parseSourceAsync(filename, '', makePdf(rows));
      const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
      const tail = values.join('\t').trimEnd();
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/)).toEqual([
        'A B C', '11 12 13', ...(count === 2 ? ['21 22 23'] : []),
        tail.startsWith('\t') || tail.includes('\t\t') ? tail : tail.replaceAll('\t', ' '), 'text',
      ]);
    }
  });

  it('各列单独取文、末行格数与完整行相同也要先核对右栏', async () => {
    const doc = await parseSourceAsync('gutter.pdf', '', makePdf([
      [50, 515, 'A'], [68, 515, 'B'], [50, 500, '11'], [68, 500, '12'],
      [50, 485, '21'], [68, 485, '22'], [68, 470, '32'], [300, 470, 'text'],
    ]));
    expect(cleanSourceText(doc.cleanText, 'pdf')).toBe('A B\n\n11 12\n\n21 22\n\n\t32\n\ntext');
  });

  it.each(['text label', 'table'])('上一栏末行与本栏首行同高，右栏开头为 %s', async mode => {
    const rows: Parameters<typeof makePdf>[number] = [
      [50, 515, 'A'], [62, 515, 'B'], [74, 515, 'C'],
      [50, 500, '11'], [62, 500, '12'], [74, 500, '13'],
      [50, 485, '21'], [62, 485, '22'], [74, 485, '23'],
      [50, 470, '31'], [62, 470, '32'], [74, 470, '33'],
    ];
    const first = ['A B C', '11 12 13', '21 22 23', '31 32 33'];
    if (mode === 'table') rows.push(...rows.map(([x, y, text]): [number, number, string] => [x + 250, y - 45, text]));
    else rows.push([300, 470, mode]);
    const filename = 'second-column.pdf';
    const doc = await parseSourceAsync(filename, '', makePdf(rows));
    const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
    expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/))
      .toEqual([...first, ...(mode === 'table' ? first : [mode])]);
  });

  it('表头错开且末行和下一栏首行同高时，下一栏起点不参与本栏列位核对', async () => {
    const doc = await parseSourceAsync('two-columns.pdf', '', makePdf([
      [50, 515, 'A'], [61.5, 515, 'B'],
      [50.25, 500, '21'], [61.75, 500, '22'],
      [50.25, 485, '31'], [61.75, 485, '32'],
      [50.25, 470, '41'], [61.75, 470, '42'], [300, 470, 'text'],
    ]));
    expect(cleanSourceText(doc.cleanText, 'pdf')).toBe('A B\n\n21 22\n\n31 32\n\n41 42\n\ntext');
  });

  it('表头与所有读数略微错开且首行空一格时仍按实际列位恢复', async () => {
    const doc = await parseSourceAsync('header-shift.pdf', '', makePdf([
      [50, 715, 'A'], [62, 715, 'B'], [74, 715, 'C'],
      [62.6, 700, '12'], [74.6, 700, '13'],
      [50.6, 685, '21'], [62.6, 685, '22'], [74.6, 685, '23'],
      [50.6, 670, '31'], [62.6, 670, '32'], [74.6, 670, '33'],
    ]));
    expect(cleanSourceText(doc.cleanText, 'pdf')).toBe('A B C\n\n\t12\t13\n\n21 22 23\n\n31 32 33');
  });

  it('带标题的数表在首行仅有第一格、完整行有文字标记时不把首格粘到标题', async () => {
    const doc = await parseSourceAsync('flags.pdf', '', makePdf([
      [50, 710, 'All values'], [50, 695, '11'],
      [50, 680, '22'], [65, 680, '23'], [110, 680, 'ND'],
      [50, 665, '33'], [65, 665, '34'], [110, 665, 'OK'],
    ]));
    expect(cleanSourceText(doc.cleanText, 'pdf')).toBe('All values\n\n11\n\n22 23 ND\n\n33 34 OK');
  });

  it('分列紧凑的首条读数即使紧接单个行名也不能与表头合并', async () => {
    const doc = await parseSourceAsync('time.pdf', '', makePdf([
      [50, 710, 'X'], [59.22, 710, 'Y'],
      [50, 695, 'A'], [59.22, 695, '1.2ms'],
      [50, 680, 'B'],
      [50, 665, 'C'], [59.22, 665, '1.2ms'],
      [50, 650, 'D'], [59.22, 650, '1.2ms'],
    ]));
    expect(cleanSourceText(doc.cleanText, 'pdf')).toBe('X Y\n\nA 1.2ms\n\nB\n\nC 1.2ms\n\nD 1.2ms');
  });

  it('无表头的行名数表首行缺值时仍从后续完整行确认行界', async () => {
    const doc = await parseSourceAsync('short-first.pdf', '', makePdf([
      [50, 710, 'aa'], [65, 710, '32'],
      [50, 695, 'bb'], [65, 695, '11'], [80, 695, '12'],
      [50, 680, 'cc'], [65, 680, '21'], [80, 680, '22'],
    ]));
    expect(cleanSourceText(doc.cleanText, 'pdf')).toBe('aa 32\n\nbb 11 12\n\ncc 21 22');
  });

  it.each([3, 4])('只有一行因数字宽度被合成片段时仍能分清 %s 个起点', async width => {
    const xs = Array.from({ length: width }, (_, i) => 50 + 15 * i);
    for (const [ordinal, left] of xs.entries()) {
      const filename = 'mixed-width.pdf';
      const doc = await parseSourceAsync(filename, '', makePdf([
        ...xs.map((x, i): [number, number, string] => [x, 710, String(11 + i)]),
        [left, 698, '32'],
        ...xs.map((x, i): [number, number, string] => [x, 686, String(1 + i)]),
      ]));
      const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/)[1])
        .toBe('\t'.repeat(ordinal) + '32');
    }
  });

  it('图文混排也只补充已核对原文的文字位置', async () => {
    const origin = makePdfWithImage([
      [50, 710, '11'], [65, 710, '12'], [80, 710, '13'], [95, 710, '14'],
      [80, 695, '33'],
      [50, 680, '21'], [65, 680, '22'], [80, 680, '23'], [95, 680, '24'],
    ]);
    const copy = Buffer.from(origin);
    const doc = await parseSourceAsync('with-figure.pdf', '', origin);
    expect(cleanSourceText(doc.cleanText, 'pdf')).toBe('11 12 13 14\n\n\t\t33\n\n21 22 23 24');
    expect(origin).toEqual(copy);
  });

  it.each([9.5, 10])('无表头的四列数表只剩一个读数时核对文字指令中的实际起点 %s', async size => {
    const columns = [50, 65, 80, 95];
    for (const [missing, left] of columns.entries()) {
      const filename = 'folded.pdf';
      const doc = await parseSourceAsync(filename, '', makePdf([
        ...columns.map((x, i): [number, number, string, number] => [x, 710, String(21 + i), i ? size : 10]),
        [left, 695, '33', size],
        ...columns.map((x, i): [number, number, string, number] => [x, 680, String(41 + i), i ? size : 10]),
      ]));
      const prep = prepareIngest([{ sourceId: 's', filename, cleanText: doc.cleanText }]);
      expect(fillInlineContent(prep.chunkRefs, prep.chunkStore)[0].content?.split(/\n+/)).toEqual([
        '21 22 23 24', '\t'.repeat(missing) + '33', '41 42 43 44',
      ]);
    }
  });

  it.each([65, 110, 157])('四列中一个片段含多个单元格，缺项位置仍以首个可用的列坐标为准 %s', async missing => {
    const full = [[50, 'aa'], [65, '0.82'], [110, '0.84'], [157, '0.86']] as const;
    const sparse = full.filter(([x]) => x !== missing);
    const doc = await parseSourceAsync('mixed.pdf', '', makePdf([
      ...sparse.map(([x, text]) => [x, 710, text] as [number, number, string]),
      [50, 695, 'bb'], [65, 695, '0.83'], [110, 695, '0.85'], [157, 695, '0.87'],
      [50, 680, 'dd'], [65, 680, '0.84'], [110, 680, '0.86'], [157, 680, '0.88'],
    ]));
    const expected = missing === 65 ? 'aa\t\t0.84\t0.86' : missing === 110 ? 'aa\t0.82\t\t0.86' : 'aa 0.82 0.84';
    expect(cleanSourceText(doc.cleanText, 'pdf').split('\n')[0]).toBe(expected);
  });

  it('不同小文件即使共用同一底层缓冲区也能并发独立解析', async () => {
    const a = makePdf([[55, 705, 'Alpha']]);
    const b = makePdf([[55, 705, 'Beta']]);
    const pool = Buffer.concat([Buffer.alloc(1024), a, b]);
    const docs = await Promise.all([pool.subarray(1024, 1024 + a.length), pool.subarray(1024 + a.length)]
      .map(bytes => parseSourceAsync('small.pdf', '', bytes)));
    expect(docs.map(doc => doc.cleanText.trim())).toEqual(['Alpha', 'Beta']);
  });

  it('保留真实空页，不把损坏的文件当成无内容的 PDF', async () => {
    const doc = await parseSourceAsync('empty.pdf', '', makePdf([], [[60, 480, 'Second page']]));
    expect(doc.metadata.numPages).toBe(2);
    expect(doc.cleanText.trim()).toBe('Second page');
    await expect(parseSourceAsync('missing.pdf', '', null)).rejects.toThrow(/Buffer/);
    await expect(parseSourceAsync('broken.pdf', '', Buffer.from('%PDF-1.3'))).rejects.toThrow();
  });
});

function run(str: string, x: number, y: number, width: number, size = 10): PdfTextItem {
  return { str, transform: [size, 0, 0, size, x, y], width, height: size, dir: 'ltr' };
}

function extract(...pages: PdfTextItem[][]) {
  const lines = pages.map((items, i) => readPdfPage({
    pageNumber: i + 1, view: [0, 0, 600, 800], rotate: 0,
  }, items));
  return cleanSourceText(joinPdfPages(lines), 'pdf');
}

describe('PDF 位置证据不足时的保护', () => {
  it('普通正文、单行数表与跨段的年份不会触发补查', () => {
    expect(needsTablePositions([run('An ordinary paragraph.', 50, 700, 200), run('Another one.', 50, 685, 100)])).toBe(false);
    const first = run('11 12 13 14', 50, 700, 57);
    expect(needsTablePositions([first])).toBe(false);
    expect(needsTablePositions([first, run('21 22 23 24', 50, 370, 57)])).toBe(false);
    expect(needsTablePositions([first, run('21 22 23 24', 50, 670, 57)])).toBe(true);
  });

  it('补查必须逐行与文字层吻合，单条或不一致的指令不能决定缺值位置', () => {
    const page = { pageNumber: 1, view: [0, 0, 600, 800], rotate: 0 };
    const items = [run('11 12 13 14', 50, 700, 57), run('33', 80, 685, 11), run('21 22 23 24', 50, 670, 57)];
    const words = (s: string) => s.split(' ').map((text, i) => ({ x: 50 + 15 * i, text }));
    const one = new Map([[700, words(items[0].str)]]);
    const stale = new Map([...one, [670, words('21 22 999 24')] as const]);
    const valid = new Map([...one, [670, words(items[2].str)] as const]);
    expect(readPdfPage(page, items, one)).toEqual(readPdfPage(page, items));
    expect(readPdfPage(page, items, stale)).toEqual(readPdfPage(page, items));
    expect(readPdfPage(page, items, valid)[1].text).toBe('\t\t33');
  });

  it('列表项的悬挂缩进不是表格的首列缺失，保留跨行断词', () => {
    const out = extract([
      run('-', 50, 700, 4), run('Study of three methods', 59, 700, 140),
      run('-', 50, 687, 4), run('Independent proce-', 59, 687, 110),
      run('dures.', 59, 674, 32),
    ]);
    expect(out).toContain('Independent procedures.');
  });

  it('同页的分组标题和顺排数字不能当作整篇文档的页眉和页码', () => {
    const out = extract([1, 2, 3].flatMap(n => [
      run('分组', 50, 700 - n * 36, 20), run('记录。', 50, 688 - n * 36, 30),
      run(String(n), 50, 676 - n * 36, 5),
    ]));
    expect(out.match(/分组/g)).toHaveLength(3);
    expect(out.match(/\d/g)).toEqual(['1', '2', '3']);
  });

  it('页边仍然连着正文的重复行和编号均保留', () => {
    const out = extract(...[1, 2, 3].map(n => [
      run('每日记录', 50, 746, 40), run('内容' + n, 50, 734, 30),
      run('实验序号', 50, 71, 40), run(String(n), 50, 59, 5),
    ]));
    expect(out.match(/每日记录/g)).toHaveLength(3);
    expect(out.match(/实验序号 \d/g)).toHaveLength(3);
  });

  it('不把上下叠放的二项式系数擅自写成除法', () => {
    const out = extract([
      run('(', 65, 607, 3), run('n', 70, 613, 5),
      run('k', 70, 601, 5), run(')', 78, 607, 3),
    ]);
    expect(out).toMatch(/^\(\s*n\s+k\s*\)$/);
  });

  it('组合上标内部的两个带下标变量，不丢乘号和括号', () => {
    const out = extract([
      run('R', 50, 300, 7), run('d', 57, 304, 4, 7), run('in', 61, 303, 5, 5),
      run('×', 66.4, 304, 6, 7), run('d', 72.4, 304, 4, 7), run('out', 76.4, 303, 8, 5),
      run(')', 85, 300, 4),
    ]);
    expect(out).toBe('R^{d_{in}×d_{out}})');
  });

  it('不因缺失坐标、旋转文字和空白定位片段吞字、指数或表格分隔', () => {
    const out = extract([
      run('7.3', 30, 340, 12), run(' ', 42, 340, 30, 0), run('5.6', 72, 340, 12),
      { ...run('方向', 15, 211, 20), transform: [0, 10, -10, 0, 15, 211] },
      run('123', NaN, 92, 10), run('10', 151, 301, 10), run('2', 181, 305, 4, 7),
    ]);
    expect(out).toMatch(/^7\.3 5\.6\s+方向\s+123\s+10 2$/);
  });

  it('字号、位置接近的换行仍接续，标题和相距很远的段落保持分开', () => {
    const out = extract([
      run('中文标题', 60, 710, 80, 20), run('第一行', 60, 670, 30), run('第二行', 60, 658, 30),
      run('另一段', 60, 608, 30),
    ]);
    expect(out).toBe('中文标题\n\n第一行第二行\n\n另一段');
  });

  it('同一页重复、正文相同、近边的跨页表格与固定年份都不能充当页码', () => {
    const out = extract(...[0, 1, 2].map(n => [
      run('同一标题', 30, 705, 40), run('同一标题', 30, 685, 40),
      run('编号', 40, 750, 20), run('数量', 160, 750, 20),
      run(String(n + 1), 40, 738, 5), run('212', 160, 738, 18), run('2025', 293, 35, 20),
    ]));
    expect(out.match(/同一标题/g)).toHaveLength(6);
    expect(out.match(/2025/g)).toHaveLength(3);
    expect(out.match(/编号 数量/g)).toHaveLength(3);
    expect(out.match(/\d 212/g)).toHaveLength(3);
  });
});
