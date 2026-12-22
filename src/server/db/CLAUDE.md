[根目录](../../../CLAUDE.md) > [src](../../) > [server](../) > **db**

# `src/server/db/` — 数据访问层（Drizzle + SQLite）

## 模块职责

1. 启动并持有**每进程单例** better-sqlite3 连接（`client.ts`）。
2. 声明 Drizzle schema（`schema.ts`）—— 但实际建表是启动时的原生 `CREATE TABLE IF NOT EXISTS`（见 `client.ts` 的 `ensureTables`，含 FTS5 虚拟表；FTS 由代码显式更新，无同步触发器）。
3. **legacy schema 自迁移**（`client.ts::ensureTables`）：检测到旧的 `pages.slug PK / sources` 没 `subject_id` 等 → 用 `pragma foreign_keys=OFF` 包裹 `_new + INSERT FROM + DROP + RENAME`，所有 legacy 行继承 `general` subject_id。
4. 启动时确保**至少有一个** subject 存在（`ensureSubjectsAndGeneral()`；判据是「零 project 才建 general」，不是「没有 general 就建」——`general` 可被用户删除）。
5. 对外提供 `repos/*` —— 面向领域的 CRUD + 聚合查询。

## 入口与启动

- `getDb()` —— 返回 drizzle 实例（首次调用会懒初始化连接并建表）。
- `getRawDb()` —— 直接拿到 `Database.Database`（用于 FTS 原生 SQL、事务、PRAGMA）。

## 对外接口（`repos/`）

### `subjects-repo.ts` 🆕

`countPages` 只统计非 meta 知识文章。`countSources` 按主题统计 sources 表中的资料版本，含未关联来源。

`subject_appearance` 以 `subject_id` 为主键，外键删除级联。Drizzle 0017 与 `client.ts` 启动建表使用同一列定义，均可重复执行。旧主题只读不补行。主题查询左联外观，缺省回退为靛蓝书本。创建和修改在同一个 SQLite 事务内维护主题及其外观行，局部更新保留另一个字段。

- `listSubjects(): Subject[]` —— 按 `name asc`
- `getById(id) / getBySlug(slug) / getBySlugOrThrow(slug)`
- `create({ slug, name, description?, augmentationLevel?, icon?, color? }): Subject` —— slug 必须 `^[a-z0-9][a-z0-9-]*$`，冲突 throw `SubjectError('slug-conflict')`
- `rename(id, { name?, description?, icon?, color? })` —— 不允许改 slug
- `countPages(subjectId): number`
- `deleteWithContents(id): void` —— 级联删除：守卫（不存在→`not-found`；维护中→`maintenance`；有 active job→`active-jobs`；有入站跨主题引用→`has-inbound-refs`）后单事务按子→父清全部 subject-scoped 行 + subject 行（原生 SQL，同 `/api/reset?subjectId` 风格）。**`general` 不再有 `protected` 守卫**，与其他 subject 同权
- `getFallbackSubject(): Subject | null` —— 「没指定 subject 时用哪个」的唯一真实源：general → 列表第一个 → null；**只读不补建**（middleware/subject 与两个 SSR 页共用）
- `ensureDefaultSubject(): { subject, created }` —— 保证「至少有一个 project」：零 project 时建一个空 `general`（只插 DB 行，形态同手动新建）；非零时返回 `getFallbackSubject()` 且 `created:false`。`IMMEDIATE` 事务保证双进程并发下幂等。调用点：`DELETE /api/subjects/[id]` 成功路径尾部
- `ensureGeneralSubject(): { subject, created }` —— 保证「**slug 为 general 的行**存在」，即使已有其他 project 也补建。唯一调用点是全局 `/api/reset`（它保留 general 行、重建 stub 页、拿它的 id 当 vault staging marker）
- `listInboundReferences(id): { id, slug }[]` —— 其他 subject 指向本 subject 的去重 referrer（删除前入站引用守卫用）
- 错误类：`SubjectError` 含 `code: 'invalid-slug' | 'slug-conflict' | 'not-found' | 'protected' | 'has-inbound-refs' | 'active-jobs' | 'maintenance'`（`protected` 自 2026-08-03 起无生产方，联合成员保留以免混入无关类型改动）

### 自评数据

`evidence-repo.ts` 中 `listForPage` 与 `listForSubject(..., { practice: true })` 会为 `quiz-correct` / `quiz-wrong` 从 detail 解析 8 位十六进制 `questionFingerprint`：前者供单页掌握度的 `recent` 回显历史自评，后者供练习报告；默认 `listForSubject` 不读取 detail，也不带该字段。原题与换题继续沿用已有证据类型、权重和原题锚点，不保存原题明文。

### `pages-repo.ts`

`recentlyReadPages(scope)` 用 `(subject_id,slug)` 内连接进度与页面，过滤元页，按记录更新时间倒序取前 12 项。只有显式 all 才跨主题。返回基本页面信息及最远进度，排除段落位置与历史正文。问答的用户引用仍存于用户消息的 JSON 列，允许同主题页面和来源文件两种身份。无需迁移表结构。

`searchWorkspacePages` 按原匹配顺序去重，再调用 `wiki/search-preview.ts` 处理命令面板预览。

`previousPageSlugs` 列出同主题中未被实体页占用的旧地址。`getPageDirectory(subjectId)` 同时返回本主题页面与含别名的标题映射，`getTitleToSlugMap` 复用该查询。`getPageAliases` 只取本主题旧地址和目标。`pageTitleMap` 和 `pageAliasSlugs` 使当前索引与写入校验复用映射规则。

> 作用域由 `subjectId` 参数或 `WikiPage.subjectId` 携带；跨主题查询使用显式独立接口。

- `upsertPage(page: WikiPage) / deletePage(subjectId, slug)`
- `getPageBySlug(subjectId, slug): WikiPage | null`
- `getAllPages(subjectId): WikiPage[]`
- `getAllLinks(subjectId?, metaKeys?): WikiLink[]`（不传主题时返回全量）
- `getSubjectGraph(subjectId)` 只查当前主题可见页面和主题内部的边。按源和目标去重，排除自环、元页面和失效链接，省去引用上下文。供首页和 `/api/graph` 共用
- `searchWorkspacePages(scope, query)` 服务于界面，传 `{ subjectId }` 或显式 `{ all: true }`。标题按字面片段匹配，结合受控 FTS5 结果，保留正文高亮。两条查询都在 LIMIT 前过滤含 `meta` 标签的元页面，按主题与 slug 去重后最多返回 50 条
- `searchPages(subjectId, query): { page, snippet, rank }[]`（FTS5 + `subject_id` filter；snippet 固定取正文列并携带受控 `<mark>` 命中标记）
- `getBacklinks(subjectId, slug): WikiPage[]`
- `getOutgoingPages(subjectId, slug): WikiPage[]` 与反向查询共用主题、页面复合身份的 JOIN，按首现顺序去重，过滤悬空、meta 和当前页。
- `getMetaPageKeys(subjectId): Set<string>`（复合键 `<subjectId>:<slug>` 防跨主题误命中）
- `findPageBySlugAcrossSubjects(slug): WikiPage[]`（404 兜底提示用）

