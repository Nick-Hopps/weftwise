# P4 Plan：writer 逐节 fanout 档（深挖页「大纲 → 逐节顺序生成 → 确定性拼装」）

- 日期：2026-09-02
- 对应 spec：`docs/specs/2026-09-01-difficulty-anchored-comprehensibility.md`（决策 D4 二期；约束 C6；开放问题 O5）
- 分支：`feat/writer-sectioned-deep`（worktree 隔离，基线 = P3 合并后 main `3786a341`）

## 已定决策

- **O5 节间连贯性（Nick 2026-09-02 拍板）**：**顺序生成 + 前节结尾**。大纲阶段产出全页导语、每节 brief、贯穿例（running example）与术语约定；各节按序生成，额外注入前一节结尾片段（`SECTION_TAIL_CHARS = 600`）。页内不并行（页间 fanout 仍并行），断点续传按节成立。
- **范围（Nick 拍板）**：**只对 create 生效**。update 语义保持现有单发增量并入（既有正文已有结构与篇幅，merge-update 忠实度护栏与逐节拼装不兼容）；存量浅页升级走深入解释卡片与 re-enrich（spec D7）。
- **触发判定（plan 内定，沿用 SD3 单一源）**：fanout item 为 create 且 `derivePageDepthTier(item.difficulties[].prior) === 'deep'`（ingest 时新页无后验证据，先验即有效档；与 verifier 预算判定同函数不同输入时点，语义一致）。
- **C6 成本模型（plan 内定）**：`estimateIngestCost` 发生在 planner 之前、无法预知 deep 页数——不改启动预检；改 orchestrator 层：sectioned 项的 fanout 预留乘 `SECTIONED_RESERVE_FACTOR = 3`（大纲 + 多节调用），真实消费由 budget 实时记账与 `BudgetExceededError` 闸门兜底。
- **skill 形态（plan 内定）**：两个新 skill——`ingest-writer-outline`（结构化输出）与 `ingest-writer-section`（文本输出）；普通档继续用 `ingest-writer` v7 单发。新 task key `ingest:writer-outline` / `ingest:writer-section`（开放 namespace 缺省继承 defaults）。

## 复用接缝（摸排结论）

- fanout runOnce 闭包（`orchestrator.ts:186-201`）：sectioned 分支在此旁路——产出整页 bodyText 后走同一 `assembleWriterPage`，checkpoint/路径规范/预算 settle 全复用。
- step 声明范式：新 flag `sectionedDeepDive?: boolean`（同 `assemblePageFromText`，由 ingest-service 流水线声明）。
- checkpoint：`ingest_checkpoints (job_id, kind, key)` 通用表；handle（`runtime/checkpoint.ts`）为枚举方法，需扩两个 kind。
- 难点注入：`item.difficulties`（planner v4 产出）已在 fanout item 上，prompt 侧 `renderExpositionDirective` 可复用。
- 预算：`ctx.budget.reserve(perItemReserve)` 每项一次，系数在 orchestrator 计算处调整。

## 任务列表

### T1 skill 契约 + 配置

- `examples/skills/ingest-writer-outline.md` v1：outputSchema `{ lead: string, sections: [{ heading, brief }]（3–8 节）, runningExample: string | null, terminology: [{ term, usage }] }`；输入 = plan 条目 + relevantChunks + 难点条目 + languageDirective。职责：全页叙事骨架，难点概念保证独立成节或在 brief 中显式分配展开形态。
- `examples/skills/ingest-writer-section.md` v1：无 outputSchema（文本路径）；输入 = 全页大纲 + 本节 heading/brief + 前节结尾片段 + relevantChunks + 难点条目。纪律：只写本节正文（不带 `##` 标题行——拼装时系统加）、衔接前节结尾、遵守术语约定与贯穿例、不复述其他节内容。
- `MIN_SKILL_VERSIONS`（ingest-service）加两项 v1；`BUILTIN_UPGRADE_HASHES` 白名单同步。
- `llm-config.example.json` 加 `ingest:writer-outline` / `ingest:writer-section` 两节；`llm-config.schema.json` 与 `config-example.test.ts` expected 清单同步。

