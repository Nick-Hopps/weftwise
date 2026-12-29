import type { OPS, PDFPageProxy, Util } from 'pdfjs-dist';
import {
  compose, defaultPen, identity, readPen, strokeBounds, strokeReach, type Horizontal, type Pen, type TextMark,
} from './pdf-graphics';
import { inTablePositionRange, isPdfTableValue, neighboringTableRow, sameBaseline, type PdfTextItem } from './pdf-layout';

export interface PdfWord {
  x: number;
  text: string;
  right?: number;
  adjusted?: boolean;
  tracked?: Map<number, number>;
  unreliable?: boolean;
  paintedAt?: number;
  inkTop?: number;
  inkBottom?: number;
  cells?: PdfWord[];
  innerParts?: PdfWord[];
}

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

interface TextState extends Pen {
  frame: Horizontal | undefined;
  transform?: number[];
  size: number;
  leading: number;
  rise: number;
  spacing: number;
  spaceWidth: number;
  horizontal: number;
  textMode: number;
  fill: boolean;
  stroke: boolean;
  dashed: boolean;
  font?: string;
  reversed?: boolean;
  uncertain: boolean;
}

type Glyph = {
  unicode: string; width: number; isSpace?: boolean; fontChar?: string; isInFont?: boolean;
  vmetric?: number[]; isRotated?: boolean;
};
type FontObjects = PDFPageProxy['commonObjs'];

type GlyphPath = Path2D & { computeTightBounds?: () => number[] };

// 同一个字体的多个字形实例共用 PDF.js 的路径。只缓存按一个字号归一的填充范围。
const fillBounds = new WeakMap<GlyphPath, number[]>();
function glyphOutline(fonts: FontObjects, state: TextState, glyph: Glyph, width?: number) {
  if (!state.font || !glyph.fontChar || !fonts.has(state.font) || typeof Path2D === 'undefined') return;
  const font = fonts.get(state.font);
  if (!font?.disableFontFace || font.missingFile || !font.getPathGenerator) return;
  if (width !== undefined) return strokeBounds(() => new Path2D(font.getPathGenerator(fonts, glyph.fontChar)), state, width);
  try {
    const path: GlyphPath = font.getPathGenerator(fonts, glyph.fontChar);
    const cached = fillBounds.get(path);
    if (cached) return cached;
    const box = path.computeTightBounds?.();
    if (box?.length !== 4 || !box.every(Number.isFinite)) return;
    fillBounds.set(path, box);
    return box;
  } catch {
    return;
  }
}

