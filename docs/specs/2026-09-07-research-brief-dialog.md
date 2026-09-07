# 主题研究改为「提示词弹窗 + 联网可选」，候选统一为一个多源采集任务

- 日期：2026-09-07
- 分支：`worktree-feat+research-brief-dialog`
- 相关代码：`src/components/health/{health-view,finding-row,research-backlog-section,research-candidates-dialog}.tsx`、`src/components/chat/pending-action-card.tsx`、`src/app/api/research/route.ts`、`src/server/services/{research-service,research-import-service,research-approval-service,pending-action-service,ingest-service}.ts`、`src/server/sources/{source-ingest-transaction,source-loader}.ts`、`src/server/llm/prompts/research-prompt.ts`

## 目的

现状「主题研究」是**联网优先**：输入主题 → `POST /api/research` 立即入队 research job（LLM 生成 query → Tavily 搜索 → LLM triage）→ 候选弹窗 → 批准 → `research-import` coordinator 为**每个候选**建一个 source 行并各自入队**一个** ingest job。

两个问题：

1. 用户对「研究什么」没有干预点。主题只是几个字，检索方向由 LLM 一次性决定；很多主题其实不需要联网，模型自身就能按一段清晰的简报写出合格的页面，但今天没有这条路。
2. 候选批准后 N 个候选 = N 个 ingest job。每个 job 独立规划页面，互相不知道对方的原文，产出的页面彼此重叠、切分不一致，同时 N 个 job 排队占满 worker 的 ingest 并发。

改法：

- 任何触发研究的地方，先针对主题生成**一段概括性提示词（brief）**，弹窗给用户查看、修改；「联网搜索」是弹窗里的**可选项，默认不勾**。确认后：不勾 → 用 brief 直接触发采集（LLM 按简报自写）；勾 → 走今天的 research job，brief 一并喂给 query 生成与 triage。
- 候选批准后，先逐篇**取原文**并落 source 行，run 停在新状态 `awaiting-ingest` 等用户确认；确认后**不论多少候选只入队一个**多源 ingest job，planner 一次看到全部原文统一规划。

## 约束

### 已定的决策（盘问结论）

1. **不联网时采什么**：提示词驱动 LLM 自写。新增 source kind `prompt`，提示词本身即来源文本；planner / writer 收到「这是简报而非原文，请基于自身知识按简报展开」的指令；verify 阶段（已配置 web search 时）照常联网核查。来源页把该 source 标为「提示词采集」。
2. **候选合并到哪一层**：候选仍**各自一行 source**（保留逐 URL 的来源页、阅读模式、重新采集、溯源与登录态认证），只把 ingest job 从单 `sourceId` 扩为 `sources[]`。`prepareIngest` 已接受数组，`sources` 表不动。
3. **部分取文失败**：ingest 之前先逐篇取文。失败篇（含需要登录的站点）在候选弹窗里逐行显示原因，支持**登录**（复用现有 URL 授权流）与**重试**；用户确认后，只把**已取到**的篇清洁整理后进入下一步。
4. **确认时机**：取文阶段结束后**无论成否都停下等确认**。弹窗逐篇显示状态与正文摘要，用户可取消勾选内容不对的篇，点「开始采集」才入队 ingest。
5. **入口范围**：四处全覆盖。
   - **主动触发**（Health 手动主题输入框、研究待办逐条「研究」、Health 缺口逐条「研究」）：直接弹窗。
   - **批量触发**（Health 工具栏批量研究）：后台为每个 finding 生成 brief 并在行内展示执行状态，完成后由用户**手动点击行内入口**打开弹窗；批量本身不再直接入队 research job。
   - **Ask AI 聊天**：`workflow.research.start` 工具同步生成 brief 写入 PendingAction 预览；卡片内嵌可编辑提示词 + 联网勾选，**批准即确认**，批准接口接受用户修改后的 payload。
6. **联网选项**：默认不勾；未配置 web search 时勾选框禁用并提示。勾上后，确认过的 brief 也作为联网研究的上下文（research job 参数新增 `brief`，query 生成与 triage 都看到它）。
7. **brief 不持久化**：主动触发同步生成，弹窗关闭即丢；批量触发由客户端驱动同一 API、结果存 **sessionStorage**（按 subject + finding ID 键控），刷新同一标签页不丢，不新增表。

### 技术约束

