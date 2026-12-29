import { foldPdfCharacters } from './pdf-characters';
import { indexBaselines, type FractionBar, type FractionGraphics } from './pdf-graphics';
import type { PdfWord } from './pdf-table-positions';
import type { PdfTextItem, Run } from './pdf-layout';

const preceding = /[=≈≠≤≥<>±+(\[−-]$/u;
const following = /^[=≈≠≤≥<>]/u;

/** 运算符后抬高分子，或从分母回升到等号。普通段落和同一行的数值不必调取图形指令。 */
export function needsFractionBars(items: PdfTextItem[]): boolean {
  let prior: PdfTextItem | undefined;
  for (const item of items) {
    if (!item.height || !item.str.trim()) continue;
    if (prior && item.transform[5] > prior.transform[5] + 0.2 * Math.min(item.height, prior.height)
      && (preceding.test(prior.str.trimEnd()) || following.test(item.str.trimStart()))) return true;
    prior = item;
  }
  return false;
}

// 简单变量、数字及其上下标不另加括号。复合表达式必须标明分子、分母各自的作用域。
function grouped(text: string) {
  const atom = /^(\p{L}|\d+(?:\.\d+)?)(?:[_^](?:[\p{L}\d]|\{[^{}]+\}))*$/u.exec(text)?.[1];
  // 仍按原字形核对位置。单个连字在交给模型前会展开为多个字母。
  return atom && foldPdfCharacters(atom).length === atom.length ? text : '(' + text + ')';
}

// PDF.js 有时把到下一基线首字的间距算进尾空格。只能用原件中同一字串的末字位置扣除它。
function measured(run: Run, drawn: ReturnType<typeof indexBaselines<PdfWord[]>>): Run {
  const text = run.text.trimEnd();
  if (text === run.text) return run;
  const matches = drawn.at(run.y)?.filter(word => word.text === text && Math.abs(word.x - run.x) < 0.01);
  const right = matches?.length === 1 ? matches[0].right : undefined;
  return right !== undefined && right > run.x && right <= run.right ? { ...run, text, right } : run;
}

function connected(left: string, right: string) {
  if (/^[-–—]{2,}$/u.test(left) || /^[-–—]{2,}$/u.test(right)) return false;
  return /[+±−×·*/÷(=-]$/u.test(left) || /^[+±−×·*/÷)=-]/u.test(right);
}

/** 只排除明确残缺的操作数。每一项单独闭合，不能跨过分数线配对括号或补足二元运算符。 */
function completeTerm(text: string) {
  const opens = '([{（［｛【', closes = ')]}）］｝】';
  const stack: number[] = [];
  let operand = false;
  for (const ch of text) {
    if (opens.includes(ch)) {
      stack.push(opens.indexOf(ch));
      operand = false;
    } else if (closes.includes(ch)) {
      if (!operand || stack.pop() !== closes.indexOf(ch)) return false;
    } else if (/[±+−＋－∓-]/u.test(ch)) {
      operand = false; // 一元符号可以出现在开头或其他操作符后。
    } else if (/[×·⋅*∗/／⁄∕÷=＝≈≠≤≥<>_^]/u.test(ch)) {
      if (!operand) return false;
      operand = false;
    } else if (/[\p{L}\p{N}]/u.test(ch)) operand = true;
  }
  return operand && !stack.length;
}

// 组合表达式与排除同格读数使用相同的最大字间距，按字号换算。
const MAX_TERM_GAP = 0.7;

/** 只读一个紧凑的横排表达式，不在空白处拼接邻列。 */
function expression(runs: Run[], start: number) {
  const first = runs[start];
  if (!first) return;
  let end = start, text = first.text;
  while (end + 1 < runs.length) {
    const prior = runs[end], next = runs[end + 1];
    // 无水平基线的后文（包括零字号字串）不能接到当前项，仍按实际轮廓检查遮挡。
    if (!Number.isFinite(next.y) || Math.abs(next.y - first.y) > 0.07 * first.size) break;
    const gap = (next.x - prior.right) / first.size;
    if (!(gap >= -0.15 && gap < MAX_TERM_GAP && Math.abs(next.size - first.size) < 0.2 * first.size)) return;
    const space = (next.spaceBefore || gap > 0.14) && !/^[)\]]/.test(next.text);
    text += (space ? ' ' : '') + next.text;
    end++;
  }
  // 无运算符相连的读数或词组可能是紧凑表列，PDF.js 也可能已把多格拼成一个片段。
  if (!completeTerm(text)) return;
  const parts = text.trim().split(/\s+/u);
  if (parts.some((part, i) => i > 0 && !connected(parts[i - 1], part))) return;
  return { ...first, text, end, right: runs[end].right };
}

/** 大型求和、求积符号的字形原点可能在顶端。下标贴着符号右端且低于后面的基线才合并。 */
function denominator(runs: Run[], start: number) {
  const sign = runs[start];
  if (!sign || !/^[∑∏]$/u.test(sign.text)) return expression(runs, start);
  const index = runs[start + 1], term = runs[start + 2];
  const size = sign.size;
  if (!term || !/^[\p{L}\d]$/u.test(index.text)
    || !(index.size >= 0.45 * size && index.size <= 0.88 * size
      && Math.abs(index.x - sign.right) < 0.2 * size
      && term.x >= index.right - 0.1 * size && term.x - index.right < 0.65 * size
      && Math.abs(term.size - size) < 0.2 * size
      && sign.y - term.y >= 0.45 * size && sign.y - term.y <= size
      && term.y - index.y > 0.1 * size && term.y - index.y < 0.65 * size)) return;
  const tail = expression(runs, start + 2);
  if (tail) return { ...tail, x: sign.x, text: sign.text + '_' + index.text + ' ' + tail.text };
}