// 字体缺文件时 PDF.js 用 fontChar 调用画布文字接口，不能靠 ToUnicode 或字库标志推断笔画。
function fallbackPaints(glyph: Glyph) {
  return !!glyph.fontChar && /[^\p{White_Space}\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(glyph.fontChar);
}

function hasArea(ink: number[]) {
  return ink[0] < ink[2] && ink[1] < ink[3];
}

type TextGraphics = { textMarks: TextMark[]; fonts: FontObjects; geometry: typeof Util };

/** 非正向的文字不能提供基线。仅投影填充范围，用于排除被反射、倾斜或旋转的字形盖住的证据。 */
function projectedText(
  { textMarks, fonts, geometry }: TextGraphics, order: number, state: TextState,
  glyphs: (Glyph | number)[], matrix: number[] | undefined, offset: number,
  custom?: { bbox?: number[]; fontMatrix?: number[] },
) {
  const mode = state.textMode & 3;
  const hidden = custom ? state.textMode === 3 : mode === 3;
  const unknown = () => {
    if (!hidden && textMarks.length <= 4096) {
      textMarks.push({ order, x: -Infinity, right: Infinity, bottom: -Infinity, top: Infinity });
    }
    return NaN;
  };
  if (!matrix || state.reversed || !Number.isFinite(offset) || (!custom && (mode === 1 || mode === 2))) return unknown();
  // 自绘字形的字宽只用于推进。用字体声明的最大范围排除遮挡，绝不执行自绘程序来证明除法。
  let customBounds: number[] | undefined;
  if (custom) {
    const { bbox, fontMatrix } = custom;
    if (fontMatrix?.length !== 6 || !fontMatrix.every(Number.isFinite)) return unknown();
    if (!hidden) {
      if (bbox?.length !== 4 || !bbox.every(Number.isFinite) || bbox[0] >= bbox[2] || bbox[1] >= bbox[3]) return unknown();
      customBounds = [Infinity, Infinity, -Infinity, -Infinity];
      geometry.axialAlignedBoundingBox(bbox, fontMatrix, customBounds);
    }
  }
  const scale = state.size * state.horizontal;
  const fallback = !custom && state.font && fonts.has(state.font) && fonts.get(state.font)?.missingFile;
  for (const glyph of glyphs) {
    if (textMarks.length > 4096) return NaN;
    if (typeof glyph === 'number') {
      offset -= glyph / 1000 * scale;
      continue;
    }
    if (typeof glyph?.unicode !== 'string') return unknown();
    if (!hidden && (!fallback || fallbackPaints(glyph))) {
      const ink = customBounds ?? glyphOutline(fonts, state, glyph);
      if (!ink) return unknown();
      // ToUnicode 可以把实际有笔画的字形读成空格。真正的空轮廓不遮挡，但仍须推进位置。
      if (hasArea(ink)) {
        const a = offset + ink[0] * scale, b = offset + ink[2] * scale;
        const bounds = [Infinity, Infinity, -Infinity, -Infinity];
        geometry.axialAlignedBoundingBox([Math.min(a, b), state.rise + ink[1] * state.size,
          Math.max(a, b), state.rise + ink[3] * state.size], matrix, bounds);
        if (!bounds.every(Number.isFinite)) return unknown();
        textMarks.push({ order, x: bounds[0], bottom: bounds[1], right: bounds[2], top: bounds[3] });
      }
    }
    const advance = glyph.width * (custom?.fontMatrix?.[0] ?? 0.001) * state.size;
    offset += (advance + state.spacing + (glyph.isSpace ? state.spaceWidth : 0)) * state.horizontal;
  }
  return offset;
}

/** 竖排字体的 TJ 和字形推进当前纵坐标，切回横排时不会自动复位。竖排字只核对遮挡。
 * 行矩阵仍是下一次 Td 的基准，纵向推进不受横向缩放 Tz 影响。 */
function verticalText(
  graphics: TextGraphics, order: number, state: TextState, glyphs: (Glyph | number)[],
  matrix: number[] | undefined, x: number, y: number, widthScale: number,
) {
  const unit = widthScale * state.size;
  for (const glyph of glyphs) {
    if (typeof glyph === 'number') {
      y -= glyph * state.size / 1000;
      continue;
    }
    const [advance, vx, vy] = glyph?.vmetric ?? [];
    if ((state.textMode & 3) !== 3) {
      // 旋转字形需要画布度量，无法可靠投影时不采信更早的横线。
      projectedText(graphics, order, { ...state, rise: state.rise + y - vy * unit }, [glyph],
        glyph?.isRotated ? undefined : matrix, x - vx * unit * state.horizontal);
    }
    const spacing = state.spacing + (glyph?.isSpace ? state.spaceWidth : 0);
    y += advance * unit + (state.reversed ? -spacing : spacing);
  }
  return y;
}

type GlyphGap = { index: number; right: number; x: number };
type DrawnWord = PdfWord & { firstLimit?: number; lastLimit?: number; gaps?: GlyphGap[] };

/** Tc、TJ 和字面空格只提供分式排歧的几何证据，不改变文字层或数表的分词。
 * 每个切点记录前一个字形的实际右端与下一个起点，按位移相抵后的净间隔判断。 */
function rememberGap(word: DrawnWord, index: number, right: number, x: number) {
  const gaps = word.gaps ??= [];
  // 128 个切点已足以触发列位核对的 128 段上限。
  if (gaps.length < 128) gaps.push({ index, right, x });
}

/** 单字推进和 TJ 重组都保留整段可测笔画的上下界。 */
function includeInk(word: PdfWord, top?: number, bottom?: number) {
  if (top !== undefined) word.inkTop = Math.max(word.inkTop ?? -Infinity, top);
  if (bottom !== undefined) word.inkBottom = Math.min(word.inkBottom ?? Infinity, bottom);
}

function fractionParts(word: DrawnWord, size: number) {
  if (!word.gaps) return;
  const split = (gaps: GlyphGap[]) => {
    let from = 0, x = word.x;
    const parts: PdfWord[] = [];
    for (const gap of gaps) {
      parts.push({ x, right: gap.right, text: word.text.slice(from, gap.index).trimEnd() });
      x = gap.x;
      from = gap.index;
    }
    parts.push({ x, right: word.right, text: word.text.slice(from).trimEnd() });
    return parts;
  };
  // 细小的字偶调整只交给跨行比对，明确的间隔另作独立列位核对。
  word.innerParts = split(word.gaps);
  const clear = word.gaps.filter(({ x, right, index }) => x - right >= 0.45 * size
    || (index >= 2 && /\s{2}/u.test(word.text.slice(index - 2, index))));
  if (clear.length) word.cells = split(clear);
  delete word.gaps;
}

/** 分开定位的 Td 与同串的 TJ 使用相同的字形容差，不因窄字后又多了几个字而放宽。 */
function checkWordEdges(words: DrawnWord[]) {
  if (words.length < 2) return;
  const ordered = words.slice().sort((a, b) => a.x - b.x);
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1], next = ordered[i];
    if (prev.right !== undefined && prev.right - next.x > Math.min(prev.lastLimit ?? 0, next.firstLimit ?? 0)) {
      prev.unreliable = next.unreliable = true;
    }
  }
}

