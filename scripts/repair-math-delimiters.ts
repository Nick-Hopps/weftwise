/**
 * CLI script — 把存量 wiki 页面里的 LaTeX 原生定界符 `\(…\)` / `\[…\]` 归一成 `$…$` / `$$…$$`。
 *
 * Usage:
 *   npm run vault:repair-math-delimiters              # dry-run，只打印报告
 *   npm run vault:repair-math-delimiters -- --apply   # 落盘并同步索引
 *
 * 背景：渲染管线的 remark-math 只认 `$` 定界符，而阅读页正文走 `selectionBlocks: true`
 * 刻意不做渲染端归一（归一改变字符串长度会让选区 offset 错位）。落库侧归一已经接进
 * Saga `createChangeset` 与 ZIP 导入，但**存量页面不会因此被重写**——本脚本负责那一次性修复。
 * 判定与改写复用 `lib/math-delimiters.ts`（与落库侧同一纯函数），本脚本只负责遍历、报告与落盘。
 * 设计稿见 `docs/specs/2026-09-15-math-delimiter-write-side-normalization.md`。
 *
 * 安全性（照搬 `repair-quiz-separator.ts` 的安全模型）：
 * - 默认 dry-run，必须显式 `--apply` 才写文件。
 * - 归一是幂等的：重复执行第二次为零改动（落盘后会复验这一点）。
 * - `--apply` 全程持 `acquireVaultLock()`（跨进程文件锁）—— worker 与 Next.js 路由都是
 *   独立进程，vault 是个**并发写入**的仓库。不持锁就可能读到旧内容再覆盖掉 Saga 刚提交的版本，
 *   故扫描与落盘都在锁内完成。
 * - 落盘后按 subject 分组调 `indexTouchedPages` 同步 `content_hash` 与 FTS body。
 * - **不做任何 git 操作** —— vault 工作区常有不相关的未提交改动，提交时机留给使用者。
 *
 * ⚠️ 因为不 commit，修复只存在于工作区。若在提交前有 Saga 失败触发 `restoreToHead`，
 * 这批未提交改动会被一并丢弃 —— 落盘后请尽快审阅并提交。
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { scanWikiPages } from '../src/server/wiki/wiki-store';
import { indexTouchedPages } from '../src/server/wiki/indexer';
import { acquireVaultLock } from '../src/server/wiki/vault-mutex';
import { buildUnifiedDiff } from '../src/server/wiki/unified-diff';
import { listSubjects } from '../src/server/db/repos/subjects-repo';
import { normalizeMathDelimitersWithStats } from '../src/lib/math-delimiters';

export interface FileRepair {
  subjectSlug: string;
  slug: string;
  /** vault 相对路径，如 `wiki/linear-algebra/matrix.md` */
  relativePath: string;
  absPath: string;
  /** 被改写的定界符对数 */
  replacements: number;
  before: string;
  after: string;
}

function collectRepairs(): FileRepair[] {
  const repairs: FileRepair[] = [];
  // 复用 scanWikiPages 而不是自己 glob：「哪些文件算 wiki 页」只该有一个判定处
  for (const page of scanWikiPages()) {
    const { text, replacements } = normalizeMathDelimitersWithStats(page.content);
    if (replacements === 0) continue;
    repairs.push({
      subjectSlug: page.subjectSlug,
      slug: page.slug,
      relativePath: page.relativePath,
      absPath: page.path,
      replacements,
      before: page.content,
      after: text,
    });
  }
  return repairs.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

function summarize(repairs: FileRepair[]): void {
  // 复用 vault 自己的 diff 渲染器，而不是另写一个：审阅这批改动的人看到的应该与
  // History / revert 预览是同一种格式。
  console.log(buildUnifiedDiff(repairs.map((file) => ({
    action: 'update' as const,
    path: file.relativePath,
    before: file.before,
    after: file.after,
  }))));

  for (const file of repairs) {
    console.log(`  ${file.relativePath} —— ${file.replacements} 处`);
  }
  const total = repairs.reduce((sum, f) => sum + f.replacements, 0);
  console.log('');
  console.log(`LaTeX 原生定界符 ${total} 处，分布在 ${repairs.length} 个文件。`);
}

function reindex(repairs: FileRepair[]): void {
  const subjectIdBySlug = new Map(listSubjects().map((s) => [s.slug, s.id]));
  const slugsBySubject = new Map<string, string[]>();
  for (const file of repairs) {
    const list = slugsBySubject.get(file.subjectSlug) ?? [];
    list.push(file.slug);
    slugsBySubject.set(file.subjectSlug, list);
  }

  for (const [subjectSlug, slugs] of slugsBySubject) {
    const subjectId = subjectIdBySlug.get(subjectSlug);
    if (!subjectId) {
      console.warn(`跳过索引同步：数据库里没有 subject "${subjectSlug}"（${slugs.length} 页）`);
      continue;
    }
    indexTouchedPages(subjectId, slugs);
    console.log(`已重建索引：${subjectSlug} ${slugs.length} 页`);
  }
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');

  if (!apply) {
    // dry-run 不持锁：只读，且报告本身就可能因并发写入过时，不值得阻塞 worker
    const repairs = collectRepairs();
    if (repairs.length === 0) {
      console.log('没有需要归一的数学定界符。');
      return;
    }
    summarize(repairs);
    console.log('（dry-run：未写入任何文件；加 --apply 落盘）');
    return;
  }

  const release = await acquireVaultLock();
  try {
    // 扫描必须在锁内重做：dry-run 之后 worker 可能又改过页，用旧快照落盘会覆盖它的提交
    const repairs = collectRepairs();
    if (repairs.length === 0) {
      console.log('没有需要归一的数学定界符。');
      return;
    }
    summarize(repairs);

    for (const file of repairs) writeFileSync(file.absPath, file.after, 'utf8');
    console.log(`已写入 ${repairs.length} 个文件。`);

    reindex(repairs);

    // 落盘后复验：用同一套判定确认归零，而不是"应该修好了"
    const leftover = repairs
      .map((file) => ({
        path: file.relativePath,
        left: normalizeMathDelimitersWithStats(readFileSync(file.absPath, 'utf8')).replacements,
      }))
      .filter((r) => r.left > 0);
    if (leftover.length > 0) {
      console.error(
        `复验失败，仍有可归一的定界符：\n${leftover.map((r) => `${r.path}: ${r.left} 处`).join('\n')}`,
      );
      process.exitCode = 1;
      return;
    }
    console.log('复验通过：被改动文件内已无可归一的 LaTeX 原生定界符。');
    console.log('未执行 git 操作 —— 请尽快 `git -C <vault> diff` 审阅并提交（未提交的修复会被 Saga 回滚丢弃）。');
  } finally {
    await release();
  }
}

if (process.argv[1] && process.argv[1].endsWith('repair-math-delimiters.ts')) {
  void main();
}
