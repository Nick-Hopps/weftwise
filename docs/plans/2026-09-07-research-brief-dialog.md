# 实现计划：主题研究改为「提示词弹窗 + 联网可选」，候选统一为一个多源采集任务

设计稿：`docs/specs/2026-09-07-research-brief-dialog.md`

每个任务独立可测、可评审，完成即提交一次。顺序遵循「并存加新 → 原子切换 → 删旧」：T1–T7 只加能力、旧路径照常可用；T8–T11 逐入口切换；T12 删旧与文档。每步结束 `npx tsc --noEmit` 与相关 vitest 必须通过。

---

## T1 契约与迁移：新状态枚举、prompt sourceKind、ingest_job_id 去唯一

**目标**：把所有后续任务要用的枚举与 schema 变更一次落地，旧代码不受影响。

**涉及文件**
- `src/lib/contracts.ts`：`ResearchRunStatus` + `awaiting-ingest`；`ResearchCandidateIngestStatus` + `fetched` / `auth-required` / `skipped`；新增 `PROMPT_SOURCE_KIND = 'prompt'` 与 `ResearchBriefResponse`、`IngestSourceRef` 类型
- `src/server/db/schema.ts`：CHECK 与索引定义同步（drizzle-kit 的 meta 快照早已落后于 schema 且 generate 为交互式，本项目实际迁移机制是 `client.ts::ensureTables` 的运行时迁移，**不生成** drizzle SQL）
- `src/server/db/client.ts`：`migrateResearchProvenance` 新 CHECK；新增 `rebuildResearchStatusChecks` 对存量库按 pending_actions 模式原子重建两表；`ensureIndexes` 把 `ingest_job_unique` 换成普通索引 `ingest_job_idx`
- i18n `zh-CN.ts` / `en.ts`：新状态文案键
- `src/server/db/__tests__/research-provenance-drizzle-migration.test.ts`

**失败测试先写**
1. 迁移后插入 `status='awaiting-ingest'` 的 run 与 `status IN ('fetched','auth-required','skipped')` 的 delivery 不再违反 CHECK
2. 两条 delivery 写同一个 `ingest_job_id` 不再冲突
3. 旧数据（8 种 run 状态、6 种 delivery 状态）迁移后原样保留

**验证**：`npx vitest run src/server/db/__tests__`

**提交**：`feat: 研究状态枚举与 delivery 共享 ingest job 的迁移`

---

## T2 brief 生成服务与 `POST /api/research/brief`

**目标**：给定 1–10 个主题，同步返回等长的概括性提示词。

**涉及文件**
- `src/server/llm/prompts/research-prompt.ts`：新增 `ResearchBriefSchema { briefs: string[] }`、`RESEARCH_BRIEF_SYSTEM_PROMPT`、`buildResearchBriefUserPrompt(topics, promptCtx)`（要求每条 brief 200–600 字、覆盖范围/关键概念/预期读者、用 wiki 语言）
- `src/server/services/research-brief-service.ts`：`generateResearchBriefs({ subject, topics })` → 调 `generateStructuredOutput('research:brief', ...)`；长度不等长时按 index 补空串并记 warn
- `src/app/api/research/brief/route.ts`：auth/csrf/subject；body `{ topics }` 或 `{ findingIds, lintJobId }`（复用 `resolveTopicsFromFindingIds`，409 stale 与 `/api/research` 一致）；上限 `MAX_RESEARCH_BATCH_JOBS`；LLM 抛错 → 502 `{ error: 'brief-generation-failed' }`
- 测试：`src/server/services/__tests__/research-brief-service.test.ts`、`src/app/api/research/brief/__tests__/route.test.ts`

**失败测试先写**
1. 3 个 topics → 3 条 brief，顺序对应
2. 0 条 / 11 条 / 单条 >500 字 → 400
3. `findingIds` + 过期 `lintJobId` → 409
4. LLM 抛错 → 502，且不入队任何 job

**验证**：`npx vitest run src/server/services/__tests__/research-brief-service.test.ts src/app/api/research/brief`

**提交**：`feat: 主题研究提示词同步生成接口`

---

## T3 research job 接受 `brief` 并喂给 query / triage

**目标**：`POST /api/research` 与 research job 参数可选带 `brief`，缺省行为不变。

