/**
 * 位图裁留白：生图通道固定给 1536×1024 画布，内容常只占中间一条，四周留白让图在正文里
 * 显得过大。见 `docs/specs/2026-12-02-figure-trim-whitespace.md`。
 */
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  FIGURE_TRIM_MARGIN_RATIO,
  FIGURE_DIAGRAM_MAX_EDGE,
  fitDiagramForStorage,
  isWhiteBackgroundFigure,
  findFigureCrop,
} from '../figure-trim';

interface Box { left: number; top: number; width: number; height: number }

/** 纯色画布上画若干深色矩形，输出 PNG。 */
async function canvas(
  width: number,
  height: number,
  boxes: Box[],
  background = { r: 255, g: 255, b: 255 },
): Promise<Uint8Array> {
  const overlays = await Promise.all(boxes.map(async (box) => ({
    input: await sharp({
      create: { width: box.width, height: box.height, channels: 3, background: { r: 20, g: 20, b: 20 } },
    }).png().toBuffer(),
    left: box.left,
    top: box.top,
  })));
  return new Uint8Array(await sharp({ create: { width, height, channels: 3, background } })
    .composite(overlays)
    .png()
    .toBuffer());
}

describe('findFigureCrop', () => {
  it('内容只占中间一条时，裁到内容外扩一圈边距（边距按内容长边算）', async () => {
    const bytes = await canvas(1536, 1024, [{ left: 300, top: 400, width: 900, height: 200 }]);
    const margin = Math.round(900 * FIGURE_TRIM_MARGIN_RATIO);

    expect(await findFigureCrop(bytes)).toEqual({
      left: 300 - margin,
      top: 400 - margin,
      width: 900 + margin * 2,
      height: 200 + margin * 2,
    });
  });

  it('边距不越出原画布', async () => {
    const bytes = await canvas(1536, 1024, [{ left: 10, top: 400, width: 1516, height: 200 }]);
    const margin = Math.round(1516 * FIGURE_TRIM_MARGIN_RATIO);

    expect(await findFigureCrop(bytes)).toEqual({
      left: 0,
      top: 400 - margin,
      width: 1536,
      height: 200 + margin * 2,
    });
  });

  it('多块内容按整体外接框裁', async () => {
    const bytes = await canvas(1536, 1024, [
      { left: 200, top: 300, width: 100, height: 100 },
      { left: 1200, top: 600, width: 100, height: 100 },
    ]);
    const margin = Math.round(1100 * FIGURE_TRIM_MARGIN_RATIO);

    expect(await findFigureCrop(bytes)).toEqual({
      left: 200 - margin,
      top: 300 - margin,
      width: 1100 + margin * 2,
      height: 400 + margin * 2,
    });
  });

  it('底色不是白的不裁：满幅画面的平坦区域不是留白', async () => {
    const bytes = await canvas(
      1536,
      1024,
      [{ left: 300, top: 400, width: 900, height: 200 }],
      { r: 200, g: 220, b: 240 },
    );
    expect(await findFigureCrop(bytes)).toBeNull();
  });

  it('纵向渐变的满幅背景不裁（评审 I1：只看左上角会把天空当留白一截截裁掉）', async () => {
    const gradient = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="1536" height="1024">'
      + '<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">'
      + '<stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#5080c0"/></linearGradient></defs>'
      + '<rect width="1536" height="1024" fill="url(#g)"/><circle cx="768" cy="600" r="120" fill="#202020"/></svg>',
    );
    const bytes = new Uint8Array(await sharp(gradient).png().toBuffer());
    expect(await findFigureCrop(bytes)).toBeNull();
  });

  it('上白下有色带（地面）的画面不裁', async () => {
    const bytes = await canvas(1536, 1024, [
      { left: 0, top: 800, width: 1536, height: 224 },
      { left: 600, top: 500, width: 200, height: 200 },
    ]);
    expect(await findFigureCrop(bytes)).toBeNull();
  });

  it('内容已经铺满画布时不裁', async () => {
    const bytes = await canvas(1536, 1024, [{ left: 30, top: 20, width: 1480, height: 990 }]);
    expect(await findFigureCrop(bytes)).toBeNull();
  });

  it('纯色图没有内容可依，不裁', async () => {
    const bytes = await canvas(1536, 1024, []);
    expect(await findFigureCrop(bytes)).toBeNull();
  });

  it('不是图片的字节不抛错，按不裁处理', async () => {
    expect(await findFigureCrop(new Uint8Array([1, 2, 3, 4]))).toBeNull();
  });
});

describe('fitDiagramForStorage', () => {
  const size = async (image: sharp.Sharp) => {
    const meta = await sharp(await image.png().toBuffer()).metadata();
    return [meta.width, meta.height];
  };

  it('先裁留白，再把长边缩到上限', async () => {
    const bytes = await canvas(1536, 1024, [{ left: 300, top: 400, width: 900, height: 200 }]);
    const fit = await fitDiagramForStorage(bytes);

    expect(fit.changed).toBe(true);
    expect(fit.size).toEqual({ width: FIGURE_DIAGRAM_MAX_EDGE, height: 170 });
    expect(await size(fit.image)).toEqual([FIGURE_DIAGRAM_MAX_EDGE, 170]);
  });

  it('不用裁但太大的图只缩小', async () => {
    const bytes = await canvas(1536, 1024, [{ left: 30, top: 20, width: 1480, height: 990 }]);
    const fit = await fitDiagramForStorage(bytes);

    expect(fit.changed).toBe(true);
    expect(await size(fit.image)).toEqual([FIGURE_DIAGRAM_MAX_EDGE, 427]);
  });

  it('竖图按高度缩', async () => {
    const bytes = await canvas(1024, 1536, [{ left: 20, top: 30, width: 990, height: 1480 }]);
    expect((await fitDiagramForStorage(bytes)).size).toEqual({ width: 427, height: FIGURE_DIAGRAM_MAX_EDGE });
  });

  it('已经够小的图不放大也不改动', async () => {
    const bytes = await canvas(600, 300, [{ left: 10, top: 10, width: 580, height: 280 }]);
    const fit = await fitDiagramForStorage(bytes);

    expect(fit.changed).toBe(false);
    expect(await size(fit.image)).toEqual([600, 300]);
  });

  it('幂等：处理过的图经有损转码后再处理一次不再变化', async () => {
    const bytes = await canvas(1536, 1024, [{ left: 300, top: 400, width: 900, height: 200 }]);
    const first = await fitDiagramForStorage(bytes);
    const stored = new Uint8Array(await first.image.webp({ quality: 90 }).toBuffer());

    expect((await fitDiagramForStorage(stored)).changed).toBe(false);
  });
});

describe('isWhiteBackgroundFigure', () => {
  it('四角都接近白色才算白底', async () => {
    expect(await isWhiteBackgroundFigure(await canvas(800, 600, [{ left: 100, top: 100, width: 200, height: 200 }]))).toBe(true);
    expect(await isWhiteBackgroundFigure(await canvas(800, 600, [], { r: 58, g: 110, b: 165 }))).toBe(false);
    expect(await isWhiteBackgroundFigure(await canvas(800, 600, [{ left: 0, top: 500, width: 800, height: 100 }]))).toBe(false);
  });

  it('不是图片的字节按非白底处理，不抛错', async () => {
    expect(await isWhiteBackgroundFigure(new Uint8Array([1, 2, 3]))).toBe(false);
  });
});
