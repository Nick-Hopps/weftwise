/**
 * 位图裁留白：生图通道固定给 1536×1024 画布，内容常只占中间一条，四周留白让图在正文里
 * 显得过大。见 `docs/specs/2026-12-02-figure-trim-whitespace.md`。
 */
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  FIGURE_TRIM_MARGIN_RATIO,
  cropFigureWhitespace,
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

describe('cropFigureWhitespace', () => {
  it('返回裁好的 sharp 管线，尺寸等于裁剪框', async () => {
    const bytes = await canvas(1536, 1024, [{ left: 300, top: 400, width: 900, height: 200 }]);
    const margin = Math.round(900 * FIGURE_TRIM_MARGIN_RATIO);

    const { image, cropped } = await cropFigureWhitespace(bytes);
    const meta = await sharp(await image.png().toBuffer()).metadata();

    expect(cropped).toBe(true);
    expect(meta.width).toBe(900 + margin * 2);
    expect(meta.height).toBe(200 + margin * 2);
  });

  it('幂等：裁过的图经有损转码后再裁一次不再变化', async () => {
    const bytes = await canvas(1536, 1024, [{ left: 300, top: 400, width: 900, height: 200 }]);
    const first = await cropFigureWhitespace(bytes);
    const stored = new Uint8Array(await first.image.webp({ quality: 90 }).toBuffer());

    const second = await cropFigureWhitespace(stored);
    expect(second.cropped).toBe(false);
  });

  it('幂等：小内容大画布（裁后长边大幅变短）也只裁一次', async () => {
    const bytes = await canvas(1536, 1024, [{ left: 700, top: 450, width: 120, height: 100 }]);
    const first = await cropFigureWhitespace(bytes);
    const stored = new Uint8Array(await first.image.webp({ quality: 90 }).toBuffer());

    expect(first.cropped).toBe(true);
    expect((await cropFigureWhitespace(stored)).cropped).toBe(false);
  });

  it('不需要裁时原样返回', async () => {
    const bytes = await canvas(1536, 1024, [{ left: 30, top: 20, width: 1480, height: 990 }]);
    const { image, cropped } = await cropFigureWhitespace(bytes);
    const meta = await sharp(await image.png().toBuffer()).metadata();

    expect(cropped).toBe(false);
    expect([meta.width, meta.height]).toEqual([1536, 1024]);
  });
});