### `task-center-repo.ts`

任务页和顶栏只读任务摘要。`taskOverview` 读取在途记录、最近 8 条终态和至多 5 条需登录的采集。`trackedTasks` 按 ID 批量补查。`taskPage` 按创建时间、ID 倒序读取每页 40 条，支持显式主题、状态、关键词和定位。关键词兼容任务类型内部值及中英文界面名称。SQLite 搜索注册确定性的 `task_public_label`，查询与回传共用同一去敏逻辑。界面将已终结的失败任务映射为取消。列表不返回原始参数、完整结果或堆栈，网址去掉用户信息、查询与片段。

### `jobs-repo.ts`

- `enqueueJob(type, subjectId, params): Job` —— `subject_id` 写入 jobs；`ingest` / `save-to-wiki` 必填，全量 `lint` 可为 NULL；reset 是同步路由，不是 job type
- `claimNextJob(type?): Job | null` —— 原子"pending → running"并写 `lease_expires_at`
- `updateHeartbeat(id, expectedAttempt)` —— `attempt_count` fencing token 防旧 worker 续租新 attempt
- `completeJob / failJob / requeueJob / reclaimExpiredJobs`
- `requestCancel(jobId)` —— pending/running 原子落 failed+cancelled；普通 failed 可终结；completed 或已取消 failed 返回 `already-terminal`
- `getJob / listJobs({ status?, type?, subjectId? })`
- `listIngestOverview(subjectId)` 一次读取最近六条和仍在处理、可续传或待授权的较早采集，只给结果集内非完成项计算断点进度。
- `listRecentJobs(filter, limit)` / `listLatestCompletedLint(subjectId)` —— 分别用于有界状态恢复与单行最新 lint CAS
- `getOrCreateJobAtomic(...)` —— `BEGIN IMMEDIATE` 内只查同 subject/type 的在途或仍可复用 completed 候选，再由 matcher 精确匹配 context
- `reingestSourceAtomic(...)` / `findLatestIngestJobForSource(subjectId, sourceId)` —— 通过 JSON 表达式索引精确读取同源 ingest；reingest 会读取全部 active 并优先复用 exact-context job，否则任取 active 阻止新建；DELETE 查询只需任一 active；只有无 active 才取最新 terminal，再原子重排或创建
- `getJobStreamSnapshot(jobId, afterId?)` 在同一读事务检查待发送记录和任务状态。事务结束后再编码 SSE，避免等待网络时持锁。
- `getJobEvents(jobId, afterId?)` —— 按 SQLite rowid 插入顺序读取；afterId 先解析 cursor rowid，避免同毫秒随机 UUID 漏事件

### `sources-repo.ts`

`listSourcesByHash` 只提供同主题候选，另核对原名、类型与字节。`hasKnowledgePage` 验证实际页面关联，排除 index、log 和 meta。

- `upsertSource(source: Source) / getSourceByHash(subjectId, hash) / linkPageSource(subjectId, pageSlug, sourceId)`
- `listUnreferencedSources(subjectId)` —— 零 page_sources 关联的 source（孤儿候选）；`deleteSource(id)` —— 删单行（文件清理归 source-store）；`findLatestIngestJobForSource(subjectId, sourceId)`（jobs-repo）—— 使用受 `json_valid` 保护的 source 与 source+status 两个 JSON 表达式索引，先返回任意 pending/running，只有无 active 才返回最新 terminal；损坏 JSON 历史不会中断查询或建索引
- `listPageSourceIntegrityRows(subjectId, pageSlugs)` —— 定向 LEFT JOIN pages/sources，保留 page/source 悬空与 source Subject 错配行，供 Fix / Curate 写后只读校验

### `operations-repo.ts`

版本历史/回滚核心（⑥）：管理 Saga 操作记录与可恢复性。

- `listForSubject(subjectId): OperationRow[]` —— 按 `rowid DESC` 倒序（id 恒为新 UUID → 纯 INSERT → rowid=时序），过滤 `post_head IS NOT NULL AND status IN (applied, reverted)`；返回 `OperationRow { id, jobId, subjectId, preHead, postHead, changesetJson, status, jobType }`（LEFT JOIN jobs 取 `jobType`，同步编辑/删除无 jobs 行 → null）
- `getById(id): OperationRow | null` —— 取单条记录
- `markReverted(id): void` —— 既有 History UI 直接确认后设 `status='reverted'`（与 `rolled-back` 区分）
- `markRevertedIfApplied(id, subjectId): boolean` —— PendingAction 最终化的 subject/status 条件更新，防跨 Subject 或重复回滚
- `listAppliedForJob(jobId, subjectId): OperationRow[]` —— 仅返回 `applied + post_head 非空` 行，按 `rowid ASC` 提交顺序供写后影响范围收集

### `conversations-repo.ts` 🆕

多轮对话持久化（⑦）：`subject_id` scoped，级联 ON DELETE CASCADE。

- `createConversation(subjectId, title): Conversation` —— 新建会话
- `listConversations(subjectId): Conversation[]` —— 按 `updated_at DESC, rowid DESC` 排序
- `getConversation(id): Conversation | null` —— 取单条（不限 subject，由路由校验）
- `renameConversation(id, title): void` —— 改标题 + touch `updated_at`
- `deleteConversation(id): void` —— 级联删 messages
- `appendMessage(conversationId, role, content, evidenceJson): ConversationMessage` —— 新增消息；`messages.citations_json` 作为兼容的角色相关证据容器，user 反序列化到 `references`，assistant 反序列化到 `citations`
- `listMessages(conversationId): ConversationMessage[]` —— 按 `created_at, rowid ASC` 排序
- `touchConversation(id): void` —— 更新 `updated_at = now`（新消息到达时置顶）

### `pending-actions-repo.ts`

审批闭环持久化与原子状态流转：记录服务端规范化 payload/hash、预览、TTL 和执行引用。`workflow-image-insert-start` payload 持久化 canonical 块原文/上下文锚点与图片请求；批准时 `image-insert` job insert 和 action applied 同一 IMMEDIATE transaction。Chat action 带 `conversation_id`，Tags 工作台 `tag-batch` 使用 NULL conversation；状态更新均用条件 UPDATE 防并发双消费。

### `embeddings-repo.ts` 🆕

向量语义检索（⑧）：`subject_id` scoped，FK CASCADE。