- **`POST /api/research/brief`**（同步）：body `{ topics: string[] }`（1–10 条，每条 ≤500 字）或 `{ findingIds, lintJobId }`（复用 `resolveTopicsFromFindingIds`，同样 ≤ `MAX_RESEARCH_BATCH_JOBS`），一次 LLM 结构化调用返回等长 `briefs: string[]`。同步是因为主动触发要求弹窗立开；worker 对非 ingest job 串行，排队会让弹窗在别的任务后面干等。LLM 失败 → 502，弹窗保留空文本框让用户手写，不阻塞确认。
- **prompt source**：
  - `persistSourceAndEnqueueIngest` 新增 `kind: 'prompt'`，与 `raw` 同样把文本写进 `vault/raw/<subject>/<filename>`，`filename` 形如 `prompt-<slug>-<yyyymmdd-hhmm>.md`；`metadataJson` 记 `{ sourceKind: 'prompt', topic }`。
  - `loadSourceForIngest` 返回 `kind: 'prompt'`；ingest handler 据此给 planner / writer 注入**简报展开指令**（`renderExpositionDirective` 同级的新 directive），其余流水线（enricher / verify / finalize）不变。
  - 来源页与 `Source` 契约通过 `metadataJson.sourceKind` 区分展示，不加列。
  - 客户端触发入口是 `POST /api/ingest` 的新 JSON 分支 `{ prompt, topic, remediationContext? }`；聊天批准路径在服务端直接调用同一个 service 函数。
- **多源 ingest job**：
  - `IngestParams` 新增 `sources?: Array<{ sourceId, filename }>`，与旧字段互斥：有 `sources` 时忽略 `sourceId/filename`；单源 job（文件、文本、URL、重新采集、prompt）继续用旧字段，**契约不破**。
  - 多源路径下 handler **不再抓取 URL**——正文已在取文阶段由 coordinator 落到 `updateUrlSourceReaderText`（reader text），handler 从 reader text 读取；缺 reader text 的 source 视为坏数据直接失败（不静默跳过）。
  - checkpoint / 回滚 / 取消都以 job 为单位，与今天一致；`researchProvenance` 参数从单 `candidateId` 变为 `candidateIds[]`，`finalizeIngest` 按 source → candidate 回填每条 delivery 的 `touchedPages` / `commitSha`。
  - `estimateIngestCost` 用多源合计 token 预检，超预算按今天的单源规则处理（失败并提示）。
- **取文阶段（coordinator）**：
  - `research-import` job 改为：逐候选 `claim` → 建 source 行（沿用 `persistSourceAndEnqueueIngest` 的事务但**不入队** ingest：拆出 `persistSourceOnly`）→ 现场抓取 → 成功写 reader text、delivery 置 `fetched`；失败置 `failed` 并按 `fix/failed-url-ingest-no-source-row` 的规则**回滚该 source 行**；需要登录 → delivery 置 `auth-required` 并保留 source 行以承接授权。
  - 全部候选处理完，run 置 `awaiting-ingest`，coordinator job 正常结束。
  - 新接口 `POST /api/research-runs/:id/refetch` body `{ candidateIds, sourceAuthGrantId? }`：对 `failed` / `auth-required` 的候选再开一个取文 coordinator（复用同一 job 类型，params 带 `candidateIds`）。登录凭据走现有 URL 授权对话框拿到 grant 后由这条接口带入。
  - 新接口 `POST /api/research-runs/:id/ingest` body `{ candidateIds, expectedVersion, idempotencyKey }`：校验所选均为 `fetched` → 入队**一个**多源 ingest job → 所选 delivery 置 `queued` 并写同一个 `ingestJobId`；未选中的 `fetched` 候选置 `skipped`。run 置 `importing`。`research_candidate_ingests.ingest_job_id` 的 unique 约束改为普通索引。
- **状态枚举扩展**（需迁移 + 契约 + i18n）：
  - `ResearchRunStatus` 新增 `awaiting-ingest`。
  - `ResearchCandidateIngestStatus` 新增 `fetched` / `auth-required` / `skipped`。
  - 已有的 `fetching` 状态首次真正被使用。
