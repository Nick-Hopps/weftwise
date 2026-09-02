# Plan：定期维护整体退役

Spec：`docs/specs/2026-09-02-maintenance-retirement.md`
分支：`chore/maintenance-retirement`（worktree 隔离）

删除顺序原则：从消费者到数据层，每个任务后 `tsc --noEmit` + 相关测试绿，可独立评审。

## T1 调度层

- 删 `worker.ts::maintenanceTick`/`shouldSweep` 及 tick 调用与 imports；保留基础卫生操作。
- 删 `services/maintenance-scheduler.ts` + `__tests__/maintenance-scheduler.test.ts`。
- worker 测试中 sweep 相关用例移除；验证 `worker.test.ts`/`worker-terminal-consistency.test.ts` 绿。

## T2 API / 设置 / UI

- 删 `app/api/maintenance/`（status、due-pages 两路由 + 测试）。
- `app/api/settings/route.ts` 去 4 字段；`settings-repo.ts` 删 maintenance getters/setter + `maintenance-settings.test.ts`。
- `settings-content.tsx` 删 `MaintenancePanel` 等；`settings-categories.ts` 删 section；i18n 两语言删 key。
- `contracts.ts` 删 `Maintenance*` schema/类型与 `AppSettings` 4 字段（`MaturityState`/`PageMaturity` 留到 T4 与 repo 同删）。

## T3 写侧钩子

- `reenrich-service.ts`：删 `deriveMaturityUpdate`、成熟度回写段与相关 imports；删 `services/maintenance-policy.ts`、`services/page-quality-signal.ts` 及各自测试；`reenrich-service.test.ts` 删成熟度用例。确认 `lint-deterministic::checkStaleSourcesForPage` 尚有 lint 消费者则保留。
- `indexer.ts`：删 `ensureRow`/`bumpNeighbor` 段。
- `page-identity-migration.ts`：删 maturity 迁移段（含相关测试用例）。
- `subjects-repo.ts`：删级联删除中的 maturity 行（同步 `subjects-cascade-delete.test.ts`）。
- `embedding-service.ts`：删 `pruneOrphans` 调用（同步测试）。

## T4 数据层（测试先行）

- 先写失败测试：初始化后 `page_maturity` 不存在、5 个 maintenance settings key 已清（仿 `dropPageRenditions` 测试先例）→ 红。
- `client.ts`：建表迁移改 `dropPageMaturity()`（DROP TABLE IF EXISTS page_maturity + DELETE settings key）→ 绿。
- 删 `repos/maturity-repo.ts` + 测试；`schema.ts` 表清单去项；`contracts.ts` 删 `MaturityState`/`PageMaturity`。

## T5 文档与全量验证

- 更新 `src/server/CLAUDE.md`、`src/server/services/CLAUDE.md`、`src/server/db/CLAUDE.md`、`src/app/CLAUDE.md`（如涉及）changelog 与正文引用。
- `grep -ri "maturity\|maintenance" src/` 复核零残留（排除 maintenance-files 与基础卫生注释）。
- `tsc --noEmit` + 全量 `npx vitest run`。

## T6 评审与合并

- 干净上下文子代理评审（只给 spec + diff）；Critical/Important 修复后合并 `--no-ff`，合并后重跑完整验证，生产启动一次验证 DROP 生效。

## 评审处置

干净上下文子代理评审（只给 spec + diff）：0 Critical / 1 Important / 4 Minor，全部采纳修复：

- **I-1**：`indexer.ts::collectNeighborSlugs` 死代码 + `indexer-wakeup.test.ts` 残留（spec 清单「若无他用随删」的执行遗漏）——已删。
- **M-1**：reenrich handler 内悬空的「维护层」注释——已删。
- **M-2**：reenrich 测试残留指向已删 `page-quality-signal` 的 factory mock——已删。
- **M-3**：`settings.rows.projectsSelected/loadingProjects/noProjects/selectAnotherProject` 四个孤儿 i18n key（唯一消费者 MultiSelectRow 已删）——两语言均删。
- **M-4**：`src/components/CLAUDE.md` 现状行仍列 MultiSelectRow——已同步。

## 偏差记录

- **D-1**：spec 移除清单遗漏 `/api/reset` 两处 `DELETE FROM page_maturity` 与 `subjects-cascade-delete.test.ts` 断言，由 T4 的全仓 grep 兜出并一并删除。
- **D-2**：顺手修复 main 上预存在的 `reenrich-service.test.ts` runPipeline mock 签名 tsc 错误（与本退役无关，但成功标准要求 tsc 全绿）。