- `upsertEmbedding(row: { subjectId, slug, model, contentHash, dim, vector: Buffer }): void` —— 按 `(subject_id, slug)` ON CONFLICT 覆盖
- `listForSubject(subjectId, model): { slug, contentHash, dim, vector: Buffer }[]` —— **按 model 过滤**（只返回当前模型向量）
- `deleteBySlug(subjectId, slug): void` —— 删单页向量（导出备用；当前删除/拆分由 embed-index `pruneOrphans` 统一清理）
- `pruneOrphans(subjectId, liveSlugs): void` —— 删 slug ∉ liveSlugs 的孤儿向量（embed-index 任务每次调用）

### `evidence-repo.ts` 🆕

逐页掌握度证据流（append-only，`subject_id` FK CASCADE）。`polarity` / `strength` 由 `kind`
经 `contracts.ts::EVIDENCE_KIND_META` 确定性派生后**冗余落列**——新增 kind 不必回填历史行。
唯一例外是 `quiz-correct` 的 strength 可被调用方上调（揭晓答案后判分 = strong，
无答案自评 = weak，见 `EVIDENCE_KIND_META.strengthOverridable`）。

- `appendEvidence(input): void` —— 未知 kind 抛错；`detail` 序列化进 `detail_json`，
  **超过 `MAX_DETAIL_BYTES`（4096）时替换为 `{truncated,bytes}` 但证据照常落库**
  （闸门必须在 repo 层：`/api/query` 与 explain-card 等服务端生产方经 `recordEvidence`
  直接调这里、绕过路由；而为一条只用于事后审计的字段丢掉整条证据与 best-effort 语义矛盾）
- `listForPage(userId, subjectId, slug): EvidenceRow[]` —— 按时间正序
- `listForSubject(userId, subjectId): Map<slug, EvidenceRow[]>` —— 图层全量，一次索引扫描 + 内存分组
- `deleteByPage(subjectId, slug)` / `movePage(subjectId, from, to)` —— **跨全部用户**，因为它们是页面身份操作

> **索引**：`page_evidence_page_idx` / `page_evidence_scope_idx` 两个热路径索引。
> 曾为跨 subject 的风格 reducer 建过 `page_evidence_style_idx`，随 style 学习链
> 于 2026-09-01 退役（启动期 `DROP INDEX IF EXISTS`），`listStyleEvidence` 一并删除。
> EQP 断言见 `__tests__/indexes.test.ts`。

> **保留策略（已决策，暂不实现）**：`page_evidence` append-only 无 GC。当前单用户一年的
> 量级远小于 `job_events`，按 YAGNI 不做。**将来真要做时的正确形状**：只折叠 12 个月以上的
> **exposure 与 weak negative** 行（`page-read` / `citation-hit`，及 `reshape-request` 等已停写的历史 kind），
> **正证据与 strong negative 永久保留**——连击派生要扫完整的正证据历史，删正证据会让老页面的
> `consecutivePositives` 凭空缩水、有效期集体跳水；exposure 行只影响规则 4/5 的落点，
> 折叠成一条计数即可。（对比先例：`llm_usage` 90 天、`operations` 每 subject 500 条。）

> **生命周期闭合**：删页挂在 `wiki/indexer.ts::indexTouchedPages` 的删除分支
> （覆盖 Saga 删除 / merge / split / rebuild 全部路径）；
> move 挂在 `wiki/page-identity-migration.ts`（**必须在 `indexTouchedPages` 之前跑**，
> 否则旧 slug 文件已消失、索引器会先把证据当删页清掉）；删 subject 与 reset 走 FK CASCADE
> + 显式清单双保险。

### `reading-progress-repo.ts`

- `page_reading_progress` 以 `(subject_id, slug)` 为主键，按主题和更新时间建索引。启动建表与 `drizzle/0016_page_reading_progress.sql` 均可重复执行。表只外键关联主题，重建 `pages` 不会级联删除阅读数据。缺行即未读，不从 `page_evidence`、高亮或历史推断，不迁移其他进度。
- `listProgress` 只读取当前主题有效文章摘要，按最近一次阅读时间倒序，过滤 meta。`getProgress` 返回位置和记录版本。`storeProgress` 由 `reading-path/progress.ts` 在 IMMEDIATE 事务内调用，写前核对当前正文 SHA-256 和 revision，成功生成新 revision。回看只更新最后位置，不降低最远进度。100 仅表示已读。
- `seen_body` 仅保存最新一次完整阅读或确认时的 gzip 正文。`current_version` 仅按规范页维护，有阅读记录却只剩同名扁平旧文件时拒绝改绑。`seen_version` 只在更新基准时变化。只比较换行统一后的正文，按需解压对比。主动确认不改变阅读时间排名。
- 页面移动迁移记录，删除在提交成功后清理，删主题和 reset 按范围移除。显式重建缺页清理与索引更新同事务，缺失主题目录不能据此清除阅读记录。保留同库有效记录，空库重建和主题 ZIP 不能还原位置与已读正文基准。

### 难点、解释卡片与高亮 repositories

- `difficulty-repo.ts`：`concept_difficulties` 保存 planner 难点先验；证据派生后验只在 `profile/difficulty-io.ts` 读取时组合，不写回先验。
- `explain-cards-repo.ts`：卡片及 base64 例图 DB 主存，状态为 `generating / ready / failed`；并入正文后 `deleteMergedCard` 只删除与已并入版本相符的卡片，例图同语句级联清除。新版本继续留存，不增加 `merged` 状态。`listAssets(cardId)` 供并入时转存仍被正文引用的图片。`retryFailedCard` 按主题、页面、卡片 ID 和失败状态原子更新并返回胜出的行。`setPageCollapsed` 一次更新当前页的非生成中卡片。`patchCard` 修改正文必须以原页、状态和内容作为基准，单独折叠不受影响，释放按过期时间检查。`settleGeneration` 同时匹配生成中状态和本轮开始时间，移动页面时保留生成中卡的时间标识。
- `highlights-repo.ts`：高亮颜色与 `PersistedTextRangeAnchor` 主存；不改 vault，不追加掌握度证据。删页/move/删 Subject/reset 负责生命周期清理或迁移。
- 高亮、未并入卡片/例图、会话、证据、设置等无法只靠 vault 重建；`db:rebuild` 是内容索引恢复工具，不是完整应用备份恢复。

### `settings-repo.ts`（全局键值设置）

通用 key/value 表，承载所有"全 app 单实例"的全局设置（首个使用方：`wikiLanguage`，存语言名字符串如 "English" / "Chinese"）。

| 列 | 类型 | 备注 |
|----|------|------|
| `key` | TEXT PK | 设置名（如 `wikiLanguage`）|
| `value` | TEXT | 字符串值（zod 校验由调用方 `WikiLanguageSchema` 负责）|
| `updated_at` | TEXT | ISO-8601 时间戳 |

