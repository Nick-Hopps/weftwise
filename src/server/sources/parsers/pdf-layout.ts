import type { PDFPageProxy } from 'pdfjs-dist';
import { foldPdfCharacters } from './pdf-characters';
import { restoreFractions, type FractionPositions } from './pdf-fractions';
import { indexBaselines } from './pdf-graphics';
import type { PdfWord } from './pdf-table-positions';

/** 分式边界按交给采集的可见字符核对。清洗仍在原有的两个阶段执行。 */
export const pdfSoftHyphens = /\u00AD/g;
export const pdfControls = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

/** 仅依赖文字层的位置和方向，不读取位图或图形指令。 */
export interface PdfTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  dir: string;
  fontName?: string;
}

export interface Run {
  text: string;
  x: number;
  right: number;
  y: number;
  size: number;
  spaceBefore?: boolean;
  fraction?: boolean;
  fractionSource?: { source: Run[]; groupStart: number; scripted: boolean };
  bounds?: { x: number; right: number; top: number; bottom: number };
  /** 拼行后仍用于核对页边的分子、分母原片段。 */
  fractionParts?: Run[];
  tableRow?: boolean;
  columns?: { x: number; start: number; previousRight?: number }[];
}

interface Line {
  text: string;
  paragraph: boolean;
  margin?: string;
  pageNumber?: boolean;
}

type Baseline = Pick<Run, 'y' | 'size'>;
export const sameBaseline = (a: Baseline, b: Baseline) => Math.abs(a.y - b.y) <= 0.07 * Math.min(a.size, b.size);

/** 位置补查的范围上限，不作为跨段拼接的依据。 */
export function inTablePositionRange(before: Baseline, after: Baseline) {
  return before.y > after.y && before.y - after.y <= 8 * after.size;
}

/** 普通行距直接继续。更宽的间隔只在前后有另一段相同行距时继续，仍需完整行的列起点佐证。 */
export function neighboringTableRow(lines: Baseline[], index: number, direction = 1) {
  const before = lines[index - 1], after = lines[index];
  const distance = before.y - after.y;
  if (!(direction * distance > 0)) return false;
  if (direction * distance <= 1.8 * Math.max(before.size, after.size)) return true;
  const tolerance = Math.min(before.size, after.size) * 0.1;
  return (index > 1 && Math.abs(lines[index - 2].y - before.y - distance) <= tolerance)
    || (index + 1 < lines.length && Math.abs(after.y - lines[index + 1].y - distance) <= tolerance);
}
const gap = (a: Run, b: Run) => (b.x - a.right) / Math.min(a.size, b.size);

function adjacent(a: Run, b: Run): boolean {
  const space = gap(a, b);
  return space >= -0.15 && space <= 0.14;
}

/** 只用于否决叠印。沿字串方向算末端，再用正交方向的字体升降部估计范围。
 * 旋转、竖排的文字依旧不能提供基线、列或分式的正面证据。 */
function textBounds(item: PdfTextItem, styles: FractionPositions['styles']) {
  const { transform: [a, b, c, d, x, y], dir, fontName, height, width } = item;
  const font = fontName ? styles[fontName] : undefined;
  const high = font && font.ascent > 0 ? font.ascent : 1;
  const low = font && font.descent < 0 ? font.descent : -0.25;
  const [u, v, crossX, crossY, advance] = dir === 'ttb' ? [-c, -d, a, b, height] : [a, b, c, d, width];
  const scale = advance / Math.hypot(u, v);
  if (![x, y, crossX, crossY, scale].every(Number.isFinite)) return;
  return {
    x: x + Math.min(0, u * scale) + Math.min(crossX * low, crossX * high),
    right: x + Math.max(0, u * scale) + Math.max(crossX * low, crossX * high),
    bottom: y + Math.min(0, v * scale) + Math.min(crossY * low, crossY * high),
    top: y + Math.max(0, v * scale) + Math.max(crossY * low, crossY * high),
  };
}

/** 先拼同一字串的片段（如 1、.、5 或上标中的负号和数字），保留字号变化。 */
function compact(items: PdfTextItem[], styles?: FractionPositions['styles']): Run[] {
  const runs: Run[] = [];
  let spaced = false;
  for (const item of items) {
    const { str, transform, width, height, dir } = item;
    if (!str) continue;
    if (!height && !str.trim()) {
      if (width > 0) spaced = true;
      continue;
    }
    const last = runs[runs.length - 1];
    // 显式空格只作用于同一行，不能让换行或上下标的间距打断公式。
    const separated = spaced;
    spaced = false;
    const [a, b, , , x, y] = transform;
    const bounds = styles && textBounds(item, styles);
    // 无可靠水平坐标的片段单独保留，避免竖排、旋转文字参与页边和数学排版推断。
    if (dir === 'ttb' || !(a > 0 && Math.abs(b) < 0.01 * a && height > 0 && width >= 0)
      || ![x, y, width, height].every(Number.isFinite)) {
      runs.push({ text: str, x: NaN, right: NaN, y: NaN, size: 0, bounds });
      continue;
    }
    const run: Run = { text: str, x, right: x + width, y, size: height, bounds };
    run.spaceBefore = separated && !!last && sameBaseline(last, run);
    if (last && !run.spaceBefore && adjacent(last, run)) {
      // 根号的原点可能在横线上，后面的被开方项才是实际基线。
      const raisedRoot = last.text === '√' && last.y > y && last.y - y < 1.3 * height;
      if (raisedRoot || (sameBaseline(last, run) && Math.abs(last.size - height) < 0.1 * height)) {
        last.text += str;
        last.right = run.right;
        if (last.bounds && run.bounds) {
          last.bounds.x = Math.min(last.bounds.x, run.bounds.x);
          last.bounds.right = Math.max(last.bounds.right, run.bounds.right);
          last.bounds.top = Math.max(last.bounds.top, run.bounds.top);
          last.bounds.bottom = Math.min(last.bounds.bottom, run.bounds.bottom);
        }
        if (raisedRoot) last.y = y;
        continue;
      }
    }
    runs.push(run);
  }
  return runs;
}

function scriptRise(base: Run, next: Run, edge = base.right) {
  const rise = (next.y - base.y) / base.size;
  const ratio = next.size / base.size;
  const offset = (next.x - edge) / base.size;
  return ratio >= 0.45 && ratio <= 0.88 && Math.abs(rise) >= 0.1 && Math.abs(rise) <= 0.65
    && offset >= -0.15 && offset <= 0.23 && !/\s/.test(next.text) ? rise : 0;
}