function atOperator(runs: Run[], i: number, bars: FractionBar[], previous?: Run) {
  const prior = runs[i - 1];
  const left = prior && preceding.test(prior.text.trimEnd()) ? prior : undefined;
  // 无前置运算符时只从行首尝试，不能把一行的末几个字符截成分子。
  if (left && runs[i].y <= left.y + 0.2 * left.size) return;
  if (!left && prior && prior.y <= runs[i].y + 0.8 * runs[i].size) return;
  const top = expression(runs, i);
  if (!top) return;
  const bottom = denominator(runs, top.end + 1);
  if (!bottom || Math.abs(top.size - bottom.size) > 0.2 * top.size) return;
  // 原有根式已由排版器还原。不要为了多一层括号使已核实的分块失效。
  if (top.text.startsWith('√') || bottom.text.startsWith('√')) return;

  const after = runs[bottom.end + 1];
  const anchor = left ?? (after && following.test(after.text.trimStart()) ? after : undefined);
  if (!anchor) return;
  const { y, size } = anchor;
  const anchorAt = left ? i - 1 : bottom.end + 1;
  let termAt: number | undefined, linked = false;
  const marker = anchor.text.trim();
  if (left ? /(?:--|\+\+|==)$/u.test(marker) : /^==/u.test(marker)) return;
  // 表格的行标也可以是单独的加减号。独立符号必须在另一边紧邻同一算式中的项。
  if (!/[\p{L}\p{N}]/u.test(anchor.text) && !/[(\[]$/u.test(anchor.text.trimEnd())) {
    if (!/^(?:[=≈≠≤≥<>±+−-]|[<>!]=)$/u.test(marker)) return;
    const term = left ? previous ?? runs[i - 2] : runs[bottom.end + 2];
    if (!term || !/[\p{L}\p{N}]/u.test(term.text) || Math.abs(term.y - y) > 0.07 * size) return;
    if (term === previous) linked = true;
    else termAt = left ? i - 2 : bottom.end + 2;
    const distance = left ? left.x - term.right : term.x - anchor.right;
    if (!(distance >= -0.1 * size && distance < size)) return;
  }
  const x = Math.min(top.x, bottom.x), right = Math.max(top.right, bottom.right);
  const tolerance = 0.17 * Math.min(top.size, bottom.size);
  const gap = left ? x - left.right : anchor.x - right;
  if (!(top.size >= 0.55 * size && top.size <= 1.2 * size && top.y > y + 0.2 * size
    && bottom.y < y - 0.2 * size && top.y - bottom.y < 1.8 * size
    && gap >= -0.1 * size && gap < size && right - x <= 16 * size
    && Math.abs(top.x + top.right - bottom.x - bottom.right) <= 2 * tolerance)) return;

  // 左括号没有紧邻的右括号配对时无法确认边界。
  const last = left?.text.trimEnd().at(-1);
  if ((last === '(' || last === '[') && !(after && after.text.startsWith(last === '(' ? ')' : ']')
    && Math.abs(after.y - y) <= 0.07 * size && after.x >= right - tolerance && after.x - right < size)) return;

  // 横线在运算符的数学轴附近，最长一项与两端吻合。按左端找候选，密集图形不做猜测。
  let lo = 0, hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bars[mid].x < x - tolerance) lo = mid + 1;
    else hi = mid;
  }
  let found: FractionBar | undefined;
  for (let j = lo; j < bars.length && bars[j].x <= x + tolerance; j++) {
    if (j - lo >= 64) return;
    const bar = bars[j];
    if (Math.abs(bar.right - right) > tolerance || bar.thickness > 0.11 * top.size
      || bar.y - y < 0.14 * size || bar.y - y > 0.37 * size
      || top.y - bar.y < 0.16 * top.size || top.y - bar.y > 0.75 * top.size
      || bar.y - bottom.y < 0.65 * bottom.size || bar.y - bottom.y > 1.25 * bottom.size
      || runs[top.end + 1].y >= bar.y) continue;
    if (found) return;
    found = bar;
  }
  if (!found) return;
  return {
    anchorAt, termAt, linked, closingAt: last === '(' || last === '[' ? bottom.end + 1 : undefined,
    end: bottom.end, split: top.end + 1, bar: found, top: top.y, bottom: bottom.y, tolerance,
    run: { x, right, y, size, fraction: true, text: grouped(top.text) + '/' + grouped(bottom.text),
      spaceBefore: !!left && last !== '(' && last !== '[' },
  };
}

export interface FractionPositions extends FractionGraphics {
  words: Map<number, PdfWord[]>;
  styles: Record<string, { ascent: number; descent: number }>;
}

type IndexedRun = Run & { index: number };

type Pair = NonNullable<ReturnType<typeof atOperator>>;

function overprinted(a: Pick<PdfWord, 'x' | 'right'>, b: Pick<PdfWord, 'x' | 'right'>, tolerance: number) {
  if (a.right === undefined || b.right === undefined) return false;
  const overlap = Math.min(a.right, b.right) - Math.max(a.x, b.x);
  return overlap > Math.min(tolerance, (a.right - a.x) / 4, (b.right - b.x) / 4);
}