export function readTablePositions(
  { fnArray, argsArray }: Awaited<ReturnType<PDFPageProxy['getOperatorList']>>, ops: typeof OPS,
  fractions?: TextGraphics,
): Map<number, PdfWord[]> {
  const { textMarks, geometry } = fractions ?? {};
  const words = new Map<number, DrawnWord[]>();
  const sizes = new Map<number, number>();
  let row: { y: number; size: number } | undefined;
  let state: TextState = {
    transform: fractions && [1, 0, 0, 1, 0, 0],
    frame: identity, size: 0, leading: 0, rise: 0, spacing: 0, spaceWidth: 0, horizontal: 1,
    textMode: 0, fill: true, stroke: true, dashed: false, ...defaultPen, uncertain: false,
  };
  const stack: TextState[] = [];
  // Tj 只推进当前文字位置。Td、TD、T* 始终相对文字行矩阵移动，与上次画出的字宽无关。
  let line: Horizontal | undefined;
  let matrix: number[] | undefined, offset = 0, vertical = 0;
  let word: DrawnWord | undefined, wordHeight = 0;
  let cursor = 0, adjustment = 0, tracked = false;
  function setFont(font: string, size: number) {
    state.font = font;
    state.size = Math.abs(size);
    state.reversed = size < 0;
  }
  function position(origin: Horizontal | undefined, projection?: number[]) {
    line = origin;
    matrix = projection;
    offset = 0;
    vertical = 0;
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
        if (args?.[0]) {
          state.frame = compose(state.frame, args[0]);
          if (geometry && state.transform) state.transform = geometry.transform(state.transform, args[0]);
        }
        state.uncertain = true;
        position(undefined);
      }
    } else if (op === ops.restore || op === ops.paintFormXObjectEnd) {
      state = stack.pop() ?? { ...state, frame: undefined };
      position(undefined);
    } else if (op === ops.transform) {
      const transform = args.length === 1 ? args[0] : args;
      state.frame = compose(state.frame, transform);
      if (geometry && state.transform) state.transform = geometry.transform(state.transform, transform);
      position(undefined);
    } else if (readPen(state, op, args, ops)) {
      if (op === ops.setGState) {
        state.uncertain = true;
        // PDF.js 可从图形状态直接选用字体。遮挡核对不能依赖后面另有 Tf。
        for (const [key, value] of args[0]) {
          if (key === 'Font' && Array.isArray(value)) setFont(value[0], value[1]);
        }
      }
    } else if (op === ops.setDash) {
      // 只有描边的文字可能全部落在虚线空档内，普通填充不受虚线影响。
      state.dashed = args[0]?.length !== 0;
    } else if (op === ops.setTextRenderingMode) {
      state.textMode = args[0];
      if (args[0] & 4) state.uncertain = true;
    } else if (op === ops.setFillRGBColor || op === ops.setFillColorN || op === ops.setFillTransparent) {
      state.fill = op === ops.setFillRGBColor && !/^#fff(?:fff)?$/i.test(args[0]);
    } else if (op === ops.setStrokeRGBColor || op === ops.setStrokeColorN || op === ops.setStrokeTransparent) {
      state.stroke = op === ops.setStrokeRGBColor && !/^#fff(?:fff)?$/i.test(args[0]);
    } else if (op === ops.clip || op === ops.eoClip || op === ops.beginGroup
      || (op === ops.beginMarkedContentProps && args[0] === 'OC')) {
      state.uncertain = true;
    } else if (op === ops.setFont) {
      setFont(args[0], args[1]);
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
      position(state.frame, state.transform);
    } else if (op === ops.endText) {
      position(undefined);
    } else if (op === ops.setTextMatrix) {
      const transform = args.length === 1 ? args[0] : args;
      position(compose(state.frame, transform), geometry && state.transform && geometry.transform(state.transform, transform));
    } else if (op === ops.moveText || op === ops.setLeadingMoveText || op === ops.nextLine) {
      if (op === ops.setLeadingMoveText) state.leading = -args[1];
      const dx = op === ops.nextLine ? 0 : args[0];
      const dy = op === ops.nextLine ? -state.leading : args[1];
      position(line && { ...line, x: line.x + dx * line.sx, y: line.y + dy * line.sy },
        geometry && matrix && geometry.transform(matrix, [1, 0, 0, 1, dx, dy]));
    } else if (op === ops.showText && Array.isArray(args[0])) {
      // 与 PDF.js 的 showText 和 showType3Text 一致，零字号整条跳过，Tc、Tw 和 TJ 均不推进。
      if (state.size === 0) continue;
      const mode = state.textMode & 3;
      const font = fractions && state.font && fractions.fonts.has(state.font)
        ? fractions.fonts.get(state.font) : undefined;
      const custom = font?.isType3Font ? font : undefined;
      const dx = line ? (cursor - line.x) / line.sx : offset;
      if (fractions && font?.vertical) {
        vertical = verticalText(fractions, i, state, args[0], matrix, dx, vertical, font.fontMatrix?.[0] ?? 0.001);
        word = undefined;
        adjustment = 0;
        tracked = false;
        continue;
      }
      const horizontal = line && state.frame && !state.reversed && state.horizontal > 0 && state.size > 0
        && Number.isFinite(cursor) && Number.isFinite(vertical);
      if (fractions && (!horizontal || custom)) {
        // 即便 Tr=3 不绘制文字，Tj 和 TJ 仍移动后续字形。行内坐标与页面坐标必须同步推进或失效。
        const projected = vertical === 0 ? state : { ...state, rise: state.rise + vertical };
        offset = projectedText(fractions, i, projected, args[0], matrix, dx, custom);
        if (!horizontal) {
          if (line) cursor = line.x + offset * line.sx;
          word = undefined;
          continue;
        }
      }
      if (!line) continue;
      const outlines = textMarks && (mode === 1 || mode === 2) ? textMarks : undefined;
      const y = line.y + (state.rise + vertical) * line.sy;
      const height = state.size * line.sy;
      const scale = line.sx * state.horizontal;
      // Tr 的低两位区分填充、描边、两者及不绘制。可见性存疑只否决分式，不删除文字或改变表格。
      // 先填再描时，后画的白色描边可能完全抹去填充。
      const painted = !state.uncertain && ((state.textMode === 0 && state.fill)
        || (state.textMode === 1 && state.stroke && !state.dashed) || (state.textMode === 2 && state.stroke && state.fill));
      if (!Number.isFinite(cursor) || !Number.isFinite(y) || !(height > 0 && scale > 0)) continue;
      // PDF.js 可保留缺字的 Unicode，却不实际画出字形。只有缺字体文件时会走回退绘制。
      // Type3 只用于排除遮挡，不能凭字宽推断实际画出的笔画。
      const widthScale = custom?.fontMatrix?.[0];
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
        // 文字层会吞并向左回退的 TJ。保留明显压住前字的证据供分式排除，不改变表格分词。
        const advance = widthScale === undefined ? glyph.width * state.size / 1000 : glyph.width * widthScale * state.size;
        const glyphWidth = advance * scale;
        const limit = Math.min(0.1 * height, 0.25 * glyphWidth);
        const mismatch = font?.missingFile && glyph.fontChar !== glyph.unicode;
        let drawable = !fractions || (font && !font.isType3Font
          && (font.missingFile ? fallbackPaints(glyph) : glyph.isInFont));
        const blank = !glyph.unicode.trim();
        let inkTop: number | undefined, inkBottom: number | undefined;
        if (drawable && fractions && (mode === 0 || outlines) && fractions.textMarks.length <= 4096) {
          // 字符映射只决定分词。填充与描边都须先排除空轮廓，不能用估算的描边宽度证明字形存在。
          const ink = glyphOutline(fractions.fonts, state, glyph);
          // 备用字体没有可测的字形轮廓。组合标记可伸出升部，核对压线时保留完整字号。
          // 仅拆解绘制字符来判断组合标记，不改动文字层或字距。
          if (!ink && font.missingFile && mode === 0 && glyph.fontChar && /\p{M}/u.test(glyph.fontChar.normalize('NFD'))) {
            inkTop = y + height;
            inkBottom = y - 0.25 * height;
          }
          if (font.missingFile && mode === 0 && (mismatch || !state.fill)) {
            // 没有可读取的路径。字形与取文不一致或可能擦除原文时，按字宽及一个字号的外伸排除遮挡。
            const em = state.size * scale;
            fractions.textMarks.push({
              order: i, x: cursor - em, right: cursor + glyphWidth + em, bottom: y - height, top: y + height,
            });
          }
          if (ink && !hasArea(ink)) drawable = false;
          else if (ink && (mode === 0 || mode === 2)) {
            const width = state.size * scale;
            const x = cursor + ink[0] * width, right = cursor + ink[2] * width;
            const bottom = y + ink[1] * height, top = y + ink[3] * height;
            inkTop = top;
            inkBottom = bottom;
            // 斜体和 j 等字形会略微伸出字框，与下方字形回退核对使用相同的交叠界限。
            if (blank || !state.fill || x < cursor - limit || right > cursor + glyphWidth + limit
              || bottom < y - 0.25 * height || top > y + height) {
              fractions.textMarks.push({ order: i, x, right, bottom, top });
            }
          }
        }
        if (drawable && fractions && outlines && outlines.length <= 4096 && state.frame) {
          // PDF.js 先按 Tm 的横轴长度归一笔宽，再用文字矩阵及 Tz 绘制。
          // line 已含页面变换。两个方向均以 Tm 横向比例为分母，不能把纵向也约掉。
          const radius = Math.abs(state.width) * state.frame.sx / (2 * line.sx);
          // 字形的尖角可能超过半笔宽。字形轮廓以一个字号为单位，只能扩大否决范围。
          const ink = glyphOutline(fractions.fonts, state, glyph, 2 * radius / state.size);
          const reach = ink ? 1 : strokeReach(state);
          const dx = radius * scale * reach, dy = radius * line.sy * reach;
          const width = state.size * scale;
          // 自身压线和对早先内容的遮挡使用同一范围，与填充取并集。
          // 缺轮廓时按字框和最大外伸保守排除，不能因横线最后画就忽略描边。
          inkTop = Math.max(inkTop ?? -Infinity, ink ? y + ink[3] * height : y + height + dy);
          inkBottom = Math.min(inkBottom ?? Infinity, ink ? y + ink[1] * height : y - 0.25 * height - dy);
          outlines.push({
            order: i,
            x: cursor + Math.min(-dx, ink ? ink[0] * width : 0),
            right: cursor + Math.max(glyphWidth + dx, ink ? ink[2] * width : 0),
            bottom: inkBottom, top: inkTop,
          });
        }
        if (word?.right !== undefined && glyphWidth > 0 && glyph.unicode.trim()
          && word.right - cursor > Math.min(limit, word.lastLimit ?? limit)) word.unreliable = true;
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
          wordHeight = height;
          word = { x: cursor, text: '', paintedAt: i, ...(internal && !spaced && { adjusted: true }) };
          if (joined) word.tracked = new Map([[0, cursor]]);
          words.get(row.y)!.push(word);
        }
        if (fractions && word && glyph.unicode.trim()) includeInk(word, inkTop, inkBottom);
        if (fractions && word && glyph.unicode.trim() && glyphWidth > 0) {
          word.firstLimit ??= limit;
          word.lastLimit = limit;
        }
        // 同一个词可包含多次 Tj，之间的 Ts 或 Tf 会移动实际字形。不能沿用首字的坐标作证。
        if (word && glyph.unicode.trim() && (!painted || !drawable || mismatch || !row || Math.abs(row.y - y) > 0.01
          || Math.abs(wordHeight - height) > 0.01)) word.unreliable = true;
        // Tj 之间允许改变字距。当前起点由上一个字形之后的 Tc 决定。
        if (word?.text && tracked && glyph.unicode.trim()) {
          (word.tracked ??= new Map()).set(word.text.length, cursor);
          if (fractions && word.right !== undefined && cursor - word.right > 0.01) {
            rememberGap(word, word.text.length, word.right, cursor);
          }
        }
        tracked = state.spacing > 0;
        cursor += (advance + state.spacing + (glyph.isSpace ? state.spaceWidth : 0)) * scale;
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
  for (const [y, entries] of words) {
    if (fractions) checkWordEdges(entries);
    let count = 0;
    for (const word of entries) {
      const prev = entries[count - 1];
      if (word.adjusted && prev && !(starts.has(Math.round(prev.x * 100)) && starts.has(Math.round(word.x * 100)))) {
        if (fractions && prev.right !== undefined) {
          rememberGap(prev, prev.text.length, prev.right, word.x);
          for (const gap of word.gaps ?? []) rememberGap(prev, prev.text.length + gap.index, gap.right, gap.x);
        }
        // 回退成短语也要保留字面空格后首字的坐标，才能核实词内的 Tc 排版空白。
        if (/\s/.test(prev.text.slice(-1))) (prev.tracked ??= new Map()).set(prev.text.length, word.x);
        if (word.tracked) for (const [i, x] of word.tracked) {
          (prev.tracked ??= new Map()).set(prev.text.length + i, x);
        }
        if (word.unreliable) prev.unreliable = true;
        includeInk(prev, word.inkTop, word.inkBottom);
        prev.text += word.text;
        prev.right = word.right;
      } else entries[count++] = word;
    }
    entries.length = count;
    for (const word of entries) {
      if (fractions) fractionParts(word, sizes.get(y)!);
      word.text = word.text.trimEnd();
    }
  }
  return words;
}