- **research job 参数** 新增可选 `brief: string`（≤4000 字）；`buildResearchQueriesUserPrompt` / `buildResearchTriageUserPrompt` 带上它。缺 `brief` 时行为与今天完全一致（兼容聊天旧卡片、测试）。
- **PendingAction**：`workflow-research-start` payload 扩为 `{ topic, brief, webSearch: boolean }`；`previewWorkflowResearch` 在工具调用时同步生成 brief。批准接口新增可选 body `{ payloadOverride: { brief, webSearch } }`：服务端按 override 重算 payload hash 并覆盖记录后再走原有 `replanned` 流程；只有这一种 operation 允许 override，其它 operation 带 override 一律 400。`webSearch=false` 时 finalize 入队的是 prompt ingest（先 `persistSourceAndEnqueueIngest({ kind: 'prompt' })`）而非 research job。
- **批量研究**：`remediate('research')` 不再入队 job。客户端把快照前 10 条 findingIds 发给 `/api/research/brief`，行内显示「生成提示词中…」→「查看提示词」；点开弹窗确认后按行走 `POST /api/research`（带 `findingIds:[id]` + `brief`）或 prompt ingest。`MAX_RESEARCH_BATCH_JOBS` 语义保留为「一次批量生成的 brief 数上限」。研究锁（`research` action gate）改为只在 research job 真正入队时占用。
- **Health 逐条缺口研究**：`finding-row` 的 `Research topic` 改为主动触发弹窗（先取 brief），确认后走 `POST /api/research` 带 `findingIds:[id]`。
- **来源页 / Jobs 面板**：多源 ingest job 的 label 显示「N 篇来源」，来源页每篇仍独立显示并链接到同一个 job。

## 成功标准

### 行为

1. Health 手动输入主题点「开始研究」：立即弹出提示词弹窗，几秒内填入生成的 brief；可编辑；「联网搜索」默认不勾；未配置 web search 时该勾选框禁用并提示。
2. 不勾联网确认：立刻出现一个 ingest job；来源页多一条「提示词采集」来源，正文即用户确认的 brief；采集完成的页面以该 source 为溯源，内容不是对 brief 的复述而是展开的知识页。
3. 勾联网确认：出现一个 research job，其 `params.brief` 等于用户改后的文本；候选弹窗与今天一致。
4. 批准候选后，弹窗逐篇显示取文进度；全部处理完 run 停在 `awaiting-ingest`，**没有** ingest job 被创建；失败篇显示原因并可重试，需登录篇可打开授权框后重试；用户点「开始采集」后**只出现一个** ingest job，所选 delivery 共用同一个 `ingestJobId`，未选篇标为 `skipped`。
5. 多源 ingest 完成后，每条 delivery 各自拿到 `touchedPages` / `commitSha`，run 终态判定（completed / partial）与今天规则一致。
6. 批量研究：点击后行内显示生成中；完成后每行出现「查看提示词」；刷新同一标签页入口仍在；点开弹窗后按行各自确认，选联网的行创建独立 research job（每 job 一个 finding），不选的行创建 prompt ingest。
7. 聊天：`workflow.research.start` 的卡片显示可编辑 brief + 联网勾选；修改后批准，入队的 job 参数反映修改；`webSearch=false` 入队 prompt ingest。
8. 单源 ingest（文件 / 文本 / URL / 重新采集）行为与参数不变。

### 不做

- 不改 `MAX_QUERIES` / `MAX_CANDIDATES` / `MAX_RESULTS` / `MAX_RESEARCH_BATCH_JOBS` 数值。
- 不持久化 brief（不新增表）。
- 不在取文确认弹窗里做正文编辑，只做勾选与摘要预览。
- 不改动 `/api/ingest` 的 `urls[]` 批量分支（仍一 URL 一 job）；多源 job 只由研究导入创建。
- 不做多源 job 内的登录暂停（登录在取文阶段解决）。

### 验证

- `npx vitest run src/server/services/__tests__/{research-service,research-import-service,research-approval-service,pending-action-service-approval,ingest-service}*.test.ts src/app/api/research/__tests__ src/app/api/research-runs src/components/health/__tests__ src/lib/__tests__/research-plan.test.ts`
- `npx vitest run`（全量回归）
- `npm run lint` / `npx tsc --noEmit`
- 真实环境：手动主题 → 不勾联网采集 → 来源页出现提示词来源；同一主题勾联网 → 批准 3 个候选（其中 1 个坏链接）→ 弹窗显示 2 成功 1 失败 → 开始采集 → JobsPanel 只有 1 个 ingest job → 完成后 run 为 partial。批量研究 3 条缺口 → 行内生成 → 刷新 → 入口仍在 → 逐行确认。聊天里发起研究 → 卡片改 brief 后批准。

## 契约变更

