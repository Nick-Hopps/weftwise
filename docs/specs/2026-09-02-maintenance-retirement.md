# Spec：定期维护（成熟度阶梯 + sweep）整体退役

日期：2026-09-02
状态：已定稿（Nick 已确认退役决定与数据销毁）

## 背景与评价结论

「定期维护」= `page_maturity` 成熟度阶梯（1/3/7/21/60 天 spacing）+ worker 定期 sweep 到期页入队 re-enrich，直至毕业休眠（P5 引入，设计于旧 writer 时代）。难点锚定重构（P1–P4）落地后重新评价，结论是核心假设已被掏空：

1. **「页出厂浅、需多遍长身体」不再成立**：新链路出厂质量 4.80 vs 旧 3.92（S1 留底），新页大概率一两遍即 saturation 毕业，中间每遍是全价三阶段 LLM 跑批换取接近零 qualityDelta。
2. **价值来源与触发方式结构性错配**：supplement 现由难点表驱动（先验 ⊕ `deep-explain-request`/`quiz-wrong` 后验证据），一遍 re-enrich 有价值当且仅当有新证据或源变化——都是事件；sweep 只看时间，无新证据的到期重跑输入与上遍几乎相同。
3. **stale-source 分支是负价值放大器**：策略阻断毕业但 re-enrich 不重读源，stale 页会按间隔反复全价重跑而修不了根因（正确通道是 Health 的 stale-source finding → re-ingest）。
4. **触达不了最大质量跃迁**：P4 深挖档 create-only，re-enrich 不重跑 writer，旧浅页升档只能重 ingest。
5. **保留不是零成本**：indexer 每次索引 `ensureRow`+`bumpNeighbor`、re-enrich 每次回写成熟度并算质量信号、embedding 每轮 `pruneOrphans`——热路径为一个不依赖的功能持续付维护税。

**生产实证**（2026-09-02 查生产库）：维护开着（24h 间隔），7/28–8/6 sweep 真跑过 15 个 re-enrich（8 成功 7 失败，失败无人跟进）；之后 scope 被切到只含「游戏开发技术」（当时仅 index/log meta 页），sweep 每天空转；其余 3 个 subject 10 页 due 积压 6 周无人处理。自动化没有形成用户依赖的闭环。

事件驱动改造（「到期 ∧ 有新信号」）被否决：改造后的形态已有更优替代——读到不够的页对话触发 `wiki.reenrich`，证据新鲜、意图明确、零改造成本。

## 决策记录

- **整体退役**（Nick 确认）：删 sweep/成熟度阶梯/设置 UI/`page_maturity` 全链路；re-enrich 手动/对话触发保留。
- **数据销毁**（Nick 确认）：`page_maturity` 表（现存 10 行调度状态，无内容性数据）启动期 DROP，沿用 P3 `dropPageRenditions` 先例；`app_settings` 里 `maintenanceEnabled` / `maintenanceScope` / `maintenanceSweepIntervalHours` / `maintenanceMaxPagesPerSweep` / `maintenanceLastSweepAt` key 一并 DELETE。

## 移除清单

**调度层**
- `src/server/jobs/worker.ts`：`maintenanceTick()`、`shouldSweep()` 及 tick 内调用；settings-repo maintenance imports。
- `src/server/services/maintenance-scheduler.ts`（整文件）+ 测试。

**策略与信号层**
- `src/server/services/maintenance-policy.ts`（整文件：`SPACING_LADDER`/`countCallouts`/`nextMaturity`/`proseGrowthIncrement`）+ 测试。
- `src/server/services/page-quality-signal.ts`（整文件；唯一消费者是成熟度回写）+ 测试。注意其依赖的 `lint-deterministic::checkStaleSourcesForPage` 等底层函数若尚有 lint 侧消费者则保留。
- `src/server/services/reenrich-service.ts`：`deriveMaturityUpdate` 与 handler 内成熟度回写段（`maturityRepo.get`/`applyAfterEnrich`）；re-enrich 三阶段流水线本身不变。

**写侧钩子**
- `src/server/wiki/indexer.ts`：`ensureRow`/`bumpNeighbor` 段（`MAINTENANCE_INITIAL_INTERVAL_DAYS`、`collectNeighborSlugs` 若无他用随删）。
- `src/server/wiki/page-identity-migration.ts`：`page_maturity` 行迁移段。
- `src/server/db/repos/subjects-repo.ts`：级联删除中的 `page_maturity` 行。
- `src/server/services/embedding-service.ts`：`maturityRepo.pruneOrphans` 调用。

**API / 设置 / UI**
- `src/app/api/maintenance/status/route.ts`、`src/app/api/maintenance/due-pages/route.ts`（整目录）+ 测试。
- `src/app/api/settings/route.ts`：4 个 maintenance 字段。
- `src/server/db/repos/settings-repo.ts`：maintenance getters/setter + 测试（`maintenance-settings.test.ts`）。
- `src/components/layout/settings-content.tsx`：`MaintenancePanel`/`MaintenanceDuePagesList`/`formatSweepTime`（若无他用）；`settings-categories.ts` 的 maintenance section。
- `src/lib/i18n/messages/{en,zh-CN}.ts`：`settings.maintenance.*`、`settings.section.maintenance` key。
- `src/lib/contracts.ts`：`Maintenance*Schema`、`MaintenanceScope`/`DEFAULT_MAINTENANCE_SCOPE`、`MaintenanceDuePage(sResult)`、`MaintenanceStatus`、`MaturityState`、`PageMaturity`、`AppSettings` 4 字段。

**数据层**
- `src/server/db/repos/maturity-repo.ts`（整文件）+ 测试。
- `src/server/db/schema.ts`：表清单去 `page_maturity`。
- `src/server/db/client.ts`：建表迁移改为 `dropPageMaturity()`（DROP TABLE IF EXISTS + DELETE 5 个 settings key；`dropPageRenditions` 先例）。

## 保留清单（防误伤）

- **`src/server/wiki/maintenance-files.ts` 及其测试**：vault 崩溃恢复清单机制，与本功能仅重名，无关。
- **worker tick 基础卫生**：job_events/operations/llm_usage 过期清理、`maintainPendingActions`、research provenance 对账——独立于维护开关，必须保留。
- **re-enrich 功能本体**：手动 / 对话 `wiki.reenrich` / Health 处置触发不受影响。
- **quiz/mastery 复习体系**（`deriveMastery` 的 `dueAt`）：独立体系，无耦合。

## 记录在案（不做）

- 「新页唤醒相关旧页整合新知识」（`bumpNeighbor` 概念）是唯一与新方案同构的成分，随本次退役删除。若未来需要，应基于难点/证据体系重新设计为事件驱动提醒（而非自动跑批），届时另立需求。

## 成功标准

- `grep -ri "maturity\|maintenance" src/`（排除 `maintenance-files` 与 worker 基础卫生注释）零残留。
- 启动一次后生产库 `page_maturity` 表不存在、5 个 maintenance settings key 清空；页面/证据/掌握度数据不受影响。
- `tsc --noEmit` 通过；全量 vitest 通过（维护相关测试随实现删除，其余零回归）。
- Settings UI 无 Maintenance 卡片；`/api/maintenance/*` 返回 404；GET `/api/settings` 不含 maintenance 字段。
- 合并前干净上下文子代理评审（只给本 spec 与 diff）。
