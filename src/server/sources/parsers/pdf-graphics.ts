import type { OPS, PDFPageProxy, Util } from 'pdfjs-dist';

export type Horizontal = { x: number; y: number; sx: number; sy: number };
export const identity: Horizontal = { x: 0, y: 0, sx: 1, sy: 1 };

/** 仅合成水平、正向的平移与缩放。旋转、倾斜、反射等都不作为补查依据。 */
export function compose(parent: Horizontal | undefined, matrix: ArrayLike<number>): Horizontal | undefined {
  const [a, b, c, d, x, y] = Array.from(matrix);
  if (!parent || b !== 0 || c !== 0 || !(a > 0 && d > 0)) return;
  return { x: parent.x + x * parent.sx, y: parent.y + y * parent.sy, sx: a * parent.sx, sy: d * parent.sy };
}

/** Tm 指令可能用单精度。只认 0.01 点以内唯一的原始基线，不能将每个坐标直接取整。 */
export function indexBaselines<T>(drawn?: Map<number, T>) {
  const rows = drawn ? [...drawn].sort((a, b) => a[0] - b[0]) : [];
  function start(y: number) {
    let lo = 0, hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rows[mid][0] < y) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  return {
    at(y: number) {
      const lo = start(y - 0.01);
      if (rows[lo]?.[0] <= y + 0.01 && !(rows[lo + 1]?.[0] <= y + 0.01)) return rows[lo][1];
    },
    *between(bottom: number, top: number) {
      for (let i = start(bottom); i < rows.length && rows[i][0] <= top; i++) yield rows[i];
    },
  };
}

export interface FractionBar {
  order: number;
  x: number;
  right: number;
  y: number;
  thickness: number;
}

// PDF.js 6 的 constructPath 使用内部 DrawOPS，编号与公开的 OPS 不同。
// 必须核对整条路径。仅看包围盒可能把曲线、表框或未画出的路径误当实线。
const move = 0, line = 1, curve = 2, quadratic = 3, close = 4;

interface Separator extends Box {
  horizontal: boolean;
  bar?: FractionBar;
}

/** 只供否决候选。逐段取直线或曲线控制点的覆盖范围，并保守计入变换后的线宽和线帽。
 * 分隔线无论拆成几笔、点划或留缝，只要遮在相邻格之间就有歧义。不从这些范围恢复除法。 */
function collectSeparators(path: ArrayLike<number>, matrix: number[], margin: number, separators: Separator[]) {
  const [a, b, c, d, tx, ty] = matrix;
  const dx = margin * (Math.abs(a) + Math.abs(c)), dy = margin * (Math.abs(b) + Math.abs(d));
  let x = NaN, y = NaN, startX = NaN, startY = NaN;
  for (let i = 0; i < path.length;) {
    const op = path[i++];
    if (op !== move && op !== line && op !== close && op !== curve && op !== quadratic) return false;
    let left = x, right = x, bottom = y, top = y;
    const points = op === curve ? 3 : op === quadratic ? 2 : 1;
    for (let j = 0; j < points; j++) {
      if (op === close) { x = startX; y = startY; }
      else {
        if (i + 1 >= path.length) return false;
        const u = path[i++], v = path[i++];
        x = a * u + c * v + tx;
        y = b * u + d * v + ty;
      }
      left = Math.min(left, x);
      right = Math.max(right, x);
      bottom = Math.min(bottom, y);
      top = Math.max(top, y);
    }
    if (op === move) { startX = x; startY = y; continue; }
    const w = right - left, h = top - bottom;
    if (!(w > 2 * h || h > 2 * w)) continue;
    if (separators.length >= 4096) return false;
    separators.push({ x: left - dx, right: right + dx, bottom: bottom - dy, top: top + dy, horizontal: w > h });
  }
  return true;
}

export interface Pen {
  width: number;
  join: number;
  cap: number;
  miterLimit: number;
}

export const defaultPen: Pen = { width: 1, join: 0, cap: 0, miterLimit: 10 };