/** 先逐一核对挂接前的字串，包括脚标。PDF.js 可能把不同基线或互相覆盖的片段并成一个词。
 * 原件位置必须解释整个字串，只允许排版空白有差异，不能用绘图副本补写缺字。 */
function verifiedPieces(
  words: ReturnType<typeof indexBaselines<PdfWord[]>>, run: Run, pair: Pair, covered: FractionGraphics['covered'],
  contextRows?: ReturnType<typeof heightIndex>, scripts?: { from: number; to: number },
) {
  const row = words.at(run.y);
  const { bounds } = run, { tolerance, bar } = pair;
  if (!bounds || !row || row.length > 128) return false;
  if (contextRows && intersectsText(contextRows, bounds.bottom, bounds.top, run.size, other => {
    if (other.run === run || !overprinted(other, bounds, tolerance)) return false;
    // 同一底符的上下脚标共用横坐标。分处两侧且相隔约一个字号时，字体的行边留白仍可能相接。
    if (scripts && other.index >= scripts.from && other.index < scripts.to
      && (run.y - pair.run.y) * (other.run.y - pair.run.y) < 0
      && Math.abs(run.y - other.run.y) >= 0.9 * Math.max(run.size, other.run.size)) return false;
    return true;
  })) return false;
  const pieces = row.filter(word => word.x >= run.x - 0.01 && word.x < run.right - 0.01);
  if (!pieces.length || Math.abs(pieces[0].x - run.x) > 0.01) return false;
  for (let i = 0; i < pieces.length; i++) {
    const word = pieces[i];
    // 取文的尾空格可能延伸到下一项。核对遮挡时只使用这一段实际绘制的字形横向范围。
    if (word.unreliable || word.paintedAt === undefined || word.right === undefined || word.right > run.right + 0.01
      || covered(word.paintedAt, { ...bounds, x: word.x, right: word.right }, bar)
      || (i && (word.x < pieces[i - 1].x || overprinted(pieces[i - 1], word, tolerance)))) return false;
  }
  return pieces.map(word => word.text).join('').replace(/\s/gu, '') === run.text.replace(/\s/gu, '') ? pieces : false;
}

/** 只用于比较另外几行提供的列位。字偶微调本身不分列，单独画出的符号和紧邻读数仍视为一项。 */
function columnParts(row: PdfWord[], size: number) {
  const cells: PdfWord[] = [];
  for (const word of row) {
    for (const part of word.innerParts ?? [word]) {
      const prior = cells.at(-1);
      if (prior?.right !== undefined && /^[+−±-]$/u.test(prior.text) && /^[.,]?\p{N}/u.test(part.text)
        && part.x >= prior.right - 0.01 && part.x - prior.right < MAX_TERM_GAP * size) {
        cells[cells.length - 1] = { x: prior.x, right: part.right, text: prior.text + part.text };
      } else cells.push(part);
      if (cells.length > 128) return;
    }
  }
  return cells;
}

/** 列名和读数内部都可有字距。只额外比较两端列距均大于内部字距的连续范围，不改变取文。
 * 每行至多 128 段。等宽字距不会把一个长标题任意分成两格。 */
function columnSpans(parts: PdfWord[]) {
  const spans = parts.slice();
  const gaps = parts.map((part, i) => i ? part.x - (parts[i - 1].right ?? part.x) : Infinity);
  for (let i = 0; i < parts.length; i++) {
    let inner = 0;
    for (let j = i + 1; j < parts.length; j++) {
      inner = Math.max(inner, gaps[j]);
      if (inner + 0.01 >= gaps[i]) break;
      if (inner + 0.01 < (gaps[j + 1] ?? Infinity) && (i || j + 1 < parts.length)) {
        const text = parts.slice(i, j + 1).map(p => p.text).join('');
        spans.push({ x: parts[i].x, right: parts[j].right, text });
      }
    }
  }
  return spans;
}

/** 文字层可能已经把两格连成一个数。用原始绘制起点检查两行中对齐的列。
 * 有符号数也可能属于算式，另有一行同样的列起点时才把这种情况视为表格。 */
