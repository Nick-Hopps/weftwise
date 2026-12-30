[根目录](../../../AGENTS.md) > [src](../../) > [server](../) > **services**

> 一旦本文件夹内的任务处理器、审批状态机、Health/Research 编排或同步写入服务发生变化，请同步更新本文档。

# `src/server/services/` — 业务编排与任务处理器

## 模块职责

编排 LLM、多 Agent 流水线、持久化写入审批、Health 体检修复、Research 联网研究与独立应用状态。后台任务型 service 通过 `worker-entry.ts` 的 side-effect import 注册 handler；其余文件为 Web/Worker 共用的同步服务、纯函数与状态机。

## 核心约束与边界

- **Worker Handler 注册**：`worker-entry.ts` 共注册 13 个任务处理器——`ingest`、`lint`、`save-to-wiki`（`query-service`）、`embed-index`、`curate`、`re-enrich`、`fix`、`research`、`research-import`、`image-insert`、`card-image`、`reading-path`、`subject-description`；新增任务类型必须同步扩展 `contracts.ts::Job['type']` 并在 `worker-entry.ts` 引入。
- **读者背景** 采集、解释卡片和补讲按主题 ID 读取讲解起点，只有补讲在没有起点时使用全局个人背景。手填描述和自动简介均不参与。
- **强 Subject 校验**：除显式全量 `lint` 外，所有业务编排强制校验 `subjectId`，按当前 Subject 隔离页面、来源、操作与证据。
- **Query 只读与提案边界**：`query-service.ts` 经 `classifyQueryIntent` 收窄为 `read / propose / image-insert`，永不持有真实写工具；引用经 `citation-extract.ts` 流后确定性解析（零二次 LLM 调用），coverage 缺口异步写入 `research_backlog`。
- **PendingAction 审批闭环**：`pending-action-service.ts` 规范化并哈希服务端 payload，批准前零写入/零生图；批准时原子 claim、重算 plan 与 `expectedPreHead`，陈旧返回 409 并刷新预览；workflow 启停与 `applied` 在同一 SQLite IMMEDIATE 事务提交。
- **Health 处置与归因**：`remediation-service.ts` 对 `lintJobId` 做 CAS 与原子去重；`remediation-status.ts` 只移除已确认 `fixed` 的 finding，`skipped` / `failed` 留在未解决列表标注真实状态；Fix 写白名单对 `contradiction` 并入 `evidence[].pageSlug`，`missing-crossref` 复检走确定性 `hasSameSubjectLinkTo`，Curate 孤页归因走入链检查而非 `touchedSlugs`。
- **Research 两段审批（Phase 2C）**：discovery 持久化稳定 run/candidate 快照 → 用户按 candidate ID 批准取文（`research-import-service` 置 `awaiting-ingest`）→ 用户确认已取文候选入队单个多源 `ingest` job；reconciler 幂等对账 delivery lineage 与逐 finding 终态。
- **Ingest 收口边界**。采集索引由 Saga 在同一写事务里读主题和写页面。并发入队的任务事件与索引写入顺序由 SQLite 串行，不能重跑模型来处理写锁冲突。`finalizeIngest` 取锁读取已提交清单后，先复核提前摘要是否已失败，再同时准备引用正文、排序摘要（最多 4 个）与旧页读取（最多 8 个）。只有 Tavily 引用（含未记服务的旧断点）在仍选用 Tavily 时才尝试提取全文，其余保留链接和摘要。等待准备完成并校验执行轮次后才保存来源。目录和学习路线共用定稿的标题、摘要和标签，同页更新保留的标题优先于计划。提交前按最新页面和清单修复排序，确定性渲染 `index.md` 与 `log.md`，经 `commitPending` 一次 Saga 提交。持锁核对目录、日志、主题名、阅读顺序与页面清单，元页输入变化时最多重算 4 次，不重新调用模型、抓取或保存来源。排序前在同一锁内读取清单与页面版本。提交时同时核对清单与存量页 `contentHash`，即使只改正文或 `pathSummary` 也保留已提交的相对顺序，只按建议插入本批新页。模型未排序或降级时按标题补齐。正文基准变动即停止该任务。

## 成员清单

### Ingest、Re-enrich、学习路线与元页面

