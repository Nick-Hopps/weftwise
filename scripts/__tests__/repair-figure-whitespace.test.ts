/**
 * 存量位图裁留白脚本：判定与转码复用 `server/wiki/figure-trim.ts`，这里锁脚本自己的口径——
 * 只碰 `assets/<subject>/*.webp`、输出仍是 WebP、重复执行第二次为零改动。
 * 见 `docs/specs/2026-12-02-figure-trim-whitespace.md`。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { collectFigureRepairs, figureRepairLine, planFigureRepair } from '../repair-figure-whitespace';

async function webp(width: number, height: number, box?: { left: number; top: number; width: number; height: number }) {
  const base = sharp({ create: { width, height, channels: 3, background: '#fff' } });
  if (!box) return new Uint8Array(await base.webp({ quality: 90 }).toBuffer());
  const content = await sharp({ create: { width: box.width, height: box.height, channels: 3, background: '#111' } })
    .png()
    .toBuffer();
  return new Uint8Array(await base.composite([{ input: content, left: box.left, top: box.top }]).webp({ quality: 90 }).toBuffer());
}

const PADDED = { left: 300, top: 400, width: 900, height: 200 };

describe('planFigureRepair', () => {
  it('有留白的图：给出裁前裁后尺寸和裁好的 WebP', async () => {
    const plan = await planFigureRepair(await webp(1536, 1024, PADDED));
    expect(plan).not.toBeNull();
    expect(plan!.before).toEqual({ width: 1536, height: 1024 });
    expect(plan!.after).toEqual({ width: 640, height: 170 });

    const meta = await sharp(plan!.bytes).metadata();
    expect(meta.format).toBe('webp');
    expect([meta.width, meta.height]).toEqual([plan!.after.width, plan!.after.height]);
  });

  it('幂等：裁好的图再跑一次不需要处理', async () => {
    const plan = await planFigureRepair(await webp(1536, 1024, PADDED));
    expect(await planFigureRepair(plan!.bytes)).toBeNull();
  });

  it('裁过但还是大图的（上一轮只裁没缩）：只缩小', async () => {
    const plan = await planFigureRepair(await webp(1536, 1024, { left: 20, top: 20, width: 1500, height: 990 }));
    expect(plan!.after).toEqual({ width: 640, height: 427 });
  });

  it('满幅非白底的大图（插画）不处理：插画按原尺寸入库，脚本不能把它缩成示意图大小（评审 I1）', async () => {
    const illustration = new Uint8Array(
      await sharp({ create: { width: 1536, height: 1024, channels: 3, background: '#3a6ea5' } }).webp({ quality: 90 }).toBuffer(),
    );
    expect(await planFigureRepair(illustration)).toBeNull();
  });

  it('坏文件不处理也不抛错，不让整次扫描中断', async () => {
    expect(await planFigureRepair(new Uint8Array([1, 2, 3]))).toBeNull();
  });

  it('内容铺满的小图不需要处理', async () => {
    expect(await planFigureRepair(await webp(600, 400, { left: 10, top: 10, width: 580, height: 380 }))).toBeNull();
  });
});

describe('collectFigureRepairs', () => {
  let root: string | undefined;
  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  it('只扫 assets/<subject>/ 下的 WebP，按路径排序，不动 jpg/png', async () => {
    root = mkdtempSync(join(tmpdir(), 'figure-repair-'));
    mkdirSync(join(root, 'music'), { recursive: true });
    mkdirSync(join(root, 'chess'), { recursive: true });
    const padded = await webp(1536, 1024, PADDED);
    writeFileSync(join(root, 'music', 'b.webp'), padded);
    writeFileSync(join(root, 'music', 'full.webp'), await webp(600, 400, { left: 10, top: 10, width: 580, height: 380 }));
    writeFileSync(join(root, 'chess', 'a.webp'), padded);
    // 卡片例图、选区配图走另一条入库路径，不在本脚本范围
    writeFileSync(join(root, 'music', 'card.jpg'), await sharp(Buffer.from(padded)).jpeg().toBuffer());
    writeFileSync(join(root, 'stray.webp'), padded);

    const repairs = await collectFigureRepairs(root);

    expect(repairs.map((r) => r.relativePath)).toEqual(['assets/chess/a.webp', 'assets/music/b.webp']);
    expect(repairs[0].absPath).toBe(join(root, 'chess', 'a.webp'));
    expect(readFileSync(join(root, 'music', 'b.webp')).equals(Buffer.from(padded))).toBe(true);
  });

  it('资产目录不存在时返回空', async () => {
    expect(await collectFigureRepairs(join(tmpdir(), 'figure-repair-missing-dir'))).toEqual([]);
  });
});

describe('figureRepairLine', () => {
  it('列出路径、裁前裁后尺寸和高度占比', () => {
    const line = figureRepairLine({
      relativePath: 'assets/music/b.webp',
      before: { width: 1536, height: 1024 },
      after: { width: 1500, height: 512 },
    });
    expect(line).toContain('assets/music/b.webp');
    expect(line).toContain('1536×1024');
    expect(line).toContain('1500×512');
  });
});