**涉及文件**
- `src/app/api/research/route.ts`：body 可选 `brief`（string ≤4000），透传进 params
- `src/server/services/research-service.ts`：`parseResearchParams` 接受 `brief`；`buildResearchQueriesUserPrompt` / `buildResearchTriageUserPrompt` 新增可选 `brief` 参数；`persistResearchRun` 不存 brief（不持久化）
- `src/server/llm/prompts/research-prompt.ts`
- 测试：`src/server/services/__tests__/research-service.test.ts`、`src/app/api/research/__tests__/route.test.ts`

**失败测试先写**
1. 带 `brief` 的 job：两次 LLM 调用的 user prompt 都包含该文本
2. 不带 `brief`：prompt 与现状字节一致（快照）
3. `brief` >4000 字 → 400

**验证**：`npx vitest run src/server/services/__tests__/research-service.test.ts src/app/api/research/__tests__`

**提交**：`feat: 联网研究携带用户确认的提示词`

---

## T4 prompt source 与 `POST /api/ingest { prompt, topic }`

**目标**：提示词可作为 source 落库并以单源 ingest job 采集，writer 收到简报展开指令。

**涉及文件**
- `src/server/sources/source-ingest-transaction.ts`：`kind: 'prompt'` 分支（复用 raw 写盘；`filename = prompt-<slug>-<ts>.md`；`metadataJson.sourceKind='prompt'`，`metadataJson.topic`）
- `src/server/sources/source-loader.ts`：`LoadedSourceForIngest.kind` + `'prompt'`（按 `metadataJson.sourceKind` 判定）
- `src/server/llm/prompts/prompt-context.ts`：`renderBriefExpansionDirective()`（「输入是简报而非原文：按简报范围基于你的知识展开，不得复述简报本身，标注不确定处」）
- `src/server/services/ingest-service.ts`：`loadedSource.kind === 'prompt'` 时把 directive 注入 planner / writer 的 carry（对齐 `renderExpositionDirective` 的注入方式）；`ingest:start` 事件带 `sourceKind`
- `src/server/services/prompt-ingest-service.ts`：`enqueuePromptIngest({ subject, prompt, topic, remediationContext? })` 供 route 与聊天批准共用
- `src/app/api/ingest/route.ts`：JSON `{ prompt, topic, remediationContext? }` 分支 → 202 `{ jobId, sourceId }`
- 来源页：`src/components/sources/*` 中 `sourceKind === 'prompt'` 显示「提示词采集」标签（i18n）
- 测试：`src/server/sources/__tests__/source-ingest-transaction.test.ts`、`src/server/services/__tests__/ingest-service.test.ts`、`src/app/api/ingest/__tests__/route.test.ts`

**失败测试先写**
1. `kind:'prompt'` 落库：raw 文件内容 = 提示词，`metadataJson.sourceKind='prompt'`，一个 ingest job
2. `loadSourceForIngest` 对该 source 返回 `kind:'prompt'`
3. ingest handler：prompt source 时 planner 与 writer 的输入包含 directive；raw/url source 不包含
4. `/api/ingest` `{ prompt }` 缺 `topic` → 400；正常 → 202 且 job params 为单源旧字段

**验证**：`npx vitest run src/server/sources src/server/services/__tests__/ingest-service.test.ts src/app/api/ingest`

**提交**：`feat: 提示词作为来源触发采集`

---

## T5 多源 ingest job（`sources[]`）

**目标**：ingest handler 接受 `sources[]`，从 reader text 读取正文，统一规划；单源路径不变。

**涉及文件**
- `src/server/services/ingest-service.ts`：`IngestParams.sources?`；多源分支：逐 source 校验 subject 归属 + 读取 reader text（`readUrlSourceReaderText` 或等价 store 读取）→ `prepareIngest(sources.map(...))` → 各 source `updateSourceChunks`；`researchProvenance.candidateIds[]`（兼容旧 `candidateId`）；`finalizeIngest` 的 `sources` carry 与 `page_sources` 按 chunk key 前缀归属 source；成本预检用合计 token
- `src/server/sources/source-store.ts`：如无读取 reader text 的函数则补 `readUrlSourceReaderText`
- `src/server/services/research-import-service.ts` 相关完成回调（`completeResearchDeliveryAtomic` / `failResearchDeliveryFromJob`）：按 `candidateIds[]` 逐条回填；`touchedPages` 按 source→pages 映射拆分
- Jobs 面板 label：`src/components/shared/jobs-panel*.ts(x)` 多源时显示「N 篇来源」
- 测试：`src/server/services/__tests__/ingest-service.test.ts`、`src/server/services/__tests__/research-import-service.test.ts`

