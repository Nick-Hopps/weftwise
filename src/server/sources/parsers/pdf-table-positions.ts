import type { OPS, PDFPageProxy } from 'pdfjs-dist';
import { inTablePositionRange, isPdfTableValue, neighboringTableRow, sameBaseline, type PdfTextItem } from './pdf-layout';

export interface PdfWord { x: number; text: string; right?: number; adjusted?: boolean; tracked?: Map<number, number> }

/** 文字层把同字号的多格压进一个片段时，原始绘制操作仍可能有独立的文字起点。 */
export function needsTablePositions(items: PdfTextItem[]): boolean {
  const rows: { y: number; size: number; columns: boolean; reading: boolean }[] = [];
  let previousSingle = false;
  for (const { str, transform, height } of items) {
    if (!height || !str.trim()) continue;
    const cells = str.trim().split(/\s+/);
    const count = cells.length;
    // 文字层也可能把缺值标记与数字连成一个词。只触发位置核对，不在此处拆开行名。
    const columns = count > 1 || /\p{L}\p{N}|\p{N}\p{L}/u.test(str);
    const reading = cells.some(isPdfTableValue) || /\p{L}\p{N}/u.test(str);
    const y = transform[5];
    const prior = rows.at(-1);
    // 正字距 Tc 还可能把孤立短行的字形拆为单字，甚至每个字形都单独成段。
    // 只触发原始指令核对，不能据此合词或决定列界。
    const continued = prior && sameBaseline(prior, { y, size: height });
    const single = cells.some(cell => /^\S$/u.test(cell));
    if ((count > 1 && single) || (continued && (single || previousSingle))) return true;
    // 局部字偶调整可能只在数字中段产生一个空格。普通整行多列读数仍待相邻行佐证。
    if (reading && count > 1 && (count === 2 || !cells.every(isPdfTableValue))) return true;
    previousSingle = single;
    if (continued) {
      prior.size = Math.max(prior.size, height);
      // 等列数的独立片段也可能靠右端或中心对齐，左起点不足以核对表头。
      prior.columns = true;
      prior.reading ||= reading;
    } else rows.push({ y, size: height, columns, reading });
  }
  // 可能所有读数行都没有空格，只有表头还有列界。只要求邻近行中有读数，
  // 不能要求仍有列界和含有读数必须发生在同一行。实际拆分须另行核对绘制位置。
  // 按物理相邻行判断。上一段的数字（含页码）不能把下一段的文字表头排除在外。
  let first = 0, hasReading = false, checkColumns = false;
  for (const [index, row] of rows.entries()) {
    const previous = rows[index - 1];
    if (previous && !neighboringTableRow(rows, index) && !inTablePositionRange(previous, row)) {
      first = index;
      hasReading = false;
      checkColumns = false;
    }
    // 紧凑数表可能每行都没有词界，分散在多行的单格读数仍会提供独立起点。
    // 相邻数值仅触发补查。是否分列仍须与本行字形和其他行的实际位置相符。
    if (hasReading && row.reading) return true;
    hasReading ||= row.reading;
    checkColumns ||= row.columns;
    if (index > first && hasReading && checkColumns) return true;
  }
  return false;
}

type Horizontal = { x: number; y: number; sx: number; sy: number };
const identity: Horizontal = { x: 0, y: 0, sx: 1, sy: 1 };

/** 仅合成水平、正向的平移与缩放。旋转、倾斜、反射等都不作为补查依据。 */
function compose(parent: Horizontal | undefined, matrix: ArrayLike<number>): Horizontal | undefined {
  const [a, b, c, d, x, y] = Array.from(matrix);
  if (!parent || b !== 0 || c !== 0 || !(a > 0 && d > 0)) return;
  return { x: parent.x + x * parent.sx, y: parent.y + y * parent.sy, sx: a * parent.sx, sy: d * parent.sy };
}

interface TextState {
  frame: Horizontal | undefined;
  size: number;
  leading: number;
  rise: number;
  spacing: number;
  spaceWidth: number;
  horizontal: number;
}

type Glyph = { unicode: string; width: number; isSpace?: boolean };

