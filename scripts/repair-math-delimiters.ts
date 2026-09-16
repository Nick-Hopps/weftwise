/**
 * CLI script — 把存量 wiki 页面里的 LaTeX 原生定界符 `\(…\)` / `\[…\]` 归一成 `$…$` / `$$…$$`，
 * 并把跨行 `$$` 围栏与内容同行的块（形态 A，`$$\begin{aligned}…\end{aligned}$$`）重铺为首尾独占行
 * （2026-09-16，见 `docs/specs/2026-09-16-math-fence-reflow-and-lint.md`）。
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
import * as highlightsRepo from '../src/server/db/repos/highlights-repo';
import * as explainCardsRepo from '../src/server/db/repos/explain-cards-repo';
import * as evidenceRepo from '../src/server/db/repos/evidence-repo';
import { LOCAL_USER_ID } from '../src/server/middleware/user';
import { normalizeMathDelimitersWithStats, type MathDelimiterStats } from '../src/lib/math-delimiters';

/**
 * 归一会改变正文，而有三类派生物挂在正文的**渲染结果**上，会因此失配：
 *
 * - `page_highlights` / `explain_cards`：`anchor_json` 里的块锚点先比 `(offset, 块原文相等)`，
 *   失败再回落到块原文全文唯一出现（`lib/block-anchor-resolve.ts`）。归一改了块原文，
 *   两级都落空 → 降级为「未锚定」，用户看到高亮 / 卡片消失（不是静默数据损坏，但也不好受）。
 * - quiz 类 `page_evidence`：`data-quiz-id = fnv1a(collectPlainText(题面))`，而
 *   `collectPlainText` 只收 `text`/`inlineCode`/`code`。`\(x\)` 被 Markdown 当转义、以 `(x)` 计入哈希；
 *   归一成 `$x$` 后变成 `inlineMath` 节点，**不计入** → id 改变，按旧 id 归档的「答对过」失配。
 *   **只影响题面含公式的 quiz**（实测：含公式 `67365321`→`a83a320a`；不含公式哈希不变）。
 *
 * 脚本不替用户做取舍，只把附带损伤在 `--apply` 之前摆出来。
 */
interface DerivedArtifacts {
  highlights: number;
  explainCards: number;
  quizEvidence: number;
}

export interface FileRepair {
  subjectSlug: string;
  slug: string;
  /** vault 相对路径，如 `wiki/linear-algebra/matrix.md` */
  relativePath: string;
  absPath: string;
  /** 被改写的定界符对数 */
  replacements: number;
  /** 被重铺的跨行 `$$` 块数（形态 A：围栏与内容同行，2026-09-16） */
  reflowed: number;
  /** 因容器前缀不一致而拒绝归一、仍以字面文本渲染的对数（需人工处理） */
  skipped: number;
  before: string;
  after: string;
  /** 挂在这一页正文渲染结果上、会因归一失配的派生物行数；DB 里查不到该 subject 时为 null */
  derived: DerivedArtifacts | null;
}

/** 该页挂了多少条会因归一失配的派生物；subject 不在 DB 里（vault 有文件但没索引）返回 null。 */
function readDerived(
  subjectIdBySlug: Map<string, string>,
  subjectSlug: string,
  slug: string,
): DerivedArtifacts | null {
  const subjectId = subjectIdBySlug.get(subjectSlug);
  if (!subjectId) return null;
  return {
    highlights: highlightsRepo.listForPage(subjectId, slug).length,
    explainCards: explainCardsRepo.listForPage(subjectId, slug).length,
    quizEvidence: evidenceRepo
      .listForPage(LOCAL_USER_ID, subjectId, slug)
      .filter((row) => row.kind === 'quiz-correct' || row.kind === 'quiz-wrong').length,
  };
}

type RepairCounts = Pick<MathDelimiterStats, 'replacements' | 'reflowed' | 'skipped'>;

/**
 * 这一页要不要进报告：三类计数任一非零。
 * skipped 也要进清单——那些位置仍然是坏的，只是脚本不敢替用户猜怎么铺前缀；
 * 只按 replacements 过滤会让「整页全是拒绝项」或「整页只有 `$$\begin{aligned}`」的文件从报告里彻底消失。
 */
export function hasRepairWork(stats: RepairCounts): boolean {
  return stats.replacements + stats.reflowed + stats.skipped > 0;
}

/** 落盘后复验的判据：只计**可自动归一**的两类；拒绝项本来就原样保留，重跑还是同样的 skipped。 */
export function remainingRepairWork(stats: RepairCounts): number {
  return stats.replacements + stats.reflowed;
}