**失败测试先写**
1. `sources` 长度 2 → `prepareIngest` 收到 2 个输入，chunkStore key 前缀分别为两个 sourceId
2. 任一 source 缺 reader text → job 失败，错误指明 sourceId；不创建页面
3. 完成后两条 delivery 各自 `completed`，`touchedPages` 按 source 拆分，`commitSha` 相同
4. 旧单源 params 走原路径（回归快照）

**验证**：`npx vitest run src/server/services/__tests__/ingest-service.test.ts src/server/services/__tests__/research-import-service.test.ts`

**提交**：`feat: ingest job 支持多来源统一规划`

---

## T6 coordinator 取文阶段 + `awaiting-ingest` + `refetch`

**目标**：批准后 coordinator 只取文落 source，不入队 ingest；run 停在 `awaiting-ingest`；失败/需登录可重取。

**涉及文件**
- `src/server/sources/source-ingest-transaction.ts`：拆出 `persistSourceOnly(input)`（同事务、无 enqueue），`persistSourceAndEnqueueIngest` 内部改为调用它 + enqueue
- `src/server/services/research-import-service.ts`：主循环改为 claim → `persistSourceOnly` → `fetchUrlSource`（带 grant 时传凭据）→ 成功：`updateUrlSourceReaderText` + `markResearchDeliveryFetched`；`UrlAuthenticationRequiredError`：`markResearchDeliveryAuthRequired`（保留 source）；其它错误：`rollbackUnfetchedUrlSource` + `failResearchDeliveryClaim`；循环结束 `markResearchRunAwaitingIngest`。params 可选 `candidateIds` 限定范围（refetch 用）
- `src/server/db/repos/research-provenance-repo.ts`：新增 `markResearchDeliveryFetched` / `markResearchDeliveryAuthRequired` / `markResearchRunAwaitingIngestAtomic` / `refetchResearchDeliveriesAtomic`（把 failed/auth-required 置回 pending 并建新 coordinator job）
- `src/app/api/research-runs/[id]/refetch/route.ts`：`{ candidateIds, sourceAuthGrantId? }` → 202
- `src/server/services/research-approval-service.ts`：view 映射新状态；`researchRunRetryable` 等派生适配
- 测试：`research-import-service.test.ts`、`research-provenance-repo.test.ts`、新 `refetch/__tests__/route.test.ts`

**失败测试先写**
1. 3 候选（2 好 1 坏）→ 2 条 `fetched` 且 reader text 已写、1 条 `failed` 且 source 行已回滚；run `awaiting-ingest`；**零** ingest job
2. 抓取抛 `UrlAuthenticationRequiredError` → delivery `auth-required`，source 行保留
3. refetch 带 grant → 只处理指定候选，成功后置 `fetched`
4. refetch 对 `fetched` 候选 → 409

**验证**：`npx vitest run src/server/services/__tests__/research-import-service.test.ts src/server/db/repos/__tests__/research-provenance-repo.test.ts src/app/api/research-runs`

**提交**：`feat: 研究候选批准后先取文并等待确认`

---

## T7 `POST /api/research-runs/:id/ingest`：一个多源 job

**目标**：用户确认后把所选 `fetched` 候选交给一个 ingest job。

**涉及文件**
- `src/server/db/repos/research-provenance-repo.ts`：`enqueueResearchIngestAtomic({ runId, approvalId, candidateIds, expectedVersion, idempotencyKey })`：校验所选全为 `fetched` → 建一个 ingest job（params `sources[]` + `researchProvenance.candidateIds`）→ 所选置 `queued` 共用 `ingestJobId`，未选 `fetched` 置 `skipped`，run → `importing`，version+1；幂等键重放返回同一 job
- `src/server/services/research-approval-service.ts`：`startResearchIngest` 包装 + 错误码
- `src/app/api/research-runs/[id]/ingest/route.ts`
- `finalizeTopicResearchRunAtomic` / verification 终态判定：`skipped` 不计入失败
- 测试：repo、service、route

