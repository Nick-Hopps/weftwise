# P3 Plan：reshape / 个性化（认知透镜）退役

- 日期：2026-09-01
- 对应 spec：`docs/specs/2026-09-01-difficulty-anchored-comprehensibility.md`（§四移除清单；决策 D1/D7；成功标准 S3）
- 分支：`chore/retire-reshape`（worktree 隔离，基线 = P2 合并后 main `51155d42`）
- 前置条件已满足：P2 深入解释卡片提供「按需深挖」替代（并存加新 → 本期删旧）

## 已定决策（spec 已定调，本期不再开放）

- **D1**：quiz/mastery 全链保留；退役 style 学习链（`self-report-hard/easy` → `stylePrefs` 学习与消费）与 reshape 专属证据入口。
- **§四**：reenrich `profileHint` 改为难点表驱动（`backgroundSummary` 保留，`stylePrefs` 消费移除）。
- **EvidenceKind 枚举处理（O4，本 plan 内定）**：`reshape-request` / `concept-unknown` / `self-report-hard/easy` **保留枚举项与 EVIDENCE_KIND_META**（历史证据行仍在库中，mastery/inspector 读侧需要识别），只删全部**写入入口**与专属 UI；i18n 的 `evidence.kind.*` 展示键随之保留。
- **`user_profiles` 表保留**：`backgroundSummary` 是 reenrich profileHint 的活依赖；`stylePrefs` 列保留（历史数据，不再学习/消费），Settings 删 stylePrefs 旋钮组、保留背景描述编辑，`cognitive-lens-onboarding` 整删（其价值仅为 reshape 引导）。
- **`SelectionSourceKind` 收窄**：契约收窄为 `'canonical'` 并删 `sourceKind` 字段（唯一非 canonical 生产者是 lens 视图），`/api/query` zod 与「Reshape 选区拒绝」分支随删。
- **⚠️ 需 Nick 确认后才执行的数据销毁**（spec D7 括号条款）：`ensureTables` 中按 `dropProfileSignals` 先例加 `DROP TABLE IF EXISTS page_rendition_assets / page_renditions`。实现与测试先行，**合并前列入确认清单，未获确认则改为「停建停写、表保留」**。

## 摸排结论（引用面盘点，详见摸排记录）

- 整删文件：reshape-service / reshape-prompt / renditions-repo / rendition-hash / concept-map / concept-map-io / page-view-preference / use-lens / lens-feedback / cognitive-lens-onboarding / `/api/lens/[...slug]` / `/api/rendition-assets/[id]` 及各自专属测试（含 `use-lens-state.test.ts`）。
- 共享勿动：`streamTextWithTools`、`generateImageAsset`、mastery 全链（`deriveMastery`、`/api/mastery`、Dashboard）、`evidence-repo` 主体、`extractWikiLinks`、`getTitleToSlugMap`、`user_profiles`/`profiles-repo`/`/api/profile`/`use-profile`、`rewrite-fidelity`（已无 reshape 档）。
- P2 无耦合确认：`/api/card-assets` 与 explain-cards 仅形似 renditions，零代码共享；顺手改掉「仿 rendition-assets」注释指向。

## 任务列表（每步删后全量编译+测试可绿，独立可评审）

### T1 后端 reshape 服务链

reshape-service、reshape-prompt、`reshape:page` task 路由与 `isReshapeConfigured`（provider-registry）、rendition-hash、`/api/lens/[...slug]`、`/api/rendition-assets/[id]`；`llm-config.example.json` / `llm-config.schema.json`（含 tasks description 措辞）/ `config-example.test.ts` 同步。专属测试整删。

### T2 renditions 数据层

schema 两表、client.ts `migratePageRenditions/Assets` 与调用点、renditions-repo；四处生命周期挂点只摘 rendition 行（`indexer.ts` 删页分支、`page-identity-migration.ts`、`subjects-repo.deleteWithContents`、`/api/reset` 两处）；`dropPageRenditions()` 落 ensureTables（见确认条款）；drizzle 历史迁移不动。级联/reset 测试改断言，`cognitive-lens-tables.test.ts` 拆出 profiles 部分保留。