/** 从右到左先组合内层，既保留 10 的多位指数，也允许一个底符同时带上下标。 */
function attachScripts<T extends Run>(
  runs: T[], reserve?: (base: Run) => boolean, raised?: (script: T) => void,
): T[] {
  const result: T[] = [];
  for (let i = runs.length - 1; i >= 0; i--) {
    const base = runs[i];
    if (reserve?.(base)) {
      result.push(base);
      continue;
    }
    const edge = base.right;
    let previous = 0;
    for (let slot = 0; slot < 2 && result.length; slot++) {
      const next = result[result.length - 1];
      const rise = scriptRise(base, next, edge);
      if (!rise || previous * rise > 0) break;
      if (rise > 0) raised?.(next);
      // 外层脚标属于整个已确认的分式，不能因线性化而改成只修饰分母。
      if (base.fraction && slot === 0) base.text = '(' + base.text + ')';
      const script = next.text.length === 1 ? next.text : '{' + next.text + '}';
      base.text += (rise > 0 ? '^' : '_') + script;
      base.right = Math.max(base.right, next.right);
      result.pop();
      previous = rise;
    }
    // 分式内外的脚标都已挂接。仅在成式的副本上保护清洗后会展开的单个字形。
    if (base.fraction) {
      base.text = base.text.replace(/([_^])(\p{L})/gu, (script, mark: string, letter: string) =>
        foldPdfCharacters(letter).length > letter.length ? mark + '{' + letter + '}' : script);
    }
    // 下标可能隔开外层上标中的相邻项，例如 R 的上标 d_in × d_out。
    const after = result[result.length - 1];
    if (previous && after && !base.fraction && !after.spaceBefore && sameBaseline(base, after) && adjacent(base, after)
      && Math.abs(base.size - after.size) < 0.1 * base.size && !/\s/.test(after.text)) {
      base.text += after.text;
      base.right = after.right;
      result.pop();
    }
    result.push(base);
  }
  return result.reverse();
}

/** 没有可核实的图形时，沿用既有的紧凑根式识别。 */
function stackedFraction(left: Run, top: Run, bottom: Run, right: Run): Run | undefined {
  const size = left.size;
  if (!(top.text.startsWith('√') || bottom.text.startsWith('√')) || !sameBaseline(left, right)
    || !(top.y > left.y + 0.25 * size && bottom.y < left.y - 0.25 * size)
    || top.y - bottom.y > 1.8 * size || Math.abs(top.x + top.right - bottom.x - bottom.right) > 0.7 * size
    || /\s/.test(top.text + bottom.text)) return;
  const x = Math.min(top.x, bottom.x);
  const end = Math.max(top.right, bottom.right);
  if (x < left.right - 0.1 * size || x - left.right > size || end > right.x || right.x - end > size) return;
  return { x, right: end, size, y: left.y, text: top.text + '/' + bottom.text };
}

/** 紧凑的下一列可能省略前导零，小数点和数字还可能使用不同字号。 */
function startsDecimal(run: Run, next?: Run) {
  return /^[.,]\d/.test(run.text) || (!!next && /^[.,]$/.test(run.text)
    && sameBaseline(run, next) && adjacent(run, next) && /^\d/.test(next.text));
}

function continuesLine(line: Run | undefined, run: Run): line is Run {
  return !!line && sameBaseline(line, run) && run.x >= line.right - line.size * 0.5;
}

/** 计算下一步拼接后的真实字号和基线，不把点号的基线当作整行基线。 */
function lineEnd(line: Run | undefined, run: Run) {
  return continuesLine(line, run) ? { ...run, y: line.y, size: Math.max(line.size, run.size) } : run;
}

function lineSeparator(line: Run, run: Run, next?: Run) {
  const space = gap(line, run);
  // 紧凑数表下一列可能省略前导零。紧贴数字的小数点已在 compact 中合并。
  // 右列的符号、小数点和数字可能各有字号，不能等它们先组成一个字符串才承认间隔。
  const decimal = startsDecimal(run, next);
  const numberColumn = (run.spaceBefore || space > 0.14)
    && (decimal || (/\d$/.test(line.text) && /^[+\u2212-]?(?:[.,]?\d|$)/.test(run.text)));
  return space >= 0.7 || numberColumn ? '\t'
    : (run.spaceBefore || space > 0.14) && !/^[,.;:!?)\]]/.test(run.text) ? ' ' : '';
}