**失败测试先写**
1. 2 选 1 → 一个 job，所选 `queued`，未选 `skipped`，run `importing`
2. 含 `failed` 候选的选择 → 409 `candidate-not-fetched`
3. 同 idempotencyKey 重放 → 同一 jobId、不新建
4. 完成后 run 终态：全 completed → `completed`；有 skipped 无 failed → `completed`；有 failed → `partial`

**验证**：`npx vitest run src/server/db/repos/__tests__/research-provenance-repo.test.ts src/server/services/__tests__/research-approval-service.test.ts src/app/api/research-runs`

**提交**：`feat: 已取文候选确认后入队单个多源采集任务`

---

## T8 候选弹窗：取文状态、重试/登录、开始采集

**目标**：`ResearchCandidatesDialog` 展示 `awaiting-ingest` 阶段并驱动 T6/T7 接口。

**涉及文件**
- `src/components/health/research-candidates-dialog.tsx`：run `awaiting-ingest` 时每行显示 `fetched`（正文摘要 + 字数）/ `failed`（原因 + 重试）/ `auth-required`（登录 → 打开现有 URL 授权对话框，拿 grant 后调 refetch）；勾选只对 `fetched` 开放、默认全勾；底部「开始采集（N）」→ `/ingest`
- `src/components/health/health-view.tsx`：`approveResearchCandidates` 后轮询 run 直到 `awaiting-ingest`；新增 `startResearchIngest`；importing 轮询复用
- `src/lib/research-plan.ts`：纯函数 `defaultIngestCandidateIds(run)`、`researchRunIngestable(run)`
- i18n
- 测试：`src/components/health/__tests__/research-candidates-dialog.test.ts`、`src/lib/__tests__/research-plan.test.ts`

**失败测试先写**
1. `awaiting-ingest` + 2 fetched 1 failed → 默认勾 2、失败行渲染重试
2. `auth-required` 行渲染登录入口
3. 无 fetched → 「开始采集」禁用

**验证**：`npx vitest run src/components/health/__tests__ src/lib/__tests__/research-plan.test.ts`

**提交**：`feat: 候选弹窗支持取文确认与统一采集`

---

## T9 提示词弹窗组件 + Health 主动入口切换

**目标**：新 `ResearchBriefDialog`；手动主题、研究待办逐条、缺口逐条三处切到弹窗。

**涉及文件**
- `src/components/health/research-brief-dialog.tsx`：props `{ topic, findingIds?, lintJobId?, initialBrief?, open, onConfirm({ brief, webSearch }) }`；打开时若无 `initialBrief` 调 `/api/research/brief`，显示生成中；textarea 可编辑；「联网搜索」checkbox 默认 false，`isWebSearchConfigured`（复用现有 settings 查询）为 false 时禁用 + 提示；生成失败提示但允许手写确认
- `src/lib/research-brief-storage.ts`：sessionStorage 读写（key `research-brief:<subjectId>:<findingId|topic-hash>`），try/catch 包裹
- `src/components/health/health-view.tsx`：`startResearch(topic, source)` 改为打开弹窗；`onConfirm`：`webSearch` → `POST /api/research { topic|findingIds, brief }`（沿用现有 job 跟踪与候选弹窗链）；否则 → `POST /api/ingest { prompt, topic, remediationContext? }` 并交给 GlobalJobTracker
- `src/components/health/finding-row.tsx`：`Research topic` 点击上抛 `onResearchTopic(findingId)` → 弹窗
- `src/components/health/research-backlog-section.tsx`：`onResearch` 语义改为「打开弹窗」，PATCH `researched` 移到确认成功后
- 测试：`src/components/health/__tests__/research-brief-dialog.test.ts`、`remediation-ui.test.ts`

**失败测试先写**
1. 打开弹窗 → 调 brief 接口 → 回填文本；checkbox 默认未勾
2. web search 未配置 → checkbox disabled
3. 确认（不勾）→ 调 `/api/ingest` 带 `prompt`；确认（勾）→ 调 `/api/research` 带 `brief`
4. brief 接口 502 → 文本框为空可编辑、确认可用

**验证**：`npx vitest run src/components/health/__tests__`

**提交**：`feat: 主题研究改为提示词弹窗并可选联网`

---

## T10 批量研究切换为客户端 brief 流程

**目标**：工具栏批量研究不再入队，改为生成 brief、行内入口、手动确认。