**测试**：skill 契约测试（outputSchema 结构、版本）；config-example 清单。

### T2 sectioned-writer 编排纯模块

`src/server/agents/runtime/sectioned-writer.ts`：

- `isSectionedDeepDiveItem(item): boolean` —— create（无 existingPageContent）且 `derivePageDepthTier(先验)==='deep'`，纯函数。
- `runSectionedWriterPage({ resolveSkill, ctx, input, item, checkpoint 句柄, emit })`：
  1. 大纲：命中 `writer-outline` checkpoint 则跳过；否则调 outline skill（generateObject 路径），zod 校验节数 3–8、heading 非空去重；落 checkpoint。
  2. 逐节顺序：对节 i，命中 `writer-section` checkpoint（key `${slug}::${i}`）则复用；否则调 section skill（文本路径），输入含前节结尾 `tail(prev, SECTION_TAIL_CHARS)`；产出剥外层围栏、非空校验；落 checkpoint。
  3. 拼装：`lead + \n\n + sections.map(s => '## ' + heading + '\n\n' + body)` → 返回整页 bodyText（交上层 `assembleWriterPage`）。
  4. 事件：`ingest:outline`（节数/贯穿例有无）、`ingest:section`（i/N + heading）。
- 失败语义：任一节抛错即页失败（fanout 既有 fail-fast），已落节 checkpoint 供 resume；`AgentCancelled` / `BudgetExceededError` 穿透。

**测试**：mock runAgentLoop 的编排单测——顺序性（前节结尾注入正确）、checkpoint 命中跳过、拼装形状、大纲校验拒绝路径、空节正文抛错。

### T3 checkpoint handle 扩展

`runtime/checkpoint.ts` 加 `putWriterOutline(slug, data)` / `getWriterOutline(slug)`、`putWriterSection(slug, idx, data)` / `getWriterSections(slug)`、`deleteWriterStage(slug)`（页级 `writer-page` 写入成功后清节/大纲级条目，避免双份存储）；`checkpoints-repo.getProgress` 不动（节级不进进度 UI，页级仍是 writer-page）。已取消 job 拒迟到写入的既有语义自然覆盖（repo 层实现）。

**测试**：真实 SQLite——节/大纲 CRUD、页完成后清理、cancelled job 拒写。

### T4 orchestrator 接线

- `PipelineStep` fanout 加 `sectionedDeepDive?: boolean`；ingest-service writer step 打开（re-enrich 不开）。
- runOnce 前判定 `step.sectionedDeepDive && isSectionedDeepDiveItem(...)` → 走 `runSectionedWriterPage`，产物 bodyText 过 `assembleWriterPage`；否则原单发路径，行为逐字节不变。
- 预留：判定为 sectioned 的项 `perItemReserve × SECTIONED_RESERVE_FACTOR`。
- 页级 `writer-page` checkpoint 写入后调 `deleteWriterStage(slug)`。

**测试**：orchestrator 单测——flag 关/非 deep/update 语义走原路径（防回归）；deep create 走 sectioned 且预留放大；resume 三形态（整页命中 / 大纲+部分节命中 / 零命中）。

### T5 e2e 验收 + 文档 + 合并

- 真实验收：隔离环境 ingest 一份含 high 难点先验素材（planner 判 deep）→ 事件流见 `ingest:outline`/`ingest:section` 顺序推进 → 成页节结构完整、节间衔接与术语一致 → 中断后 resume 从已完成节续传（S4 口径）；普通页回归确认单发路径未变。
- `npm run eval:comprehensibility` 对深挖页跑一次留底（与 P1 基线同 rubric，deepseek 参考口径）。
- 文档：AGENTS.md D4 条款更新为二期已落地；services/agents 模块 CLAUDE.md changelog；`docs/eval-baselines/` 留底。
- 干净上下文子代理评审（spec+plan+diff）→ Critical/Important 修复 → 向 Nick 汇报等合并授权（含 worktree/分支清理确认）→ `--no-ff` 合并 + 合并后全量验证。

