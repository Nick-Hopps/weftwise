[根目录](../../../AGENTS.md) > [src](../../) > [server](../) > **agents**

> 一旦本文件夹内的多 Agent 流水线、Skill 机制、ToolProfile 策略或 builtin 工具成员发生变化，请同步更新本文档。

# `src/server/agents/` — Multi-agent Runtime

## 模块职责

为 Ingest 与 Re-enrich 提供多阶段 Agent 流水线运行时（规划 → 生成 → 增益 → 核查），并为全应用所有 runner（Ingest / Query / Fix / Curate）提供统一的 29 个 builtin 工具注册表、9 个 `ToolProfile` 与 `ToolExecutionPolicy` 权限编译边界。

## 核心约束与边界

- **按页并行**。只有显式声明 `afterEachPage` 且按同一份计划注入本页前稿的步骤可以衔接。每页同时最多一个步骤，所有阶段共用 `maxParallelSubAgents`，优先处理较早阶段。阶段断点与路径认领彼此独立，整组结束才按计划顺序发布最终稿到父 overlay 和 pending。出错停发，等在途工作释放预留。路径处理、写页断点和清理都在释放额度前完成，失败先通知同批再唤醒等待者。取消或失去执行权时拒写。只在同一次采集里复用同参数检索结果，每稿独立补入链接目标。

- **写入边界与同阶段冲突**：流水线内 Agent 无任意写盘工具，**跨阶段**（writer → enricher → verifier）产出经编排层组装校验后按 path（last-write-wins）暂存 `ctx.pending`；真正落盘由 service 层经 `runtime/commit-pending.ts::commitPending` 统一走 Saga，builtin registry 不注册通用 commit 或动态 dispatch 工具。**同阶段并发 fanout 内的同 path 冲突严禁按覆盖处理**：`orchestrator.ts` 在复用已读缓存与写入新 stage checkpoint 前均经 `claimedPaths` 检查并认领路径——续传命中缓存冲突时丢弃后到者缓存（`deleteStagePage`）并重新生成；生成落盘冲突时不写后到者且撤销先到者已落盘的 checkpoint，随后统一抛出 `WriterConflictError`，防止冲突页留存检查点导致重试死循环。
- **执行路径分支**：
  - 有 tools + 有 outputSchema → 组合路径（`compile.ts::synthesizeFinishTool` 合成 `finish` 工具捕获结构化输出，如 Planner / Enricher）。采集及 CLI 路径在有效 `finish` 执行后即停止，未捕获时保留步数上限和原修复、恢复逻辑。
  - 无 tools + 有 outputSchema → `streamObject` 聚合路径（含恢复与单次 schema 重试，如 Verifier）；
  - 无 outputSchema → 文本路径（Writer 输出正文文本，经 `assembleWriterPage` 确定性组装 frontmatter/path 并做往返校验；deep create 走 `sectioned-writer.ts` 大纲→逐节生成）。
- **授权与脱敏边界**：所有 runner 必须经 `resolveToolProfile` + `ToolExecutionPolicy` 调用 `compileToolSet`；编译器强制过滤 allowlist、校验 `sideEffect` / `subjectId` / `jobCapability`、包装 `allowedPageSlugs` 范围并对审计参数中的正文/diff/patch/metadata 值递归脱敏。Query 永远不持有真实写工具（仅 read/propose/image-insert）。
- **预算与并发预扣**：`budget.ts` 维护 job 级 token 预算与 `reserve` / `settle` 预扣不变式（`tokensUsed + reserved <= maxTokensPerJob`），防止并发 fanout 在记账前击穿上限；`AgentCancelled` 与 `BudgetExceededError` 穿透核查降级链。
- **Skill 播种与升级**：Worker 启动时由 `skills/registry.ts::buildSkillRegistry` 将 `examples/skills/` 播种到 `vault/.llm-wiki/skills/`；仅对 SHA-256 精确命中 `builtin-manifest.ts` 历史原版的文件原子升级，始终保留用户改版，retired ID 永久 tombstone。
- **核查降级与护栏**：`verify-page.ts` 联网核查只接纳链接有效且摘要非空的网页证据，命中统计、apply 与引用校验使用同一批结果。在未配置/零证据/triage 异常时降级自检，自检再失败才 passthrough + `ingest:warn`（apply 已持证据不静默降级）；enricher/verifier 产物依次受 `bare-callout-guard`、`quiz-separator-guard`、`asset-image-guard` 与 `revision-sources` 约束。

## 成员清单

### 顶层类型与运行时（`runtime/`）

