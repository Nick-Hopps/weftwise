[根目录](../../../AGENTS.md) > [src](../../) > [server](../) > **db**

> 一旦本文件夹内的表结构、自迁移逻辑、索引或 repository 成员发生变化，请同步更新本文档。

# `src/server/db/` — 数据访问层（Drizzle + SQLite）

## 模块职责

持有每进程单例 better-sqlite3 连接、声明 Drizzle schema 并在启动期执行建表与自迁移，同时通过 `repos/*` 对外提供面向领域的 SQLite CRUD、FTS5 检索、事务与状态机持久化能力。

## 核心约束与边界

- **连接与 PRAGMA**：`client.ts::getDb()` / `getRawDb()` 懒初始化单例连接，启用 `journal_mode=WAL`、`foreign_keys=ON`、`busy_timeout=5000`；直接读 `process.env.DATABASE_PATH` 以支持最早启动。
- **建表与自迁移**：实际建表和 legacy schema 迁移由 `client.ts::ensureTables()` 幂等执行；启动期 `ensureSubjectsAndGeneral()` 的判据是「零 project 才建 `general`」，`general` 本身可被删除；读路径统一用只读 `subjectsRepo.getFallbackSubject()`。
- **FTS5 手动维护**：`pages_fts(title, summary, body, subject_id UNINDEXED, slug UNINDEXED)` 无 SQLite 触发器，一致性完全由 `pages-repo.ts::updateFtsEntry` / `deleteFtsEntry` 及 `wiki/indexer.ts` 显式维护；禁止绕过 repo 直接裸改 `pages` 表。
- **Subject 隔离**：`pages` 为复合主键 `(subject_id, slug)` 且 `path UNIQUE`；`page_aliases` 约束 `(subject_id, old_slug) UNIQUE`；所有 subject-scoped repo 必须显式传 `subjectId`，跨主题查询走独立显式接口。
- **热路径索引与事务**：复杂并发变更（如 job claim/requeue、PendingAction 消费、Research 批准、reading-progress 写入）在 `IMMEDIATE` 事务内执行；`jobs` 使用受 `json_valid` 保护的 JSON 表达式索引服务同源查询，`operations_job_idx` 用于按任务查发布状态及恢复提交，`operations_pending_idx` 仅收录未决操作，供普通写入和启动恢复查询。`ingest_publication_idx` 仅索引尚未补齐来源文件的发布；`page_evidence` 仅 append-only，不建物化掌握度表。
- **恢复边界**：`db:rebuild` 仅从 vault 重建 `pages` / `pages_fts` / `wiki_links` / `page_aliases` / `sources` / `page_sources`；阅读进度、会话、设置、证据、高亮、未并入解释卡片、用量与 Research provenance 以 SQLite 为主存。

## 成员清单

### 核心连接与 Schema

| 文件 | 职责 |
|------|------|
| `client.ts` | 每进程单例 SQLite/Drizzle 连接、`ensureTables` 建表与自迁移、零 project 兜底建 `general` |
| `schema.ts` | Drizzle 表定义（subjects、subject_appearance、subject_generated_descriptions、pages、page_aliases、wiki_links、sources、page_sources、jobs、job_events、operations、ingest_checkpoints、app_settings、user_profiles、teaching_starts、conversations、messages、page_embeddings、pending_actions、research_* 五表、research_backlog、llm_usage、page_evidence、concept_difficulties、explain_cards/assets、page_highlights、page_reading_progress） |

### 领域 Repositories（`repos/`）

