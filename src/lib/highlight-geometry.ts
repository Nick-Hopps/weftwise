/**
 * 高亮色带的几何计算（spec O1/O2）。
 *
 * 为什么不用 `::highlight()`：它只给文本节点的字形盒子上色，而 KaTeX 用空的
 * `.mspace` 元素加 margin 撑符号间距、用 `strut` 撑行高、字号 1.21× 正文，于是
 * 正文与公式混排时高亮碎成一串高低不齐的小色块。这里改从 `Range.getClientRects()`
 * 出发，按行合并成**等高**色带，与 DOM 结构无关——公式、粗体、链接一视同仁。
 */

/** 与 `DOMRect` 结构兼容的最小矩形（便于测试与序列化）。 */
export interface FlatRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 一行文字的水平包络与垂直中点。 */
export interface LineSpan {
  left: number;
  right: number;
  centerY: number;
}

/** 一条色带（坐标系由调用方决定：视口或容器）。 */
export interface Band {
  top: number;
  left: number;
  width: number;
  height: number;
}

/**
 * 忽略这个尺寸以下的矩形。KaTeX 的隐藏 MathML 是 `1×1` 且 `position:absolute`
 * 定位在别处，不过滤会拉宽行包络、甚至自成一簇画出一条 1px 的假色带。
 */
const MIN_RECT_SIZE = 2;

/** 同一行的判定容差：中点相差不到 0.6 个行高即同行（实测足以区分相邻行）。 */
const LINE_TOLERANCE_RATIO = 0.6;

/**
 * 把 Range 的客户端矩形按行聚类：以**矩形中点**归行，容差取行高的一部分。
 *
 * 刻意不用「垂直区间重叠即同行」：行内公式的矩形可以远高于行盒（实测
 * `\det\begin{pmatrix}…` 在 28px 行高下高达 81px），按重叠判定会把它跨越的
 * 好几个视觉行并成一簇——色带压在行间、左右横跨到各行最外沿，命中区一起错。
 * 中点归行不受矩形高度影响：公式与同行文字的中点相近（都对齐同一行盒），与
 * 邻行的中点相差约一个行高。
 */
export function groupRectsIntoLines(
  lineHeight: number,
  rects: readonly FlatRect[],
): LineSpan[] {
  // 逐字段取值，**不能**用 `{...r}`：真实 `getClientRects()` 给的是 `DOMRect`，
  // 其 left/top/width/height 是原型上的 getter，展开运算符会把它们全丢掉，
  // 色带的 left/width 随即变成 NaN、宽度归零、整条高亮看不见。
  const usable = rects
    .filter((r) => r.width >= MIN_RECT_SIZE && r.height >= MIN_RECT_SIZE)
    .map((r) => ({
      left: r.left,
      width: r.width,
      center: r.top + r.height / 2,
    }))
    .sort((a, b) => a.center - b.center || a.left - b.left);

  const tolerance = Math.max(1, lineHeight * LINE_TOLERANCE_RATIO);

  interface Cluster {
    left: number;
    right: number;
    /** 中点的宽度加权和：宽的正文文字主导，窄的公式不把行心拽偏。 */
    weighted: number;
    weight: number;
    lastCenter: number;
  }
  const clusters: Cluster[] = [];

  for (const r of usable) {
    const last = clusters[clusters.length - 1];
    if (last && r.center - last.lastCenter <= tolerance) {
      last.left = Math.min(last.left, r.left);
      last.right = Math.max(last.right, r.left + r.width);
      last.weighted += r.center * r.width;
      last.weight += r.width;
      last.lastCenter = r.center;
    } else {
      clusters.push({
        left: r.left,
        right: r.left + r.width,
        weighted: r.center * r.width,
        weight: r.width,
        lastCenter: r.center,
      });
    }
  }

  return clusters.map((c) => ({
    left: c.left,
    right: c.right,
    centerY: c.weight > 0 ? c.weighted / c.weight : c.lastCenter,
  }));
}

/**
 * 每行一条等高色带（Nick 拍板样式 A）：高度取该块行高向内收 `inset`，
 * 垂直居中于该行矩形中点的均值。所有行、所有内容一致——含公式的行不更高。
 */
export function buildBands(
  lines: readonly LineSpan[],
  lineHeight: number,
  inset = 1,
): Band[] {
  const height = Math.max(1, lineHeight - inset * 2);
  return lines.map((line) => ({
    top: line.centerY - height / 2,
    left: line.left,
    width: Math.max(0, line.right - line.left),
    height,
  }));
}

/**
 * 视口坐标 → 容器坐标。
 * - 加回容器滚动量：覆盖层与内容同滚。
 * - 减去容器边框：覆盖层 `inset:0` 的原点是 **padding box**，而
 *   `getBoundingClientRect()` 给的是 border box。
 *
 * **不支持带 `scale` 的祖先**：`getClientRects()` 已在缩放后坐标系，色带的 px
 * 又会被容器再缩放一次（双重缩放），且纯 transform 变化不触发 `ResizeObserver`。
 * 当前正文祖先链无 scale。
 */
export function toContainerCoords(
  band: Band,
  containerRect: { top: number; left: number },
  scroll: { x: number; y: number },
  border: { top: number; left: number } = { top: 0, left: 0 },
): Band {
  return {
    top: band.top - containerRect.top - border.top + scroll.y,
    left: band.left - containerRect.left - border.left + scroll.x,
    width: band.width,
    height: band.height,
  };
}

/**
 * 点命中哪条色带（含边界；返回索引，未命中 null）。
 * **倒序**扫描：两条高亮重叠时，视觉上可见的是最后绘制那条，点击也该命中它。
 */
export function hitBand(bands: readonly Band[], x: number, y: number): number | null {
  for (let i = bands.length - 1; i >= 0; i--) {
    const b = bands[i];
    if (x >= b.left && x <= b.left + b.width && y >= b.top && y <= b.top + b.height) {
      return i;
    }
  }
  return null;
}