/** 文字和图形使用同一支笔。图形状态字典里也可以一次指定所有参数。 */
export function readPen(pen: Pen, op: number, args: unknown[], ops: typeof OPS) {
  if (op === ops.setLineWidth) pen.width = Number(args[0]);
  else if (op === ops.setLineJoin) pen.join = Number(args[0]);
  else if (op === ops.setLineCap) pen.cap = Number(args[0]);
  else if (op === ops.setMiterLimit) pen.miterLimit = Number(args[0]);
  else if (op === ops.setGState && Array.isArray(args[0])) {
    for (const [key, value] of args[0]) {
      if (!Number.isFinite(value)) continue;
      if (key === 'LW') pen.width = value;
      if (key === 'LJ') pen.join = value;
      if (key === 'LC') pen.cap = value;
      if (key === 'ML') pen.miterLimit = value;
    }
  } else return false;
  return true;
}

// PDF.js 在 Node 加载的 Path2D 支持计算描边轮廓。仅在副本上调用，绝不改动原路径或缓存字形。
type StrokePath = Path2D & { stroke?: (pen: Pen) => { computeTightBounds: () => number[] } };

export function strokeBounds(getPath: () => Path2D, pen: Pen, width: number) {
  const { cap, join, miterLimit } = pen;
  if (!(width > 0 && Number.isFinite(width) && miterLimit > 0 && Number.isFinite(miterLimit))
    || ![0, 1, 2].includes(cap) || ![0, 1, 2].includes(join)) return;
  try {
    const path = getPath() as StrokePath;
    const box = path.stroke?.({ width, cap, join, miterLimit }).computeTightBounds();
    if (box?.length === 4 && box.every(Number.isFinite) && box[0] < box[2] && box[1] < box[3]) return box;
  } catch {
    // 本机无法取得轮廓时按最大外伸范围核对，不中断严格取文。
    return;
  }
}

export function strokeReach(pen: Pen) {
  return Math.max(1, pen.cap === 2 ? Math.SQRT2 : 1, pen.join === 0 ? pen.miterLimit : 1);
}

/** 仅对有接角或方线帽的非矩形路径补算突出部分。缺少轮廓能力时按笔的最大外伸范围否决。 */
function pathStroke(data: ArrayLike<number>, pen: Pen) {
  if (data.length > 4096 || typeof Path2D === 'undefined') return;
  return strokeBounds(() => {
    const path = new Path2D();
    for (let i = 0; i < data.length;) {
      const op = data[i++];
      if (op === move) path.moveTo(data[i++], data[i++]);
      else if (op === line) path.lineTo(data[i++], data[i++]);
      else if (op === curve) path.bezierCurveTo(data[i++], data[i++], data[i++], data[i++], data[i++], data[i++]);
      else if (op === quadratic) path.quadraticCurveTo(data[i++], data[i++], data[i++], data[i++]);
      else if (op === close) path.closePath();
      else throw new Error('未知的 PDF 路径指令');
    }
    return path;
  }, pen, pen.width);
}

interface Drawing extends Pen {
  // frame 只供确证分数线使用。裁剪、反射等仍要保留完整变换，以便否决可能被遮盖的旧线。
  frame: Horizontal | undefined;
  transform: number[];
  dashed: boolean;
  stroke: boolean;
  fill: boolean;
}

function rectangle(path: ArrayLike<number>) {
  return path.length === 13 && path[0] === move && path[3] === line && path[6] === line
    && path[9] === line && path[12] === close && path[2] === path[5] && path[7] === path[4]
    && path[8] === path[11] && path[10] === path[1] && path[8] !== path[2];
}

function horizontalBar(
  order: number, paint: number, path: ArrayLike<number>, { frame, width, cap, dashed, stroke, fill }: Drawing, ops: typeof OPS,
): FractionBar | undefined {
  if (!frame || path[0] !== move || path[3] !== line || path[2] !== path[5]) return;
  let y = path[2], thickness: number, extension = 0;
  if (stroke && paint === ops.stroke && !dashed && path.length === 6) {
    if (path[1] === path[4] || ![0, 1, 2].includes(cap)) return;
    // 圆头与方头两端各延伸半个笔宽。非等比变换时沿横轴放大，不能用线的纵向厚度代替。
    if (cap !== 0) extension = width / 2;
    thickness = width;
  } else if (fill && (paint === ops.fill || paint === ops.eoFill) && rectangle(path)) {
    thickness = Math.abs(path[8] - y);
    y = (y + path[8]) / 2;
  } else return;
  const x = frame.x + (Math.min(path[1], path[4]) - extension) * frame.sx;
  const right = frame.x + (Math.max(path[1], path[4]) + extension) * frame.sx;
  y = frame.y + y * frame.sy;
  thickness *= frame.sy;
  if (right - x > 4 * thickness && thickness >= 0 && [x, right, y, thickness].every(Number.isFinite)) {
    return { x, right, y, thickness, order };
  }
}

