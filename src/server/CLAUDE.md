[根目录](../../CLAUDE.md) > [src](../) > **server**

# `src/server/` — 后端业务逻辑总入口

## 模块职责

承载所有 "server-only" 的逻辑，按能力纵向分层。**客户端代码一律不得直接 import 此目录下的文件**（靠 Next.js runtime + 代码约定隔离）。

```
Route Handler / Worker Handler
        │
        ▼
┌─────────────────────────────────────────────────────────┐
│  services/   ingest-service / query-service / lint-*    │ ← 长任务总指挥
├─────────────────────────────────────────────────────────┤
│  llm/        provider-registry / task-router / prompts  │ ← LLM 多供应商抽象
│  wiki/       changeset / saga / indexer / wikilinks     │ ← Vault 事务核心
│  sources/    parser-registry / source-store             │ ← 原始文档摄入
├─────────────────────────────────────────────────────────┤
│  jobs/       queue / worker / events                    │ ← 异步任务基础设施
│  db/         client / schema / repos/*                  │ ← Drizzle + SQLite
│  git/        git-service                                │ ← simple-git 封装
│  middleware/ auth / subject                             │ ← 鉴权/CSRF + subject 解析
│  config/     env                                        │ ← 环境变量
└─────────────────────────────────────────────────────────┘
```

## 入口与启动

- **Worker 进程入口**：`worker-entry.ts`
  - `dev:all` / `start:all` 通过 Node `--env-file-if-exists` 加载 `.env` 与 `.env.local`（后者覆盖前者）；入口也兼容加载 `.env`；
  - 初始化 DB；
  - **确保至少有一个 subject 存在**（零 project 时 seed 一个空 `general`；`general` 可被用户删除，故判据不是「general 存在」）；
  - FTS 自愈（空索引重建）；
  - 回收过期租约的任务 (`queue.reclaimExpired`)；
  - 通过 `recoverPendingOperation` 恢复 pending operations：查 `[cs:<id>]` 标记，已提交则前滚；未提交且 HEAD 未前进则回滚；HEAD 已前进但无标记时标 orphaned 并告警；
  - 确保 vault git 仓库存在；
  - 启动 `startWorker(pollMs)` 轮询；
  - 注册 `SIGTERM` / `SIGINT` 优雅关停。

- **Next.js 侧入口**：Route Handler 通过 queue 入队后台任务，并调用 service/repo 完成同步页面/应用状态写入；Query 与解释卡片正文在 Web 内流式生成。不会在 Web 中启动 worker 轮询。

## 对外接口（主要导出符号）