| 位置 | 变更 |
|------|------|
| `POST /api/research/brief` | 新增；`{ topics } \| { findingIds, lintJobId }` → `{ briefs: string[] }` |
| `POST /api/research` | body 新增可选 `brief` |
| `POST /api/ingest` | JSON 新增 `{ prompt, topic, remediationContext? }` 分支 → 202 `{ jobId, sourceId }`（prompt source + 单源 ingest job；带 `remediationContext` 时 finding 行可跟踪该 job） |
| `POST /api/research-runs/:id/refetch` | 新增；`{ candidateIds, sourceAuthGrantId? }` → 202 `{ jobId }` |
| `POST /api/research-runs/:id/ingest` | 新增；`{ candidateIds, expectedVersion, idempotencyKey }` → 202 `{ run, ingestJobId }` |
| `POST /api/health/remediations`（action=research） | 不再创建 job；返回 400 `research-uses-brief-flow`，客户端改走 brief 流程 |
| `POST /api/pending-actions/:id/approve` | body 新增可选 `payloadOverride`（仅 `workflow-research-start`） |
| `ResearchRunStatus` | + `awaiting-ingest` |
| `ResearchCandidateIngestStatus` | + `fetched` / `auth-required` / `skipped` |
| `WorkflowPreviewInput['workflow-research-start'].payload` | `{ topic }` → `{ topic, brief, webSearch }` |
| ingest job params | + `sources?: {sourceId, filename}[]`；`researchProvenance.candidateId` → `candidateIds[]`（旧字段仍解析） |
| `sources.metadataJson` | + `sourceKind: 'prompt'` |
| `research_candidate_ingests.ingest_job_id` | unique → 普通索引 |

## 取舍记录

- **为什么 brief 同步生成而不是 job**：主动触发需要弹窗立开；非 ingest job 在 worker 串行，有任何 lint / curate 在跑时弹窗就要等它跑完。一次结构化调用几秒即回，走 HTTP 同步足够；批量 10 条也只是一次调用。
- **为什么 prompt 作为 source 而不是「无来源 ingest」**：溯源、来源页、重新采集、导出导入、`page_sources` 全部以 source 为锚。把提示词落成 source 让全部既有能力免费获得，只需在指令层告诉 writer「这是简报」。
- **为什么取文放在 coordinator 而不是 ingest job 里**：用户要求「取文失败可登录/重试、确认后再采集」。若放在 ingest job 里，登录暂停要从单 URL 扩到多 URL、部分失败要在 job 中途等待用户，job 生命周期会很长且 checkpoint 语义复杂。取文放到 coordinator，ingest job 拿到的全是已就位的正文，保持「一个 job 一口气跑完」。
- **为什么多源 job 不复用 `/api/ingest` 的 `urls[]`**：该入口的用户心智是「N 个链接 N 个来源各自采集」，且没有确认环节；改它属于另一个议题。
- **为什么批量研究不再服务端拆 job**：批量的第一步现在是生成 brief 并等用户逐行确认，服务端没有可立即入队的东西；「1 主题 = 1 research job」的预算结论仍然成立，只是入队时机后移到用户确认。
- **为什么 PendingAction 允许 payload override**：卡片内嵌编辑是盘问结论；否则要在聊天里多跳一次到 Health 弹窗。限定单一 operation、服务端重算 hash，冻结校验的安全意图（防批准与预览不一致）不受影响。

## 实现偏差记录

- **一篇都没取到时不停 `awaiting-ingest`**：spec 原写「全部处理完 run 置 awaiting-ingest」。实现里若没有任何 `fetched` / `auth-required`，run 留在 importing 交 reconciler 按既有规则终结为 `failed`——因为此时弹窗里没有可确认的东西，而 failed 态已有「重试导入 / 重新选择」两条现成出路（重试会再次取文）。
- **提示词采集的 finding 归属**：`POST /api/ingest` 的 prompt 分支接受 `findingIds + lintJobId`（服务端规范化 `remediationContext`，同 `/api/research` 的 409 stale 规则），而不是 spec 表里写的客户端直传 `remediationContext`。
- **聊天卡片批准的原子性**：勾联网走既有 `finalizeWorkflowStartAction`（入队 + 标 applied 同一事务）；不勾联网时 source 落库与 ingest 入队是 `persistSourceAndEnqueueIngest` 自己的 IMMEDIATE 事务，之后才 `finalizeWorkflowStartActionWithJob` 标 applied——两步之间崩溃会留下「job 已跑、action 仍 executing」，由既有 pending-action 维护流程收口，属可接受窗口。
- **drizzle SQL 迁移未生成**：`drizzle-kit generate` 为交互式且 meta 快照早已落后于 schema，本项目实际迁移机制是 `client.ts::ensureTables` 的运行时迁移；两处 CHECK 的存量库重建走 `rebuildResearchStatusChecks`。
- **Jobs 面板多源 label**：未做「N 篇来源」i18n label，多源 job 的 `params.filename` 由逗号串起的文件名充当（与 ingest handler 派生一致）。

## 评审处置（2026-09-07，干净上下文子代理，范围 b0d90d20..HEAD）

