/**
 * CLI script — 给存量 wiki 页面里缺失 `> ` 引用标记的 callout 补上引用块。
 *
 * Usage:
 *   npm run vault:repair-bare-callouts              # dry-run，只打印报告
 *   npm run vault:repair-bare-callouts -- --apply   # 落盘并同步索引
 *
 * 背景：渲染侧 `visitCallouts` 只给 blockquote 打 `data-callout` 标记，裸 `[!type]` 段落
 * 以字面文本露出，quiz 连带不折叠、答案剧透。enricher 护栏已经接进流水线，但**存量页面
 * 不会因此被重写**——本脚本负责那一次性修复。判定与改写复用 `server/wiki/bare-callout.ts`
 * （与护栏同一纯函数），本脚本只负责遍历、报告与落盘。
 *
 * ⚠️ 边界提醒：修复只吸收结构上必然属于 callout 的块（marker 段落、紧随的围栏/`$$`、
 * quiz 的 `---` 与答案）。`[!diagram]` 后面的尾随段落**不会**被吸收——图注与正文论述结构
 * 完全相同、只有语义不同。落盘后请人工核对那几处归属。
 * 设计稿见 `docs/specs/2026-09-15-bare-callout-guard.md`。
 *
 * 安全性（照搬 `repair-quiz-separator.ts` 的安全模型）：
 * - 默认 dry-run，必须显式 `--apply` 才写文件。
 * - 修复是幂等的：重复执行第二次为零改动（落盘后会复验这一点）。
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
import { findBareCalloutViolations, repairBareCallouts } from '../src/server/wiki/bare-callout';

/**
 * 补引用标记会改变正文，而有两类派生物挂在正文的**渲染结果**上，会因此失配：
 *
 * - `page_highlights` / `explain_cards`：`anchor_json` 里的块锚点先比 `(offset, 块原文相等)`，
 *   失败再回落到块原文全文唯一出现（`lib/block-anchor-resolve.ts`）。`[!pitfall] …` 那个段落
 *   变成了 blockquote，块原文随之改变，两级都落空 → 降级为「未锚定」，高亮 / 卡片从页面消失。
 *
 * quiz 证据**不在此列**：裸 callout 页面压根没有 `data-quiz-id`（没有 callout 标记就不切分），
 * 所以不存在「按旧 id 归档的记录」；修复之后 quiz 才第一次有身份。这也正是修这一页的收益之一。
 *
 * 脚本不替用户做取舍，只把附带损伤在 `--apply` 之前摆出来。
 */
interface DerivedArtifacts {
  highlights: number;
  explainCards: number;
}

export interface FileRepair {
  subjectSlug: string;
  slug: string;
  /** vault 相对路径，如 `wiki/linear-algebra/matrix.md` */
  relativePath: string;
  absPath: string;
  /** 被补上引用标记的 callout 数 */
  repaired: number;
  /** 各 callout 的类型，供报告 */
  types: string[];
  /** 判定为违规但**拒绝修复**的（列表项内）；仍以字面文本渲染，需人工处理 */
  skipped: number;
  before: string;
  after: string;
  /** 挂在这一页正文渲染结果上、会因补引用标记而失配的派生物行数；DB 里查不到该 subject 时为 null */
  derived: DerivedArtifacts | null;
}

/** 该页挂了多少条会因正文改写失配的派生物；subject 不在 DB 里（vault 有文件但没索引）返回 null。 */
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
  };
}