function alignedColumns(
  words: ReturnType<typeof indexBaselines<PdfWord[]>>, { top, bottom, run, tolerance, bar }: Pair,
  scripts: Run[], separators: FractionGraphics['separators'], context: Run[], isTableValue: (text: string) => boolean,
) {
  const high = Math.max(top, ...scripts.map(item => item.y));
  const low = Math.min(bottom, ...scripts.map(item => item.y));
  const left = Math.min(run.x, ...context.map(item => item.x));
  const right = Math.max(run.right, ...context.map(item => item.right), ...scripts.map(item => item.right));
  let lowerRule = -Infinity, upperRule = Infinity;
  for (const other of separators) {
    if (other.bar === bar || other.right <= left || other.x >= right) continue;
    // 第二条横线、拆笔的竖线或邻列中高度不同的分隔线都造成歧义。否决时不要求同轴或连续。
    if (other.top >= low && other.bottom <= high) return true;
    if (!other.horizontal) continue;
    // 查两侧最近一条分组线。分隔线之间可以有任意多行，不能按离本条线的距离截断判断。
    if (other.x >= run.right || other.right <= run.x) continue;
    const y = (other.top + other.bottom) / 2;
    if (y >= top - tolerance) upperRule = Math.min(upperRule, y);
    if (y <= bottom + tolerance) lowerRule = Math.max(lowerRule, y);
  }
  // 从两项的基线逐行向外核对。只有同列读数连续，且分隔线另一侧也有读数才排除候选。
  const continues = (base: number, rule: number, direction: 1 | -1) => {
    if (!Number.isFinite(rule)) return false;
    const maxGap = 2 * (top - bottom);
    const limit = rule + direction * maxGap;
    const baselines: number[] = [];
    let budget = 4096;
    for (const [y, row] of words.between(Math.min(base, limit), Math.max(base, limit))) {
      if (Math.abs(y - base) <= tolerance) continue;
      if ((budget -= row.length) < 0) return true;
      if (row.some(w => overprinted(w, run, tolerance))) baselines.push(y);
    }
    let previous = base;
    for (const y of direction > 0 ? baselines : baselines.reverse()) {
      if (Math.abs(previous - y) > maxGap) return false;
      if ((y - rule) * direction >= 0) return true;
      previous = y;
    }
    return false;
  };
  if (continues(top, upperRule, 1) || continues(bottom, lowerRule, -1)) return true;
  const expand = (entries?: PdfWord[]) => {
    if (!entries || entries.length > 128) return;
    const cells: PdfWord[] = [];
    for (const word of entries) {
      if (cells.length + (word.cells?.length ?? 1) > 128) return;
      if (word.cells) cells.push(...word.cells);
      else cells.push(word);
    }
    return cells;
  };
  const upper = expand(words.at(top)), lower = expand(words.at(bottom));
  if (!upper || !lower || upper.length > 64 || lower.length > 64) return true;
  // 不同列可以采用左对齐、右对齐或居中。表头比数字窄时也可由双方的实际重叠确认。
  type Span = Pick<PdfWord, 'x' | 'right'>;
  const same = (a: Span, b: Span, header = false) => {
    if (Math.abs(a.x - b.x) <= tolerance) return true;
    if (a.right === undefined || b.right === undefined) return false;
    const overlap = Math.min(a.right, b.right) - Math.max(a.x, b.x);
    return Math.abs(a.right - b.right) <= tolerance
      || overlap > (header ? 0 : 0.5 * Math.min(a.right - a.x, b.right - b.x));
  };
  const inside = (word: PdfWord) => word.x >= run.x - tolerance && word.x < run.right;
  const matches = (a: PdfWord[], b: PdfWord[]) =>
    a.filter(x => inside(x) && b.some(y => inside(y) && same(x, y))).sort((x, y) => x.x - y.x);
  const alignedUpper = matches(upper, lower);
  if (!alignedUpper.length) return false;
  for (const cells of [alignedUpper, matches(lower, upper)]) {
    if (cells.some((word, i) => i > 0 && !connected(cells[i - 1].text, word.text))) return true;
  }

  // 两个数据行也可能由 TJ 合词。只有跨行印证时才使用这些更细的范围。
  const a = columnParts(upper, run.size), b = columnParts(lower, run.size);
  if (!a || !b) return true;
  const parts = matches(a, b);
  // 两列已由独立起点印证时保留整格宽度。只有缺少完整列位才用细分片段补查，
  // 否则数字内部的一点字距就会把后续的表头对齐缩到首位数字上。
  const wholeColumns = alignedUpper.length > 1 && alignedUpper.every(cell => completeTerm(cell.text));
  const columns = !wholeColumns && parts.length > 1 && parts.every(cell => completeTerm(cell.text)) ? parts : alignedUpper;

  // 表头的绘制顺序未必与正文一致。一个空单元格也不能消去另一行已有的独立列位。
  // 可能的脚标不必恰好与两行同高。先用实际字宽核对表头，不能让居中的列名被当成跨列标题。
  const others = [...columns.slice(1), ...upper.filter(w => !inside(w)), ...lower.filter(w => !inside(w)), ...scripts];
  const gap = (w: Span) => Math.max(w.x - run.right, run.x - (w.right ?? Infinity));
  const local = others.some(w => gap(w) < 8 * run.size);
  // 包括带正负号的读数。按实际行距核对独立的两格，不把带符号的第二列直接认定为运算项。
  // 有相邻操作数时仍须另一格也落在该列，横跨两列的标题或无关正文不能单独否决分式。
  const spacing = top - bottom;
  // 对齐以两端或中心为准。两行完整读数可另用投影交集核对。
  const repeats = (a: Span, b: Span) => Math.abs(a.x - b.x) <= tolerance
    || (a.right !== undefined && b.right !== undefined && (Math.abs(a.right - b.right) <= tolerance
      || Math.abs(a.x + a.right - b.x - b.right) <= 2 * tolerance));
  // 拆开后不成项的函数括号、除号和变量片段，不能仅凭正文里的小字距拆成数据列。
  const standalone = columns.every(cell => completeTerm(cell.text));
  // 先按上下两项核实列范围。异宽读数可以左对齐、右对齐或居中，列名可独立选择对齐方式。
  const firstRow = columnSpans(a).filter(cell => completeTerm(cell.text));
  const secondRow = columnSpans(b).filter(cell => completeTerm(cell.text));
  const dataColumns: { x: number; right: number; local: boolean }[] = [];
  if (firstRow.length > 1 && secondRow.length > 1) {
    for (const u of firstRow) for (const v of secondRow) {
      if (u.right === undefined || v.right === undefined) continue;
      // 小数点对齐时两端和中心均可不同。只对完整读数接受较短者过半的投影相交，
      // 后面仍须由另一列和两个独立标题共同印证。
      if (!repeats(u, v) && !(isTableValue(u.text) && isTableValue(v.text) && same(u, v))) continue;
      if (dataColumns.length >= 256) return true;
      dataColumns.push({ x: Math.min(u.x, v.x), right: Math.max(u.right, v.right), local: inside(u) && inside(v) });
    }
  }
  const confirmsColumns = (headings: PdfWord[]) => {
    if (dataColumns.length < 2) return false;
    const spans = columnSpans(headings);
    // 列外行标与首列的间隔可能和列名内部字距相同。保留整行复核，同时只对
    // 数据列上方的连续片段再核对一次。仍须有比内部字距更大的列间隔。
    const local = headings.filter(h => (h.right ?? h.x) > run.x && h.x < run.right);
    if (local.length > 2 && local.length < headings.length) {
      spans.push(...columnSpans(local).slice(local.length));
    }
    // 宽标题可以向列外延伸。两格对齐方式不同时，只检查数据列范围内是否还混入其他片段，
    // 不让左侧行标或右侧的空列遮掉真正的标题。窄标题仍可由各自的列范围核实。
    const contains = (cell: Span, part: Span, margin = 0) => cell.x - margin <= part.x
      && cell.right !== undefined && part.right !== undefined && part.right <= cell.right + margin;
    type Column = typeof dataColumns[number];
    const covers = (heading: Span, col: Column) => heading.right !== undefined
      && Math.min(heading.right, col.right) - Math.max(heading.x, col.x) > (heading.right - heading.x) / 2;
    const pairs: { heading: Span; col: Column; axis: string; offset: number }[] = [];
    for (const axis of ['left', 'right', 'center'] as const) {
      const position = (cell: Span) => axis === 'left' ? cell.x : cell.right === undefined ? NaN
        : axis === 'right' ? cell.right : (cell.x + cell.right) / 2;
      for (const heading of spans) for (const col of dataColumns) {
        const offset = position(heading) - position(col);
        // 两格标题可各自留白。短列名靠在宽列边缘时不一定经过整列中心，
        // 此处只保留与数据列明显相交的候选，后续仍要同时核实两列的标题和读数。
        if (!(Math.abs(offset) <= tolerance || (axis === 'center' && same(heading, col)))) continue;
        if (pairs.length >= 256) return true;
        for (const p of pairs) {
          if (!(col.local || p.col.local) || p.col === col || p.heading === heading
            || overprinted(p.col, col, tolerance) || overprinted(p.heading, heading, tolerance)) continue;
          const shifted = Math.abs(offset) > tolerance || Math.abs(p.offset) > tolerance;
          if (shifted) {
            // 同样的留白可由两列中心间距印证。不同留白须能完整解释标题。
            if (axis !== 'center' || p.axis !== 'center') continue;
            if (Math.abs(offset - p.offset) <= tolerance) return true;
            if (headings.every(h => contains(heading, h) || contains(p.heading, h))) return true;
            // 有其他文字时，两列还须各自覆盖对应标题的过半范围，排除碰巧相交的正文。
            if (!covers(heading, col) || !covers(p.heading, p.col)) continue;
          } else if (axis === p.axis || (contains(col, heading, tolerance) && contains(p.col, p.heading, tolerance))) {
            return true;
          }
          if (headings.every(h => contains(heading, h) || contains(p.heading, h)
            || (h.right ?? Infinity) <= Math.min(col.x, p.col.x)
            || h.x >= Math.max(col.right, p.col.right))) return true;
        }
        pairs.push({ col, heading, axis, offset });
      }
    }
    return false;
  };
  // 单列连续数值有时只有一条分隔线。N/A 既可能表示缺值，也可能是公式，须有别行读数佐证。
  // 会计负数、带脚注的缺值等也可构成连续同列。除已有读数外，只有短小且
  // 端点或中心对齐的整格可补作旁证，不能拿与分式碰巧重叠的正文来判断。
  const inColumn = (span: Span, text: string) => {
    if (!text || !same(span, run)) return false;
    // 会计读数可带括号、币种和分组符。仅在查找连续读数时解开外层标记，
    // 由数表的读数规则核对内部，不用短标签的字宽限制长金额。
    // 符号、币种、正负号和括号可以互换次序。只在其后确有数字时略过这一段。
    const number = text.replace(/^[^\p{L}\p{N}]*(?:\p{L}{1,3}[^\p{L}\p{N}]*)?(?=\p{N})/u, '');
    if (isTableValue(number)) return true;
    return span.right !== undefined && span.right - span.x <= 4 * run.size && repeats(span, run)
      && !/[。！？，,;；:：]/u.test(text);
  };
  const hasValue = (row: PdfWord[]) => {
    // 缺值可以宽于读数。先看同格的完整范围，不能按数字宽度预先裁掉首尾字形。
    const cells = row.slice().sort((a, b) => a.x - b.x);
    for (const [i, cell] of cells.entries()) {
      if (cell.x > run.right + tolerance) break;
      let text = cell.text.replace(/\s/gu, ''), right = cell.right;
      if (inColumn(cell, text)) return true;
      // 只额外核对短记号的紧邻字串。普通长句和数值不跨间隔拼成新的表格内容。
      for (let j = i + 1; text.length < 12 && j < cells.length; j++) {
        const next = cells[j];
        if (right === undefined || next.x - right >= MAX_TERM_GAP * run.size) break;
        text += next.text.replace(/\s/gu, '');
        right = next.right;
        if (inColumn({ x: cell.x, right }, text)) return true;
      }
    }
    return false;
  };
  const values = hasValue(upper) && hasValue(lower);
  const adjacent: number[] = [];
  const compactRows: { first: Span; second: Span; y: number }[] = [];
  const nearby: { y: number; cells: PdfWord[] }[] = [];
  for (const [y, entries] of words.between(run.y - 8 * run.size, run.y + 8 * run.size)) {
    if (y <= top + tolerance && y >= bottom - tolerance) continue;
    while (nearby.length && y - nearby[0].y > spacing) nearby.shift();
    // 微小字距不能独立证明分列。两段分别覆盖相应数据列，且另一行也出现这两处列位才排除。
    for (const { innerParts: parts } of entries) {
      if (!standalone || !parts) continue;
      if (parts.length > 128 || confirmsColumns(parts)) return true;
      // 绘图指令可以先写行标，也可以先写另一列。两列必须由不同的实际片段覆盖。
      const aligned = parts.filter(part => same(part, columns[0], true));
      if (!aligned.length) continue;
      for (const second of parts) {
        if (local ? !others.some(col => same(second, col, true)) : gap(second) < -tolerance) continue;
        const first = aligned.find(part => part !== second);
        if (!first) continue;
        if (compactRows.length >= 128 || compactRows.some(p =>
          Math.abs(p.y - y) > tolerance && repeats(first, p.first) && repeats(second, p.second))) return true;
        compactRows.push({ first, second, y });
      }
    }
    const cells = expand(entries);
    if (!cells) return true;
    nearby.push({ y, cells });
    const row = nearby.flatMap(group => group.cells);
    if (row.length > 128) return true;
    // 同格字形可有少量高低差。只合并不到半个行距的邻近片段，和下方的行计数共用边界。
    const sameRow = nearby.flatMap(group => y - group.y < spacing / 2 ? group.cells : []);
    if (values && hasValue(sameRow)) adjacent.push(y);
    // 字距可能将金额拆成数段。独立定位的标题即使基线略有偏移，也按完整列宽核对。
    if (row.length < 2) continue;
    if (standalone && confirmsColumns(row.slice().sort((a, b) => a.x - b.x))) return true;
    // 同一行中要有两个不同表头各自覆盖一列，不能让跨越两格的单个长标题充当两项证据。
    const headers = row.filter(w => same(w, columns[0], true));
    if (headers.length && row.some(w => {
      if (!headers.some(header => header !== w && !overprinted(header, w, tolerance))) return false;
      if (others.some(col => same(col, w, true))) return true;
      // 远处另一栏的字不能抵消本栏的空列证据。附近表头或完整行仍有独立的一格。
      return !local && gap(w) >= -tolerance;
    })) return true;
  }
  let count = 0;
  for (const direction of [-1, 1]) {
    let last = direction < 0 ? bottom : top;
    for (const y of direction < 0 ? adjacent.slice().reverse() : adjacent) {
      const distance = (y - last) * direction;
      if (distance < spacing / 2) continue;
      if (distance > 2 * spacing) break;
      if (++count >= 2) return true;
      last = y;
    }
  }
  return false;
}

