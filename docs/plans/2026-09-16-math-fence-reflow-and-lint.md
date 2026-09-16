# 实施计划：跨行 `$$` 围栏重铺 + malformed-math lint

Spec：[2026-09-16-math-fence-reflow-and-lint.md](../specs/2026-09-16-math-fence-reflow-and-lint.md)

每个任务「先写失败测试 → 实现 → 跑绿」，独立可评审。机制按「并存加新 → 原子切换 → 删旧」推进：T1 只加能力不改调用方行为（计数为 0 时输出逐字节不变），T2 起才有可观测变化。

## T1 归一函数：`$$` 保护区分支加形态 A 重铺

失败测试（`src/lib/__tests__/math-delimiters-stats.test.ts` 新增 describe）：

- 子形态 1/2/3 × 顶格 → 输出围栏形态，`reflowed === 1`，`replacements === 0`。
- 子形态 1 × 列表缩进（`  $$\begin{aligned}` … `  \end{aligned}$$`）→ 各行前缀重铺，容器不撕裂（渲染断言用 remark 解析出 `listItem > math`）。
- 子形态 1 × `> ` blockquote（enricher callout 形态）→ `> $$` / `> …` / `> $$`。
- 混合前缀（内部某行少缩进）→ 原样保留，`skipped === 1`，`reflowed === 0`。
- 单行 `$$x=1 \tag{$\ast$}$$` → 逐字节不变、零计数（C4：形态 B 不治）。
- 已合规围栏块（含块内单 `$`、含 `\\` 换行）→ 逐字节不变、零计数。
- `\tag{$\ast$}` 在跨行形态 A 块内 → 闭合仍取下一个 `$$`，重铺正确（C6）。
- 全篇无闭合 `$$X\n…` → 原样保留、零计数。
- 幂等：所有重铺输出再归一一次零改动（C9）。
- 本篇修复前原文 fixture（`src/lib/__tests__/fixtures/cramers-rule-before.md`，从 vault `1abcff3^` 导出）→ `reflowed === 5`（`\tag` 那条是单行，不计），输出与 `1abcff3` 版本仅差第 207 行（该行是形态 B，手修时顺带改的）。

实现：`normalizeMathDelimitersWithStats` 的 `two === '$$'` 分支按 spec §1 改写；`MathDelimiterStats` 加 `reflowed`；`layoutDisplay` 复用，若需微调（首段来自 `$$` 同行）保持既有 `\[` 用例全绿。文档注释补形态 A 的判定与 remark-math 规则出处。

## T2 落库日志分计数

失败测试（`src/server/wiki/__tests__/`）：`createChangeset` 送入形态 A 内容 → 落盘围栏形态；日志 spy 捕获到含 `reflowed` 的 warn，且不含 `replaced`；反之送 `\(` 内容只出 `replaced`。ZIP 导入同断言（`src/server/subjects/__tests__/`）。

实现：`wiki-transaction.ts::normalizeEntries` 与 `subject-archive.ts` 改用 `WithStats`，按计数分别打日志。

## T3 lint 规则 `malformed-math`

失败测试：

- `src/server/services/__tests__/lint-deterministic.test.ts`：注入形态 A 页 → 一条 `malformed-math`，`severity: 'warning'`，`evidence[0].quote` 含 `reflowed 1`；再注入第二处 → 仍一条，`description` 相同（C10 由 T4 的 ID 测试收口）；正常页零 finding；混合前缀页 → `suggestedFix` 含「人工处理」。
- `lint-latest.test.ts`：历史快照里的 `malformed-math` 通过 `isHistoricalFinding`。
- `remediation-router.test.ts`：`malformed-math` 路由到确定性 fix 路径。
- `src/lib/__tests__/health-snapshot.test.ts` / `src/components/health/__tests__/lint-findings.test.ts`：新类型有标签、有分类、不落进未知桶。

实现：`contracts.ts` 类型联合；`lint-deterministic.ts::checkMalformedMath` 并注册进 `runDeterministicChecksForSubject`；`lint-latest.ts::LINT_FINDING_TYPES`；`remediation-router.ts` case；`health-snapshot.ts`、`finding-row.tsx` 文案（中英 i18n 若有）。

## T4 fix 确定性 pre-pass

失败测试（`fix-deterministic.test.ts` / `fix-service.test.ts`）：

- `partitionFindings` 把 `malformed-math` 分入 `frontmatter`（确定性）桶。
- 含 1 条 missing-frontmatter + 1 条 malformed-math 的工作清单 → 一次 `createChangeset`、两条 update entry、`fix:deterministic` 文案含两类计数。
- malformed-math 页落盘后为围栏形态（证明归一发生在漏斗，fix 自身未调归一）。
- 混合前缀页 → entry 内容与原文相等 → 记为零写入，finding 保留标 `failed`（`isUnresolvedOutcome`）。
- finding ID：同页先 1 处后 2 处坏块，`identifyFindings` 产出同一 ID（C10）。

实现：`DETERMINISTIC_FIX_TYPES` 加类型；`fix-service.ts` pre-pass 对该类型 push 原文 entry；零写入判定与 emit 文案。

## T5 prompt 加固

- 先计算 `examples/skills/{ingest-writer,ingest-writer-outline,ingest-writer-section,ingest-enricher}.md` **改动前** sha256，追加进 `BUILTIN_UPGRADE_HASHES`；`builtin-manifest.test.ts` 断言包含。
- 四个 skill 补 spec §5 反例文案，`version` +1；`examples-roundtrip.test.ts` / `skill-contracts.test.ts` 保持全绿。
- `llm/prompts/{fix,curate,merge,split}-prompt.ts` 补半句；若有 prompt 看门测试则补断言，没有则在对应 `__tests__` 新增「含 own line 反例」断言。

## T6 repair 脚本报告加 `reflowed` 列 + 存量 dry-run

- `scripts/__tests__/` 对应测试：报告行含 `reflowed`；复验判据 `replacements + reflowed` 归零。
- 实现后跑 `npm run vault:repair-math-delimiters`（dry-run），预期全 vault `reflowed` 为 0（本篇已手修），把命令与输出记入 spec 验证记录。

## T7 文档同步

- `AGENTS.md` 「数学定界符归一的落点」决策行补一句：形态 A 重铺 + Health 可见；`src/lib/CLAUDE.md`、`CHANGELOG.md` 同步。
- 若 `src/app/CLAUDE.md` 列有 finding 类型清单，补 `malformed-math`。

## 收口

- 全量 `npm test`、`npx tsc --noEmit`、`next lint`。
- 浏览器实测：`/wiki/cramers-rule-and-adjugate` 正常；对一个注入形态 A 的测试页跑 lint → Health 出现 finding → 跑 fix → 页面修好、finding 消失。
- 派干净上下文子代理基于 commit 范围评审（只给 spec 与 diff），Critical / Important 修完再合；Minor 记 spec「评审处置」。
- `--no-ff` 合入 main，合并结果上重跑全量验证。
