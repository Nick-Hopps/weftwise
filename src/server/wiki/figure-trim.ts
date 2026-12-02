/**
 * 位图裁留白。生图通道按固定画布出图（实测全部 1536×1024），内容常只占中间一条，
 * 四周的留白让图在正文里占掉大半屏。这里按内容外接框裁掉留白、留一圈边距。
 *
 * 由入库转码（`agents/tools/builtin/checked-figure.ts::toStoredImage`）与存量修复脚本
 * （`scripts/repair-figure-whitespace.ts`）共用。设计稿见
 * `docs/specs/2026-12-02-figure-trim-whitespace.md`。
 *
 * 任何失败都按「不裁」处理：裁留白只是排版优化，不应让一张已通过核查的图入不了库。
 */
import sharp from 'sharp';

/** 与背景色的差值超过它才算内容；生图的背景带轻微噪点，取 sharp 默认值的两倍。 */
export const FIGURE_TRIM_THRESHOLD = 20;
/**
 * 内容外保留的边距，占**内容**长边的比例。按内容而不是按画布算：内容尺寸裁前裁后不变，
 * 同一张图再量一次得到同一个裁剪框，修复脚本因此可以重复执行。
 */
export const FIGURE_TRIM_MARGIN_RATIO = 0.03;
/**
 * 宽和高都省不到这个比例就不裁；也吸收有损转码让外接框抖动的那一两个像素。
 */
export const FIGURE_TRIM_MIN_GAIN = 0.05;

/**
 * 四个角的每个通道都不低于它才算白底。只裁白底图：trim 只拿左上角当背景，满幅画面里
 * 一片平坦的天空或渐变会被它当成留白裁进画面，而且每裁一次背景色就变一次、下次还能再裁。
 */
export const FIGURE_TRIM_WHITE_FLOOR = 235;

async function hasWhiteCorners(bytes: Uint8Array, width: number, height: number): Promise<boolean> {
  const { data, info } = await sharp(bytes)
    .flatten({ background: '#000' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const corners = [[0, 0], [width - 1, 0], [0, height - 1], [width - 1, height - 1]];
  return corners.every(([x, y]) => {
    const offset = (y * info.width + x) * info.channels;
    for (let channel = 0; channel < info.channels; channel += 1) {
      if (data[offset + channel] < FIGURE_TRIM_WHITE_FLOOR) return false;
    }
    return true;
  });
}

export interface FigureCrop {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 返回应保留的区域；不值得裁、量不出内容或字节不是图片时返回 null。 */
export async function findFigureCrop(bytes: Uint8Array): Promise<FigureCrop | null> {
  try {
    const meta = await sharp(bytes).metadata();
    const fullWidth = meta.width;
    const fullHeight = meta.height;
    if (!fullWidth || !fullHeight) return null;

    if (!(await hasWhiteCorners(bytes, fullWidth, fullHeight))) return null;

    // trim 以左上角像素为背景色；只取 info，不要像素
    const { info } = await sharp(bytes)
      .trim({ threshold: FIGURE_TRIM_THRESHOLD })
      .raw()
      .toBuffer({ resolveWithObject: true });
    // 纯色图：sharp 不裁，原尺寸返回
    if (info.width >= fullWidth && info.height >= fullHeight) return null;

    const contentLeft = -(info.trimOffsetLeft ?? 0);
    const contentTop = -(info.trimOffsetTop ?? 0);
    const margin = Math.round(Math.max(info.width, info.height) * FIGURE_TRIM_MARGIN_RATIO);

    const left = Math.max(0, contentLeft - margin);
    const top = Math.max(0, contentTop - margin);
    const right = Math.min(fullWidth, contentLeft + info.width + margin);
    const bottom = Math.min(fullHeight, contentTop + info.height + margin);
    const width = right - left;
    const height = bottom - top;
    if (width <= 0 || height <= 0) return null;

    const keep = 1 - FIGURE_TRIM_MIN_GAIN;
    if (width > fullWidth * keep && height > fullHeight * keep) return null;
    return { left, top, width, height };
  } catch {
    return null;
  }
}

/** 返回可继续接编码的 sharp 管线；`cropped` 表示是否真的裁了。 */
export async function cropFigureWhitespace(bytes: Uint8Array): Promise<{ image: sharp.Sharp; cropped: boolean }> {
  const crop = await findFigureCrop(bytes);
  return crop
    ? { image: sharp(bytes).extract(crop), cropped: true }
    : { image: sharp(bytes), cropped: false };
}