## 执行偏差与 e2e 验收记录

- **D-P4-1（e2e 发现，两处 reasoning 输出预算坑）**：deepseek-v4-pro 的 reasoning 会吃满 `maxTokens` 导致可见输出为 0——outline 首跑 `NoObjectGeneratedError`（`reasoningTokens: 8192` = 全部预算）、第 6 节文本产出为空（16384 全耗在思考）。与 2026-08-18 verifier-triage 同款结构性问题。处置：① example 的 `ingest:writer-outline` 预算 16384→32768；② section 生成加**空产出重试一次**护栏（`emptyRetryNotice` 拼回输入，同 merge-update/quiz「重写一次再收口」范式），仍空才 fail。测试先行（9 例）。
- **e2e 真实验收（deepseek 直连，隔离环境）**：planner 判 `normal-mapping` deep（4 条难点先验落库）→ `ingest:outline`（5 节 + 贯穿例）→ 逐节顺序生成 → **崩溃续传验收**：2 节完成后 kill worker，重启后 `ingest:resuming`、大纲与前 2 节瞬时缓存命中（零 LLM）、从第 3 节续写 → 全 5 节完成 → enricher/verify → `Committed 3 pages`，job completed。成页 368 行、5 节结构完整、贯穿例（brick wall）多节延续、节间衔接自然（第 2 节首句直接承接前节结尾）。一条 `ingest:warn` 为 verifier 自检降级（e2e 环境未配 web 搜索，P3 前既有降级链，非本期路径）。
- **eval 留底（2026-09-02 渠道恢复后补跑）**：`docs/eval-baselines/2026-09-02-comprehensibility-p4-sectioned.json`（deepseek 评委，单页小样本）——overall 4.40（两次跑分 4.60/4.40 有抖动；P1 前基线 3.92）；difficultyExposition/workedExamples 双 5，stepContinuity 4–5（O5 顺序生成机制得到印证）。评委观察：① termDefinition 仍是最弱维（BRDF/G-buffer 等后段术语未定义，与 S1 跟踪项一致）；② 节首句承接前文过紧时 `## 标题` 略显切在句流中间——O5 机制的已知小副作用，S1 正式对比时一并观察，暂不调 prompt。

## 评审处置（独立评审：修复后可合并，无 Critical）

- 已修：**I-1** 大纲 checkpoint 先落盘后校验会让非法大纲毒化续传（zod 严于 provider JSON schema）——改为 parse 通过才落盘（存 `parsed.data`），且缓存命中 parse 失败时删条目重新生成 + `ingest:warn`（测试先行 2 例）；**M-1** writer-page 缓存命中路径补 `deleteWriterStage`（写盘与清理非原子的崩溃窗口残留）；**M-2** `runningExample` 空串归一化为 null。
- 记录不修：**M-3** 无 slug 的 deep item 会以 ×3 预留走单发（plan 页恒有 slug，实际不可达）；**M-4** cancelled job 上 checkpoint 内存索引仍 set（与既有全部 kinds 同款语义，非本期回归）。

## 顺序

T1 → T2 → T3 → T4 → T5。

## 风险

- R1 节间重复铺垫/口径漂移：大纲 brief 显式划界 + 前节结尾注入 + section prompt「不复述其他节」纪律；enricher/verify 仍在下游兜底。
- R2 预算击穿：sectioned 预留 ×3 + budget 实账闸门；超支页 fail 不静默降级。
- R3 拼装破坏 markdown（节内自带 `##`）：section prompt 禁标题行 + 拼装前剥节首多余 heading 的确定性防御。
- R4 checkpoint 双份膨胀：页级落盘后即清节级条目。