/** 按实际拼行规则越过清洗后消失的片段。点号和数字可以分开绘制，或已被排成“._5”。 */
function fractionSuffix(end: Run, runs: Run[], index: number) {
  let suffix = '';
  for (; index < runs.length; index++) {
    const run = runs[index], next = runs[index + 1];
    if (!continuesLine(end, run) || lineSeparator(end, run, next)) break;
    suffix = (suffix + run.text.replace(pdfSoftHyphens, '').replace(pdfControls, '')).trimStart();
    if (suffix && !/^[.,](?:[_^]\{?)?$/u.test(suffix)) break;
    end = lineEnd(end, run);
  }
  return suffix;
}

/** 只有明确分隔算式的标点、右括号和中缀运算符可以直接拼接。其余紧邻的字符
 * 可能是整式后缀或隐式相乘的下一项，不能因同一字形映射成另一种撇号就归入分母。 */
function needsFractionGroup(run: Run, suffix: string) {
  if (!suffix || /^(?:!=|[\p{Pe}.,;:?，。；：、？…=<>＜＞≤≥≠≈≡±∓+−＋－*＊×·⋅÷/／∕-])/u.test(suffix)) return false;
  // 数字脚标已把分式括起，紧接的单位与数字仍能分开。保留原有的 (1/2)^2kg 等写法。
  if (run.fractionSource?.scripted && /\d$/u.test(run.text) && /^[\p{Lu}\p{Ll}\p{Lo}%％‰‱°]/u.test(suffix)) return false;
  return true;
}

function joinLines(runs: Run[], rejected?: Set<number>): Run[] {
  const lines: Run[] = [];
  for (let i = 0; i < runs.length; i++) {
    const line = lines[lines.length - 1];
    let run = runs[i];
    if (line && !sameBaseline(line, run) && i + 2 < runs.length) {
      const fraction = stackedFraction(line, run, runs[i + 1], runs[i + 2]);
      if (fraction) {
        run = fraction;
        i++;
      }
    }
    // 遵循内容流顺序，避免按整页的 y 坐标排序后把双栏正文交叉拼接。
    const next = runs[i + 1];
    if (run.fractionSource && next) {
      const suffix = fractionSuffix(lineEnd(line, run), runs, i + 1);
      if (/^(?:[.,](?:[_^]\{?)?)?\p{N}/u.test(suffix)) rejected?.add(run.fractionSource.groupStart);
      // 清洗先折叠字母再合并英文断词。分母与脚标按同一字形检查，避免“1/ａ-”和下一行的 b 合为“1/ab”。
      else if (suffix.trimEnd() === '-' && /[A-Za-z]$/u.test(foldPdfCharacters(run.text))) {
        run = { ...run, text: run.text + ' ' };
      } else if (needsFractionGroup(run, suffix)) {
        run = { ...run, text: '(' + run.text + ')' };
      }
    }
    if (!continuesLine(line, run)) {
      lines.push({ ...run, fractionParts: run.fractionSource?.source.slice() });
      continue;
    }
    const separator = lineSeparator(line, run, next);
    // 列位置独立于输出分隔符。紧凑表有时只得到一个普通空格。
    if (separator) (line.columns ??= [{ x: line.x, start: 0 }]).push({
      x: run.x, start: line.text.length + separator.length, previousRight: line.right,
    });
    if (run.fractionSource) (line.fractionParts ??= []).push(...run.fractionSource.source);
    line.text += separator + run.text;
    line.right = run.right;
    line.size = Math.max(run.size, line.size);
  }
  return lines;
}

/** 挂接上下标会修改片段。按相互作证的分式组撤回，再从两侧原片段重新挂接，保留同页其他组。
 * 复算后若又出现新的粘连，整页沿用原排版，避免对同一页逐项反复重排。 */
function layoutLines(raw: Run[], fractions?: FractionPositions) {
  const candidates = fractions && restoreFractions(raw, fractions, attachScripts, scriptRise, isPdfTableValue);
  if (candidates && candidates !== raw) {
    const rejected = new Set<number>();
    const lines = joinLines(attachScripts(candidates.map(run => ({ ...run }))), rejected);
    if (!rejected.size) return lines;
    const restored = candidates.flatMap(run =>
      run.fractionSource && rejected.has(run.fractionSource.groupStart) ? run.fractionSource.source : [run]);
    rejected.clear();
    const retry = joinLines(attachScripts(restored.map(run => ({ ...run }))), rejected);
    if (!rejected.size) return retry;
  }
  return joinLines(attachScripts(raw));
}

/** 同高换栏须在统计列数之前分开，否则右栏首词会补上左表空格，甚至改变推断的表宽。
 * 只认同一侧有前后两行佐证、且留白宽于该表的独立文字。一般表格的宽列仍保留在原行。 */
function separateColumnFlows(lines: Run[]): Run[] {
  return lines.flatMap((line, index) => {
    const columns = line.columns;
    if (!columns) return [line];
    const before = lines[index - 1], after = lines[index + 1];
    const bounds = (a: Run, b: Run) => {
      if (!/\p{N}/u.test(a.text) && !/\p{N}/u.test(b.text)) return;
      const x = Math.min(a.x, b.x), right = Math.max(a.right, b.right);
      return { x, right, width: right - x };
    };
    const left = index > 1 && neighboringTableRow(lines, index) && neighboringTableRow(lines, index - 1)
      ? bounds(before, lines[index - 2]) : undefined;
    const right = index + 2 < lines.length && neighboringTableRow(lines, index + 1) && neighboringTableRow(lines, index + 2)
      ? bounds(after, lines[index + 2]) : undefined;
    if (!left && !right) return [line];
    for (const [i, { x, start, previousRight }] of columns.entries()) {
      if (!i || previousRight === undefined || x - previousRight < 2 * line.size) continue;
      const gap = x - previousRight;
      const endLeft = left && line.x >= left.x - line.size && previousRight <= left.right + line.size
        && Math.min(gap, x - left.right) >= Math.max(left.width, previousRight - line.x)
        && !(right && right.x <= previousRight && right.right >= x)
        && !(after && after.x <= previousRight && after.right >= x);
      const startRight = right && x >= right.x - line.size && line.right <= right.right + line.size
        && Math.min(gap, right.x - previousRight) >= Math.max(right.width, line.right - x)
        && !(left && left.x <= previousRight && left.right >= x)
        && !(before && before.x <= previousRight && before.right >= x);
      if (!endLeft && !startRight) continue;
      const first = { ...line, text: line.text.slice(0, start).trimEnd(), right: previousRight,
        columns: i === 1 ? undefined : columns.slice(0, i) };
      const second = { ...line, text: line.text.slice(start), x,
        columns: i + 1 === columns.length ? undefined : columns.slice(i).map((c, j) =>
          j ? { ...c, start: c.start - start } : { x, start: 0 }) };
      return [first, second];
    }
    return [line];
  });
}

interface AlignedRow { width: number; text: string }

/** 数表完整行与清洗时采用相同的读数特征。稀疏行的位置另由坐标确定。 */
export function isPdfTableValue(cell: string): boolean {
  return !/[,;:]$/.test(cell) && /^(?:[\p{Sc}≤≥<>=~≈±+\u2212-]*[.,]?\p{N}|[-–—]+$|N\/?A$)/iu.test(cell);
}

/** 只在文字、顺序、范围与所有已知起点均相符时使用独立绘制位置。字号相同的两格可能连空格都没有。 */
function matchDrawnWords(
  line: Run, tokens: RegExpMatchArray[], positions: Map<number, number>, words: PdfWord[] | undefined,
  independentStart: (x: number) => boolean,
) {
  if (!words || words.length < tokens.length) return;
  const cells: PdfWord[] = [];
  let i = 0;
  for (const token of tokens) {
    const known = positions.get(token.index!);
    let cursor = 0;
    while (cursor < token[0].length) {
      const word = words[i];
      if (!word?.text || !token[0].startsWith(word.text, cursor) || word.x < line.x - 0.01 || word.x >= line.right
        || (i && words[i - 1].x >= word.x)) return;
      let joined = false;
      if (!cursor) {
        if (known !== undefined && Math.abs(known - word.x) >= 0.01) return;
      } else {
        // 同一词中的小数、符号和分段数字常靠多个 Tj 紧贴绘制，必须有可分辨的正间隔。
        const right = words[i - 1].right;
        if (right === undefined || !(right > words[i - 1].x)) return;
        // 连续数值和行名（如 A1）不能仅因轻微字距而拆开。只有同表其他行的独立起点才能
        // 佐证数位之间的列界。非数值标记后还可核对前三个起点确认的等距列。
        const n = cells.length;
        const pitch = word.x - cells[n - 1].x;
        const continuesGrid = n >= 3 && [n - 1, n - 2].every(j =>
          Math.abs(cells[j].x - cells[j - 1].x - pitch) <= 0.01);
        const markerThenNumber = !isPdfTableValue(cells[n - 1].text) && isPdfTableValue(word.text);
        // 与已知起点使用相同的 0.01 点容差。相接的数位不拆，明确列界不受字号影响。
        joined = word.x - right <= 0.01
          || (!(markerThenNumber && continuesGrid) && !independentStart(word.x));
      }
      if (joined) {
        cells[cells.length - 1].text += word.text;
        cells[cells.length - 1].right = word.right;
      } else cells.push({ ...word });
      cursor += word.text.length;
      i++;
    }
  }
  if (i === words.length) return cells;
}

/** 仅在同一份原件内传递上一页已确认的列坐标，不携带文字。 */
export interface PdfTableContinuation {
  last?: { size: number; edges: { x: number; right: number }[]; view: number[] };
}

interface MeasuredRow {
  continued?: boolean;
  cells: PdfWord[];
  confirmedWidth?: boolean;
  separated: boolean;
  reading: boolean;
}

/** 普通段落和无法核实坐标的文字仍按原行距断开。只有两行均能与实际绘制的字形逐一核对，
 * 且有数值时，才在原有位置补查范围内继续核对列。能否分列仍取决于横向证据。 */
function nearbyMeasuredRows(lines: Run[], index: number, measurements: Map<Run, MeasuredRow>) {
  if (neighboringTableRow(lines, index)) return true;
  const before = lines[index - 1], after = lines[index];
  const first = measurements.get(before), last = measurements.get(after);
  return !!first && !!last && (first.reading || last.reading)
    && inTablePositionRange(before, after);
}

/** 首格和各列的对齐方式可以不同。每列只保留所有已核实读数共用的对齐方式。
 * 至少一条完整行须有独立词界，续页可由上页列位和本页两条实测完整行共同佐证。表头和数据可以分别对齐，且每列都要对得上。 */
function alignByWidth(lines: Run[], measurements: Map<Run, MeasuredRow>, found: Map<Run, AlignedRow>) {
  const choices = new Map<Run, { score: number; row?: AlignedRow }>();
  const visited = new Map<string, number>();
  const anchor = (cell: PdfWord, factor: number) => cell.x + (cell.right! - cell.x) * factor;
  for (const [index, line] of lines.entries()) {
    const reference = measurements.get(line);
    if (!reference || reference.cells.length < 2 || (!reference.reading && !reference.separated)) continue;
    const width = reference.cells.length;
    const signature = [line.size, reference.reading, reference.separated,
      reference.cells.map(cell => cell.x + ':' + cell.right).join(',')].join('/');
    if ((visited.get(signature) ?? -1) >= index) continue;
    const modes = reference.cells.map(() => [0, 0.5, 1]);
    const covered = new Set<number>();
    const matches = new Map<Run, string>();
    let shifted = false, reading = reference.reading, score = 0;
    let separated = reference.separated, repeated = false;
    const bounds = reference.cells.map(cell => ({ left: cell.x, right: cell.right! }));
    for (const direction of [1, -1]) {
      for (let i = index + direction; i >= 0 && i < lines.length; i += direction) {
        const current = lines[i];
        const row = measurements.get(current);
        if (!row || row.cells.length > width || !nearbyMeasuredRows(lines, direction > 0 ? i : i + 1, measurements)) break;
        // 两行的文字起点可以分别取整。字形实际边界不变，另给对齐坐标至多一整点的相对偏差。
        const size = Math.min(current.size, line.size);
        const tolerance = size * 0.02;
        // 已在较窄的表内逐列核实的完整行，不能借取整余量被前一张宽表吸收。
        const alignment = row.confirmedWidth && row.cells.length < width ? tolerance
          : Math.max(tolerance, Math.min(1.001, size * 0.125));
        // 表头可以左对齐、数值右对齐。列头逐格与数据区重叠且不跨列时，只据此确认列界，
        // 不把表头的对齐方式强加给读数。读数行之间仍逐列核对实际起点、中心或右端。
        const header = i < index && reference.reading && row.separated && row.cells.length === width
          && matches.size > 0 && (!row.reading || i === 0 || !nearbyMeasuredRows(lines, i, measurements))
          && row.cells.every((cell, k) => cell.right! > bounds[k].left && cell.x < bounds[k].right
            && (!k || cell.x >= bounds[k - 1].right - tolerance)
            && (k === width - 1 || cell.right! <= bounds[k + 1].left + tolerance));
        if (header) {
          matches.set(current, row.cells.map(cell => cell.text).join('\t'));
          separated = true;
          score += width;
          row.cells.forEach((cell, k) => {
            covered.add(k);
            shifted ||= Math.abs(cell.x - reference.cells[k].x) > tolerance;
          });
          break;
        }
        const values: string[] = [];
        const columns: { k: number; possible: number[]; cell: PdfWord }[] = [];
        for (const cell of row.cells) {
          while (values.length < width) {
            const k = values.length;
            const possible = modes[k].filter(f =>
              Math.abs(anchor(cell, f) - anchor(reference.cells[k], f)) <= alignment);
            if (possible.length) {
              columns.push({ k, possible, cell });
              values.push(cell.text);
              break;
            }
            values.push('');
          }
        }
        if (columns.length !== row.cells.length) break;
        for (const { k, possible, cell } of columns) {
          bounds[k].left = Math.min(bounds[k].left, cell.x);
          bounds[k].right = Math.max(bounds[k].right, cell.right!);
          modes[k] = possible;
          covered.add(k);
          shifted ||= !possible.includes(0);
        }
        if (i > index) visited.set(signature, i);
        repeated ||= row.reading && row.cells.length === width;
        separated ||= row.separated && row.cells.length === width;
        score += columns.length;
        reading ||= row.reading;
        matches.set(current, values.join('\t'));
      }
    }
    // 列头与读数必须相互印证每一列。相同强度却有不同解释的行沿用原有结果。
    if (!reading || covered.size !== width) continue;
    if (!(shifted && separated) && !(reference.continued && repeated)) continue;
    matches.set(line, reference.cells.map(cell => cell.text).join('\t'));
    for (const [key, text] of matches) {
      if ((found.get(key)?.width ?? 0) > width) continue;
      const prior = choices.get(key);
      if (!prior || prior.score < score) choices.set(key, { score, row: { width, text } });
      else if (score === prior.score && prior.row?.text !== text) prior.row = undefined;
    }
  }
  for (const [line, choice] of choices) if (choice.row) found.set(line, choice.row);
}

/** PDF.js 有时把 Tc 产生的字距写成空格。只在原始字形和已知坐标逐一吻合时，
 * 去除同一词内的排版间隔。保留原件的字面空格及独立绘制位置之间的所有分隔。 */
function restoreTrackedText(line: Run, words?: PdfWord[]) {
  if (!words?.some(word => word.tracked) || Math.abs(words[0].x - line.x) >= 0.01 || !/\s/.test(line.text)) return;
  const columns: NonNullable<Run['columns']> = [];
  let cursor = 0, next = 0, result = '';
  for (const word of words) {
    if (!word.text || word.x < line.x - 0.01 || word.x >= line.right) return;
    for (let i = 0; i < word.text.length; i++) {
      if (/\s/.test(word.text[i])) continue;
      const start = cursor;
      // 小幅 TJ 位移先按字距处理，定位候选仍保留给 matchDrawnWords 独立核对。
      const boundary = i ? /\s/.test(word.text[i - 1]) : !word.tracked?.has(0);
      const x = i === 0 ? word.x : word.tracked?.get(i);
      if (x !== undefined || boundary) {
        while (cursor < line.text.length && /\s/.test(line.text[cursor])) cursor++;
      }
      if (line.text[cursor] !== word.text[i]) return;
      if (i && boundary && start === cursor) return;
      if (boundary) result += line.text.slice(start, cursor);
      const col = line.columns?.[next];
      if (col?.start === cursor) {
        if (x === undefined || Math.abs(col.x - x) >= 0.01) return;
        if (boundary) columns.push({ ...col, start: result.length });
        next++;
      }
      result += line.text[cursor++];
    }
  }
  if (cursor !== line.text.length || next !== (line.columns?.length ?? 0) || result === line.text) return;
  line.text = result;
  line.columns = columns.length > 1 ? columns : undefined;
}

/** 页边内容可以先于或晚于正文绘制。寻找续表只看几何位置，不按页码的写法猜测。
 * 是否从正文删除由 joinPdfPages 根据跨页位置和内容规律单独决定。 */
function inPageMargin(line: Run, view: number[]) {
  // 合成后的主基线不能代表分式上下两项。已核实的分式按正文处理，双栏拆行后只看本栏。
  if (line.fractionParts?.some(part => line.x < part.right && line.right > part.x)) return false;
  const h = (line.y - view[1]) / (view[3] - view[1]);
  return h >= 0 && h <= 1 && (h < 0.08 || h > 0.92);
}

/** PDF.js 有时把行名和数值合成同一片段。用完整行中仍有坐标的后一列核对缺项。 */
function collectTableColumns(
  lines: Run[], found: Map<Run, AlignedRow>, drawn?: Map<number, PdfWord[]>,
  previous?: PdfTableContinuation['last'],
) {
  const measurements = new Map<Run, MeasuredRow>();
  const baselines = indexBaselines(drawn);
  const wordsAt = (y: number) => drawn?.get(y) ?? baselines.at(y);
  function wordsForLine(line: Run) {
    // 双栏可在同一基线上先后绘制两行。按本行范围取候选，左侧字形跨入本行时
    // 保留该字形让整行核对失败，不能把覆盖区内的文本当成独立列。
    return wordsAt(line.y)?.filter(word => word.x < line.right
      && (word.x >= line.x - 0.01 || word.right === undefined || word.right > line.x + 0.01));
  }
  if (drawn && [...drawn.values()].some(row => row.some(word => word.tracked))) {
    for (const line of lines) restoreTrackedText(line, wordsForLine(line));
  }
  // 首行可能就是稀疏行。从两个方向查找可互相核对的完整行，始终按原内容流输出。
  collectEmptyColumns(lines, 1, found);
  collectEmptyColumns([...lines].reverse(), -1, found);
  type Cells = { text: string; x?: number }[];
  const rows: {
    line: Run; cells: Cells; numeric: boolean;
    recheck?: (atColumn: (x: number) => boolean) => PdfWord[] | undefined;
  }[] = [];
  // 只有完整或缺项行的起点能按顺序落在同一组列上时，才继续使用这组坐标。
  // 相邻的第二张表可能与第一张行距、列数完全相同，但横向位置不同。
  let grid: number[] = [];
  let confirmed = false;
  function fits(positions: number[], columns: number[], tolerance: number, indices?: number[]) {
    let next = 0;
    return positions.every(x => {
      while (next < columns.length && columns[next] < x - tolerance) next++;
      indices?.push(next);
      return next < columns.length && Math.abs(columns[next++] - x) <= tolerance;
    });
  }
  // 较窄的新表可能只占旧表的右侧若干列。仅凭这一行无法区分换表与左侧缺项。
  // 要求出现新的独立列名或从头重复的列名，并且随后两行都在新区间内，至少一行完整。
  function narrowerTable(index: number, cells: Cells, xs: number[], tolerance: number) {
    if (xs.length >= grid.length || xs[0] <= grid[0] + tolerance || rows.length < 3
      || index + 2 >= lines.length || !fits(xs, grid, tolerance)) return false;
    const prior = rows.find(row => !row.recheck && row.cells.length === grid.length);
    if (!prior) return false;
    const names = cells.map(cell => cell.text);
    const labels = names.every(name => /\p{L}/u.test(name) && !isPdfTableValue(name))
      && prior.cells.every(cell => !isPdfTableValue(cell.text));
    const repeated = names.every((name, i) => name === prior.cells[i].text);
    if ((!labels && !repeated) || new Set(names).size !== names.length
      || cells.every(cell => prior.cells.some(old => old.text === cell.text && old.x !== undefined
        && Math.abs(old.x - cell.x!) <= tolerance))) return false;
    let complete = false;
    for (const k of [index + 1, index + 2]) {
      const line = lines[k];
      if (!nearbyMeasuredRows(lines, k, measurements) || !/\p{N}/u.test(line.text)) return false;
      const points = wordsAt(line.y)?.filter(word => word.x >= line.x - 0.01 && word.x < line.right)
        .map(word => word.x) ?? line.columns?.map(column => column.x) ?? [line.x];
      if (!points.length || !fits(points, xs, tolerance)) return false;
      complete ||= points.length === xs.length;
    }
    return complete;
  }
  function flush() {
    grid = [];
    confirmed = false;
    // 先用整组已经核实的独立起点，再核对可能粘连的词。第二次拆出的单元格不能反过来
    // 为另一行提供依据。到此处已按内容流和列起点分组，后表的起点不参与前表的判断。
    if (rows.some(row => row.recheck)) {
      const starts = new Set<number>();
      for (const { cells } of rows) for (const { x } of cells) {
        if (x !== undefined) starts.add(Math.round(x * 100));
      }
      // 数字、标记与表头都能提供独立列位。仅在本行已经分开的各列都能对齐时，
      // 允许按同样的列容差核对其余列。先确定全部参照行，再做二次拆分。
      const references = rows.flatMap(({ cells }) => cells.length > 1
        && cells.every(cell => cell.x !== undefined) ? [cells.map(cell => cell.x!)] : []);
      for (const row of rows) {
        if (!row.recheck) continue;
        const tolerance = row.line.size * 0.2;
        const existing = row.cells.flatMap(cell => cell.x === undefined ? [] : [cell.x]);
        const extra = references.filter(xs => xs.length > existing.length && fits(existing, xs, tolerance));
        const cells = row.recheck(x => starts.has(Math.round(x * 100))
          || extra.some(xs => xs.some(start => Math.abs(start - x) <= tolerance)));
        if (cells && cells.length > row.cells.length) {
          row.cells = cells;
          row.numeric ||= cells.some(cell => isPdfTableValue(cell.text));
        }
      }
    }
    // 表题或脚注也可能以连续数字结尾。先找至少两行实际分列的读数，不能用单行的最大词数定表宽。
    function repeatedWidth(readings: typeof rows) {
      const widths = new Set<number>();
      let width = 0;
      for (const { cells } of readings) {
        if (widths.has(cells.length)) width = Math.max(width, cells.length);
        widths.add(cells.length);
      }
      return width;
    }
    const candidates = rows.filter(row => row.numeric);
    const measured = candidates.filter(row => row.cells.every(cell => cell.x !== undefined));
    const measuredWidth = repeatedWidth(measured);
    let width = measuredWidth || repeatedWidth(candidates);
    // 短表可能只有一行完整读数，甚至各行缺少不同的格。只有独立分列且每个
    // 起点都得到其他读数行佐证时，才采用更宽的表头。二次拆开的词不能充当表头。
    let confirmedHeader: typeof rows[number] | undefined;
    for (const row of rows) {
      if (row.recheck || row.cells.length <= Math.max(1, width)
        || row.cells.some(cell => cell.x === undefined)) continue;
      const xs = row.cells.map(cell => cell.x!);
      const covered = new Set<number>();
      for (const other of rows) {
        if (other === row || !other.cells.some(cell => isPdfTableValue(cell.text))
          || other.cells.some(cell => cell.x === undefined)) continue;
        const tolerance = Math.min(row.line.size, other.line.size) * 0.2;
        const indices: number[] = [];
        if (!fits(other.cells.map(cell => cell.x!), xs, tolerance, indices)) continue;
        for (const index of indices) covered.add(index);
        if (covered.size === xs.length) break;
      }
      if (covered.size === xs.length) {
        width = xs.length;
        confirmedHeader = row;
      }
    }
    if (width < 2) return;
    const full = (confirmedHeader || measuredWidth ? measured : candidates).filter(row => row.cells.length === width);
    if (confirmedHeader && !full.includes(confirmedHeader)) full.push(confirmedHeader);
    // 由至少两条完整行确认列数和边界。若表头恰好分列，还可直接取出正文片段内的起点。
    const anchors = Array.from({ length: width }, (_, index) => ({ index, min: Infinity, max: -Infinity, hits: 0 }));
    let right = -Infinity;
    for (const { line, cells } of full) {
      right = Math.max(right, line.right);
      cells.forEach(({ x }, i) => {
        if (x === undefined) return;
        anchors[i].hits++;
        anchors[i].min = Math.min(anchors[i].min, x);
        anchors[i].max = Math.max(anchors[i].max, x);
      });
    }
    const header = rows[0];
    if (!header.numeric && header.cells.length === width && header.cells.every(({ x }, i) => x !== undefined
      && (!anchors[i].hits || (x >= anchors[i].min - header.line.size * 0.2 && x <= anchors[i].max + header.line.size * 0.2)))) {
      for (const [i, { x }] of header.cells.entries()) {
        if (x !== undefined && !anchors[i].hits) anchors[i].min = anchors[i].max = x;
      }
    }
    const known = anchors.filter(a => confirmedHeader || a.hits >= 2 || (!a.hits && Number.isFinite(a.min)));
    // 有文字标记的完整行也需要保留行界。只给各列起点均经实际位置核对的完整行加分隔。
    if (known.length === width) {
      // 文字层合并的多列会让表宽偏小。至少两行独立测得同样列数，才限制其他表向这里扩展。
      const fixed = full.filter(({ line }) => measurements.get(line)?.cells.length === width).length >= 2;
      // 独立对齐的表头和纯文字行也属于表格，但不据此拆词或改写原有间隔。
      // 它们可能在页边跨页重复，不能按页眉、页脚清除。
      for (const { line, cells } of rows) {
        const tolerance = line.size * 0.2;
        if (cells.length === width && cells.every(({ x }, i) => x !== undefined
          && x >= anchors[i].max - tolerance && x <= anchors[i].min + tolerance)) {
          line.tableRow = true;
          const measurement = measurements.get(line);
          if (fixed && measurement?.cells.length === width) measurement.confirmedWidth = true;
        }
      }
      for (const { line, cells } of full) {
        if ((found.get(line)?.width ?? 0) <= width
          && cells.every(({ x }, i) => x !== undefined && anchors[i].max - anchors[i].min <= line.size * 0.2)) {
          found.set(line, { width, text: cells.map(cell => cell.text).join('\t') });
        }
      }
    }
    for (const { line, cells } of rows) {
      if (cells.length >= width || (found.get(line)?.width ?? 0) > width) continue;
      const tolerance = line.size * 0.2;
      if (line.x < anchors[0].min - tolerance || line.x > right + tolerance) continue;
      const filled: string[] = [];
      let next = 0;
      for (const { text, x } of cells) {
        if (x !== undefined) {
          while (known[next]?.max < x - tolerance) next++;
          const anchor = known[next];
          let column: number | undefined;
          if (anchor && anchor.min >= x - tolerance && anchor.max <= x + tolerance) {
            column = anchor.index;
            next++;
          } else if (next > 0 && (anchor?.index ?? width) === known[next - 1].index + 2
            && (!anchor || x < anchor.min - tolerance) && x <= right) {
            // 两个已知位置之间只缺一列，稀疏行从这里开始时也能定位，不假设列宽相等。
            column = known[next - 1].index + 1;
          } else break;
          if (column < filled.length) break;
          while (filled.length < column) filled.push('');
        }
        filled.push(text);
      }
      if (filled.length <= width && (filled.length > cells.length || known.length === width)
        && filled.filter(Boolean).length === cells.length) {
        found.set(line, { width, text: filled.join('\t') });
      }
    }
  }
  for (const [index, line] of lines.entries()) {
    const tokens = [...line.text.matchAll(/\S+/g)];
    const numeric = tokens.length > 1 && tokens.slice(1).every(([text]) => isPdfTableValue(text));
    const words = wordsForLine(line);
    // 非数值标记也可能同前一格一起被合为一个片段。按同一页的实测位置保留稀疏行。
    const candidate = numeric || !!line.columns || tokens.length === 1
      || (words?.length ?? 0) > 1 || tokens.some(([text]) => isPdfTableValue(text));
    if (!candidate && rows.length) {
      flush();
      rows.length = 0;
    }
    if (candidate) {
      const positions = new Map(line.columns?.map(column => [column.start, column.x]));
      positions.set(0, line.x);
      let pending = false;
      const primary = matchDrawnWords(line, tokens, positions, words, () => { pending = true; return false; });
      const measuredWords = pending ? matchDrawnWords(line, tokens, positions, words, () => true) : primary;
      if (measuredWords?.length && measuredWords.every(cell => cell.right !== undefined && cell.right > cell.x)) {
        measurements.set(line, { cells: measuredWords, separated: measuredWords.length === tokens.length,
          reading: measuredWords.some(cell => isPdfTableValue(cell.text)) });
      }
      if (rows.length && !nearbyMeasuredRows(lines, index, measurements)) {
        flush();
        rows.length = 0;
      }
      const cells = primary ?? tokens.map(token => ({ text: token[0], x: positions.get(token.index) }));
      // ND 等非数值标记也是单元格，按独立绘制的起点核对，不维护缺值符号的穷举表。
      const positioned = cells.length > 1 && cells.every(cell => cell.x !== undefined);
      const measured = positioned && cells.some(cell => isPdfTableValue(cell.text));
      // 文字表头可以划定范围，避免把各占左右半边的两条缺项行误认作相邻两张表。
      // 是否可据此分列仍由整组读数核实，不把文字标题本身计为读数。
      if (measured || (positioned && !pending)) {
        const xs = cells.map(cell => cell.x!);
        const tolerance = line.size * 0.2;
        // 下一张表可能也只有表头有独立起点，不能等到它的读数已经分开才换表。
        const nextHeader = !pending && rows.some(row => row.numeric || row.recheck);
        const previous = rows.at(-1);
        // 跨过列界的一整段表题不是单元格。表题可能恰好从上一张表的中间列开始。
        const caption = previous && !previous.recheck && !previous.line.columns && previous.cells[1]?.x === undefined
          && !isPdfTableValue(previous.line.text) && /\p{L}/u.test(previous.line.text)
          && Math.abs(previous.line.x - xs[0]) <= tolerance && previous.line.right > xs[1];
        const different = !fits(xs, grid, tolerance) && !fits(grid, xs, tolerance);
        const restart = nextHeader && (caption || narrowerTable(index, cells, xs, tolerance));
        if (grid.length && (restart || (different
          && (nextHeader || confirmed || xs[0] > grid.at(-1)! + tolerance || xs.at(-1)! < grid[0] - tolerance)))) {
          if (caption) {
            rows.pop();
            found.set(previous.line, { width: 1, text: previous.line.text });
          }
          // 新表也可能以缺项行开头。只带回连续且仅能落在新表坐标上的行。
          let split = rows.length;
          while (split && !restart) {
            const previous = rows[split - 1].cells;
            if (previous.some(cell => cell.x === undefined)) break;
            const points = previous.map(cell => cell.x!);
            if (!fits(points, xs, tolerance) || fits(points, grid, tolerance)) break;
            split--;
          }
          const prefix = rows.splice(split);
          flush();
          rows.length = 0;
          for (const item of prefix) rows.push(item);
        }
        if (xs.length > grid.length) {
          grid = xs;
          confirmed = false;
        } else if (xs.length === grid.length && fits(xs, grid, tolerance)) confirmed = true;
      }
      rows.push({ line, numeric: numeric || measured, cells,
        recheck: pending ? starts => matchDrawnWords(line, tokens, positions, words, starts) : undefined });
    }
  }
  flush();
  // 续页可能先出现若干缺项行。它们须逐格按序落在上一页的列中，且与完整行连续。
  // 只有本页首个完整行才可触发复核，仍须有另一完整行佐证，不能借用列位跨过正文。
  if (previous) {
    const { edges, size, view } = previous;
    const tolerance = Math.min(1.001, size * 0.125);
    let started = false;
    for (const [i, line] of lines.entries()) {
      const row = measurements.get(line);
      const margin = !started && inPageMargin(line, view);
      if (!row?.reading || line.size !== size || row.cells.length > edges.length) {
        if (margin) continue;
        break;
      }
      if (started && !nearbyMeasuredRows(lines, i, measurements)) break;
      let next = 0;
      const aligned = row.cells.every(cell => {
        while (next < edges.length) {
          const edge = edges[next++];
          if (Math.abs(cell.x - edge.x) <= tolerance || Math.abs(cell.right! - edge.right) <= tolerance
            || Math.abs(cell.x + cell.right! - edge.x - edge.right) <= 2 * tolerance) return true;
        }
        return false;
      });
      // 数表本身也能进入页边，仍让其中的完整行接受当页的第二次核实。
      if (aligned && row.cells.length === edges.length) row.continued = true;
      if (margin) continue;
      if (!aligned || row.continued) break;
      started = true;
    }
  }
  alignByWidth(lines, measurements, found);
  // 页边的单位、列名和标记可连续占多行。独立绘制的每格与相邻行的不同列逐一重叠时，
  // 只保留这一行，不采用这些坐标重排或补空列。孤立文字需要有已确认的数表作为参照。
  for (const [i, line] of lines.entries()) {
    const row = measurements.get(line);
    if (!row || found.has(line) || line.tableRow || (row.cells.length === 1 && row.reading)) continue;
    for (const j of [i - 1, i + 1]) {
      const neighbor = lines[j];
      const reference = measurements.get(neighbor);
      if (!reference || reference.cells.length < 2 || !nearbyMeasuredRows(lines, Math.max(i, j), measurements)) continue;
      if (row.cells.length === 1 && !(reference.reading && found.has(neighbor))) continue;
      let column = 0;
      if (row.cells.every(cell => {
        while (column < reference.cells.length && reference.cells[column].right! <= cell.x) column++;
        return column < reference.cells.length && cell.right! > reference.cells[column++].x;
      })) line.tableRow = true;
    }
  }
  return measurements;
}

/** 只对连续且至少两行完整对齐的列恢复空位。按原坐标向右匹配，不猜测单元格的值。 */
function collectEmptyColumns(lines: Run[], direction: 1 | -1, found: Map<Run, AlignedRow>): void {
  const tableRow = (row: Run) => row.text.includes('\t') || /\s[+\u2212-]?[.,]?\d/.test(row.text);
  let start = 0;
  while (start < lines.length) {
    const grid = lines[start].columns;
    if (!grid) {
      start++;
      continue;
    }
    let full = 1;
    let hasColumns = tableRow(lines[start]);
    let end = start + 1;
    const sparse = new Map<Run, string>();
    for (; end < lines.length; end++) {
      const row = lines[end];
      if (!neighboringTableRow(lines, end, direction)) break;
      const positions = row.columns ?? [{ x: row.x, start: 0 }];
      if (positions.length > grid.length) break;
      const aligned: string[] = [];
      let covered = false;
      const tolerance = row.size * 0.2;
      for (const [i, { x, start, previousRight }] of positions.entries()) {
        while (aligned.length < grid.length && x > grid[aligned.length].x + tolerance) {
          // 上一个文字片段可能已包含多个单元格，覆盖了列起点的部分不能再推断为空列。
          if (previousRight !== undefined && previousRight > grid[aligned.length].x) covered = true;
          aligned.push('');
        }
        if (aligned.length === grid.length || Math.abs(x - grid[aligned.length].x) > tolerance) break;
        aligned.push(row.text.slice(start, positions[i + 1]?.start).trim());
      }
      if (aligned.filter(Boolean).length !== positions.length) break;
      if (positions.length === grid.length) {
        full++;
        hasColumns ||= tableRow(row);
      }
      else if (!covered && aligned.length > positions.length) sparse.set(row, aligned.join('\t'));
    }
    // 列表也是悬挂对齐。至少一条完整行有明确列距或读数，才把起点之间的间隔当作空列。
    if (full >= 2 && hasColumns) {
      for (const [row, text] of sparse) {
        const prior = found.get(row);
        if (!prior || prior.width < grid.length) found.set(row, { width: grid.length, text });
        else if (prior.width === grid.length && prior.text !== text) prior.text = row.text;
      }
    }
    start = end;
  }
}

export function readPdfPage(
  page: Pick<PDFPageProxy, 'pageNumber' | 'view' | 'rotate'>,
  items: PdfTextItem[],
  drawn?: Map<number, PdfWord[]>,
  continuation?: PdfTableContinuation,
  fractions?: FractionPositions,
): Line[] {
  const raw = compact(items, fractions?.styles);
  const lines = separateColumnFlows(layoutLines(raw, fractions));
  const aligned = new Map<Run, AlignedRow>();
  const view = page.view;
  const prior = !page.rotate && continuation?.last?.view.every((v, i) => v === view[i]) ? continuation.last : undefined;
  const measurements = collectTableColumns(lines, aligned, drawn, prior);
  for (const [row, { text }] of aligned) row.text = text;
  const [x0, y0, x1, y1] = page.view;
  const width = x1 - x0;
  const height = y1 - y0;
  if (continuation) {
    continuation.last = undefined;
    // 只跨相邻、未旋转、同尺寸页。空页、正文和另一张表都截断原表的关联。
    for (let i = lines.length - 1; i >= 0 && !page.rotate; i--) {
      const line = lines[i], row = measurements.get(line);
      const columns = aligned.get(line)?.width;
      if (row?.reading && columns && columns > 1 && row.cells.length === columns) {
        continuation.last = { size: line.size, view, edges: row.cells.map(cell => ({ x: cell.x, right: cell.right! })) };
        break;
      }
      if (!columns && !line.tableRow && !inPageMargin(line, view)) break;
    }
  }
  return lines.map(({ text, x, right, y, size }, index) => {
    if (!text.startsWith('\t')) text = text.trim();
    const prev = lines[index - 1];
    // 第一列有值、后面全空时没有可写的前导制表符，仍不能把该行并入上下文。
    const paragraph = !!prev && (y > prev.y + size || prev.y - y > 1.7 * Math.max(prev.size, size)
      // 从同高的右栏回到左栏表头，上一段不能接在表头前。普通示意图不据此分段。
      || (sameBaseline(prev, lines[index]) && ((right < prev.x && aligned.has(lines[index + 1])) || x > prev.right))
      || (aligned.has(lines[index]) && !text.includes('\t')) || (aligned.has(prev) && !prev.text.includes('\t')));
    const line = { text, paragraph };
    const h = (y - y0) / height;
    if (page.rotate || !inPageMargin(lines[index], view) || width <= 0
      // 稀疏行只有首列时没有制表符，已由上下行核实的格子仍属于表格。
      || lines[index].tableRow || aligned.has(lines[index]) || text.includes('\t') || text.length > 40) return line;
    // 正常行距的正文即便进入页边范围，也不能仅凭重复或编号删除。
    const nearby = (other: Run) => Math.abs(y - other.y) <= 1.5 * size && x < other.right && right > other.x;
    if ([prev, lines[index + 1]].some(other => other && (nearby(other) || other.fractionParts?.some(nearby)))) return line;
    // 仅比对页边同一位置的候选。页码允许期刊起始页不是 1，但必须随页同步递增。
    const position = Math.round(h * 100) + ':' + Math.round((x + right - 2 * x0) / width * 25);
    if (/^\d{1,5}$/.test(text)) {
      return { ...line, margin: position + ':#' + (Number(text) - page.pageNumber), pageNumber: true };
    }
    if (/\p{L}{2}/u.test(text)) return { ...line, margin: position + ':' + text };
    return line;
  });
}

export function joinPdfPages(pages: Line[][]): string {
  const counts = new Map<string, number>();
  for (const lines of pages) {
    const candidates = new Set(lines.map(line => line.margin));
    for (const key of candidates) if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  // 每页使用换页符结束。单页也有明确的边界，清洗时无需再按文本猜页眉和页码。
  return pages.map(lines => lines
    .filter(line => !line.margin || (counts.get(line.margin) ?? 0) < (line.pageNumber ? 2 : 3))
    .map(line => (line.paragraph ? '\n' : '') + line.text)
    .join('\n') + '\f').join('\n');
}