function collectRepairs(): FileRepair[] {
  const repairs: FileRepair[] = [];
  const subjectIdBySlug = new Map(listSubjects().map((s) => [s.slug, s.id]));
  // 复用 scanWikiPages 而不是自己 glob：「哪些文件算 wiki 页」只该有一个判定处
  for (const page of scanWikiPages()) {
    const out = repairBareCallouts(page.content);
    // skipped 也要进清单：那些位置仍然是坏的，只是逐行加 `> ` 在列表上下文里结构上就是错的。
    // 只按 repaired 过滤会让「整页 callout 都在列表里」的文件从报告里彻底消失。
    if (out.repaired.length === 0 && out.skipped.length === 0) continue;
    repairs.push({
      subjectSlug: page.subjectSlug,
      slug: page.slug,
      relativePath: page.relativePath,
      absPath: page.path,
      repaired: out.repaired.length,
      types: out.repaired.map((v) => v.type),
      skipped: out.skipped.length,
      before: page.content,
      after: out.content,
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

  for (const file of repairs) {
    const byType = file.types.reduce<Record<string, number>>((a, t) => {
      a[t] = (a[t] ?? 0) + 1; return a;
    }, {});
    const detail = Object.entries(byType).map(([t, n]) => `${t} ${n}`).join(' / ');
    const skip = file.skipped > 0 ? `，${file.skipped} 个拒绝修复` : '';
    console.log(`  ${file.relativePath} —— ${file.repaired} 个 callout（${detail}）${skip}${renderDerived(file.derived)}`);
  }
  const total = repairs.reduce((sum, f) => sum + f.repaired, 0);
  const totalSkipped = repairs.reduce((sum, f) => sum + f.skipped, 0);
  console.log('');
  console.log(`可修复的裸 callout ${total} 个，分布在 ${repairs.filter((f) => f.repaired > 0).length} 个文件。`);

  if (totalSkipped > 0) {
    console.log('');
    console.log(`⚠️  另有 ${totalSkipped} 个**拒绝修复**（在列表项内）。逐行加 \`> \` 会把列表劈开，`);
    console.log('    且产出的引用块首子节点是 list、渲染侧依然拿不到 callout 标记——修了比不修更差。');
    console.log('    这些位置仍以字面文本渲染，需人工把 callout 移出列表后重跑。');
  }

  if (repairs.some((f) => f.types.includes('diagram'))) {
    console.log('');
    console.log('⚠️  含 `[!diagram]`：紧随的围栏/`$$` 会被吸收，但**尾随段落不会**——');
    console.log('    图注与正文论述结构完全相同、只有语义不同，脚本不替你判。落盘后请人工核对归属。');
  }

  const hit = repairs.filter((f) => f.derived && (
    f.derived.highlights > 0 || f.derived.explainCards > 0
  ));
  if (hit.length > 0) {
    console.log('');
    console.log(`⚠️  ${hit.length} 个文件挂着依赖正文渲染结果的派生物，改写后会失配：`);
    console.log('    高亮 / 解释卡片的块锚点定位不到 → 降级为「未锚定」（消失）；');
    console.log('    这些都不可逆（DB 主存，db:rebuild 不可重建）。请先确认可以接受再 --apply。');
  }
}

function renderDerived(d: DerivedArtifacts | null): string {
  if (!d) return '（该 subject 不在 DB 索引里）';
  const parts: string[] = [];
  if (d.highlights > 0) parts.push(`高亮 ${d.highlights}`);
  if (d.explainCards > 0) parts.push(`解释卡片 ${d.explainCards}`);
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
      console.log('没有裸 callout 需要修复。');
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
      console.log('没有裸 callout 需要修复。');
      return;
    }
    summarize(repairs);

    // 这个过滤不是恒等：`repaired === 0 && skipped > 0` 的文件（callout 全在列表项里）
    // 也会进 repairs，但 after === before，不该落盘、也不该进 reindex。
    const toWrite = repairs.filter((file) => file.after !== file.before);
    for (const file of toWrite) writeFileSync(file.absPath, file.after, 'utf8');
    console.log(`已写入 ${toWrite.length} 个文件。`);

    reindex(toWrite);

    // 落盘后复验：用同一套判定确认归零，而不是"应该修好了"
    // 拒绝项不参与复验——它们本来就原样保留，重跑还是同样的 skipped。
    const leftover = repairs
      .map((file) => ({
        path: file.relativePath,
        left: findBareCalloutViolations(readFileSync(file.absPath, 'utf8'))
          .filter((v) => v.repairable).length,
      }))
      .filter((r) => r.left > 0);
    if (leftover.length > 0) {
      console.error(
        `复验失败，仍有裸 callout：\n${leftover.map((r) => `${r.path}: ${r.left} 个`).join('\n')}`,
      );
      process.exitCode = 1;
      return;
    }
    console.log('复验通过：被改动文件内已无可修复的裸 callout。');
    console.log('未执行 git 操作 —— 请尽快 `git -C <vault> diff` 审阅并提交（未提交的修复会被 Saga 回滚丢弃）。');
  } finally {
    await release();
  }
}

if (process.argv[1] && process.argv[1].endsWith('repair-bare-callouts.ts')) {
  void main();
}