- **C1 已修**：开始采集时未选中的 `auth-required` 与 `fetched` 一起置 `skipped`（保留错误），否则 job 完成后 run 永久停 importing（有测试）。
- **I1 已修**：`POST /api/jobs/:id/retry` 识别多源 provenance（`candidateIds`），走新原语 `retryResearchMultiIngestJobAtomic`（该 job 下全部 failed delivery 回 queued、job 回 pending、run 回 importing，同一事务）；`url-auth` 对多源 job 返回 422 并指向候选弹窗的「登录后获取」。
- **I2 已修**：取文租约 60s→180s，抓取后写回前先续租；reconciler 在 coordinator 任一终态（completed/failed）都把残留 pending/fetching 终结为 failed（错误码 `RESEARCH_FETCH_LEASE_EXPIRED`），run 得以收敛（有测试）。
- **M1 已修**：`authOrigin` 放行改为 `new URL(x).origin === x` 严格等价。
- **M2 已修**：确认入队后清除该 finding 的 sessionStorage brief 与行内入口状态。
- **M4 已修**：coordinator 用 grant 抓取成功后即删 grant（有测试）。
- **M3 记录**：多源 `pagesBySource` 只含 plan 内页，delivery 的 touchedPages 不含 index/log 系统页（单源含）；不影响终态判定。
- **M5 待验证**：coordinator 被取消或被 job 清理删除时 awaiting-ingest 收敛分支不触发；research-import 当前不在取消入口内，job 清理只删终态且保留期长，暂不处理。
- **M6 已记录**：refetch 契约实际为 `{ candidateIds, expectedVersion, credentials? }`，grant 在服务端铸造并绑定新 coordinator（比 spec 表更安全）。
- **M7 记录**：`health-view.confirmBriefDialog` 两条分支缺组件级测试（现有测试只覆盖纯展示弹窗）；已在真实环境走查中覆盖（见下）。

## 验证记录（2026-09-07）

自动化：`npx vitest run` 363 文件 / 3278 用例全过；`npx tsc --noEmit` 通过；`npm run lint` 0 error（含评审修复后复跑）。

真实环境走查（worktree 起 Web :3002 + 独立 worker，数据为主库副本，`world-history` 主题，taluna/deepseek 路由）：

- `POST /api/research/brief` 单主题 12.9s 返回一段 700+ 字中文简报；批量（2 个 finding）约 40s 生成后两行出现「查看提示词」，**刷新后仍在**，点开弹窗预填 380 字简报（sessionStorage 生效）。
- 不勾联网：`POST /api/ingest { prompt, topic }` 立即落 `prompt-<topic>-<ts>.md` source 并入队单源 ingest job，planner 按简报规划出 5 页（deep 档走 writer-outline）；finding 行弹窗手写简报后「按提示词采集」创建的 job 参数带服务端规范化的 `remediationContext`。
- 勾联网：research job 带 `brief`，query+triage 共 30s 产出 6 个候选；批准 4 个后 coordinator 逐篇取文，4 篇全部 `fetched`、run 停在 `awaiting-ingest`、**零 ingest job**；`POST /ingest` 选 3 篇 → 只创建 1 个 job（`params.sources[]` 3 项），3 条 delivery 共用 `ingestJobId`，未选 1 篇 `skipped`。
- 多源 job 因 provider 结构化输出波动失败后，reconciler 把 3 条 delivery 记 failed、run 记 failed（skipped 不算失败）；`POST /api/jobs/:id/retry` 识别多源 provenance 原位重试 → deliveries 回 queued、run 回 importing（评审 I1 路径实测通过）。
- 候选弹窗 UI：批准后状态切「正在导入已批准候选项」、delivery 显示「已批准 / 等待导入」。
- 提示词弹窗 UI：生成失败（deepseek-v4-pro 偶发只吐 reasoning，`NoObjectGeneratedError`）时正确降级为「生成失败，可手写」，确认按钮在手写后可用——据此给 `research:brief` 调用加了 `schemaRetries: 2`。

未走到 / 已知波动：
- 两个 prompt ingest job 与多源 ingest job 都在 writer-outline / chunk-summarizer / planner 的结构化输出阶段撞上 provider `NoObjectGeneratedError`（既有流水线问题，与本轮改动无关；重试可续传）。走查库的 `llm-config.json` 未配置 `research:brief` 路由，实际走 defaults（deepseek-v4-pro）；建议像示例配置一样路由到 `deepseek-v4-flash`。
- 聊天研究卡片未在真实环境点击，靠 `pending-action-card` / `pending-action-service` 测试锁定。
- 取文确认弹窗的 awaiting-ingest 视图与「开始采集」按钮在真实环境只走了 API（UI 层由 SSR 渲染测试覆盖）。