interface Box {
  x: number;
  right: number;
  bottom: number;
  top: number;
}

export interface TextMark extends Box {
  order: number;
}

interface Mark extends TextMark {
  white: boolean;
  outline?: { width: number; height: number };
  bar?: FractionBar;
}

function intersects(mark: Box & Pick<Mark, 'outline'>, box: Box) {
  if (mark.right < box.x || mark.x > box.right || mark.bottom > box.top || mark.top < box.bottom) return false;
  // 只描边的矩形内部留空，不能用整页边框抹去框内的公式。
  const edge = mark.outline;
  return !edge || mark.x + edge.width >= box.x || mark.right - edge.width <= box.right
    || mark.bottom + edge.height >= box.bottom || mark.top - edge.height <= box.top;
}

/** 包围盒仅用于排除有歧义的线。相交的表框和连续分隔线与绘制顺序无关，白色背景只挡住先画的线。 */
function isolatedBars(marks: Mark[], lastShading: number): FractionBar[] {
  const bars: FractionBar[] = [];
  let remaining = 1_000_000;
  for (const [i, mark] of marks.entries()) {
    const { bar } = mark;
    if (!bar || mark.order < lastShading) continue;
    // 图形密集到无法逐一排除干扰时，整页沿用文字层。
    remaining -= marks.length;
    if (remaining < 0) return [];
    const blocked = marks.some((other, j) => i !== j && !(other.white && j < i) && intersects(other, mark));
    if (!blocked) bars.push(bar);
  }
  return bars;
}

export interface FractionGraphics {
  bars: FractionBar[];
  separators: Separator[];
  textMarks: TextMark[];
  covered: (order: number, box: Box, bar: FractionBar) => boolean;
}

