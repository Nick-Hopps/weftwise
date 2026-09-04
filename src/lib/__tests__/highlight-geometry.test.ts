import { describe, it, expect } from 'vitest';
import {
  groupRectsIntoLines,
  buildBands,
  hitBand,
  type FlatRect,
} from '../highlight-geometry';

function rect(left: number, top: number, width: number, height: number): FlatRect {
  return { left, top, width, height };
}

/** 正文实测行高：16px 字号 + leading-1.75。 */
const LH = 28;

describe('groupRectsIntoLines', () => {
  it('同一行的多个矩形合并为一段（左右取包络）', () => {
    const lines = groupRectsIntoLines(LH, [
      rect(100, 200, 50, 20),
      rect(150, 200, 30, 20),
      rect(180, 202, 40, 16),
    ]);
    expect(lines).toHaveLength(1);
    expect(lines[0].left).toBe(100);
    expect(lines[0].right).toBe(220);
  });

  it('两行分离（垂直不重叠）', () => {
    const lines = groupRectsIntoLines(LH, [
      rect(100, 200, 60, 20),
      rect(40, 230, 80, 20),
    ]);
    expect(lines).toHaveLength(2);
    expect(lines[0].right).toBe(160);
    expect(lines[1].left).toBe(40);
  });

  it('公式矩形更高但仍归入同一行（垂直重叠即同行）', () => {
    const lines = groupRectsIntoLines(LH, [
      rect(100, 202, 40, 16),
      rect(140, 196, 30, 28), // 公式：更高、上下都溢出
      rect(170, 202, 40, 16),
    ]);
    expect(lines).toHaveLength(1);
    expect(lines[0].left).toBe(100);
    expect(lines[0].right).toBe(210);
  });

  it('零面积矩形被忽略；空输入返回空数组', () => {
    expect(groupRectsIntoLines(LH, [rect(10, 10, 0, 0)])).toEqual([]);
    expect(groupRectsIntoLines(LH, [])).toEqual([]);
  });

  it('行按垂直顺序输出，与输入顺序无关', () => {
    const lines = groupRectsIntoLines(LH, [
      rect(0, 300, 10, 20),
      rect(0, 100, 10, 20),
      rect(0, 200, 10, 20),
    ]);
    expect(lines.map((l) => l.centerY)).toEqual([110, 210, 310]);
  });
});

describe('groupRectsIntoLines 接受真实 DOMRect', () => {
  /**
   * 真实 `getClientRects()` 返回的是 `DOMRect`，其 left/top/width/height 是
   * **原型上的 getter**，不是自有属性——`{...rect}` 会把它们全丢掉。用对象字面量
   * 当替身测不出这个陷阱（实机表现为色带 `left`/`width` 变成 NaN、宽度归零、
   * 整条高亮看不见）。这里用同样把属性放在原型上的替身锁住它。
   */
  class RectLike {
    constructor(private readonly v: FlatRect) {}
    get left() { return this.v.left; }
    get top() { return this.v.top; }
    get width() { return this.v.width; }
    get height() { return this.v.height; }
  }

  it('属性定义在原型上的矩形（DOMRect 形状）仍能算出正确包络', () => {
    const lines = groupRectsIntoLines(LH, [
      new RectLike(rect(100, 200, 60, 20)) as unknown as FlatRect,
      new RectLike(rect(160, 200, 40, 20)) as unknown as FlatRect,
    ]);
    expect(lines).toHaveLength(1);
    expect(lines[0].left).toBe(100);
    expect(lines[0].right).toBe(200);
    expect(Number.isFinite(lines[0].centerY)).toBe(true);
  });
});

