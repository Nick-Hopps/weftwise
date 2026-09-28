# Vault 提交跳过从未存在的路径

## 目的

`git-service.ts::commitVaultChanges(message, files)` 把调用方给的路径原样交给 `git add`。实测（2026-09-28）：

- 路径存在于磁盘 → 正常暂存；
- 路径已删除但仍在 git 索引 → 正常暂存删除；
- 路径**从未存在**（磁盘与索引都没有）→ `fatal: pathspec … did not match any files`，退出码 128，**整次 `git add` 失败**。

subject 删除（`DELETE /api/subjects/[id]`）、`/api/reset`（单 subject 与全量）、Subject ZIP 导入都会把 `raw/<slug>`、`.llm-wiki/sources/<slug>`、`assets/<slug>` 这类固定目录一并交给提交；只有 URL / 提示词来源的主题本就没有 `raw/`。三处调用方把 git 错误当「非致命」吞掉，结果是磁盘与 DB 已改、**提交没有发生**，vault 留下未提交改动，后续 Saga 回滚还可能把它们冲掉。

既有先例：`sources/source-rollback.ts`、`sources/source-dedup-cleanup.ts` 各自在调用前用 `listTrackedVaultFiles` 过滤；2026-09-28 学习路线在删除 / reset / 导入处加了「清单目录存在才提交」。同一规则已有三份实现。

## 目标不变量

> 交给 `commitVaultChanges` 的路径里混入从未存在的路径，不影响其余路径的提交。

## 决策（Nick 2026-09-28 批准）

- **D1 在 `commitVaultChanges` 一处修**：`git add` 前只保留「磁盘上存在」或「git 索引中有该路径（或其下）文件」的路径；索引判定复用 `listTrackedVaultFiles`（一次 `git ls-files`）。过滤后为空则不暂存，按既有「无 staged 即返回 HEAD」语义返回。
- **D2 Saga 提交不受影响**：create / update 的文件在磁盘上，delete 的文件在索引里，都能通过过滤。
- **D3 删除学习路线的冗余判断**：删除 / reset / 导入处的「清单目录存在才进提交」随之多余，按「并存加新 → 切换 → 删旧」删掉。
- **D4 不动既有先例**：`source-rollback` / `source-dedup-cleanup` 的调用前过滤仍然正确（后者还要据此判断走 `commitStagedVaultChanges` 分支），本次不改。
- **D5 不传 files（`git add .`）的调用行为不变。**

## 成功标准

1. 真实临时 git 仓库复现测试：提交路径含一个从未存在的目录时，其余真实改动（新增与删除）被提交；修复前该测试失败。
2. 全部路径都从未存在时不抛错、不产生提交、返回当前 HEAD。
3. 删除 / reset / 导入的既有测试通过（清单目录断言改为「始终在提交路径中」也不再导致失败）。
4. `npx tsc --noEmit -p tsconfig.json` / `npm run lint`（不新增告警）/ `npx vitest run` 全绿。

## 评审处置（独立子代理，范围 `7c23600f..dc4be9c7`）

- **C1 采纳（Critical）**：`listTrackedVaultFiles` 用默认 `git ls-files`，`core.quotePath=true` 把非 ASCII 与 `"` 转义成带引号八进制（实测 `wiki/s/中文.md` → `"wiki/s/\344\270\255\346\226\207.md"`），与原始路径对不上 → 已跟踪的中文路径删除被判为「从未存在」而过滤掉。项目 slug 保留 CJK，Saga 删除 / 改名中文页会漏提交删除（operation 仍标 applied），属本次修复引入的回归。修法：`ls-files -z` + `split('\0')`（顺带让 `source-rollback` 等既有调用方拿到原样路径）。先写中文单文件、仅含中文文件的目录、含引号文件名三条真实 git 用例跑红再修。
- **M1 采纳**：入参统一 `path.posix.normalize` 并去尾部 `/`（`./wiki/...` 此前会被误滤）；有对应用例。当前调用方均传规范相对路径，属防御。
- **M2 记录（语义变化，可接受）**：Saga 中一个从未存在页面的 `delete` 条目以前 git fatal → 回滚抛错，现在被跳过；若它是唯一条目，changeset 以零提交的 `applied` 结束。create/update 空内容在校验阶段已被拒，只有删除是幂等放行。
- **M3 采纳**：测试恢复 `VAULT_PATH` 时原值为 undefined 改用 `delete`，不写入字符串 `"undefined"`。
- **M4 采纳**：见 C1 / M1 新增用例，覆盖单文件相等分支与非 ASCII。

## 验证记录（2026-09-28，分支 fix/vault-commit-missing-paths）

- T1 复现测试先红（`fatal: pathspec 'raw/s' did not match any files`）后绿；评审 C1 / M1 三条新增用例先红后绿。
- 真实 git 探针：从未存在路径 `git add` 退出码 128；已删除且已跟踪路径正常暂存。
- 评审修正后：`npx vitest run` 396 文件 / 3782 用例通过（exit 0）；`npx tsc --noEmit -p tsconfig.json` exit 0；`npm run lint` exit 0。
