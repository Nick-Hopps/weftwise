/**
 * CLI script — 给存量的核查位图裁掉四周留白。
 *
 * Usage:
 *   npm run vault:repair-figure-whitespace              # dry-run，只打印报告
 *   npm run vault:repair-figure-whitespace -- --apply   # 原地改写文件
 *
 * 背景：生图通道按固定画布出图（存量 28 张全是 1536×1024），内容常只占中间一条，图在正文里
 * 占掉大半屏。新图入库时已经裁（`checked-figure.ts::toStoredImage`），但**存量图不会因此被重写**
 * ——本脚本负责那一次性修复。判定与裁剪复用 `server/wiki/figure-trim.ts`（与入库同一函数）。
 * 设计稿见 `docs/specs/2026-12-02-figure-trim-whitespace.md`。
 *
 * 范围：只处理 `assets/<subject>/*.webp`，也就是「图位 / image.generate」这条带核查的路径产出的图。
 * 卡片例图、选区配图（jpg/png）走另一条入库路径，不在这里处理。
 *
 * 安全性（照搬 `repair-math-delimiters.ts` 的安全模型）：
 * - 默认 dry-run，必须显式 `--apply` 才写文件。
 * - 幂等：重复执行第二次为零改动（落盘后会复验这一点）。
 * - `--apply` 全程持 `acquireVaultLock()`，扫描与落盘都在锁内。
 * - 原地改写、文件名不变，页面正文与索引都不用动。
 * - **不做任何 git 操作** —— 提交时机留给使用者。未提交的改动会被失败 Saga 的 `restoreToHead` 丢弃，
 *   落盘后请尽快审阅并提交。
 *
 * ⚠️ `/api/assets` 的响应头是 `immutable` 一年缓存，文件名又没变：浏览器里已经看过的图要
 * 强制刷新（Cmd+Shift+R）或清缓存才会换成裁过的版本。
 * ⚠️ 裁剪是对已有 WebP 解码后再编码一次，有一轮轻微的有损损失。
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { vaultPath } from '../src/server/config/env';
import { acquireVaultLock } from '../src/server/wiki/vault-mutex';
import { findFigureCrop } from '../src/server/wiki/figure-trim';
import { FIGURE_WEBP_QUALITY } from '../src/server/agents/tools/builtin/checked-figure';

interface Size { width: number; height: number }

export interface FigureRepairPlan {
  before: Size;
  after: Size;
  bytes: Uint8Array;
}

export interface FigureRepair extends FigureRepairPlan {
  /** vault 相对路径，如 `assets/music/<uuid>.webp` */
  relativePath: string;
  absPath: string;
}

/** 这张图要不要裁；要裁则给出裁好的 WebP。不需要处理返回 null。 */
export async function planFigureRepair(bytes: Uint8Array): Promise<FigureRepairPlan | null> {
  const crop = await findFigureCrop(bytes);
  if (!crop) return null;
  const meta = await sharp(bytes).metadata();
  const cropped = await sharp(bytes).extract(crop).webp({ quality: FIGURE_WEBP_QUALITY }).toBuffer();
  return {
    before: { width: meta.width ?? 0, height: meta.height ?? 0 },
    after: { width: crop.width, height: crop.height },
    bytes: new Uint8Array(cropped),
  };
}

/** 扫描资产根目录（`<vault>/assets`）下各 subject 目录里的 WebP，返回需要裁的那些。 */
export async function collectFigureRepairs(assetsRoot: string): Promise<FigureRepair[]> {
  if (!existsSync(assetsRoot)) return [];
  const repairs: FigureRepair[] = [];
  for (const subjectSlug of readdirSync(assetsRoot).sort()) {
    const subjectDir = join(assetsRoot, subjectSlug);
    if (!statSync(subjectDir).isDirectory()) continue;
    for (const filename of readdirSync(subjectDir).sort()) {
      if (!filename.toLowerCase().endsWith('.webp')) continue;
      const absPath = join(subjectDir, filename);
      const plan = await planFigureRepair(new Uint8Array(readFileSync(absPath)));
      if (plan) repairs.push({ ...plan, relativePath: `assets/${subjectSlug}/${filename}`, absPath });
    }
  }
  return repairs;
}

export function figureRepairLine(file: Pick<FigureRepair, 'relativePath' | 'before' | 'after'>): string {
  const ratio = Math.round((file.after.height / file.before.height) * 100);
  return `  ${file.relativePath} —— ${file.before.width}×${file.before.height} → ${file.after.width}×${file.after.height}（高度为原来的 ${ratio}%）`;
}

function summarize(repairs: FigureRepair[]): void {
  for (const file of repairs) console.log(figureRepairLine(file));
  console.log('');
  console.log(`可裁留白的位图 ${repairs.length} 张。`);
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const assetsRoot = vaultPath('assets');

  if (!apply) {
    // dry-run 不持锁：只读
    const repairs = await collectFigureRepairs(assetsRoot);
    if (repairs.length === 0) {
      console.log('没有需要裁留白的位图。');
      return;
    }
    summarize(repairs);
    console.log('（dry-run：未写入任何文件；加 --apply 落盘）');
    return;
  }

  const release = await acquireVaultLock();
  try {
    // 扫描在锁内重做：dry-run 之后 worker 可能又写过图
    const repairs = await collectFigureRepairs(assetsRoot);
    if (repairs.length === 0) {
      console.log('没有需要裁留白的位图。');
      return;
    }
    summarize(repairs);
    for (const file of repairs) writeFileSync(file.absPath, file.bytes);
    console.log(`已写入 ${repairs.length} 个文件。`);

    const leftover = await collectFigureRepairs(assetsRoot);
    if (leftover.length > 0) {
      console.error(`复验失败，仍有可裁的位图：\n${leftover.map((f) => f.relativePath).join('\n')}`);
      process.exitCode = 1;
      return;
    }
    console.log('复验通过：已无可裁留白的位图。');
    console.log('未执行 git 操作 —— 请尽快 `git -C <vault> status` 审阅并提交（未提交的改动会被 Saga 回滚丢弃）。');
    console.log('浏览器对 /api/assets 有一年的 immutable 缓存：已看过的图需要强制刷新才会更新。');
  } finally {
    await release();
  }
}

if (process.argv[1] && process.argv[1].endsWith('repair-figure-whitespace.ts')) {
  void main();
}