export function readTablePositions(
  { fnArray, argsArray }: Awaited<ReturnType<PDFPageProxy['getOperatorList']>>, ops: typeof OPS,
): Map<number, PdfWord[]> {
  const words = new Map<number, PdfWord[]>();
  const sizes = new Map<number, number>();
  let row: { y: number; size: number } | undefined;
  let state: TextState = { frame: identity, size: 0, leading: 0, rise: 0, spacing: 0, spaceWidth: 0, horizontal: 1 };
  const stack: TextState[] = [];
  // Tj 只推进当前文字位置。Td、TD、T* 始终相对文字行矩阵移动，与上次画出的字宽无关。
  let line: Horizontal | undefined;
  let word: PdfWord | undefined;
  let cursor = 0, adjustment = 0, tracked = false;
  function position(origin: Horizontal | undefined) {
    line = origin;
    cursor = origin?.x ?? 0;
    adjustment = 0;
    word = undefined;
    tracked = false;
  }
  for (let i = 0; i < fnArray.length; i++) {
    const op = fnArray[i];
    const args = argsArray[i];
    if (op === ops.save || op === ops.paintFormXObjectBegin) {
      stack.push({ ...state });
      if (op === ops.paintFormXObjectBegin) {
        state.frame = args?.[0] ? compose(state.frame, args[0]) : state.frame;
        position(undefined);
      }
    } else if (op === ops.restore || op === ops.paintFormXObjectEnd) {
      state = stack.pop() ?? { ...state, frame: undefined };
      position(undefined);
    } else if (op === ops.transform) {
      state.frame = compose(state.frame, args.length === 1 ? args[0] : args);
      position(undefined);
    } else if (op === ops.setFont) {
      state.size = Math.abs(args[1]);
    } else if (op === ops.setLeading) {
      state.leading = args[0];
    } else if (op === ops.setTextRise) {
      state.rise = args[0];
    } else if (op === ops.setCharSpacing) {
      state.spacing = args[0];
    } else if (op === ops.setWordSpacing) {
      state.spaceWidth = args[0];
    } else if (op === ops.setHScale) {
      state.horizontal = args[0] / 100;
    } else if (op === ops.beginText) {
      position(state.frame);
    } else if (op === ops.endText) {
      position(undefined);
    } else if (op === ops.setTextMatrix) {
      position(compose(state.frame, args.length === 1 ? args[0] : args));
    } else if (op === ops.moveText || op === ops.setLeadingMoveText || op === ops.nextLine) {
      if (op === ops.setLeadingMoveText) state.leading = -args[1];
      if (!line) continue;
      const dx = op === ops.nextLine ? 0 : args[0];
      const dy = op === ops.nextLine ? -state.leading : args[1];
      position({ ...line, x: line.x + dx * line.sx, y: line.y + dy * line.sy });
    } else if (op === ops.showText && line && Array.isArray(args[0])) {
      const y = line.y + state.rise * line.sy;
      const height = state.size * line.sy;
      const scale = line.sx * state.horizontal;
      if (!Number.isFinite(cursor) || !Number.isFinite(y) || !(height > 0 && scale > 0)) continue;
      // Tj 可分次绘制同一个词。TJ 数组内的位移也能定位下一列，但要等到下一个字形，
      // 按净位移排除微小字距。还要记录字面空格后的第一个可见字形，才能逐词核对混排的行。
      // 候选位置仍须与文字层和其他行相互印证。
      for (const glyph of args[0] as (Glyph | number)[]) {
        if (typeof glyph === 'number') {
          adjustment -= glyph;
          cursor -= glyph * state.size / 1000 * scale;
          continue;
        }
        if (!glyph || typeof glyph.unicode !== 'string') {
          position(undefined);
          break;
        }
        // 正字距叠加很小的 TJ 字偶调整时，按去掉 Tc 后的实际净位移核对。
        // 位移本身达到词间距时保留独立起点，不能把整段短语当作一个加宽的词。
        const extraSpace = adjustment * state.size * scale / 1000;
        const spaced = tracked && extraSpace > 0.1 * height;
        const literalSpace = !!word && /\s/.test(word.text.slice(-1));
        const internal = word?.right !== undefined && cursor - word.right > 0.01 && !!glyph.unicode.trim()
          && (adjustment > 1 || literalSpace);
        // 较小的位移既可能是字偶细调，也可能是列界。保留候选起点供其他行复核，
        // 下标 0 表示该起点本身也受前一个字形的 Tc 影响，不能凭文字层空白断词。
        const joined = internal && tracked && !spaced && !literalSpace;
        if (internal) word = undefined;
        adjustment = 0;
        if (!word && glyph.unicode.trim()) {
          if (!row || !sameBaseline(row, { y, size: height })) row = { y, size: height };
          else row.size = Math.max(row.size, height);
          sizes.set(row.y, row.size);
          if (!words.has(row.y)) words.set(row.y, []);
          word = { x: cursor, text: '', ...(internal && !spaced && { adjusted: true }) };
          if (joined) word.tracked = new Map([[0, cursor]]);
          words.get(row.y)!.push(word);
        }
        // Tj 之间允许改变字距。当前起点由上一个字形之后的 Tc 决定。
        if (word?.text && tracked && glyph.unicode.trim()) {
          (word.tracked ??= new Map()).set(word.text.length, cursor);
        }
        tracked = state.spacing > 0;
        cursor += (glyph.width * state.size / 1000 + state.spacing + (glyph.isSpace ? state.spaceWidth : 0)) * scale;
        if (word) {
          word.text += glyph.unicode;
          // Tc 决定下一个字形的起点。末字形之后的间距不算入本格的宽度。
          if (glyph.unicode.trim()) word.right = cursor - state.spacing * scale;
        }
      }
    }
  }
  // TJ 的正字距也会出现在普通短语中。保留读数两侧的候选起点，不要求行名和缺值有数字。
  // 连续多个非数值单元格需与整行列头的坐标相互印证，不能只凭两行相似的短语拆开名称。
  const starts = new Set<number>();
  const previous = new Map<number, {
    xs: number[]; y: number; size: number; numeric: boolean; independent: boolean; reference?: number[];
  }>();
  for (const [y, entries] of words) {
    if (entries.length < 2) continue;
    const readings = entries.map(word => isPdfTableValue(word.text.trimEnd()) && /\p{N}/u.test(word.text));
    const xs = entries.map(word => Math.round(word.x * 100));
    const literal = entries.every((word, i) => !i || (word.adjusted && /\s/.test(entries[i - 1].text.slice(-1))));
    // 同一行内的普通空格不足以把表题当成数据。前后等宽的列可以佐证行名和字面空格，
    // 允许中间有缺项行，按与分列相同的 0.2 倍字号核实整行起点。
    const size = sizes.get(y)!;
    const numeric = readings.some(Boolean);
    // 与行内明确列距使用同一界限。普通词间距不足以把多词的模型名当成若干列。
    const independent = literal || !numeric || readings.every(Boolean) || entries.every((word, i) => !i || !word.adjusted ||
      word.x - (entries[i - 1].right ?? word.x) >= 0.7 * size);
    const prior = previous.get(xs.length);
    // 有独立列位、文字表头或字面空格时，整行起点允许微小偏移。保留最初的参照，
    // 防止每一行都向上一行借容差而逐步漂移。两行相似的混合短语不能互为表头。
    let reference: number[] | undefined;
    if (prior && (numeric || prior.numeric) && inTablePositionRange(prior, { y, size })
      && (independent || prior.independent || prior.reference)) {
      const baseline = prior.reference ?? prior.xs;
      if (xs.every((x, i) => Math.abs(baseline[i] - x) <= 20 * Math.min(prior.size, size))) {
        reference = baseline;
        for (const x of xs) starts.add(x);
        for (const x of prior.xs) starts.add(x);
      }
    }
    previous.set(xs.length, { xs, y, size, numeric, independent, reference });
    if (!numeric || reference || (literal && !readings.every(Boolean))) continue;
    for (const [i, x] of xs.entries()) {
      if (readings[i] || readings[i - 1] || readings[i + 1]) starts.add(x);
    }
  }
  for (const entries of words.values()) {
    let count = 0;
    for (const word of entries) {
      const prev = entries[count - 1];
      if (word.adjusted && prev && !(starts.has(Math.round(prev.x * 100)) && starts.has(Math.round(word.x * 100)))) {
        // 回退成短语也要保留字面空格后首字的坐标，才能核实词内的 Tc 排版空白。
        if (/\s/.test(prev.text.slice(-1))) (prev.tracked ??= new Map()).set(prev.text.length, word.x);
        if (word.tracked) for (const [i, x] of word.tracked) {
          (prev.tracked ??= new Map()).set(prev.text.length + i, x);
        }
        prev.text += word.text;
        prev.right = word.right;
      } else entries[count++] = word;
    }
    entries.length = count;
    for (const word of entries) word.text = word.text.trimEnd();
  }
  return words;
}