| 文件 | 职责 |
|------|------|
| `ingest-service.ts` | `'ingest'` handler 负责来源加载与版本复核、按执行轮次更新来源和切块、核查快照与出处网址保存及失败补偿、预检、规划、按页衔接写作/增强/核查、断点续传、学习路线与 `finalizeIngest` 提交。增强开启但缺少视觉核查配置时，通过 `expositionDirective` 提前提示采用无图讲解。关闭增强时不查询视觉配置，原文保持忠实档，主题简报保留展开要求并明确跳过图位。可选能力检查不阻止无模型断点恢复。确定的源或正文缺失、输入变更与预算不足直接停止，编号、文件名和估算数字不触发网络退避。所有资料在更新分块和调用模型前逐一检查清洗结果非空，并核对本任务保存的有序分块版本。研究候选首次分块前核对本轮取文的 `fetchedTextHashes`，防止同一网址在用户确认前后被另一轮取文覆盖。无从核实则先确认使用当前正文。从头采集、续传和预算预检均使用全文，旧多源断点可沿连续事件链核对。版本改变或无据可核时以 `ingest-pdf-changed` 或 `ingest-source-changed` 停止，保留断点。单网址有进度时抓取失败也保留来源。按实际加载类型标记主题简报，规划和写作仍可读取，事实核查不作为资料使用。同一网址保存为一份快照，取不到全文时使用核查实际采用的各段摘录。增强或核查技能声明 Wiki 工具时仍逐阶段汇总整批草稿。仅含核查步骤的采集才恢复旧网页引用，关闭增强后续传只发布初稿，不提取旧网页或关联其来源。成功断点由 Worker 随终态清理，便于中断时恢复归属 |
| `ingest-page-turns.ts` | 按主题、页面和任务轮次一次登记写作顺序。重叠页只等更早登记的轮次，其余页面可随时推进。分发时每 250 ms 至多复查一次，过期时先收回执行权。空闲等待共用同一个计时器。首次读取正文或为排序读取旧页摘要时，与读页工具共用 `wiki/committed-pages.ts` 的 `readCommittedPage` 检查同页是否有未决操作、读取期间是否有新发布，必要时等写者交还锁后重读。恢复、读取缓存、获取初始页面清单、排序前和保存核查快照前短时持锁，只采用已提交的正文。等待同页和调用模型均不持锁。发布时复核，保留已提交的新正文。读取目标时遇到完整路径超长按无效计划处理，其他 I/O 错误保留原错误 |
| `cancelled-ingest.ts` | `resumeStoppedIngest` 在 vault 锁和 SQLite 写事务内恢复原任务，正文冲突、存量计划无效或旧断点无法验证时仅允许明确确认后从头采集。仅已取消任务可彻底删除。继续和删除均拒绝本任务仍在发布的请求，先持锁恢复其他未决发布。失败后再取消仍识别原冲突、无效计划或资料分块不符的错误码，不能通过继续绕过确认。继续沿用 Research 交付检查，缺断点、单 URL 重抓或多源正文无法与断点匹配时需确认从头运行。无论是否有断点，都要在锁内按原始取文或分块版本核对研究快照，普通重跑确认不授权改用另一轮正文。人工继续多源任务时设置 `pendingSourceCheck`，若尚未验文就被另一任务改写，退回取消态保留断点。验文成功后清除此标记。单 URL 规划无效时即使有分块摘要也不能普通重试。删除核对原始来源和已保存的核查快照，保留共享来源及改过的文件，Git 失败恢复文件 |
| `ingest-retry.ts` | 重试与继续共用的 Research 参数解析和失败回滚 URL 重建判定 |
| `ingest-prep.ts` | 多源参数解析，重复来源 ID 作为确定性输入错误。按计划和实际提交页面计算来源归属、Ingest 预算预检、分块/内联阈值、单页 token 估算与续传折减纯函数。保留本地核查需要的跨块范围，重启后随原料重新计算，不增加模型预算。已确认的研究简报与已取文的 HTML 直接切块。单 URL 和研究快照的稳定文件名都可能指向纯文本，禁止再次合并正文空行。重试核对与实际采集共用该入口 |
| `ingest-preview.ts` | 只读采集快照服务：按优先级读取核查/增强/配图/初稿、来源对照摘录与已完成目录 |
| `ingest-difficulty.ts` | 从 planner 计划条目提取并规范化概念难点先验（`extractDifficultyPriors`） |
| `prompt-ingest-service.ts` | 校验简报编码并原样落盘为 `prompt` 来源并入队单源 `ingest` job |
| `source-reingest.ts` | 孤儿来源重采集服务（可续传则原子 requeue，否则新建 `ingest` job） |
| `reenrich-service.ts` | `'re-enrich'` handler。难点探针驱动三阶段流水线（`supplement` → `enricher` → `verify`），与采集共用[按原句核查的运行时](../agents/AGENTS.md)。缺少原始分块时不可用原文摘录修订转述。手改技能仍按已有最低版本兼容 |
| `reenrich-enqueue.ts` | `validateReenrichTarget` 与 `enqueueReenrich` 无副作用入队 helper |
| `reading-path-service.ts` | 学习路线核心。`pathSummary` 生成及并发上限 `SUMMARY_CONCURRENCY` 与 `computeReadingPath`（整体重排 / 标题全景 / 检索兜底）。采集的成功摘要按任务、页、全文和提示输入复用。失去执行权时禁止保存。分批排序、检索候选、向量请求及格式重试前也要核对任务能否继续 |
| `reading-path-pending.ts` | Ingest 和 Re-enrich 在整批收尾时写回 `pathSummary`。采集中 `createIngestSummaries` 用已空出的名额提前生成定稿摘要，首次生成时读取整批路线语言，收尾复用已有请求。读取旧页失败、取消、冲突或收尾退出时，提前和常规摘要都停止领取和重试，等待已启动的摘要结算。断点保存失败会阻止其他摘要重试，提前生成时也会通知尚在执行的内容步骤 |
| `reading-path-enqueue.ts` | 无 handler 副作用的 `reading-path` 去重入队 helper（`tryEnqueueReadingPath`） |
| `reading-path-job.ts` | `'reading-path'` handler：补缺摘要 → 重排 → 现读正文一次 Saga 落地 |
| `subject-metadata.ts` | 通过默认模型生成主题 slug 和描述，创建时不借用当前主题记账 |
| `subject-description-enqueue.ts` | 仅为有正文且描述为空的主题去重入队，支持启动回填 |
| `subject-description-job.ts` | 锁外生成，写回时核对输入快照、空描述和执行轮次，描述、自动来源标记和任务完成一起提交 |
| `subject-meta-sync.ts` | Subject 改名后经 Saga 同步 `index.md` / `log.md` 标题（Web 同步调用） |
| `embedding-service.ts` | `'embed-index'` handler：Saga 外增量回填页面向量嵌入并清理孤儿向量 |
| `embedding-enqueue.ts` | 无 handler 副作用的 `embed-index` 持久化入队 helper（支持嵌套事务） |