/** 逐文件报告行：换定界符 / 重铺围栏 / 拒绝项分别列出，零项不出现。 */
export function repairSummaryLine(
  file: Pick<FileRepair, 'relativePath' | 'replacements' | 'reflowed' | 'skipped' | 'derived'>,
): string {
  const parts: string[] = [];
  if (file.replacements > 0) parts.push(`换定界符 ${file.replacements} 处`);
  if (file.reflowed > 0) parts.push(`重铺围栏 ${file.reflowed} 处`);
  if (file.skipped > 0) parts.push(`${file.skipped} 处拒绝归一`);
  return `  ${file.relativePath} —— ${parts.join('，')}${renderDerived(file.derived)}`;
}

function collectRepairs(): FileRepair[] {
  const repairs: FileRepair[] = [];
  const subjectIdBySlug = new Map(listSubjects().map((s) => [s.slug, s.id]));
  // 复用 scanWikiPages 而不是自己 glob：「哪些文件算 wiki 页」只该有一个判定处
  for (const page of scanWikiPages()) {
    const stats = normalizeMathDelimitersWithStats(page.content);
    if (!hasRepairWork(stats)) continue;
    const { text, replacements, reflowed, skipped } = stats;
    repairs.push({
      subjectSlug: page.subjectSlug,
      slug: page.slug,
      relativePath: page.relativePath,
      absPath: page.path,
      replacements,
      reflowed,
      skipped,
      before: page.content,
      after: text,
      derived: readDerived(subjectIdBySlug, page.subjectSlug, page.slug),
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

  for (const file of repairs) console.log(repairSummaryLine(file));
  const total = repairs.reduce((sum, f) => sum + f.replacements, 0);
  const totalReflowed = repairs.reduce((sum, f) => sum + f.reflowed, 0);
  const totalSkipped = repairs.reduce((sum, f) => sum + f.skipped, 0);
  console.log('');
  console.log(`可归一的 LaTeX 原生定界符 ${total} 处，分布在 ${repairs.filter((f) => f.replacements > 0).length} 个文件。`);
  console.log(`可重铺的跨行 \`$$\` 围栏（形态 A）${totalReflowed} 处，分布在 ${repairs.filter((f) => f.reflowed > 0).length} 个文件。`);

  if (totalSkipped > 0) {
    console.log('');
    console.log(`⚠️  另有 ${totalSkipped} 处**拒绝归一**（容器前缀与 \\[ 那行不一致，自动重铺会猜错并吞掉公式内容）。`);
    console.log('    这些位置仍以字面文本渲染，需人工把公式各行的缩进 / `>` 前缀对齐后重跑。');
  }

  const hit = repairs.filter((f) => f.derived && (
    f.derived.highlights > 0 || f.derived.explainCards > 0 || f.derived.quizEvidence > 0
  ));
  if (hit.length > 0) {
    console.log('');
    console.log(`⚠️  ${hit.length} 个文件挂着依赖正文渲染结果的派生物，归一后会失配：`);
    console.log('    高亮 / 解释卡片的块锚点定位不到 → 降级为「未锚定」（消失）；');
    console.log('    题面含公式的 quiz 其 data-quiz-id 会变 → 按旧 id 归档的「答对过」失配。');
    console.log('    这些都不可逆（DB 主存，db:rebuild 不可重建）。请先确认可以接受再 --apply。');
  }
}

function renderDerived(d: DerivedArtifacts | null): string {
  if (!d) return '（该 subject 不在 DB 索引里）';
  const parts: string[] = [];
  if (d.highlights > 0) parts.push(`高亮 ${d.highlights}`);
  if (d.explainCards > 0) parts.push(`解释卡片 ${d.explainCards}`);
  if (d.quizEvidence > 0) parts.push(`quiz 证据 ${d.quizEvidence}`);
  return parts.length > 0 ? `，⚠️ 派生物：${parts.join(' / ')}` : '';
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

    const toWrite = repairs.filter((file) => file.after !== file.before);
    for (const file of toWrite) writeFileSync(file.absPath, file.after, 'utf8');
    console.log(`已写入 ${toWrite.length} 个文件。`);

    reindex(toWrite);

    // 落盘后复验：用同一套判定确认**可归一项**归零，而不是"应该修好了"。
    // 拒绝项不参与复验——它们本来就原样保留，重跑还是同样的 skipped。
    const leftover = repairs
      .map((file) => ({
        path: file.relativePath,
        left: remainingRepairWork(normalizeMathDelimitersWithStats(readFileSync(file.absPath, 'utf8'))),
      }))
      .filter((r) => r.left > 0);
    if (leftover.length > 0) {
      console.error(
        `复验失败，仍有可归一的定界符：\n${leftover.map((r) => `${r.path}: ${r.left} 处`).join('\n')}`,
      );
      process.exitCode = 1;
      return;
    }
    console.log('复验通过：被改动文件内已无可归一的定界符或可重铺的 `$$` 围栏。');
    console.log('未执行 git 操作 —— 请尽快 `git -C <vault> diff` 审阅并提交（未提交的修复会被 Saga 回滚丢弃）。');
  } finally {
    await release();
  }
}

if (process.argv[1] && process.argv[1].endsWith('repair-math-delimiters.ts')) {
  void main();
}