| 文件 | 职责 |
|------|------|
| `repos/subjects-repo.ts` | Subject 与 `subject_appearance` 事务读写、生成 slug 在 IMMEDIATE 事务内避重，自动简介以 `subject_generated_descriptions` 单独标记来源，手填和清空时移除标记、描述生成候选页抽样、统计、入站引用检查、级联删除与 `getFallbackSubject` / `ensureDefaultSubject` / `ensureGeneralSubject` |
| `repos/pages-repo.ts` | 页面 CRUD、FTS5 手动同步、图谱查询（`getSubjectGraph`）、工作区跨/单主题搜索（`searchWorkspacePages`）、最近阅读与目录/别名映射 |
| `repos/sources-repo.ts` | Source 持久化、同主题 hash 查重、页面关联（`page_sources`）、孤儿来源查询与完整性核查。`getSourcesForPage` 同时核对关联和来源的主题，错误关联由完整性检查报告。`recordIngestChunkVersions` 在本轮写入分块的事务中按任务保存每个来源的有序分块摘要到 `resumeSourceVersions`，并清除人工继续时的 `pendingSourceCheck` 标记和首次取文的 `fetchedTextHashes`，不算作断点进度。采集清理复核单源、多源、研究交付、页面与同名原件，Research 取文回滚要求本轮有效、候选租约有效且无其他交付依赖。删除来源时在同一事务解除该候选的来源引用，允许取消后重取。普通 URL 采集回滚会保护已取回但尚未确认采集的 Research 正文，校验执行轮次，并在删源事务内记录对应的 `rolledBackSourceId` 和 URL。`recordIngestSnapshots` 将核查快照 ID 与任务关联，区分采集创建的原件与外部原件 |
| `repos/jobs-repo.ts` | 任务入队/领取/心跳 fencing/终态/重排/取消、采集概览、原子去重创建、同源 JSON 表达式查询与 `getJobStreamSnapshot` / `job_events` rowid 续播。`ingestRestartReason` 对分块变化或单源旧进度缺版本返回 `pdf-changed` 或 `source-changed`，供重跑确认使用。采集已登记发布、已提交或提交后被用户撤回时，均阻止取消、普通领取和启动重排。`interruptedIngests` 只选过期或旧版已重排且有发布记录的采集。`deferIngestPublication` 只调整当前轮次仍运行的采集。已提交就交给恢复流程补终态。操作未决时在 `result_json.deferredPublication` 暂存操作 ID、失败消息和处置方式。即使另一个写者先回滚，普通领取和过期重排也要等处置完成。进入终态或重排时清除这份临时记录。取消时仅为已有采集断点写入 `checkpointsRetained` 标记。同源手动重采遇到正文冲突或无效计划时新建任务，避免循环复用过期稿 |
| `repos/task-center-repo.ts` | 顶栏任务摘要（`taskOverview`）、批量补查（`trackedTasks`）与跨主题分页/中英文搜索（`taskPage`） |
| `repos/checkpoints-repo.ts` | Ingest/re-enrich 断点 CRUD、尝试轮次隔离与只读采集预览断点读取。恢复旧多源任务可越过末尾的重试排队事件核对连续的分块版本链，预览仍保留轮次边界。已取消采集仅展示带保留标记的进度，旧版迟到断点不可复用。无效计划不计入可继续进度，失败重试也检查存量计划。`page-state` 存储每页的执行轮次和写作原文版本。`activeIngestPages` 按同主题和目标页查找当前轮次，遇到过期阻塞者先原子撤销执行权再放行。已登记的 Saga 继续等待，已发布的任务不重排。`publication-links` 按发布 ID 记录受影响来源和实际插入的关联，回滚仅撤销该清单，提交后写回来源文件才消费记录，写回失败可跨任务终态重试。这两类记录和 `path-summary` 一起，排除在取消标记、可继续任务筛选、进度和预览目录之外 |
| `repos/operations-repo.ts` | Saga 操作记录查询（`listForSubject` / `listAppliedForJob`）、`pageReadVersion` 检查同页未决操作及读取期间的新发布、条件回滚标记与 500 条保留 GC。未落终态或来源文件未同步的采集发布记录仍须保留 |
| `repos/conversations-repo.ts` | Subject-scoped 多轮会话与消息 CRUD（`citations_json` 兼存 user references / assistant citations） |
| `repos/pending-actions-repo.ts` | 审批预览持久化、TTL 与条件 UPDATE 原子消费（支持 Chat 与 `tag-batch`） |
| `repos/embeddings-repo.ts` | 按 `(subject_id, slug)` 与 `model` 读写页面向量 BLOB 及孤儿清理 |
| `repos/evidence-repo.ts` | `page_evidence` 证据流追加（含 4096B detail 截断保护）、按页/按主题查询（含自评题干指纹提取）与删页/move 生命周期联动 |
| `repos/difficulty-repo.ts` | `concept_difficulties` 表存取 planner 产出的页面概念难点先验 |
| `repos/explain-cards-repo.ts` | 解释卡片与例图暂存 CRUD、并发版本基线校验（`patchCard` / `settleGeneration` / `deleteMergedCard`）与失败重试 |
| `repos/highlights-repo.ts` | `page_highlights` 四色选区高亮 CRUD 及删页/move 生命周期清理。`anchor_json` 兼容旧记录，含自动链接标题的块可额外保存 `linkPoint` 及其可选末字符位置 `last`。不改表结构 |
| `repos/reading-progress-repo.ts` | `page_reading_progress` 跨设备位置、最远进度、gzip 已确认正文基准与 revision CAS 写入 |
| `repos/profiles-repo.ts` | `user_profiles` 全局个人背景与风格偏好、`teaching_starts` 按用户和主题独立保存起点，缺省无行，清空删行，删除主题时级联清除。差量更新共用 IMMEDIATE 事务 |
| `repos/settings-repo.ts` | `app_settings` 全局键值设置读写（wikiLanguage、阅读排版、Agent 预算/并发、自动策展与联网搜索配置）。搜索配置在同一读事务中取服务名、独立密钥、手选模型连接名和条数。Tavily 沿用 `webSearchApiKey`，其他服务使用 `webSearchApiKey:<provider>`。`webSearchModelProfile:<provider>` 只存手选的连接名，空串表示解除绑定。模型密钥不写入本表 |
| `repos/research-backlog-repo.ts` | `research_backlog` 待研究问题队列 CRUD（同主题归一化去重） |
| `repos/research-provenance-repo.ts` | Research 五表 run/finding/candidate/approval/delivery 原子状态机与 lease CAS。取文成功在同一轮次的事务里按来源合并 `fetchedTextHashes`。换协调任务只从同主题、同 run、同审批继承，入队只交接选中候选的摘要 |
| `repos/usage-repo.ts` | `llm_usage` 调用明细记录（可选 subject 归因）、`usageReport` 在同一读事务中按时间窗和项目汇总任务、模型及本地小时或日期趋势。SQLite 连接注册的 `usage_period` 和空时段补齐统一使用 Node 的本地日历。保留 90 天 GC |