### Query、阅读交互、审批与通用写服务

| 文件 | 职责 |
|------|------|
| `query-service.ts` | 流式/非流式 agentic 问答、异步 coverage 评估与 `'save-to-wiki'` handler |
| `query-intent.ts` | 统一结构化意图分类（`read / propose / direct-reenrich / image-insert / reset-*`） |
| `query-tools.ts` | Query 侧 `ToolContext`（当前/跨 Subject 证据、可选 `web.search` 与 `AccessedPages`） |
| `citation-extract.ts` | Ask AI 内联 `[[wikilink]]` 与联网 URL 来源的流后确定性解析纯函数 |
| `conversation-title.ts` | 确定性会话标题派生纯函数 |
| `page-write.ts` | 页面写入共享包装：系统页保护、create/update/patch/delete/metadata/link 与 embed 回填 |
| `history-tools.ts` | History 时间线、diff 与前向 Saga 回滚规划/执行（API 与 Query 共用） |
| `workflow-tools.ts` | Active Subject 脱敏任务状态与工作流启停/取消规划服务，非联网简报保留用户提供的缩进 |
| `pending-action-payload.ts` | 审批 payload strict 规范化与 canonical SHA-256 hash |
| `pending-action-service.ts` | PendingAction 创建预览、原子批准/拒绝与陈旧重算状态机。未勾联网的研究卡片按用户确认的原文重算哈希并入队 |
| `pending-action-finalizer.ts` | Embedding/工作流启停与 `action applied` 的 SQLite 原子最终化 |
| `pending-action-maintenance.ts` | PendingAction TTL 过期、崩溃恢复、finalizer 重试与 GC |
| `image-insert-service.ts` | `'image-insert'` handler：已批准 canonical 选区配图生成与页面/资产原子 Saga |
| `explain-card-service.ts` | 深入解释卡片准备/重试/定稿与 `mergeExplainCardIntoPage` 同 Saga 并入 |
| `card-image-service.ts` | `'card-image'` handler：生成解释卡片例图并暂存 DB 资产表 |
| `highlight-service.ts` | 选区四色高亮校验与 CRUD。校验原文版本与块后按选区保留可选 `linkPoint` 及其末字符位置 `last`（纯 DB，不写正文与掌握度证据） |
| `record-evidence.ts` | best-effort 追加 `page_evidence` 包装（失败只记日志，不中断主流程） |

### Lint、Health 处置、Fix 与 Curate