读写统一走 `repos/settings-repo.ts`：

- `getWikiLanguage()` — 缺失时返回 `DEFAULT_WIKI_LANGUAGE`（`English`）
- `setWikiLanguage(value)` — 经 `WikiLanguageSchema.parse()` 校验（trim + min 1 + max 64）后 upsert
- `getReadingFont()` / `setReadingFont()` 读写 `readingFont`，仅允许 `serif` 和 `sans`，缺省 `serif`。
- `getReadingPreferences()` 一次组织正文偏好。`readingLineHeight` 为 1.5–2.2，步长 0.1，缺省 1.9。`readingWidth` 为 600–840px，步长 20px，缺省 740px。缺失或无效时按字段回退，读操作不补写。
- `getBodyFontSize()` 缺失或历史脏值时返回 18，已保存的 16 仍有效。
- `setBodyFontSize(value)` — 经 `BodyFontSizeSchema` 校验后写入 `14–22` 的整数像素字号

服务层（`ingest` / `query` / `lint`）每次调用时**实时**读取，不在启动时缓存，方便 UI 修改即时生效。

**Phase 1 新增的 4 个 agent 配置 key**（由 `app_settings` 表承载，`runPipeline` 每次调用时实时读取）：

| Key | 类型 | 默认值 | 说明 |
|-----|------|--------|------|
| `agentMaxSteps` | number | `25` | 单 job 跨所有 skill step 的最大 tool-call 轮次 |
| `agentMaxTokensPerJob` | number | `1200000` | 单 job token 总预算（in + out 合计）；P2 三轮内容阶段后由 500k 提升至 1.2M |
| `agentMaxParallelSubAgents` | number | `3` | fanout writer step 的最大并发数 |
| `agentTaskRouterMode` | string | `'frontmatter-override'` | skill LLM 选择策略 |
| `agentAutoCurate` | boolean | `true` | 🆕 ingest 完成后自动入队 curate（scope:'pages', touched slugs）；false 关闭自动策展 |

对应 getter/setter 统一在 `settings-repo.ts` 封装，UI 通过 `PUT /api/settings` 写入，**不**镜像到 Zustand。

## 关键依赖与配置

- **依赖**：`better-sqlite3@11`、`drizzle-orm@0.38`、`drizzle-kit@0.29`（生成迁移用）。
- **PRAGMA**：`journal_mode=WAL`、`foreign_keys=ON`、`busy_timeout=5000`。
- **FTS5**：`pages_fts(title, summary, body, subject_id UNINDEXED, slug UNINDEXED)`。**没有** `CREATE TRIGGER`（`pages_ai/pages_ad/pages_au` 这类触发器在代码中不存在）——一致性完全靠**手动维护**：`pages-repo.ts::updateFtsEntry`（写/改）与 `deleteFtsEntry`（删）两个函数，调用点集中在 `wiki/indexer.ts`（`rebuildPageIndex`/单页重索引路径）与 `pages-repo.ts` 自身的删除逻辑。**警示**：任何绕开 `indexTouchedPages`/`updateFtsEntry`/`deleteFtsEntry` 直接写 `pages` 表的代码（例如临时脚本用原生 SQL `UPDATE pages`）都会造成 `pages_fts` 与 `pages` 静默漂移（全文搜索结果与实际内容不一致），且没有触发器兜底纠正；发现漂移时用 `npm run db:rebuild` 全量重建修复。
- **环境**：`DATABASE_PATH`（默认 `./data/wiki.db`）。
- 迁移命令：
  - `npm run db:generate` / `npm run db:migrate`：drizzle-kit 生成/应用结构性迁移
  - `npm run db:migrate-subjects`：一次性脚本（`scripts/migrate-introduce-subject.ts`），把 legacy DB / vault 升级为 subject-aware（备份 → backfill → vault git mv）
  - `npm run db:rebuild`：灾难恢复脚本（`scripts/rebuild-cache.ts`），DB 丢失/损坏/与 vault 不同步时从 vault 全量重建（`rebuild.ts::rebuildDatabaseFromVault`：清空 pages/pages_fts/wiki_links/page_aliases/sources/page_sources → 按 vault 文件重新索引 → 从 `.llm-wiki/sources/<subject>/*.json` 侧车恢复 source 记录与 page_sources 关联）；运行前会先抢 vault 写锁，抢不到（worker 仍在跑）会报错退出，提示先停 worker
  - 目前实际建表 + 自迁移走 `client.ts::ensureTables`

## 数据模型