| 子模块 | 关键导出 |
|--------|----------|
| `jobs/queue` | `enqueue / claim / complete / fail / get / list / requeue / reclaimExpired` |
| `jobs/worker` | `registerHandler / startWorker / stopWorker` |
| `jobs/transition` | 状态变更与事件一起提交，取消沿用同一入口 |
| `jobs/events` | `emit` 写 `job_events`，`createEventStream` 按读快照回放和轮询，支持按批返回 |
| `wiki/editor-version` | 读取完整文件、可用旧地址并为编辑生成版本标识。保存前在已有 vault 锁内比较主文件与要改写的引用文件 |
| `wiki/wiki-transaction` | `createChangeset(jobId, subject, entries) / validateChangeset / applyChangeset / rollbackChangeset` |
| `wiki/wiki-store` | `readPageInSubject(subjectSlug, slug) / writeVaultFiles / deleteVaultFile / scanWikiPages(subjectSlug?)` |
| `wiki/markdown` | `parseWikiDocument / serializeWikiDocument`（单一真相 round-trip） |
| `wiki/wikilinks` | `extractWikiLinks(md, { currentSubjectSlug, titleResolver }) / resolveWikiLinkTarget / normalizeWikiLink` |
| `profile/mastery-report` | `summarizeMasteryReport` 另列练习自评。同页按原题锚点与含公式、链接的题干指纹归组，距上次自评至少 24 小时另计。旧记录缺少指纹时仅计原题或换题总量，不能视为独立学习测量。 |
| `reading-path/connections` / `footer` | 按正文标注和实际路线派生导航，文末优先明确应用，再取出链和反向链接，按主题及 slug 去重 |
| `reading-path/progress` / `body-version` | 读取及版本检查、最后位置和最远进度合并、正文差异与主动确认，独立于掌握度与模型调用。`selectionVersion` 保留换行差异以校验块偏移 |
| `wiki/indexer` | `indexTouchedPages(subjectId, slugs) / rebuildSearchIndex`（写 pages + wiki_links + FTS） |
| `wiki/page-identity` | `parseWikiPath / buildWikiPath(subjectSlug, slug) / assertCanonicalPageSlug / GENERAL_SUBJECT_SLUG` |
| `llm/provider-registry` | `generateStructuredOutput / streamTextResponse / generateEmbeddings / isEmbeddingConfigured / embeddingModelId`（⑧；结构化输出可选 caller AbortSignal，并与 route timeout 合并） |
| `llm/task-router` | `resolveTask`（合并 defaults / task / override） |
| `db/repos/task-center-repo` | `taskOverview / trackedTasks / taskPage` 分别为全局摘要、短任务恢复和历史筛选提供只读投影 |
| `db/repos/settings-repo` | 复用应用设置表读写排版和业务配置，由设置路由统一提交 |
| `db/repos/pages-repo` | `searchWorkspacePages` 和 `recentlyReadPages` 分开处理检索与最近阅读。跨主题必须显式选 all |
| `wiki/search-preview` | `searchPreview` 处理列表片段，`searchExcerpt` 提供只读的短正文预览 |
| `search/vector-math` | `encodeVector / decodeVector / cosineSimilarity / rrfMerge`（⑧ 向量纯函数） |
| `search/semantic-search` | `semanticSearch(query, subjectId, model)`（⑧ 向量 topK cosine） |
| `search/hybrid-retrieval` | `hybridRankSlugs(query, subjectId)`（⑧ FTS + 向量 RRF；未配置回落纯 FTS） |
| `search/web-search` | `isWebSearchConfigured() / webSearch(query, abortSignal?) / extractContent(urls)`（⑨ Tavily HTTP search+extract；search 可把调用方取消与 8s timeout 合并；配置经 `settings-repo::getWebSearchConfig` 实时读 `app_settings`；未配置抛 `LLMConfigError`） |
| `db/client` | `getDb / getRawDb`（启动时自迁移 legacy schema → subject-aware） |
| `db/repos/*` | `subjectsRepo / pagesRepo / jobsRepo / sourcesRepo / embeddingsRepo` 的 CRUD + FTS search（作用域通过参数或实体携带；全局配置与显式跨主题查询例外）|
| `git/git-service` | `ensureVaultRepo / getVaultHead / commitVaultChanges / restoreToHead / getFileAtCommit / getDiff / getVaultLog / parseGitLog` |
| `config/codex-home` | Web 和 Worker 共用的专用身份路径及 vault 重叠检查，首次建库和全量暂存前也要检查 |
| `llm/model-settings` / `llm/model-auth` | 模型路由投影与写回，独立 Codex 登录会话和本机 CLI 状态 |
| `middleware/auth` | `requireAuth / requireCsrf / createSessionResponse`。Models 显式使用 matchHostHeader 校验原始回环 Host |
| `middleware/subject` | `resolveSubjectFromRequest(request, { required?, body? })`（兜底走 `subjectsRepo.getFallbackSubject()`：general → 第一个 project → 500）|
| `config/env` | `getConfig / vaultPath` |

## 关键依赖与配置

- **环境变量**（`config/env.ts` 用 zod 校验）：
  - `VAULT_PATH` → 解析成绝对路径
  - `DATABASE_PATH` → 解析成绝对路径
  - `WIKI_API_KEY` → 可选；设置即启用鉴权
- **SQLite PRAGMA**：`journal_mode=WAL` + `foreign_keys=ON` + `busy_timeout=5000`（见 `db/client.ts`）。
- **Next.js 配置**：`serverExternalPackages: ['better-sqlite3']`（`next.config.ts`）。

## 数据模型（见 `db/schema.ts`）