/** 高度索引保留前面各段最高的上缘，以免遗漏基线在远处的大字号叠印。 */
function heightIndex(runs: Run[]) {
  const rows = runs.flatMap((run, index) => run.bounds
    ? [{ run, index, ...run.bounds, highest: run.bounds.top }] : []);
  rows.sort((a, b) => a.bottom - b.bottom);
  for (let i = 1; i < rows.length; i++) rows[i].highest = Math.max(rows[i].top, rows[i - 1].highest);
  return rows;
}

/** 分式后紧邻的加减项也可能带有脚标。只接受同一基线上相连的符号和完整操作数。 */
function followingTerm(runs: Run[], pair: Pair) {
  const at = pair.end + 1, op = runs[at], next = runs[at + 1];
  const adjacent = (left: Run, right?: Run) => right && Math.abs(right.y - pair.run.y) <= 0.07 * pair.run.size
    && right.x >= left.right - 0.1 * pair.run.size && right.x - left.right < pair.run.size;
  if (pair.anchorAt === at || !adjacent(pair.run, op)) return [];
  if (/^[=≈≠≤≥<>±+−-]\s*[\p{L}\p{N}]/u.test(op.text)) return [at];
  if (/^[=≈≠≤≥<>±+−-]$/u.test(op.text.trim()) && adjacent(op, next) && /^[\p{L}\p{N}]/u.test(next.text)) {
    return [at, at + 1];
  }
  return [];
}

