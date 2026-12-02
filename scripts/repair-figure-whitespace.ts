/**
 * CLI script — 给存量的核查位图裁掉四周留白，并把长边缩到入库上限（640）。
 *
 * Usage:
 *   npm run vault:repair-figure-whitespace              # dry-run，只打印报告
 *   npm run vault:repair-figure-whitespace -- --apply   # 原地改写文件
 *
 * 背景：生图通道按固定画布出图（1536×1024），内容常只占中间一条，线稿又画得稀，图在正文里
 * 显得很大。新图入库时已经裁并缩（`checked-figure.ts::toStoredImage`），但**存量图不会因此被重写**
 * ——本脚本负责那一次性修复。整形复用 `server/wiki/figure-trim.ts`（与入库同一函数）。
 * 设计稿见 `docs/specs/2026-12-02-figure-trim-whitespace.md`。
 *
 * 范围：`assets/<subject>/*.webp` 里的**白底图**（四角都接近白色）。文件里没存图的风格，
 * 白底判定用来把满幅的插画挡在外面——插画按原尺寸入库，不能缩。两个已知的不准：
 * 白底的插画会被当成示意图缩小；生图后端若返回 WebP，卡片例图、选区配图也会落成 `.webp` 被扫到。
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
 * ⚠️ 处理是对已有 WebP 解码后再编码一次，有一轮轻微的有损损失；缩小不可逆，大图只在 vault 的 git 历史里。
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { vaultPath } from '../src/server/config/env';
import { acquireVaultLock } from '../src/server/wiki/vault-mutex';
import { fitDiagramForStorage, isWhiteBackgroundFigure } from '../src/server/wiki/figure-trim';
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

/** 这张图要不要裁留白或缩小；要则给出处理好的 WebP。不需要处理返回 null。 */
export async function planFigureRepair(bytes: Uint8Array): Promise<FigureRepairPlan | null> {
  // 只处理白底图。文件里没存风格，满幅的插画（原尺寸入库）靠这条挡在外面；坏文件同样在这里返回。
  if (!(await isWhiteBackgroundFigure(bytes))) return null;
  try {
    const fit = await fitDiagramForStorage(bytes);
    if (!fit.changed) return null;
    const meta = await sharp(bytes).metadata();
    const stored = await fit.image.webp({ quality: FIGURE_WEBP_QUALITY }).toBuffer();
    return {
      before: { width: meta.width ?? 0, height: meta.height ?? 0 },
      after: fit.size,
      bytes: new Uint8Array(stored),
    };
  } catch {
    return null;
  }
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
  return `  ${file.relativePath} —— ${file.before.width}×${file.before.height} → ${file.after.width}×${file.after.height}`;
}

function summarize(repairs: FigureRepair[]): void {
  for (const file of repairs) console.log(figureRepairLine(file));
  console.log('');
  console.log(`需要裁留白或缩小的位图 ${repairs.length} 张。`);
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const assetsRoot = vaultPath('assets');

  if (!apply) {
    // dry-run 不持锁：只读
    const repairs = await collectFigureRepairs(assetsRoot);
    if (repairs.length === 0) {
      console.log('没有需要处理的位图。');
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
      console.log('没有需要处理的位图。');
      return;
    }
    summarize(repairs);
    for (const file of repairs) writeFileSync(file.absPath, file.bytes);
    console.log(`已写入 ${repairs.length} 个文件。`);

    const leftover = await collectFigureRepairs(assetsRoot);
    if (leftover.length > 0) {
      console.error(`复验失败，仍有需要处理的位图：\n${leftover.map((f) => f.relativePath).join('\n')}`);
      process.exitCode = 1;
      return;
    }
    console.log('复验通过：已无需要处理的位图。');
    console.log('未执行 git 操作 —— 请尽快 `git -C <vault> status` 审阅并提交（未提交的改动会被 Saga 回滚丢弃）。');
    console.log('浏览器对 /api/assets 有一年的 immutable 缓存：已看过的图需要强制刷新才会更新。');
  } finally {
    await release();
  }
}

if (process.argv[1] && process.argv[1].endsWith('repair-figure-whitespace.ts')) {
  void main();
}