见 [根级 CLAUDE.md 数据模型章节](../CLAUDE.md#数据模型见-dbschemats)，核心表：

| 表 | 主键 | 关键约束 |
|----|------|---------|
| `subjects` | `id` | `slug` UNIQUE；**至少有一行**（不要求是 `general`）；`description` 默认 `''` |
| `pages` | `(subject_id, slug)` 复合 PK | 同时 `path` UNIQUE；跨 subject 同名 slug 合法但 path 不能撞 |
| `page_aliases` | `(subject_id, old_slug, new_slug)` | 复合主键；`(subject_id, old_slug)` UNIQUE，单个旧身份只能解析到一个 canonical page；alias 不跨 subject |
| `wiki_links` | `id`（自增） | `subject_id` + `target_subject_id` 必填，allows graph join |
| `sources` | `id` | `subject_id` 必填；`content_hash` 用于去重 |
| `page_sources` | `(subject_id, page_slug, source_id)` | 多对多溯源 |
| `jobs` | `id` | `subject_id` 可空（全局型 lint / reset）；ingest/save-to-wiki 必填 |
| `job_events` | `id` | 持久化顺序由 SQLite `rowid`（INSERT 顺序）决定；SSE 用 `Last-Event-Id` 解析 cursor rowid 后续播 |
| `operations` | `id` | `subject_id` 用于 rollback 时仅 reindex 该 subject；状态机 `pending / applied / rolled-back / reverted`；🆕 GC：`pruneOldOperations` 每 subject 只保留最近 500 条终态行（`pending` 永不删），挂在 worker 低频运行数据清理 tick（不是已退役的内容维护 sweep）（无时间戳列，退化为单条件数量保留，见 operations-repo.ts 注释） |
| `ingest_checkpoints` | `(job_id, kind, key)` 复合 PK | 断点续传：chunk 摘要 / plan / 每页 writer 产出；job 成功即删；已取消 job 原子拒绝迟到写入且不暴露恢复进度；不进 vault |
| `conversations` | `id` | `subject_id` FK→subjects ON DELETE CASCADE；`title` + `created_at` + `updated_at` |
| `messages` | `id` | `conversation_id` FK→conversations ON DELETE CASCADE；`role` ('user'\|'assistant') + `content` + `citations_json` (nullable，role=user 时保存用户正文引用，role=assistant 时保存回答 citations) |
| `pending_actions` | `id` | `conversation_id` 可空（Chat 有值，Tags 工作台为空）/`subject_id` FK CASCADE；状态 `pending/approved/executing/applied/rejected/expired/failed`；30 分钟 TTL；`operation_id` 指向页面或 History inverse Saga，`job_id` 指向已批准的 workflow；operation CHECK 含 `tag-batch/move/history-revert/workflow-*` |
| `page_embeddings` | `(subject_id, slug)` 复合 PK | model + content_hash + dim + vector BLOB + updated_at；FK subject_id CASCADE |
| `research_backlog` | `id` | `subject_id` FK CASCADE；`question` + `source`('ask-ai'\|'manual') + `status`('open'\|'researched'\|'dismissed') + `research_job_id`（nullable）；同 subject 内 open 项按归一化 question 去重（`research-backlog-repo.create`） |
| `research_runs` | `id` | `research_job_id` UNIQUE；subject/origin/status/version/candidate_set_hash；finding run 关联来源 lint；`verification_lint_job_id` 仅兼容升级前在途验证 |
| `research_run_findings` | `(run_id, finding_id)` | 原始 finding snapshot + `pending/fixed/residual/unverifiable` 验证终态；随 run 级联删除 |
| `research_candidates` | `id` | `(run_id, normalized_url)` UNIQUE；稳定候选快照、rank、decision 与 approval 复合外键，客户端不能改 URL |
| `research_approvals` | `id` | 每 run 唯一；保存 canonical candidate ID selection、payload hash、idempotency key 与 coordinator job ID |
| `research_candidate_ingests` | `(approval_id, candidate_id)` | run/candidate/approval 复合外键；claim token/lease、source/child job、operation/page/commit lineage；`ingest_job_id` UNIQUE |
| `page_evidence` | `id`（自增） | `(user_id, subject_id, slug, kind, polarity, strength, anchor, detail_json, created_at)`；FK `subject_id` CASCADE；两个索引 `page_evidence_page_idx (user,subject,slug,created_at)` / `page_evidence_scope_idx (user,subject,created_at)`；掌握度**读时派生**，无物化表 |
| `llm_usage` | `id`（自增） | app 级明细；`subject_id` 可空、FK→subjects ON DELETE SET NULL，一次 LLM 调用一行：`task` + `model` + token 数 + `created_at`；`(subject_id, created_at)` 支持项目筛选，旧记录和全局调用保持未归因；90 天 GC（`pruneOldUsage`，worker 低频运行数据清理 tick（不是已退役的内容维护 sweep）） |

## 扩展指南

- **新增表**：
  1. `schema.ts` 新增 `sqliteTable(...)`；
  2. `client.ts::ensureTables` 补 `CREATE TABLE IF NOT EXISTS`；
  3. 对应 `repos/` 新建文件封装查询；
  4. 若涉及全文搜索，补 FTS 虚拟表，并在对应 repo 提供手动维护入口（参照 pages-repo 的 updateFtsEntry/deleteFtsEntry；本项目不使用触发器）。
- **事务**：用 `getRawDb().transaction(fn)()`（better-sqlite3 原生同步事务）。

## 测试与质量

已覆盖（`__tests__/` + `repos/__tests__/`，vitest）：

- repos CRUD/查询：subjects / pages（复合 PK、path unique、跨 Subject 同 slug、精确 upsert/delete、`getBacklinks` JOIN）/ sources / jobs（双进程 claim、到期租约、attempt fencing/requeue、取消幂等、事件清扫、同毫秒插入顺序与 cursor）/ operations / conversations / embeddings / checkpoints / settings；Research provenance 另覆盖 run 原子创建/批准/忽略、候选约束、delivery token/lease CAS、source+child job 同事务唯一入队、目标化 finding postcondition 终态物化、旧 verification lint 兼容与 subject/reset 级联。
- Research run 仓储还以真实 SQLite 覆盖 v2 finding immutable snapshot（`targetSlug/evidence`）写入及 ID 重算一致性；旧 v1 snapshot 的兼容解析由 service 纯函数测试锁定，无表结构迁移。
- `indexes.test.ts`：用 `EXPLAIN QUERY PLAN` 断言 wiki_links / job_events / jobs 热路径走索引（非全表扫描），包含 remediation CAS 候选与同源 ingest JSON 表达式查询；后者同时覆盖损坏历史参数安全性。
- `pages-repo-invariants.test.ts`：真实 SQLite 覆盖复合身份约束，以及无 trigger 前提下 `updateFtsEntry/deleteFtsEntry/deletePage` 的替换、搜索和 Subject 隔离。
- `jobs-repo.test.ts`：两个独立 Node 进程同时调用真实 `claimNextJob`，在 WAL + busy_timeout 下只有一个领取；并覆盖 `lease_expires_at <= now`、reclaim 与 attempt 语义。
- `rebuild.test.ts`：`rebuildDatabaseFromVault` 核心逻辑（wipe + reindex + 侧车恢复统计）；`scripts/rebuild-cache.ts` 入口脚本本身（CLI 输出 + 锁获取）未覆盖，逻辑极薄，说明即可。

## 常见问题 (FAQ)

- **为什么不用 Prisma？**
  better-sqlite3 是同步 API、零网络开销，适合 CLI/本地工具；Drizzle 对同步 SQLite 支持优雅且类型安全。
- **ENV 读取在哪？**
  `client.ts` **直接** `process.env.DATABASE_PATH`（没经过 zod 校验），因为 DB 要在最早阶段启动。其它模块仍用 `config/env.ts::getConfig()`。

## 相关文件清单

```
src/server/db/
├── client.ts          # 单例连接 + ensureTables + FTS + legacy 自迁移
├── schema.ts          # Drizzle schema（subjects、subject_appearance、pages 复合 PK 等）
└── repos/
    ├── subjects-repo.ts       # 主题和标识读写、countPages、countSources、删除及引用检查
    ├── pages-repo.ts          # 主题内读写和图谱，跨主题定位、搜索和最近阅读需显式调用
    ├── task-center-repo.ts    # 顶栏摘要、运行中采集批量进度、已知任务补查和跨主题历史
    ├── jobs-repo.ts           # 任务状态、采集摘要与 writeForAttempt 同步写保护
    ├── sources-repo.ts        # previewSources 限制 12 行并按字节过滤大字段，sourceReferences 返回当前主题可达页面及是否完全无引用
    ├── settings-repo.ts       # 全局语言、阅读、自动化、并发和联网设置
    ├── checkpoints-repo.ts    # previewPolicies 核对事件和任务的领取次数，按当前尝试统一限制顶栏和详情，previewVersions 按来源核对每轮复用的分块版本，previewCheckpoints 按键读取选中稿件及附件， ingest 断点 CRUD + getProgress（getCheckpoints / putCheckpoint / deleteCheckpoints）
    ├── operations-repo.ts     # 版本历史（listForSubject / getById / markReverted，⑥）
    ├── conversations-repo.ts  # 多轮对话 CRUD（⑦）
    ├── embeddings-repo.ts     # 向量语义检索（upsertEmbedding / listForSubject / deleteBySlug / pruneOrphans，⑧）
    ├── evidence-repo.ts        # 🆕 逐页掌握度证据流（append/按页/按 subject 分组/删页/move）
    ├── research-provenance-repo.ts # Research 五表 run/批准/delivery/验证原子状态机
    └── usage-repo.ts          # LLM 用量明细：recordUsage（best-effort 项目归因）/ summarizeUsage（按项目可选过滤、task+model 聚合）/ pruneOldUsage（90 天 GC）
```

## 变更记录 (Changelog)

| 日期 | 变更 |
|------|------|
| 2026-12-22 | `evidence-repo.listForPage` 解析自评的 `questionFingerprint` 供阅读页回显历史自评（与练习报告共用同一套校验，非自评与损坏详情不携带）；默认 `listForSubject` 契约不变。spec 见 `docs/specs/2026-12-22-ux-improvements.md` |
| 2026-12-20 | writeForAttempt 只允许当前运行中的轮次执行同步写。显式用户取消保持原有语义，采集 Worker 取消校验执行轮次。 |
| 2026-12-20 | 事件必须匹配当前领取次数。断点复用时取各轮一致的来源版本。预览专用 SQL 在传回 metadata_json 前限制字节数。预览策略按事件 rowid 取本轮的规划标志，重试、重新抓取网址时隔离上轮记录。 |
| 2026-12-20 | 采集详情按键读检查点，取消状态复用 jobs-repo 的兼容判断。后台概览批量取数，不逐任务读取初稿，不改表。 |
| 2026-12-17 | getPageAliases 提供当前主题旧地址，标题及别名与变更集校验复用相同构建规则。 |
| 2026-12-17 | 解释卡并入完成时以同主题、页面、卡片、状态和原文为删除条件，图片按 FK 级联。 |
| 2026-12-17 | getJobStreamSnapshot 以单个只读事务读取事件与任务终态，避免跨连接漏掉最后一条记录。 |
| 2026-12-17 | 任务搜索从界面词表匹配类型，只搜索清理后可见的标题。状态、主题、定位与游标使用同一筛选条件。 |
| 2026-12-17 | 旧路径查询按主题和规范路径筛选，优先排除被实体页占用的别名。 |
| 2026-12-17 | 阅读版本拒绝把同名旧文件视为已经移动或删除的原页。 |
| 2026-12-17 | 显式重建在同一事务中完成来源恢复与缺页进度清理。 |
| 2026-12-17 | 卡片人工编辑、原卡重试、手动结束与流的收尾均按各自条件更新。 |
| 2026-12-17 | P6 复用 app_settings 保存行距和正文宽度。增加任务摘要、定位及筛选读取，无需新表。 |
| 2026-12-17 | P5 增加主题标识表和兼容迁移、来源数与页面关联查询。悬空关系不计为可打开文章，也不允许作为零引用来源删除。 |
| 2026-12-17 | P4 提供范围受限的最近阅读查询，继续复用原有阅读记录与角色区分的消息存储。 |
| 2026-12-17 | 新增阅读记录表、索引、独立迁移、主题清单和正文对比基准。现有应用数据不回填。 |
| 2026-12-16 | 新增全局阅读字体、正文出链查询与解释卡条件重试和批量收起。不改表结构。 |
| 2026-12-16 | 主题数量排除 meta。命令面板读取可清理的匹配上下文，问答保留原片段接口。 |
| 2026-12-16 | 增加按摘要筛选和知识页关联查询。最新任务同毫秒按入队次序取后者。 |
| 2026-12-16 | 自评报告按需读取原题指纹。图层和单页证据查询保持原契约。 |
| 2026-12-16 | 页面目录查询共用一份主题页面与标题映射，避免阅读页重复读取。 |
| 2026-12-12 | 首页与全图采用主题内去重查询。界面新增标题片段搜索和显式全局范围，在截取结果之前过滤元页，问答沿用主题级 searchPages，表结构不变。 |
| 2026-09-12 | Research 的后续 job 统一继承发起 research job（`run.research_job_id`）`params_json` 里的 `remediationContext`：四个创建点分别是 approve / refetch / retry-import 三处 `research-import` coordinator 与 `enqueueResearchIngestAtomic` 的多源 ingest job，共用 `spreadRemediationContext`。取文与采集都是同一次 Health 处置的后半段，缺了这份 context，行内按 finding 找在途 job 的门控在这两个窗口内整个落空。读取只做「是对象就原样带走」的防御式解析，不在 repo 层解释语义；topic 发起的 run 没有 context，不写该字段 |
| 2026-09-02 | 定期维护（成熟度阶梯 + sweep）整体退役：`page_maturity` 启动期 DROP、maintenance settings key 清理、sweep/成熟度回写/邻居唤醒全链删除；re-enrich 手动/对话触发保留。spec/plan 见 `docs/{specs,plans}/2026-09-02-maintenance-retirement.md` |
| 2026-09-01 | P3 reshape 退役：`page_renditions` / `page_rendition_assets` 两表启动期 DROP，`renditions-repo` 删除；`page_evidence_style_idx` DROP、`listStyleEvidence` 删除；`user_profiles` 表与 profiles-repo 保留（`backgroundSummary` 仍是 reenrich 探针活依赖，`style_prefs` 列保留历史数据但不再学习/消费）。见 `docs/plans/2026-09-01-reshape-retirement-p3.md` |
| 2026-09-04 | 深入解释卡片**并入即删卡**：`ExplainCardStatus` 去掉 `merged`（状态机现为 generating/ready/failed），`explain-cards-repo` 新增 `listAssets(cardId)` 供并入时把例图转存进 vault；存量 merged 行已一次性清理，此后无写入方。spec 见 `docs/specs/2026-09-04-explain-card-merge-cleanup.md` |
| 2026-09-04 | 新增 `page_highlights`（选中文本四色高亮：`anchor_json` 为 `PersistedTextRangeAnchor` ＝块锚点 + 块内渲染文本 `occurrence`，`color` ∈ orange/yellow/blue/green，FK CASCADE）+ `repos/highlights-repo.ts`；生命周期四挂点与 `explain_cards` 同位（indexer 删页 / page-identity-migration move【先于 indexTouchedPages】/ deleteWithContents / reset 两处）。高亮是用户标记：不写 `page_evidence`、不入队 job、不进 vault |
| 2026-09-01 | P2：新增 `explain_cards`（选区深挖卡片：块锚点 JSON + 状态机 generating/ready/failed/merged + collapsed，FK CASCADE）与 `explain_card_assets`（例图 base64）两表 + `repos/explain-cards-repo.ts`；生命周期四挂点（indexer 删页 / page-identity-migration move【先于 indexTouchedPages】/ deleteWithContents / reset）。`EvidenceKind` 增 `deep-explain-request`（strong negative）。DB 主存为 O3 拍板：卡片是暂存区，未并入不进归档/rebuild |
| 2026-09-01 | P1：新增 `concept_difficulties` 表（PK `(subject_id, concept_key)`，planner 先验快照：label/page_slug/prior/explain_forms/note，FK CASCADE + `deleteWithContents` 显式清单双保险）+ `repos/difficulty-repo.ts`（`upsertPriors` 归一化 conceptKey 幂等覆盖先验 / `listBySubject` / `listByPageSlugs`，zod 白名单校验）；后验读时派生在 `profile/difficulty.ts`，不写回表。spec/plan 见 `docs/{specs,plans}/2026-09-01-difficulty-anchored-comprehensibility*.md` |
| 2026-08-03 | `general` 可删除：`subjects-repo` 删掉 `beginDeleteMaintenance`/`deleteWithContents` 两处 `slug === 'general'` → `protected` 守卫，新增 `getFallbackSubject()`（只读兜底单一真实源）/ `ensureDefaultSubject()`（零 project 补空 general）/ `ensureGeneralSubject()`（reset 专用，即使有其他 project 也补 general）；`client.ts::ensureSubjectsAndGeneral` 判据由「没有 general 就建」改为「**零 project 才建**」——前者会让用户删掉的 general 在下次启动原地复活。表不变，无迁移。spec/plan 见 `docs/{specs,plans}/2026-08-03-deletable-general-project.md` |
| 2026-07-27 | `page_evidence` 调优：`ensureIndexes` 补 `page_evidence_style_idx (user_id, kind, created_at)`（`listStyleEvidence` 跨 subject，原本只吃到 `user_id` 前缀且挂在 `POST /api/evidence` 同步路径上）；`appendEvidence` 对超 `MAX_DETAIL_BYTES`(4096) 的 `detail` 截断为 `{truncated,bytes}` 但**证据照常落库**（闸门在 repo 层，三个服务端生产方经 `recordEvidence` 绕过路由）；沉淀证据表保留策略决策（只折叠 12 个月以上 exposure/weak negative，正证据永久保留）。spec/plan 见 `docs/{specs,plans}/2026-07-27-mastery-model-tuning.md` |
| 2026-07-26 | 新增 `page_evidence` 表 + `evidence-repo`（逐页掌握度证据流，append-only，FK CASCADE，两个热路径索引）；`user_profiles` 新增 `style_prefs_updated_at`（reducer 消费边界，**走守卫式 ALTER 补列**，不能只靠 `CREATE TABLE IF NOT EXISTS`）；**`profile_signals` 表退役**（`DROP TABLE`，`signals-repo` 删除）。spec/plan 见 `docs/{specs,plans}/2026-07-26-mastery-evidence-model.md` |
| 2026-07-21 | checkpoint 写入边界按 `jobs.cancel_requested` 原子拒绝已取消任务的迟到 upsert；`getProgress` 同步屏蔽历史 cancelled checkpoint，避免结束后的 Ingest 刷新复活 |
| 2026-07-20 | `retryResearchIngestJobAtomic` 可在既有 lineage 校验内合并 `sourceAuthGrantId`：grant params、failed job→pending、delivery→queued、run→importing 同属一个 IMMEDIATE transaction，任一 CAS 失败整体回滚 |
| 2026-07-20 | `maturity-repo` 新增 `listDueDetailed(nowIso, limit, subjectIds?)`：WHERE/ORDER 与 `listDue` 同口径，LEFT JOIN pages 取标题（孤儿行 title=null）、JOIN subjects 取 slug/name，供 `GET /api/maintenance/due-pages` 到期预览 |
| 2026-07-20 | `llm_usage` 新增可空 `subject_id` 与项目时间复合索引；已知 Subject 的 LLM/Embedding/图片调用显式归因，删除 Subject 时归因置空保留用量，历史未归因记录只进入全局汇总 |
| 2026-07-17 | conversations repo 将既有 `messages.citations_json` 明确为 role-aware 消息证据容器：用户消息恢复到 `references`，Assistant 消息继续恢复到 `citations`；旧 NULL/Assistant JSON 无迁移兼容 |
| 2026-07-17 | `pending_actions.operation` CHECK 加入 `workflow-image-insert-start`；Drizzle `0010` 与启动期原子重建均保留旧行/索引并继续拒绝未知 operation |
| 2026-07-16 | pending_actions 支持工作台来源：`conversation_id` 改可空、CHECK 增 `tag-batch`，Drizzle 0008 与启动期结构化 PRAGMA 检测均原子重建并保留历史；repo 增 Subject-scoped TagBatch 创建/恢复/在途去重 |
| 2026-07-16 | `settings-repo` 新增 `maintenanceScope` JSON key（`all` 或非空 Subject ID 集合，旧配置默认 all）；`maturity-repo.listDue/countDue` 支持同口径 Subject 范围过滤 |
| 2026-07-15 | `research-provenance-repo` 新增 failed child Ingest 原位重试事务：校验 run/approval/candidate/source/job lineage 后同步恢复 jobs、delivery、run，保留 checkpoint 与 attempt history；取消或 verification 后状态 fail-closed |
| 2026-07-15 | Research finding run 停止创建 verification lint；repo 支持 `verificationJobId=null` 时从 importing 原子物化目标化 postcondition，旧 verifying run 仍可按既有 job ID 完成；已物化验证结果禁止误走导入重试 |
| 2026-07-15 | Research finding snapshot JSON 补齐可选 targetSlug/evidence，仓储写前 ID 不变量现可覆盖 v2 coverage-gap/contradiction；字段可选，无 SQLite schema migration |
| 2026-07-14 | job_events 改按 SQLite rowid 的真实插入顺序读取与 afterId 续播，消除同毫秒随机 UUID 乱序/漏读；requestCancel 对已取消 failed 返回 already-terminal，保证取消终态幂等 |
| 2026-07-14 | Worker/DB 不变量测试收尾：双进程真实 repo claim、到期租约与 attempt fencing/requeue 边界；旧 attempt 不得 heartbeat/complete/fail/requeue 新 attempt；pages 复合 PK/path unique、跨 Subject 同 slug 与手动 FTS update/delete/search 一致性 |
| 2026-07-14 | 页面身份迁移 Phase 3D：`page_aliases` 增加 subject+oldSlug 唯一索引并由索引器从 frontmatter aliases 同步；pending_actions CHECK 增加 `move`，Drizzle 0007 与启动迁移均先去重再升级旧库 |
| 2026-07-14 | History 工具 Phase 3B：pending_actions operation CHECK 增加 `history-revert`，Drizzle 0005 与启动期原子重建兼容旧库；operations repo 增加 subject/status 条件标记供审批最终化 |
| 2026-07-14 | Research 批准溯源 Phase 2C：新增 `research_runs / research_run_findings / research_candidates / research_approvals / research_candidate_ingests` 五表、复合外键与热路径索引；Drizzle migration 与启动期原子兼容迁移同构；subject 删除/reset 和重复 source 合并同步维护 provenance 引用；repo 提供 run 批量读取、批准/忽略、delivery 租约、source+child job 唯一入队和 verification CAS |
| 2026-07-13 | Health remediation 原子查询去除 subject 全历史扫描：CAS 只读取同 type 的可复用状态候选；同源 ingest 改走受 `json_valid` 保护的 sourceId/sourceId+status 表达式索引，reingest 全量读取 active 并优先 exact-context，DELETE 只取任一 active，仅在无 active 时取最新 terminal；补历史噪声、双入口去重、requeue 与 EQP 回归 |
| 2026-07-11 | Wiki 审批闭环 Phase 1B：新增 `pending_actions` 表、热路径索引与 repo 条件状态流转；预览 30 分钟 TTL，终态保留 30 天，operation/job 双引用支持 worker 崩溃恢复 |
| 2026-07-12 | Phase 1C：`operations-repo.listAppliedForJob` 提供 Job/Subject 已应用 Changeset 权威范围；`sources-repo.listPageSourceIntegrityRows` 提供定向 provenance 完整性快照 |
| 2026-04-22 | 初始化 |
| 2026-04-25 | Subject：复合 PK / target_subject_id / subjects-repo / FTS5 带 subject filter / 启动自迁移 |
| 2026-04-26 | wikiLanguage：新增 `app_settings` 表 + `settings-repo.ts`（`getWikiLanguage` / `setWikiLanguage`）|
| 2026-04-27 | settings-repo 新增 5 个 agent 配置 key（maxSteps / maxTokensPerJob / maxParallelSubAgents / mcpLifecycle / taskRouterMode）|
| 2026-06-20 | ingest_checkpoints 表 + checkpoints-repo（断点续传：getCheckpoints / putCheckpoint / deleteCheckpoints / getProgress）|
| 2026-06-22 | 新增 operations-repo（版本历史时间线取数：listForSubject/getById/markReverted）（⑥）|
| 2026-06-22 | 新增 conversations/messages 两表 + conversations-repo（多轮对话持久化，subject-scoped，级联删除）（⑦）|
| 2026-06-22 | 新增 page_embeddings 表 + embeddings-repo（向量语义检索，subject-scoped，FK CASCADE，无 legacy 迁移）（⑧）|
| 2026-06-22 | settings-repo 加 web 搜索 3 key（`webSearchProvider/webSearchApiKey/webSearchMaxResults` + getter/setter + `getWebSearchConfig()`，无新表，复用 app_settings）（⑨ verifier 联网核查）|
| 2026-06-23 | settings-repo 新增 `agentAutoCurate` key（boolean，默认 true）+ `getAgentAutoCurate` / `setAgentAutoCurate`；UI 通过 `PUT /api/settings` 写入，Agents settings panel 展示；ingest finalize 读取决定是否自动入队 curate |
| 2026-06-24 | 移除 `agentMcpLifecycle` 设置 key + `getAgentMcpLifecycle` / `setAgentMcpLifecycle`（MCP 功能整体移除，详见根 Changelog）；agent 配置 key 由 5 降为 4 |
| 2026-06-24 | 性能：补热路径索引（`ensureIndexes`：wiki_links target/source + job_events + jobs）；`getBacklinks`/`getSourcesForPage` 改 JOIN 消除 N+1；`getAllLinks` 加可选 `metaKeys` 参；新增 `pruneJobEvents`；落地 pages/sources/jobs-repo + indexes 单测 |
| 2026-06-27 | Cognitive Lens：新增 `user_profiles`（账户层画像，单例 user_id='local'）/ `page_renditions`（重塑版本，一页一行，**故意不挂 subjects FK**）/ `profile_signals`（append-only 反馈）三表；新增 profiles/renditions/signals repos |
| 2026-07-17 | Reshape 持久化升级：`page_renditions` 改为保存每页最新成功版本；新增 `page_rendition_assets` 存储重塑专属图片；`replaceRendition` 在单一 SQLite 事务内原子替换 Markdown 与图片，Refresh 失败/取消保留旧版本 |
| 2026-07-17 | Reshape 生命周期补强：`deleteByPage` 原子清理指定页正文与图片；删页、Subject/global reset 与页面 move 均同步维护 `page_rendition_assets`，避免同 slug 重建复活旧版本或遗留图片 |
| 2026-06-29 | Subject 级联删除：subjects-repo 新增 `deleteWithContents(id)`（单事务按子→父清全部 subject-scoped 表 + subject 行，原生 SQL 同 reset 风格）与 `listInboundReferences(id)`（入站跨主题引用守卫）；`SubjectError` code 去 `not-empty`、加 `protected`/`has-inbound-refs`；删除旧 `deleteIfEmpty`。spec/plan 见 docs/superpowers/{specs,plans}/2026-06-29-subject-cascade-delete* |
| 2026-07-07 | T3.2：新增 `research_backlog` 表（subject-scoped，id PK，FK subject_id CASCADE）+ `research-backlog-repo`（create 按归一化 question 去重 open 项 / listForSubject / updateStatus）；`deleteWithContents` 级联清单补该表；`lib/research-question.ts::normalizeResearchQuestion` 纯函数供去重复用 |
| 2026-07-10 | 新增 `llm_usage` 明细表（app 级，非 subject-scoped，无 FK）+ `usage-repo`（`recordUsage` best-effort 记账、`summarizeUsage` 按 task+model 聚合、`pruneOldUsage` 90 天 GC 常量 `USAGE_RETENTION_MS`）；provider-registry 五入口（generateStructuredOutput/generateTextWithTools/streamTextResponse/streamTextWithTools/generateEmbeddings）与 agent-loop ingest 各阶段成功路径记账；worker 低频 sweep 挂 GC；`GET /api/usage?window=7d\|30d\|all` 供设置弹窗 Usage 面板读取 |

---

_生成时间：2026-04-22 00:25:29_