| 文件 | 职责 |
|------|------|
| `lint-service.ts` | `'lint'` handler：单主题或全量确定性 + 语义体检发现与事件统计汇总 |
| `lint-deterministic.ts` | 确定性检查（broken-link / orphan / missing-frontmatter / stale-source / orphan-source / thin-page / malformed-math）。公式检查复用写入归一，能报告 CR 隔开的开栏同行内容，闭栏脱离原容器或过度缩进时提示人工处理 |
| `lint-semantic.ts` | 正文分批语义检查。按实际摘录和上下文余量尝试合批，原 12 万码元分批数为上限。按 `wikiPage` 复用 Markdown 输入的 YAML 或显式 JSON 文件头判定。只按真实换行查找页头边界。YAML 文档结束标记与 Wiki 页头结束线之间仅有注释时仍归入页头，保留原行尾和实际正文供复核。不外送头部边界不明或指定未知格式的页面，不调用可执行的解析引擎 |
| `lint-semantic-validation.ts` | 检查挂载页归属、不同证据页与当前批次。`VerificationExcerpts` 按原页对应坐标核对连续引文和数值边界，未展示的同值引文不能代替当前证据，已有链接与目标页仍查同主题全文和别名 |
| `lint-latest.ts` | 从已完成 lint 任务提取最新规范化 findings 快照的纯函数 |
| `finding-identity.ts` | Health finding 64 位 SHA-256 稳定身份（v1 确定性 / v2 语义结构化元组）与去重 |
| `remediation-router.ts` | 十类 finding 到处置工作流、安全边界与 `reasonCode` 的纯路由 |
| `remediation-context.ts` | `RemediationContext` 规范化、解析与幂等键匹配 |
| `remediation-service.ts` | Health 统一处置校验、CAS 快照核对、原子去重与工作流委托 |
| `remediation-status.ts` | 合成 `HealthSnapshot`：逐条 plan、未解决项保留与只读 `handledFindings` 投影 |
| `fix-service.ts` | `'fix'` handler：确定性 pre-pass（missing-frontmatter / malformed-math）+ LLM 工具循环 + 写后复检归因 |
| `fix-deterministic.ts` | Fix 工作清单构建、`fixMissingFrontmatter`、`fixWritableSlugs` 与 `createFixGuard` |
| `fix-tools.ts` | Fix worker 侧 `ToolContext`（证据读取 + 串行 Guard 写能力） |
| `fix-crossref-postcondition.ts` | `missing-crossref` 零 LLM 确定性复检（复用 `wikilinks::hasSameSubjectLinkTo`） |
| `fix-semantic-prompt-budget.ts` | `contradiction` 复检正文的 max-min 预算分配与证据引文开窗纯函数 |
| `fix-semantic-postcondition.ts` | Fix 写后语义复检编排（crossref 确定性与 contradiction LLM 分流互不污染） |
| `curate-service.ts` | `'curate'` handler：tool-loop 驱动结构策展、孤页候选源扩展与写后入链归因 |
| `curate-tools.ts` | Curate worker 侧 `ToolContext`（含 `wiki.patch` 忠实度护栏与串行 Guard） |
| `operation-scope-collector.ts` | 从 applied operations 收集本次任务真实影响范围（`PostconditionScope`） |
| `postcondition-verifier.ts` | 写后确定性后置校验（断链、新孤页与悬空 `page_sources`） |
| `postcondition-service.ts` | 统一写后校验编排（`verifyJobPostconditions`），产出 `PostconditionReport` |

### Research 联网研究与 Provenance

| 文件 | 职责 |
|------|------|
| `research-brief-service.ts` | 同步为 1–10 个主题生成可编辑研究提示词简报（不落库） |
| `research-scope.ts` | 基于稳定 `findingIds + lintJobId` 解析合法 Research 范围（仅 `coverage-gap` / `thin-page`） |
| `research-provenance.ts` | Research 稳定 candidate ID、selection hash 与 finding snapshot 纯规则 |
| `research-service.ts` | `'research'` handler：查询生成、按所选服务联网检索、triage 评分与 run/candidate 快照持久化 |
| `research-approval-service.ts` | `ResearchRunView` 脱敏投影、原子批准/忽略/重取/重选/多源采集与失败重试服务 |
| `research-import-service.ts` | `'research-import'` coordinator：按现有采集并发数提取已批准候选，逐项核对执行轮次、租约与来源授权。保存完整解析正文，候选成功状态和本轮正文摘要同事务写入。全部返回后才尝试转入 `awaiting-ingest`，保留 `remediationContext` |
| `research-provenance-reconciler.ts` | Delivery lineage、逐 source 页面归属与 finding 验证终态的幂等对账原语 |