type Candidate = {
  pair: Pair; from: number; to: number; minY: number; maxY: number; scriptEnd: number; contextScripts: Set<number>;
};

/** 同一高度索引同时检查分式本体与作证的字符。只用于否决，不改变输出次序。 */
function intersectsText(
  rows: ReturnType<typeof heightIndex>, minY: number, maxY: number, size: number,
  check: (other: ReturnType<typeof heightIndex>[number]) => boolean,
) {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid].highest < minY) lo = mid + 1;
    else hi = mid;
  }
  for (let j = lo; j < rows.length && rows[j].bottom <= maxY; j++) {
    if (j - lo >= 512) return true;
    // 字体升降部包含行间留白。上下两行仅在留白边缘相接时不把下一行当成叠印。
    const vertical = Math.min(rows[j].top, maxY) - Math.max(rows[j].bottom, minY);
    if (vertical > 0.1 * Math.min(rows[j].run.size, size) && check(rows[j])) return true;
  }
  return false;
}

function overlaps(rows: ReturnType<typeof heightIndex>, candidate: Candidate, groupFrom: number, groupTo: number) {
  const { from, to, minY, maxY, pair: { tolerance, run }, scriptEnd } = candidate;
  const sides = [
    { upper: Infinity, lower: Infinity },
    { upper: Infinity, lower: Infinity },
  ];
  const blocked = intersectsText(rows, minY, maxY, run.size, row => {
    const { run: other, index } = row;
    if (index >= from && index < to) return false;
    // 不能把整个窄字当成边缘误差。取两段实际交叠宽度，并用较窄片段的宽度限制容差。
    if (overprinted(row, run, tolerance)) return true;
    // 只有同一串已逐项核过的分式才能排除邻列，不能凭两列之间的符号跳过整侧文字。
    if (!other.size || (index >= groupFrom && index < groupTo)) return false;
    const left = other.x < run.x;
    const side = sides[left ? 0 : 1];
    const distance = left ? run.x - other.right : other.x - run.right;
    // 已核实的整组脚标不充当邻列。跨度外另有读数仍按表格处理。
    if ((index >= to && index < scriptEnd) || candidate.contextScripts.has(index)) return false;
    // 此处已核实垂直范围相交。相邻列整体上下偏移时，不再要求两条基线分别完全重合。
    if (other.y > run.y + 0.2 * run.size) side.upper = Math.min(side.upper, distance);
    if (other.y < run.y - 0.2 * run.size) side.lower = Math.min(side.lower, distance);
    return false;
  });
  return blocked || sides.some(side => {
    const nearest = Math.min(side.upper, side.lower);
    // 邻列即使有一个空格也足以让边界存疑。相距很远的另一栏需两行同时对齐。
    return nearest < 8 * run.size || Number.isFinite(Math.max(side.upper, side.lower));
  });
}