| 表 | 用途 |
|----|------|
| `subject_appearance` | 按主题 ID 可选保存图标和颜色，缺失时读默认值。删除主题级联清理，ZIP 的 manifest 携带标识 |
| `subjects` | first-class 主题（`id` PK + `slug` UNIQUE + `name` + `description`），**至少有一行**（不要求是 `general`）|
| `pages` | wiki 页面索引（**复合 PK `(subject_id, slug)`** + `path UNIQUE` + title + summary + tags + hashes） |
| `page_aliases` | slug 重命名映射（PK `(subject_id, old_slug, new_slug)`） |
| `wiki_links` | 每条 `[[link]]` 的 source/target/context；`subject_id` + `target_subject_id` 让 graph/lint 能 join |
| `sources` | 原始源文件元数据（带 `subject_id`） |
| `page_sources` | 页面 ↔ 源 多对多溯源（PK `(subject_id, page_slug, source_id)`） |
| `jobs` | 任务队列（带 `subject_id` + `lease_expires_at` / `heartbeat_at` / `attempt_count`）；task.type 支持 `embed-index`（⑧） |
| `job_events` | SSE 事件持久化，供断线续播 |
| `operations` | Saga changeset 及其 `preHead` / `postHead` / `subject_id`，供崩溃回滚 |
| `page_embeddings` | 向量嵌入存储（PK `(subject_id, slug)` + model + content_hash + vector BLOB，FK CASCADE）（⑧） |
| `pages_fts` | FTS5 虚拟表，title + summary + body（含 UNINDEXED `subject_id` / `slug`） |
| `app_settings` / `user_profiles` | 全局设置和读者背景，DB 主存 |
| `concept_difficulties` | planner 难点先验；证据后验读时派生，不写回先验表 |
| `explain_cards` / `explain_card_assets` | 解释卡片及例图暂存。生成中以 `updatedAt` 标识本次生成，并入后内容和引用的资产进 vault，仅移除版本匹配的卡片 |
| `page_reading_progress` | 每篇文章的阅读状态、段落位置、已读或已确认的正文基准，由 DB 独立保存。重建须先核对已记录主题的目录 |
| `page_highlights` | 四色选区标记，DB 主存，不写正文与掌握度证据 |
| `page_evidence` | 逐页掌握度证据流（append-only；`kind`/`polarity`/`strength`/`anchor`/`detail_json`，FK `subject_id` CASCADE）；掌握度读时由 `profile/mastery.ts::deriveMastery` 纯函数派生，**无物化表**。取代已退役的 `profile_signals` |

**恢复边界**：SQLite 同时承载内容索引和独立应用数据；`db:rebuild` 从 vault 恢复页面、链接、FTS 与来源关联，不恢复阅读记录、会话、设置、证据、高亮和未并入卡片。Subject ZIP 的文件迁移见 `subjects/subject-archive.ts`。

## 测试与质量

已覆盖（vitest；当前全仓库文件/用例基线见根 `AGENTS.md`，各子模块测试位于 `__tests__/`）：
- 重点：wikilinks / wiki-transaction（validate·rollback·applyChangeset）/ frontmatter / relink / split-plan / curate-plan / revert / history；db repos + 热路径索引 EQP；task-router / prompts；agents runtime（budget / agent-loop / orchestrator / overlay-vault / checkpoint）；ingest 流水线（prep / service / chunker / cleaner / finalize-sources / augmentation）；search（vector-math / semantic / hybrid / web）；worker 心跳生命周期、双进程 claim/租约边界、pages 复合主键与手动 FTS 一致性。

## 常见问题 (FAQ)

- **两个进程同时写 vault 怎么办？**
  - worker 用 `runningJobs` + `decideClaim` 实现 Ingest 有界并发、非 Ingest 独占；
  - 写 vault 时抢 `acquireVaultLock`（`wiki/vault-mutex.ts`）：进程内互斥队列 + **跨进程文件锁**（vault 同级 `.vault.lock`）——Next.js 路由（PUT/DELETE /api/pages、revert 等）与 worker 分属两个进程，文件锁保证同一时刻只有一个进程能执行 Saga 写入。
- **崩溃后 SQLite 与 git 不一致？**
  启动时通过 `wiki/recovery.ts::recoverPendingOperation` 根据提交标记和 HEAD 判定前滚、回滚或告警，不会一律 reset git。
