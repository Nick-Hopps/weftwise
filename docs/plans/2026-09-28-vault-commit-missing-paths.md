# Vault 提交跳过从未存在的路径 实现计划

- spec：[docs/specs/2026-09-28-vault-commit-missing-paths.md](../specs/2026-09-28-vault-commit-missing-paths.md)
- 分支：`fix/vault-commit-missing-paths`（worktree `.claude/worktrees/vault-commit-missing-paths`）

## T1 `commitVaultChanges` 过滤不可暂存路径

- 测：新增 `src/server/git/__tests__/git-service-commit.test.ts`（真实临时 vault：`ensureVaultRepo` 初始化）——
  - 已提交目录 A 删除、新建文件 B、再传入从未存在的 `raw/ghost`：提交成功，A 的删除与 B 的新增都在新提交里，工作区干净；
  - 仅传入从未存在的路径：不抛错、HEAD 不变。
  - 先跑红（修复前 `git add` fatal）。
- 改：`git-service.ts::commitVaultChanges` 在 `git.add(files)` 前过滤：`existsSync(vaultPath(p))` 或 `listTrackedVaultFiles` 返回的文件中有 `=== p` 或以 `p/` 开头者；过滤后为空跳过 `add`。

## T2 删除学习路线的冗余判断

- 改：`src/app/api/subjects/[id]/route.ts`、`src/app/api/reset/route.ts`、`src/server/subjects/subject-archive.ts` 去掉 `hadReadingPath` / `hadReadingPathRoot` / `existsSync(dirs['reading-path'])` 条件，清单目录与其他目录一样固定进提交路径。
- 测：相应路由 / 归档测试中「清单不存在时不进 commit」的断言改为「始终在 commit 路径中」（mock 的 commit 不再承担过滤职责，过滤由 T1 在真实 git 层保证）；归档往返测试（真实 git）确认无清单时提交照常。

## T3 文档与验证

- `src/server/git` 无模块文档；在 `src/server/CLAUDE.md` 变更记录、`src/app/CLAUDE.md` 变更记录各补一行，更正 2026-09-28 学习路线条目里「既有隐患未处理」的表述；`CHANGELOG.md` 加一条。
- 全量 `tsc` / `lint` / `vitest`，结论写入 spec「验证记录」。