/** 只取能确定坐标的实线或实心细矩形。裁剪、透明效果或可选图层中的线不作依据。 */
export function readFractionGraphics(
  { fnArray, argsArray }: Awaited<ReturnType<PDFPageProxy['getOperatorList']>>, ops: typeof OPS, geometry: typeof Util,
  [left, bottom, right, top]: PDFPageProxy['view'],
): FractionGraphics {
  // 取文和绘图指令可能仍包含纸张或裁剪框外的内容。用 PDF.js 给出的可见页面核对原坐标。
  const visible = (box: Box) => box.x >= left && box.right <= right && box.bottom >= bottom && box.top <= top;
  const marks: Mark[] = [];
  // 定位文字时补入同一指令序列中的文字描边和填充轮廓，仍然只用于否决。
  const textMarks: TextMark[] = [];
  const separators: Separator[] = [];
  let lastShading = -1;
  const stack: Drawing[] = [];
  let state: Drawing = {
    frame: identity, transform: [1, 0, 0, 1, 0, 0], ...defaultPen, dashed: false, stroke: true, fill: true,
  };
  for (const [i, op] of fnArray.entries()) {
    const args = argsArray[i];
    if (op === ops.save || op === ops.paintFormXObjectBegin) {
      stack.push({ ...state });
      // 表单有自己的裁剪边界，不从中推断横线。
      if (op === ops.paintFormXObjectBegin) {
        state.frame = undefined;
        if (args?.[0]) state.transform = geometry.transform(state.transform, args[0]);
      }
    } else if (op === ops.restore || op === ops.paintFormXObjectEnd) {
      state = stack.pop() ?? { ...state, frame: undefined };
    } else if (op === ops.transform) {
      const matrix = args.length === 1 ? args[0] : args;
      state.frame = compose(state.frame, matrix);
      state.transform = geometry.transform(state.transform, matrix);
    } else if (readPen(state, op, args, ops)) {
      // 复杂状态不可确证横线，仍须核对它是否盖住此前绘制的线或字。
      if (op === ops.setGState) state.frame = undefined;
    } else if (op === ops.clip || op === ops.eoClip
      || (op === ops.setTextRenderingMode && (args[0] & 4) !== 0)
      || op === ops.setStrokeTransparent || op === ops.setFillTransparent || op === ops.beginGroup
      || (op === ops.beginMarkedContentProps && args[0] === 'OC')) {
      state.frame = undefined;
    } else if (op === ops.setStrokeRGBColor || op === ops.setStrokeColorN) {
      // 白色或图案可能用于遮盖而非标记，在白色页面上不能证明有分数线。
      state.stroke = op === ops.setStrokeRGBColor && !/^#fff(?:fff)?$/i.test(args[0]);
    } else if (op === ops.setFillRGBColor || op === ops.setFillColorN) {
      state.fill = op === ops.setFillRGBColor && !/^#fff(?:fff)?$/i.test(args[0]);
    } else if (op === ops.setDash) {
      state.dashed = args[0]?.length !== 0;
    } else if (op === ops.shadingFill) {
      // 独立渐变填充没有可靠的局部边界，也可能是不透明的纯色。只采信之后绘制的线和字。
      lastShading = i;
    } else if (op === ops.constructPath && args[0] !== ops.endPath && args[1]?.[0] && args[2]) {
      const [paint, [path], [x0, y0, x1, y1]] = args;
      const filled = paint === ops.fill || paint === ops.eoFill;
      const stroked = paint === ops.stroke || paint === ops.closeStroke;
      const margin = filled ? 0 : state.width / 2;
      const bounds = [Infinity, Infinity, -Infinity, -Infinity];
      const area = [x0 - margin, y0 - margin, x1 + margin, y1 + margin];
      if (!filled && !rectangle(path) && ((path.length > 6 && state.join === 0) || state.cap === 2)) {
        const outline = pathStroke(path, state);
        const reach = margin * strokeReach(state);
        area[0] = Math.min(area[0], outline?.[0] ?? x0 - reach);
        area[1] = Math.min(area[1], outline?.[1] ?? y0 - reach);
        area[2] = Math.max(area[2], outline?.[2] ?? x1 + reach);
        area[3] = Math.max(area[3], outline?.[3] ?? y1 + reach);
      }
      geometry.axialAlignedBoundingBox(area, state.transform, bounds);
      const box = { x: bounds[0], bottom: bounds[1], right: bounds[2], top: bounds[3] };
      const bar = visible(box) ? horizontalBar(i, paint, path, state, ops) : undefined;
      // 白色底图的轮廓不能证明有表格，后画的遮挡仍按整张图形的覆盖范围核对。
      const white = filled ? !state.fill : stroked ? !state.stroke : !state.fill && !state.stroke;
      if (separators.length >= 4096) return { bars: [], separators: [], textMarks, covered: () => true };
      if (bar) {
        separators.push({ ...box, horizontal: true, bar });
      } else if (!white && !collectSeparators(path, state.transform, margin, separators)) {
        return { bars: [], separators: [], textMarks, covered: () => true };
      }
      marks.push({
        order: i, ...box, white,
        outline: state.frame && paint === ops.stroke && rectangle(path)
          ? { width: state.width * state.frame.sx, height: state.width * state.frame.sy } : undefined,
        bar,
      });
    }
  }
  // 与文字共用同一份指令序号。先画的底色不能抹掉后画的字，后画的图形可能只遮住一项。
  return {
    bars: isolatedBars(marks, lastShading),
    separators, textMarks,
    covered(order, box, bar) {
      if (!visible(box) || order < lastShading || textMarks.length > 4096) return true;
      const line = { x: bar.x, right: bar.right, top: bar.y + bar.thickness / 2, bottom: bar.y - bar.thickness / 2 };
      for (let i = textMarks.length - 1; i >= 0; i--) {
        const ink = textMarks[i];
        if (ink.order <= Math.min(order, bar.order)) break;
        if (textMarks.length - i > 512 || (ink.order > order && intersects(ink, box))
          || (ink.order > bar.order && intersects(ink, line))) return true;
      }
      // 只排除此处已核实的横线。另一条看似横线的长矩形也可能遮住文字。
      for (let i = marks.length - 1; i >= 0 && marks[i].order > order; i--) {
        if (marks.length - i > 512 || (marks[i].bar !== bar && intersects(marks[i], box))) return true;
      }
      return false;
    },
  };
}