### T3 concept-map 退役

concept-map.ts / concept-map-io.ts / 其测试整删（生产消费者仅 lens 路由）；共享依赖不动。

### T4 证据写入口与契约收窄

`reshape-request`（lens 路由随 T1 已删）、`concept-unknown`（wiki-link 按钮 + `assumedKnown` 全链：WikiLinkProps / RenderOptions.interactive / markdown-client 供给）、`self-report-*`（lens-feedback 整删）；`signal-reducer.ts` + `style-learning.ts` + `STYLE_BEARING_EVIDENCE_KINDS` 消费（`api/evidence` style 分支、`listStyleEvidence`、`use-evidence` AppendEvidenceResult.style）退役；`SelectionSourceKind` 收窄（contracts、api/query zod 与拒绝分支、selection-ask-button prop、workflow-tools/pending-action-service 相应路径）。相关混合测试部分改。

### T5 前端视图与设置

wiki-reading-view 简化（`displayContent` 恒 canonical、去 viewPreference/useLens/headerExtra/LensFeedback）；page-actions 删 reshape 按钮与 ReshapeStatus；page-view-preference / use-lens / cognitive-lens-onboarding / providers 挂点整删；settings 删 stylePrefs 旋钮组、保留 backgroundSummary（section 文案改为「读者画像」口径，`settings-categories` 同步）；`use-switch-subject` / `use-profile` 的 `['lens']` query key 摘除；i18n 删 `wiki.actions.reshape*`、`wiki.reshape.*`、`wiki.concept.*`、`wiki.lens.*`、`lens.onboarding.*`，改 settings 文案（`MessageKey` 编译期兜残留）。

### T6 reenrich profileHint 难点表驱动

`buildProfileHint` 改为 `backgroundSummary` + 该页难点条目（复用 P2 `difficulty-io.ts::buildPageDifficulties`），移除 stylePrefs 读取。**行为变更，测试先行**（铁律 1 在本期唯一的新行为点）。

### T7 文档同步 + 验收 + 合并

AGENTS.md（Cognitive Lens / 已知概念地图段落修订，掌握度保留）、根/模块 CLAUDE.md、CHANGELOG、TOUR、README；S3 验收（lint + vitest 全绿、`grep -rn "reshape\|rendition\|Lens"` 无死引用、quiz/mastery 回归不受影响）；e2e 冒烟（dev 起服、读页/quiz/深入解释卡片正常、设置页正常）；干净上下文子代理评审（spec+diff）；确认清单报 Nick（DROP TABLE + worktree/分支清理）后 `--no-ff` 合并、合并后重跑全量验证。

## 顺序

T1 → T2 → T3 → T4 → T5 → T6 → T7（每步一提交，最后 `git reset --soft` 折叠为最小逻辑边界视情况）。

## 评审处置（独立评审：可合并，无 Critical / Important 代码项）

- 已修（Minor）：evidence-repo 未用导入（`gt`/`inArray`）；`deleteByPage` docstring 被连带误删已恢复；`use-evidence.ts` / `contracts.ts` 两处引用已删组件的陈旧注释改写。
- 记录不修：Minor-1 `/api/profile` PATCH 仍接受 `stylePrefs`（列保留历史数据的对应写通道，无消费者，留待后续收口）；Minor-5 `/api/evidence` 的 zod 仍接受退役 kind 写入（UI 入口全删，API 层封口属枚举收缩议题，见 spec O4）。
- 评审确认的唯一合并硬门槛：DROP TABLE 数据销毁按 spec D7 须 Nick 确认（见「已定决策」末条）。

## 风险

- R1 漏删死引用：以 `MessageKey` 编译期检查 + tsc + 全仓 grep 三重兜底。
- R2 历史证据行读侧崩溃：枚举保留策略消解（见已定决策）。
- R3 误伤 reenrich：profileHint 改造有测试锁定，`user_profiles` 全链保留。
