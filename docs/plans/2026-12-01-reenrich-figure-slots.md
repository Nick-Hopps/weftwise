# Plan：存量页的图位

spec：`docs/specs/2026-12-01-reenrich-figure-slots.md` · 分支 `feat/reenrich-figure-slots`（worktree `.worktrees/feat-reenrich-figure-slots`）

每个任务：先写失败测试 → 实现 → 该文件测试绿 → 一个提交。

## T1 `reenrich-supplement` v4

- 文件：`examples/skills/reenrich-supplement.md`、`src/server/agents/skills/builtin-manifest.ts`、`src/server/agents/skills/__tests__/skill-contracts.test.ts`、`builtin-manifest.test.ts`。
- 看门测试先行：两条新权限（替换模拟空间结构的文字块、新增图位）；事实保留的硬性条件；替换范围（表格、列表、真实代码、序列不动）；「Figure slots」一节与 `ingest-writer` 的同名一节逐字一致（测试直接比较两段文本）；不新增 `[!type]` callout 的规则仍在。
- skill：按 spec「设计」改「What you may do」「What you must NOT do」与 Rules 2；追加 writer 的「Figure slots」一节。
- v3 原版哈希登记进 `BUILTIN_UPGRADE_HASHES`；版本门不抬。

## T2 文档

- `src/server/agents/CLAUDE.md` 变更记录、`CHANGELOG.md`。

## T3 真实验收

克隆环境（vault 与数据库副本），worktree 代码，临时 worker 指向克隆。re-enrich `music-theory-guitar/guitar-fretboard-and-octaves` 与 `music-theory-guitar/chord-degrees-and-progressions`，按 spec「成功标准」四项逐块人工复核，结果记入 spec。第 2 或第 4 项不达标回到 T1 改规则。

## T4 收口

全量验证 → 问 Nick 是否评审 → 问 Nick 后 `--no-ff` 合并 → 合并结果上重跑验证。