| 文件 | 职责 |
|------|------|
| `types.ts` | Agent 内部契约（`AgentStep` / `SkillDef` / `ToolDef` / `ToolContext` / `BudgetSnapshot` / `CitedSource`）。并行页通过 `AgentContext.assertCanDispatch` 在发新请求前检查同批首错，已发请求仍记用量并保留有效断点 |
| `runtime/ingest-plan.ts` | 新计划落断点前和旧计划恢复前共用页面标识校验。拒绝保留页、非规范或重复 slug，以及任一目录或文件名超过 255 字节的目标。仅当来源允许复用且已有分块摘要时，提示手动重试规划。单网页在重试时会重抓，需明确确认从头采集 |
| `runtime/orchestrator.ts` | 多阶段流水线驱动（`sequence` / `fanout` / `map` / `verify` / `supplement`、checkpoint 续传、读写两端 `claimedPaths` 同路径冲突防死循环失效、跨阶段注入与预算预扣）。采集写作前通过 `beginPages` 登记计划，按轮询间隔复查等待项，优先分配已放行的写作。相关页检索及向量重试共用内容阶段的派发检查。分块保存失败时阻止其他分块重试。内容和提前启动的路线摘要互相通报首错。跳过等候同主题同页的项，发出 `ingest:waiting-page`。轮到时读取原文并校验基准，再决定复用或写作。任一阶段缺稿或路径错位时，按依赖关系废弃该页后续稿件和旧核查引用，分批执行也一样。只有最后一组的定稿才通知 `onFinalPage`，按剩余页数保留内容处理名额，最后一页交给收尾。逐节、空稿重试、填图后增强和护栏重写前都重新检查停止信号 |
| `runtime/agent-loop.ts` | 单 Agent 工具循环与结构化/文本调用封装（含 CLI 正文工具裁剪与 `skillTaskKey` 派生）。采集在每次请求和工具轮次前检查取消和批次首错，停止原因不加其他模型的错误标记。API 工具流断开或报错时停止本轮派发，在途工具全部结算后才释放预留。必需步骤立即通知同批停派，`finish` 参数错误仍允许格式重试，核查降级由其自身判断。采集 API 的文本、工具和结构化调用在供应商流报告 `finish` 时立即抵扣共享预算，不等工具结束或 HTTP 连接关闭。每步回调和最终总量只补差额，每次尝试记一笔，不复用同批首错的用量。填图和核查发送前复核本页可用额度。CLI 保持逐步记账 |
| `runtime/budget.ts` | Job 级 token 预算、并发 `reserve`/`settle` 预扣与单实例 step 跟踪。工具循环每步从本页预留和共享额度中抵扣，SDK 每次发送前重新核对。到达步数上限也要先结算，再返回错误 |
| `runtime/errors.ts` | 叶子错误类型 `AgentCancelled`（打破 `provider-registry` ↔ `agent-loop` 循环依赖） |
| `runtime/overlay-vault.ts` | 读写隔离层，快照复制条目映射，未覆盖的页面异步读盘 |
| `runtime/checkpoint.ts` | `loadCheckpoint` 内存索引和 `checkpoints-repo` 双写，支持 chunk/plan/writer/outline/section/figure/enricher/verifier/supplement/cited-sources。`deleteStagePage` 清理同路径冲突。可选 `IngestCheckpoint.pathSummaries` 按 slug 和输入校验值复用排序摘要，不计入 `hasAny` 或进度 |
| `runtime/assemble-writer-page.ts` | Writer 正文文本 → 确定性 frontmatter/path 组装与 parse 往返校验 |
| `runtime/sectioned-writer.ts` | Deep create 页大纲 → 逐节顺序生成 → 确定性拼装与节级 checkpoint 续传 |
| `runtime/merge-update-fidelity.ts` | 增量更新既有页的保真护栏（违规重写一次 → 仍违规则保守文末拼接回落） |
| `runtime/figure-slot-resolver.ts` | Enrich 阶段前解析正文 `figure` 图位并并发调用 `generateCheckedFigure` 填图或降级，按图位复查是否仍能派发。停派中断的图位不缓存文字降级，已完成的结果仍可续用 |
| `runtime/bare-callout-guard.ts` | Enricher 裸 callout 形状护栏（`reconcileBareCallouts` / `finalizeCalloutShape`） |
| `runtime/quiz-separator-guard.ts` | Enricher `[!quiz]` 答案分隔符护栏（违规重写一次 → 仍违规则确定性修复） |
| `runtime/asset-image-guard.ts` | Enricher / Verifier 产物中 `/api/assets/` 图片行的确定性还原护栏 |
| `runtime/revision-sources.ts` | 核对增益、补讲与核查改稿的新增外链依据并保留输入页头 |
| `runtime/verify-page.ts` | 两段式联网核查（triage → 按页固定所选服务搜索 → apply）、在 `CitedSource.provider` 记录检索服务供续传、`selfCheckedEntry` 定位编辑与降级链。旧版整篇自检只采用正文，页面路径和新建或更新动作由服务端按本页确定。搜索、应用证据与降级自检前复查停止信号。批次已停派时不将无效响应或同批首错降级为可复用的核查断点，在途成功的核查仍可保存 |
| `runtime/supplement-page.ts` | Re-enrich 难点探针驱动正文缺口补全（校验 → 重写一次 → 回落原文） |
| `runtime/supplement-guard.ts` | Re-enrich 补讲保真护栏（转发 `wiki/rewrite-fidelity.ts`） |
| `runtime/commit-pending.ts` | 合并暂存页与元页并调用 Saga，采集在持锁登记前检查执行权及正文和元页基准，正常提交与恢复共用 `committedPageSlugs` 从变更提取页面，采集启用来源补偿记录并按完整的页面关联更新来源文件，没有新增关联时也要等回滚清理和索引恢复成功才可标为已回滚 |