/** 在副本上先合成分子和分母各自的上下标，暂缓把小字号分子挂到运算符上。
 * 只有确认的分式才替换对应原片段，其余片段交回常规上下标处理。 */
export function restoreFractions(
  runs: Run[], positions: FractionPositions,
  attach: (runs: IndexedRun[], reserve?: (base: Run) => boolean, raised?: (script: IndexedRun) => void) => IndexedRun[],
  scriptRise: (base: Run, next: Run, edge?: number) => number,
  isTableValue: (text: string) => boolean,
): Run[] {
  const indexed = runs.map((run, index) => ({ ...run, index }));
  // 整式下标通常比小写分母高。若在横线外先画下标，不能在确认分式前把它吞成分母的指数。
  // 此处只暂缓挂接。没有通过后续核对的候选仍按原始顺序排版。
  const reserved = new Set<Run>();
  const paired = new Set<number>();
  const words = indexBaselines(positions.words);
  let remaining = 1_000_000;
  for (const base of indexed) {
    const next = indexed[base.index + 1];
    if (!next || !scriptRise(base, next)) continue;
    remaining -= positions.bars.length;
    if (remaining < 0) return runs;
    const companion = indexed[base.index + 2];
    if (positions.bars.some(bar => {
      // 分子可能更宽，此时不能以分母末字代替整条线的右端。这里只筛选靠近线端的小字。
      if (Math.abs(next.x - bar.right) > base.size || base.y >= bar.y || bar.y - base.y > 2 * base.size) return false;
      // 上标可以在数学轴以下。横线只提供右端位置，两个小字的上下归属由整式基线和实际挂接决定。
      if (next.x >= bar.right - 0.01) return true;
      if (!companion) return false;
      // 从分母往前找到作证的运算符。两个脚标都须贴近上下项共用的右端，
      // 不能拿另一个脚标自己的起点作参照，否则远处另一栏的小字也会改变分母指数。
      let right = measured(base, words).right;
      for (let j = base.index - 1; j >= Math.max(0, base.index - 64); j--) {
        const anchor = indexed[j];
        if (preceding.test(anchor.text.trimEnd()) && bar.y - anchor.y >= 0.14 * anchor.size
          && bar.y - anchor.y <= 0.37 * anchor.size
          && scriptRise(anchor, next, right) * scriptRise(anchor, companion, right) < 0) {
          paired.add(next.index);
          return true;
        }
        right = Math.max(right, measured(anchor, words).right);
      }
      return false;
    })) reserved.add(base);
  }
  const raised = new Set<number>();
  const prepared = attach(indexed, base => reserved.has(base) || preceding.test(base.text.trimEnd()),
    script => raised.add(script.index));
  const candidates = prepared.map(run => measured(run, words));
  const ordered = positions.bars.slice().sort((a, b) => a.x - b.x);
  // 相邻分式若互为操作数，先验证整串，再一并核对外围。任何一项不明都不能借另一项放行。
  // 挂接后“...¹”也含有数字，主行的操作数须在原始片段里核实。
  const operand = (first: number, end: number, y: number) =>
    runs.slice(first, end).some(r => Math.abs(r.y - y) <= 0.07 * r.size && /[\p{L}\p{N}]/u.test(r.text));
  const groups: Candidate[][] = [];
  const rows = heightIndex(runs);
  let previous: Pair | undefined;
  for (let i = 0; i < candidates.length; i++) {
    const pair = atOperator(candidates, i, ordered, previous?.end === i - 2 ? previous.run : undefined);
    if (!pair) continue;
    // 两侧作为证据的符号及其操作数也可能被文字层合并。上标里的加减号不能代替主运算符。
    const context = [pair.anchorAt, pair.termAt, pair.closingAt, ...followingTerm(candidates, pair)];
    const contextScripts = new Set<number>();
    if (context.some(at => {
      if (at === undefined) return false;
      const first = prepared[at].index, end = prepared[at + 1]?.index ?? runs.length;
      if (end - first > 64 || (/[\p{L}\p{N}]/u.test(candidates[at].text)
        && !operand(first, end, pair.run.y))) return true;
      if (at === pair.anchorAt || at === pair.closingAt) {
        const symbol = runs[at < i ? end - 1 : first];
        if (Math.abs(symbol.y - pair.run.y) > 0.07 * pair.run.size) return true;
      }
      for (let k = first; k < end; k++) {
        if (!verifiedPieces(words, runs[k], pair, positions.covered, rows)) return true;
        if (k !== first) contextScripts.add(k);
      }
      return false;
    })) continue;
    const from = prepared[i].index, to = prepared[pair.end + 1]?.index ?? runs.length;
    // 分母右端的字可能被当成上标，实际已压到横线上。按合并前各字串的位置再核对一次。
    const split = prepared[pair.split].index;
    if (to - from > 64 || !operand(from, split, pair.top) || !operand(split, to, pair.bottom)) continue;
    const { y, thickness } = pair.bar;
    let minY = y, maxY = y, touches = false;
    for (let n = from; n < to; n++) {
      const { bounds } = runs[n];
      const pieces = verifiedPieces(words, runs[n], pair, positions.covered);
      if (!bounds || !pieces) { touches = true; break; }
      // 字框的行间留白不能抵消真实笔画。
      let top = bounds.top - (raised.has(n) ? 0 : 0.1 * runs[n].size), bottom = bounds.bottom;
      for (const word of pieces) {
        if (word.inkTop !== undefined) top = Math.max(top, word.inkTop);
        if (word.inkBottom !== undefined) bottom = Math.min(bottom, word.inkBottom);
      }
      minY = Math.min(minY, bottom);
      maxY = Math.max(maxY, top, bounds.top);
      if (n < split) touches ||= bottom <= y + thickness / 2;
      else if (n === split && !raised.has(n) && /^[∑∏]$/u.test(runs[n].text)) {
        // 求和与求积字形的原点可能在顶端，也可能在基线。只免查名义字框，
        // 各字形仍须有可核实的笔画上界，且与线的下沿留有间隔。
        touches ||= pieces.some(word => word.inkTop === undefined || word.inkTop >= y - thickness / 2);
      } else touches ||= top >= y - thickness / 2;
      // 挂成上下标的字也不能盖住本项内的其他字。只比较分子或分母内部的原始片段。
      for (let j = n < split ? from : split; j < n && !touches; j++) {
        const other = runs[j].bounds!;
        if (Math.min(other.top, bounds.top) - Math.max(other.bottom, bounds.bottom) > 0.1 * runs[n].size
          && overprinted(other, bounds, pair.tolerance)) touches = true;
      }
    }
    if (touches) continue;
    let scriptEnd = to;
    if (to < runs.length && scriptRise(pair.run, runs[to])) {
      // 挂接会连带另一个脚标或脚标内部的字。用同一排版器在副本上取得完整跨度，逐段核实。
      const limit = Math.min(runs.length, to + 65);
      const tail = runs.slice(to, limit).map((item, n) => ({ ...item, index: to + n }));
      const joined = attach([{ ...pair.run, index: from }, ...tail]);
      scriptEnd = joined[1]?.index ?? limit;
      const scripts = runs.slice(to, scriptEnd);
      if (!scripts.length || scripts.length > 64 || scripts.some(item =>
        !verifiedPieces(words, item, pair, positions.covered, rows, { from: to, to: scriptEnd }))) continue;
      // 两个位置都与原有上下行同高时，也可能是字号较小的相邻列。
      const aligned = (baseline: number) => scripts.some(s => Math.abs(s.y - baseline) <= 0.07 * pair.run.size);
      if (aligned(pair.top) && aligned(pair.bottom)) continue;
    }
    // 只靠第二个脚标作证才暂缓的挂接，必须在实际成式后仍然成立。
    if (paired.has(to) && (scriptEnd < to + 2 || scriptRise(pair.run, runs[to]) * scriptRise(pair.run, runs[to + 1]) >= 0)) continue;
    const neighbors = context.flatMap(at => at === undefined ? [] : [candidates[at]]);
    if (alignedColumns(words, pair, runs.slice(to, scriptEnd), positions.separators, neighbors, isTableValue)) continue;
    if (!pair.linked) groups.push([]);
    groups.at(-1)!.push({ pair, from, to, minY, maxY, scriptEnd, contextScripts });
    previous = pair;
    i = pair.end;
  }
  const result: Run[] = [];
  let next = 0;
  for (const group of groups) {
    const start = group[0].from, end = group.at(-1)!.to;
    if (group.some(item => overlaps(rows, item, start, end))) continue;
    for (const { pair, from, to, scriptEnd } of group) {
      while (next < from) result.push(runs[next++]);
      // 共用相邻列豁免的分式以本组首片段为标识。拼行发现任何一项粘连时，这组必须一起回退。
      // 整式脚标从 to 起已保留在后续片段中，不重复还原。
      const source = runs.slice(from, to);
      result.push({ ...pair.run, fractionSource: { source, groupStart: start, scripted: scriptEnd > to } });
      next = to;
    }
  }
  return next ? result.concat(runs.slice(next)) : runs;
}