**涉及文件**
- `src/components/health/health-view.tsx`：批量按钮 → `POST /api/research/brief { findingIds(前 10), lintJobId }`；期间对应行 `briefState='generating'`；结果写 sessionStorage；行内出「查看提示词」→ `ResearchBriefDialog(initialBrief)`；确认后按行走 T9 路径（research job 带 `findingIds:[id]`；prompt ingest 带 `remediationContext`）。research action gate 只在 research job 入队时占用
- `src/components/health/finding-row.tsx`：`briefState: 'generating' | 'ready' | undefined` 渲染
- `src/server/services/remediation-service.ts` + `src/app/api/health/remediations/route.ts`：`action === 'research'` → 400 `research-uses-brief-flow`（原子切换：同一提交内前端已不再调用）
- 测试：`remediation-service.test.ts`、`route.test.ts`、`remediation-ui.test.ts`

**失败测试先写**
1. remediations research → 400，零 job
2. 批量点击后 3 行 `generating`，brief 返回后 3 行 `ready` 且 sessionStorage 有 3 条
3. 从 sessionStorage 恢复 `ready` 状态（模拟刷新）

**验证**：`npx vitest run src/server/services/__tests__/remediation-service.test.ts src/app/api/health src/components/health/__tests__`

**提交**：`feat: 批量研究改为后台生成提示词后逐条确认`

---

## T11 聊天：工具生成 brief、卡片内嵌编辑、批准 payloadOverride

**目标**：`workflow.research.start` 走 brief 流程。

**涉及文件**
- `src/lib/contracts.ts`：`workflow-research-start` payload `{ topic, brief, webSearch }`
- `src/server/agents/tools/builtin/workflow-research-start.ts` + `tool-context.ts` + `query-tools.ts`：`previewWorkflowResearch(topic)` 内先 `generateResearchBriefs` 再建预览（失败时 brief 为空串、preview summary 提示需手写）
- `src/server/services/pending-action-service.ts`：`normalizeWorkflowPreviewInput` 处理新 payload；`approvePendingAction` 接受 `payloadOverride`（仅此 operation；重算 `payloadHash` 并更新记录后再 `replanned`）；finalize：`webSearch` → research job（params 带 brief）；否则 `enqueuePromptIngest`
- `src/app/api/pending-actions/[id]/approve/route.ts`：解析 `payloadOverride`
- `src/components/chat/pending-action-card.tsx`：research 卡片渲染 textarea + checkbox，批准时带 override
- `src/server/llm/prompts/query-prompt.ts`：工具说明更新
- 测试：`workflow-tools.test.ts`、`pending-action-service-approval.test.ts`、`pending-action-service-preview.test.ts`、approve route test、卡片测试

**失败测试先写**
1. 工具调用 → 预览 payload 含 brief
2. 批准带 override → 记录 hash 更新、入队 job 参数为 override 值
3. 非 research operation 带 override → 400
4. `webSearch=false` → 入队 ingest（prompt source）而非 research

**验证**：`npx vitest run src/server/agents/tools/builtin/__tests__ src/server/services/__tests__/pending-action* src/app/api/pending-actions`

**提交**：`feat: 聊天研究卡片内嵌提示词编辑与联网选择`

---

## T12 删旧与文档

**目标**：移除不再可达的路径，回填文档。

**涉及文件**
- `research-import-service.ts`：删除逐候选 `persistSourceAndEnqueueIngest` 旧分支与 `@deprecated fetchUrlSource` 依赖；`enqueueResearchDeliveryFromSourceAtomic` 若仅服务旧路径则删
- `remediation-service.ts`：删 `researchPerFinding` 与 `assertWebSearchConfigured` 的 research 绑定（若无其它引用）
- i18n 清理孤儿键（`health.research.batchLimit` 改为 brief 语义）
- `CHANGELOG.md`、`src/components/CLAUDE.md`、`src/server/services/CLAUDE.md`、`src/server/sources/CLAUDE.md`、`src/app/CLAUDE.md`、`docs/TOUR.md`
- spec 回填验证记录与评审处置

**验证**：`npx vitest run` 全量、`npm run lint`、`npx tsc --noEmit`、spec「验证」节的真实环境走查

**提交**：`chore: 清理研究旧路径并同步文档`

---

## 合并前

派干净上下文子代理基于 commit 范围评审（只给 spec 与 diff）；Critical / Important 修完再 `--no-ff` 合并到 main，合并后在 main 重跑全量验证。