### Skill 加载与注册（`skills/`）

| 文件 | 职责 |
|------|------|
| `skills/schema.ts` | `SkillFrontmatterSchema`（Zod `.strict()` 校验 skill YAML frontmatter） |
| `skills/builtin-manifest.ts` | 内置 skill 清单与可自动升级 / retired 历史 SHA-256 白名单 |
| `skills/loader.ts` | 从 vault 加载 Markdown skill 并在读取前跳过 retired ID |
| `skills/registry.ts` | `buildSkillRegistry` 播种、原版自动升级、retired 清理归档与内存注册表 |

### 工具治理与 29 个 Builtin（`tools/`）

| 文件 | 职责 |
|------|------|
| `tools/registry.ts` | `ToolRegistry` 容器（进程无关构造，无全局单例） |
| `tools/tool-context.ts` | `ToolContext` 能力接口定义（不暴露原始 `AgentContext`），传递生图的派发检查。采集的 `wiki.read` 只按规范 slug 读页。查询本任务 overlay 优先，磁盘回退、搜索和列表只读取已提交的页面 |
| `tools/profiles.ts` | 9 个 `ToolProfile`（`query:{read,propose}` / `fix:{links,contradiction}` / `curate:{auto,manual}` / `ingest:{planner,writer,enricher}`）与 `descriptionOverrides` |
| `tools/compile.ts` | `compileToolSet`（policy 强校验、page scope 包装、审计脱敏）与 `synthesizeFinishTool` |
| `tools/evidence-reader.ts` | Subject-scoped 页面关系/来源/健康、source chunk 检索与 keyset 分页读取 |
| `tools/evidence-results.ts` | Scope 外与不存在页共用的纯空 `WikiInspection` 契约 helper |
| `tools/builtin/index.ts` | `createBuiltinToolRegistry()` 聚合注册全部 29 个 builtin 工具 |
| `tools/builtin/checked-figure.ts` | 公共「生成 → 视觉核查 → 不合格重画 → WebP」能力与 job 级生图预算。新生成、核查、重试、重画前检查是否仍可派发。捕获生图和核查错误时再次检查，最后一次请求也透传停派原因 |
| `tools/builtin/image-generate.ts` | 独立图片端点和 Gemini 文本生图共用任务派发检查，包含 SDK 内部重试 |
| `tools/builtin/{wiki-read,wiki-search,wiki-list,wiki-inspect}.ts` | 当前 Subject 页面读取、检索、分页列出与元数据/关系/健康检查 |
| `tools/builtin/{source-search,source-read}.ts` | 当前 Subject 已解析来源 chunk 检索与有界文本窗口读取 |
| `tools/builtin/{subject-list,wiki-search-cross-subject,wiki-read-cross-subject}.ts` | Query 专用跨 Subject 列表与显式只读检索/读取 |
| `tools/builtin/{history-list,history-diff,history-revert}.ts` | Active Subject 操作时间线/diff 只读查询与回滚提案（`propose`） |
| `tools/builtin/{workflow-status,workflow-reenrich-start,workflow-research-start,workflow-cancel}.ts` | Active Subject 脱敏任务状态与工作流启停提案（`propose`） |
| `tools/builtin/{wiki-preview-change,wiki-move,wiki-image-insert}.ts` | Query 专用审批预览工具（`PreviewChangeToolInputSchema` 扁平 object、页面迁移与选区配图提案） |
| `tools/builtin/{wiki-create,wiki-update,wiki-patch,wiki-metadata-patch,wiki-link-ensure,wiki-delete,wiki-merge,wiki-split}.ts` | Fix / Curate 写动作工具（受 Profile、job capability、allowedSet 与 Guard 多重约束） |
| `tools/builtin/{web-search,image-generate}.ts` | Query 联网只读检索（结果留痕 `webResults`）与 Enricher 核查配图生成 |