describe('groupRectsIntoLines 与高公式', () => {
  it('行内公式高 81px（实测 \\det\\begin{pmatrix}）不得把它跨越的多行并成一簇', () => {
    // 实测（Chromium，行高 28）：该公式矩形 (8919, 9000)，同段其它行的文字矩形
    // 落在它的垂直区间内。按「重叠即同行」会把 6 个视觉行聚成 2 簇、色带压在行间。
    const lines = groupRectsIntoLines(LH, [
      rect(100, 8919, 120, 81), // 高公式
      rect(220, 8950, 200, 18), // 与公式同一行的文字
      rect(60, 8978, 300, 18),  // 下一行
      rect(60, 9006, 300, 18),  // 再下一行
    ]);
    expect(lines).toHaveLength(3);
  });

  it('按矩形中点归行：公式中点与同行文字中点相近，与邻行相差约一个行高', () => {
    const lines = groupRectsIntoLines(LH, [
      rect(100, 200, 40, 46), // 公式，中点 223
      rect(140, 214, 60, 18), // 同行文字，中点 223
      rect(20, 242, 80, 18),  // 下一行，中点 251
    ]);
    expect(lines).toHaveLength(2);
    expect(lines[0].left).toBe(100);
    expect(lines[0].right).toBe(200);
    expect(lines[1].left).toBe(20);
  });

  it('过滤 1px 级的伪矩形（KaTeX 隐藏 MathML 是 1x1，会拉宽行包络）', () => {
    const lines = groupRectsIntoLines(LH, [
      rect(100, 200, 60, 18),
      rect(900, 200, 1, 1), // 隐藏 MathML 的 1x1
    ]);
    expect(lines).toHaveLength(1);
    expect(lines[0].right).toBe(160);
  });
});

describe('buildBands', () => {
  it('每行一条等高色带，高度为行高向内收 2px，垂直居中于该行中点', () => {
    const lines = groupRectsIntoLines(LH, [
      rect(100, 202, 40, 16),
      rect(140, 196, 30, 28),
    ]);
    const bands = buildBands(lines, 28, 1);
    expect(bands).toHaveLength(1);
    expect(bands[0].height).toBe(26);
    expect(bands[0].top).toBe(lines[0].centerY - 13);
    expect(bands[0].left).toBe(100);
    expect(bands[0].width).toBe(70);
  });

  it('多行色带高度一致（含公式的行不更高）', () => {
    const lines = groupRectsIntoLines(LH, [
      rect(100, 200, 60, 20),
      rect(40, 240, 50, 34), // 第二行含公式
    ]);
    const bands = buildBands(lines, 28, 1);
    expect(bands).toHaveLength(2);
    expect(bands[0].height).toBe(bands[1].height);
  });

  it('行高小于 2*inset 时至少保留 1px，不产生负高度', () => {
    const lines = groupRectsIntoLines(LH, [rect(0, 0, 10, 4)]);
    expect(buildBands(lines, 1, 1)[0].height).toBeGreaterThanOrEqual(1);
  });
});

describe('toContainerCoords', () => {
  it('视口坐标换算为容器坐标（含容器自身滚动）', async () => {
    const { toContainerCoords } = await import('../highlight-geometry');
    const band = { top: 250, left: 120, width: 60, height: 26 };
    const out = toContainerCoords(band, { top: 100, left: 20 }, { x: 5, y: 40 }, { top: 0, left: 0 });
    expect(out).toEqual({ top: 250 - 100 + 40, left: 120 - 20 + 5, width: 60, height: 26 });
  });

  it('减去容器边框宽度（覆盖层原点是 padding box，不是 border box）', async () => {
    const { toContainerCoords } = await import('../highlight-geometry');
    const band = { top: 250, left: 120, width: 60, height: 26 };
    const out = toContainerCoords(band, { top: 100, left: 20 }, { x: 0, y: 0 }, { top: 10, left: 6 });
    expect(out.top).toBe(250 - 100 - 10);
    expect(out.left).toBe(120 - 20 - 6);
  });
});

describe('hitBand', () => {
  const bands = [
    { top: 100, left: 50, width: 100, height: 26 },
    { top: 130, left: 20, width: 60, height: 26 },
  ];

  it('点落在色带内 → 命中该条索引', () => {
    expect(hitBand(bands, 60, 110)).toBe(0);
    expect(hitBand(bands, 30, 140)).toBe(1);
  });

  it('点落在色带外 → null', () => {
    expect(hitBand(bands, 200, 110)).toBeNull();
    expect(hitBand(bands, 60, 90)).toBeNull();
  });

  it('边界点算命中（点到色带边缘仍要能打开编辑态）', () => {
    expect(hitBand(bands, 50, 100)).toBe(0);
    expect(hitBand(bands, 150, 126)).toBe(0);
  });
});