- **如何为新接口注入 subject？**
  顶部调 `const { subject, error } = resolveSubjectFromRequest(request, { required: true, body })`；error 非空直接 `return error`。

## 相关文件清单（顶层）

```
src/server/
├── worker-entry.ts                # Worker 进程 main
├── db/           → 见 db/CLAUDE.md
├── wiki/         → 见 wiki/CLAUDE.md
├── search/       → 向量语义检索（vector-math / semantic-search / hybrid-retrieval，⑧）
├── jobs/         → 见 jobs/CLAUDE.md
├── llm/          → 见 llm/CLAUDE.md
├── services/     → 见 services/CLAUDE.md
├── sources/      → 见 sources/CLAUDE.md
├── subjects/     → subject-archive-core.ts 和 subject-archive.ts，处理 ZIP 与可选主题标识
├── profile/      → 掌握度、难度派生与 I/O 适配
├── eval/         → 可理解性评估指标
├── git/git-service.ts
├── middleware/auth.ts
├── middleware/subject.ts            # resolveSubjectFromRequest 单一真实源
└── config/env.ts
```

## 变更记录 (Changelog)

| 日期 | 变更 |
|------|------|
| 2026-12-17 | Worker 状态与对应日志同一事务提交，业务和审批边界不变。 |
| 2026-12-17 | 事件和终态从同一读快照获取，详情可按批回放。 |
| 2026-12-17 | 阅读进度忽略换行变化，选区使用未归一化正文计算版本。 |
| 2026-12-17 | 编辑快照为同主题的历史路径提供本地草稿发现入口。 |
| 2026-12-17 | 显式重建在目录有效、维护完成后才清理阅读数据。 |
| 2026-12-17 | 卡片生成只允许当前轮次收尾，避免旧流覆盖重试结果或手写编辑。并入完成时保留并发编辑的新稿。 |
| 2026-12-17 | P6 任务中心按需读取摘要和已选任务。设置批量写入共用 SQLite 事务，正文偏好含行距和目标宽度。 |
| 2026-12-17 | P5 编辑版本在 Saga 持锁后核验。主题标识随归档导入导出，旧 manifest 无标识时兼容默认值。 |
| 2026-12-17 | P4 分离最近阅读和常规搜索，选中结果按需提取短正文，保留现有检索和审批规则。 |
| 2026-12-17 | 按主题和文章记录阅读进度与上次确认正文，文末导航取真实路线及已有关系。 |
| 2026-12-16 | 掌握度报告增加原题、换情境题、隔日与无法归类的自评计数，原有判定规则不变。 |
| 2026-12-16 | 新增阅读关系读时解析，沿用本主题的有序清单。 |
| 2026-12-12 | 模型设置修正路由继承、写锁和授权取消。登录、推理和 Git 初始化共用凭据目录检查。 |
| 2026-12-12 | 新增模型设置与独立授权，Web 和 Worker 按文件版本刷新路由。Models 的 CSRF 检查保留回环 IP 原始写法，其他接口保持原逻辑。 |
| 2026-09-28 | `git/git-service.ts::commitVaultChanges` 指定 files 时先过滤：只把「磁盘上存在」或「Git index 中有该路径（或其下）文件」的路径交给 `git add`。此前从未存在过的 pathspec 会让整次 `git add` fatal（实测退出码 128），而 subject 删除 / reset / ZIP 导入固定传 `raw/<slug>` 等目录——只有 URL / 提示词来源的主题没有 `raw/`——调用方又吞掉 git 错误，结果磁盘与 DB 已改、提交没发生。Saga 提交不受影响（新建文件在磁盘上、删除文件在 index 里）；`source-rollback` / `source-dedup-cleanup` 既有的调用前过滤保留。spec 见 `docs/specs/2026-09-28-vault-commit-missing-paths.md` |
| 2026-09-16 | 数学定界符治理补第二类坏形态并接进 Health：`wiki/wiki-transaction.ts::normalizeWikiMarkdownEntries` 与 `subjects/subject-archive.ts` 改用带计数归一，落库 warn 日志按 `replaced / reflowed / skipped` 分计（`lib/math-delimiters::describeMathStats`）；`services/lint-deterministic.ts` 新增确定性规则 `malformed-math`（复用归一干跑计数，description 不含计数保 finding ID 稳定）；`services/fix-service.ts` 的确定性 pre-pass 接 `malformed-math`——原文经新 `wiki-store::readPageRawInSubject` 逐字节读出、原样送 `createChangeset`，归一在漏斗完成，与 missing-frontmatter 同一 commit；归一拒绝（混合前缀）的页零写入并在 `perFindingOutcomes` 记 `failed`（`unresolvedDeterministicIds`），不隐藏。spec 见 `docs/specs/2026-09-16-math-fence-reflow-and-lint.md` |
| 2026-09-15 | 落库侧接管数学定界符归一：`wiki/wiki-transaction.ts::createChangeset` 与 `subjects/subject-archive.ts` 导入落盘前把页面正文的 `\(…\)` / `\[…\]` 归一成 `$…$` / `$$…$$`（共用 `lib/math-delimiters.ts`）。渲染端**刻意不兜底**（阅读页正文 `selectionBlocks: true`，归一会错位选区 offset），故不变量只能由写入侧提供；这两处正是「所有正文写入」的全集。存量走一次性 `npm run vault:repair-math-delimiters`。spec 见 `docs/specs/2026-09-15-math-delimiter-write-side-normalization.md` |
| 2026-09-02 | 定期维护（成熟度阶梯 + sweep）整体退役：`page_maturity` 启动期 DROP、maintenance settings key 清理、sweep/成熟度回写/邻居唤醒全链删除；re-enrich 手动/对话触发保留。spec/plan 见 `docs/{specs,plans}/2026-09-02-maintenance-retirement.md` |
| 2026-09-01 | P3 reshape/个性化退役：删除 `profile/{concept-map,concept-map-io,signal-reducer,rendition-hash}.ts`、`services/{reshape,style-learning}` 与 renditions 数据层；`profile/` 只剩 mastery / difficulty / style(类型) / profiles 消费面，reenrich 探针改难点表驱动。见 `docs/plans/2026-09-01-reshape-retirement-p3.md` |
| 2026-09-01 | P2 深入解释卡片：`explain_cards`/`explain_card_assets` 两表 + repo、`profile/difficulty-io.ts::buildPageDifficulties`（难点后验派生的首个生产消费者，D-4 接线兑现）、`explain:card` 流式生成 API、`card-image` job、卡片并入正文直接 Saga。spec/plan 见 `docs/{specs,plans}/2026-09-01-*.md` |
| 2026-09-01 | 难点锚定重构 P1：新增 `concept_difficulties` 表 + `difficulty-repo` + `profile/difficulty.ts`（`deriveConceptDifficulty` 只升不降读时派生 + `derivePageDepthTier` 档位单一判定源）；writer v7 文本产出经 `agents/runtime/assemble-writer-page.ts` 组装；verifier 搜索预算随档位缩放；新增 `src/server/eval/comprehensibility-metrics.ts` + `npm run eval:comprehensibility`。spec/plan 见 `docs/{specs,plans}/2026-09-01-difficulty-anchored-comprehensibility*.md` |
| 2026-08-03 | `general` project 可删除：不变量从「general 必存」改为「**至少有一个 project**」。`middleware/subject.ts` 的 `resolveGeneralOrFail` 改名 `resolveFallbackOrFail` 并改走 `subjectsRepo.getFallbackSubject()`（**读路径不补建** project——能走到零 project 只可能是数据库被外部清空，删除路径与启动期已各自兜住）；500 文案由误导性的「Run database migration」改为「No project exists yet」。spec/plan 见 `docs/{specs,plans}/2026-08-03-deletable-general-project.md` |
| 2026-07-27 | 掌握度模型调优：`profile/mastery.ts` 连击折叠由 UTC 日改为**滚动 `STREAK_MIN_GAP_HOURS`(16h) 间隔**（日历日需要时区，而服务端不知道读者在哪个时区，UTC+8 的早 7:30/8:30 同一坐被算成两次复习）；判定主体改名 `explainMastery` 并返回归因（`rule`/连击/strength 计数/`blockedByStrengthGate`/`expiredPositives`），`deriveMastery` 降为其薄封装；verdict 新增 `dueAt`（此前算了即丢，无消费者）与 `isDueForReview`；新增 `profile/mastery-report.ts` 聚合纯函数供 `npm run mastery:report`。spec/plan 见 `docs/{specs,plans}/2026-07-27-mastery-model-tuning.md` |
| 2026-07-26 | 已知概念地图的两个消费面：新增 `profile/concept-map.ts`（`selectNeighborhood` / `groupByMastery` / `renderKnownConcepts` 三个纯函数，邻域取自**正文 wikilink** 而非图查询，硬上界 `MAX_NEIGHBORHOOD=40` 且截断时明说不静默）与 `profile/concept-map-io.ts`（`buildKnownConceptsForPage`，接受预取证据 map 让 GET/POST 只查一次）；`llm/prompts/reshape-prompt.ts` 与 `services/reshape-service.ts` 接受可选 `knownConcepts`（三段全空则整段不注入，零证据时 prompt 逐字节不变）。spec/plan 见 `docs/{specs,plans}/2026-07-26-known-concept-map-surfaces.md` |
| 2026-07-26 | 证据流与逐页掌握度模型：新增 `page_evidence` 表 + `db/repos/evidence-repo.ts` + `profile/mastery.ts::deriveMastery`（四态 `unknown/exposed/mastered/struggling` × 三档置信度，显式优先级判定，`mastered` 两级有效期 = 复习到期再逾期一档）；`profile/signal-reducer.ts` 输入换 `EvidenceRow[]` 并加时间窗/衰减/消费边界/三维独立阈值；新增 `services/{record-evidence,style-learning}.ts`；**`profile_signals` 表与 `signals-repo` 已退役**。spec/plan 见 `docs/{specs,plans}/2026-07-26-mastery-evidence-model.md` |
| 2026-07-20 | `generateStructuredOutput` 与 `webSearch` 新增可选外部 AbortSignal，并分别与任务 route timeout、Tavily 8 秒 timeout 合并；所有退出路径清理 listener，供 Research 手动中断复用 |
| 2026-07-17 | 新增 `subjects/` 模块：`subject-archive-core.ts`（manifest 契约 + zip entry 路径安全校验，纯函数）与 `subject-archive.ts`（导出 zip / 导入落盘 + `indexTouchedPages` + 侧车恢复 sources/page_sources + git commit，失败清理回滚）；DB 可再生数据不进归档，与 rebuild 口径一致 |
| 2026-07-17 | Worker 注册 `image-insert-service`：批准后生图，页面引用与 base64 asset 同一 Saga；生图前后稳定 HEAD/锚点复核、取消 rollback 与 applied operation 幂等恢复 |
| 2026-04-22 | 初始化：梳理后端分层与交叉引用 |
| 2026-04-25 | 引入 Subject：subjects 表 + 复合 PK + middleware/subject + 全链路 subjectId |
| 2026-06-22 | git-service 加 getVaultLog/parseGitLog；新增 operations-repo + wiki/{revert,history}.ts + /api/history* 路由（⑥ 版本历史/diff）|
| 2026-06-22 | 新增 search/ 模块（vector-math/semantic-search/hybrid-retrieval）+ embeddings-repo + embed-index worker 任务（⑧ 向量语义检索）|
| 2026-06-22 | 新增 `search/web-search.ts`（Tavily search+extract，⑨ verifier 联网核查）；`wiki-transaction::SourceLinkOps` 升级为多源 `{ links:[{sourceId,pageSlugs}], extraStagePaths? }`（向后兼容，网页源随同一 ingest commit 落地）；settings-repo 加 web 搜索 3 key（⑨）|
| 2026-06-24 | 文档：测试与质量小节更新为实际覆盖（82 文件 / 519 用例） |
| 2026-07-09 | `jobs/worker.ts::isRetryableError` 补瞬时中转层错误（524/terminated/other side closed/failed to process successful response）+ `AI_RetryError.reason` 精确判定；新增 `lib/error-format.ts::describeErrorMessage` 修复 `AI_RetryError` 真实原因被吞的问题，`jobs-repo.ts::failJob` 同步接入 |

---

_生成时间：2026-04-22 00:25:29_
