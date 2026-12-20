[根目录](../../../CLAUDE.md) > [src](../../) > [server](../) > **services**

# `src/server/services/` — 业务编排与任务处理器

## 模块职责

编排 LLM、审批、页面写入与独立应用状态。任务 service 通过 `worker-entry.ts` 的 side-effect import 注册 handler；其他文件是供 Web/Worker 共用的同步服务、纯函数或状态机，不都注册 job。

## 入口与启动

```
worker-entry.ts
  ├── import './services/ingest-service';    // register 'ingest'
  ├── import './services/lint-service';      // register 'lint'
  ├── import './services/query-service';     // register 'save-to-wiki'
  ├── import './services/curate-service';    // register 'curate'
  ├── import './services/fix-service';       // register 'fix'
  ├── import './services/research-service';  // register 'research'
  ├── import './services/research-import-service'; // register 'research-import'
  ├── import './services/reenrich-service';  // register 're-enrich'
  ├── import './services/embedding-service'; // register 'embed-index'
  ├── import './services/image-insert-service'; // register 'image-insert'
  └── import './services/card-image-service'; // register 'card-image'
```

## 对外接口（Handlers 与同步服务）

### `ingest-preview.ts` — 只读采集快照

正文按已保存的核查结果、增强结果、当前稿匹配的配图、整页初稿和连续小节顺序读取。只有已保存的分块或阅读文本可对照。优先计划引用的块，缺失则标明一般摘录。网页分块仅在本轮及复用的各轮 sourceVersions 均与有序块号和正文的摘要一致时可用，否则只显示来源入口。事件过期后不推断本次稿件状态。每份 SQLite 元数据与 sidecar 预览读取上限 512 KiB，超限提供来源入口。最多展示 12 个来源，每份至多 5 块、6,000 个字符。没有本地正文的网页只给原链接。查询不发起网络抓取，不执行模型，不写入 vault。

### `ingest-service.ts` — 任务类型 `'ingest'`

`buildWebSourceImports` 使用 saveSource 返回的实际文件名构造 Git 路径，避免旧快照被覆盖。

从当前 Subject 的完整页面清单设置 `ctx.emptySubjectAtIngest`，每次任务启动重新读取。只用于 CLI 正文工具选择，不传给模型。

> **强校验** `params.subjectId`（缺失直接 fail job）。所有页面的 `existingPages` / `titleMap` 都仅取自该 subject（实读 pagesRepo，不再截断）。

`source-loader.ts` 先按 source 类型加载输入：上传文件从 `vault/raw/<subject>/` 读取；URL Source 从 sidecar 回读规范化地址，并在 worker 内通过 `fetchUrlSource()` 临时抓取、解析，不把 HTML 写入 vault；解析得到的网页标题/描述写回 source sidecar 与 SQLite cache，供左侧列表直接展示。随后执行预清洗 → 切块 → 预算预检（超 `agentMaxTokensPerJob` 则启动前 fail-fast）→ 自适应流水线（≤25k token 走 inline；超过则先 map 逐块摘要）；planner 标注 `sourceRefs`，orchestrator 按其注入 `relevantChunks` 给 writer；常量在 `ingest-prep.ts`。

URL 抓取 401/403 时，handler 发 `ingest:auth-required {code,status,authOrigin,sourceId}` 并让
job 失败；用户授权后 job params 只增加 `sourceAuthGrantId`。worker 按 job/source 解密 grant，
把 Cookie/Authorization 作为 exact-origin credentials 交给 loader；下游失败保留 grant 供同
job retry，完整提交成功后删除。凭证本身不进入事件、job result 或 source sidecar。其他取原文失败通过 `sources/source-rollback.ts` 判断是否回滚来源：有页面引用/其他在途任务、Research child 和仍有自动重试额度的瞬时错误保留；允许回滚时原子删无用来源并记 `sourceRolledBack`，人工 retry 按服务端 `originUrl` 重建来源。

调用 `runPipeline(...)` 执行 **4 个内容 skill 阶段**（无任意写盘工具；结构化对象或 Writer 正文文本经组装校验后往 `ctx.pending` 暂存），随后由 service 层 `finalizeIngest` 收口提交：

1. **`ingest-planner`**（sequence）：读原始源文件，产出带页面身份、来源与可选 `difficulties` 难点先验的计划条目。
2. **`ingest-writer`**（fanout × N pages）：对每个 plan 条目生成忠实的 Markdown 正文；frontmatter/path 由 `assembleWriterPage` 确定性组装并往返校验，模型不负责文件格式。deep create 通过 `sectioned-writer.ts` 大纲→逐节顺序生成，支持 `writer-outline`/`writer-section` 检查点；update 与非 deep 页保持单发。`checkpointAs: 'writer-page'`。
3. **`ingest-enricher`**（fanout × N pages）：读取 writer 产出（injectPriorPageAs），叠加 `[!type]` callout 增益层（intuition / example / quiz / background / diagram / pitfall 六类）。**组合输出（`streamText` + `image.generate` + `finish`，流后聚合）**；生图返回 PNG/JPEG/WebP asset，与页面同一 Saga 提交。`checkpointAs: 'enricher-page'`。
4. **verify（`kind:'verify'` step → `agents/runtime/verify-page.ts::runPageVerification`，fanout × N pages）**：读取 enricher 产出（injectPriorPageAs:'content'），**P3 确定性两段式联网核查**——triage（`ingest-verifier-triage` 挑存疑 callout 断言+query）→ 编排层 Tavily 搜索（去重 + `derivePageDepthTier` 档位上限 normal 3 / deep 6 + `Promise.allSettled`）→ apply（`ingest-verifier-apply` 证据驱动改 callout）。模型阶段使用 `streamObject` 聚合与 schema 校验，无 tools。降级：未配置/triage 空/零证据 → 既有 `ingest-verifier`(v2) 自检 或 passthrough。被引用 URL 经编排层确定性追加进页 frontmatter `sources` + 累积进 `ctx.citedSources`。`checkpointAs: 'verifier-page'`。搜索后端配置在全局设置（`settings-repo::getWebSearchConfig`），未配置时整段退化为 P2 自检。

**finalize（`finalizeIngest`，service 层，非 agent）**：
- **T2.1（2026-07-06）：index/log 不再走 LLM**，改由 `wiki/meta-pages.ts` 纯函数确定性渲染——`renderIndexPage(pages, opts)` 按 `opts.order`（主题学习路线清单）渲染扁平列表、不分组不编号（2026-09-28 起；此前按首个 tag 分组、组内按标题），条目 `[[slug|Title]] — summary`；`renderLogPage(entries, opts)` 保留最近 `MAX_LOG_ENTRIES=50` 条（新条目在前，超出截断），既有条目由 `parseLogEntries` 从现有 `log.md` 正文解析 bullet 行还原，新条目由 `buildIngestLogEntry(sources, pageCount)` 生成。索引覆盖全 subject（existing ∪ 本次 plan 页，排除 index/log meta）；每页 tags 优先取本次实际写入内容（`ctx.pending` 里 writer/enricher/verifier 产物的 frontmatter，经 `pendingPageTags()` 解析），未触碰页沿用 DB 既有 tags。固定文案（分组标题/表头）按 `resolveTemplateLang(wikiLanguage)` 粗略二值化为 zh/en 模板；页面自身的 title/summary 仍是 LLM 按 wikiLanguage 生成的原文，不受此二值化影响。**去掉了一次全 subject 页清单塞进 prompt 的 LLM 调用**，token 消耗不再随页数增长，且 index/log 结构不再受 LLM 遗漏/幻觉影响。
- ⑨ 提交前若 `ctx.citedSources` 非空：一次性 `extractContent(全部 url)`（失败回落 snippet）→ 纯函数 `buildWebSourceImports`（`saveSource` 包 `saveRawSource`，单源失败跳过）→ 把网页源 `{ links, extraStagePaths }` 作 `commitPending` 第三参（`saveRawSource` 导入 source 实体；`extraStagePaths`=raw 文件+sidecar 进同一 commit；`links`→`page_sources`）。导出纯函数 `filenameFromUrl` / `buildWebSourceImports` / `deriveWebSourcePresentation`（标题取搜索结果标题、缺失回退 hostname；描述取 snippet、缺失回退正文首个非导航段落——写入 source 展示元数据后侧栏直接显示网页标题与描述）。
- **学习路线（2026-09-28）**：渲染 index 前 `resolveIngestReadingPath` 先经 `reading-path-pending.ts::refreshPendingPathSummaries` 为本批页从最终正文生成 `pathSummary` 回写 frontmatter（task `reading-path:summary`，单页失败只 warn），再 `reading-path-service.ts::computeReadingPath` 重排（task `reading-path:order`；≤ n 篇整体重排、否则标题全景 / 检索兜底选锚点）；清单文件作 auxiliary entry 与 index/log 同一次 `commitPending`，无变化不写。排序抛错（非取消）→ `ingest:warn` 并保留旧序、新页按标题追加末尾，不阻断 ingest；`AgentCancelled` 穿透。老页缺摘要时由排序服务兜底为「标题 + 截断 summary」，本路径不为老页补摘要。
- `commitPending(ctx, [index.md, log.md], webSources?)`：把 `ctx.pending`（全部内容页）∪ index/log（∪ 网页源文件）一次性原子提交（`createChangeset → validate → fs → SQLite → git`）。

> **2026-06-21**：原第五阶段 tool-using `ingest-reviewer` 在 packyapi openai-compatible 转译下工具死循环（反复读 index/log 不消费、永不 commit → 撞 maxSteps），已删除；改为无 tools 的 `ingest-indexer` 结构化输出 + service 层 `commitPending`。
> **2026-07-06（T2.1）**：`ingest-indexer` skill 本身也已移除（`examples/skills/ingest-indexer.md` 已删，`MIN_SKILL_VERSIONS` 去掉该项）——index/log 改为上面的确定性渲染，finalize 阶段不再有任何 LLM 调用。

各内容阶段（2→3→4）通过 orchestrator `ctx.pending` last-write-wins upsert 传递：后阶段按 path 覆盖前阶段暂存页。预算预检使用 `CONTENT_STAGE_FACTOR=3`（三轮内容阶段）估算 token 消耗；`DEFAULT_AGENT_MAX_TOKENS_PER_JOB` 由 500k 提升至 1.2M。

旧的多阶段 LLM 直调（`generateStructuredOutput` plan → pageBody → index）与 `buildLogContent` helper 均已移除，详见 `src/server/agents/CLAUDE.md`。

元页面标题与项目名：`finalizeIngest` 渲染 index/log 前从 DB 现读 subject 当前名（不用 job 启动时捕获的名字），避免运行期间改名后把 `subject-meta-sync.ts` 同步好的标题盖回。改名路径本身见 `subject-meta-sync.ts::syncSubjectMetaTitles`（`PATCH /api/subjects/[id]` 带 `name` 时调用：领 epoch → 记 preHead → 现读 DB 名 → 锁外读 raw 定点换名 → Saga（`expectedPreHead` 校验，被并发提交推进则重读重试一次），无改动零写入；失败由路由记 `metaPagesSynced: false`，不回滚改名）。

接入断点续传：上传文件启动时 `loadCheckpoint(job.id, job.attemptCount)` 载入检查点句柄并挂至 `AgentContext.checkpoint`；若 `ckpt.hasAny()` 则 emit `ingest:resuming`；steps 标注 `checkpointAs` 使 orchestrator 逐页续传；预算预检调 `reduceCostForResume(ingest-prep)` 按已写页比例折减估算值；pipeline 成功返回前 `checkpoint.clear()` 删除所有检查点行。URL Source 每次执行都会重新抓取活网页面；若检测到旧 checkpoint，先清空并发出 `ingest:url-refreshed`，防止把不同网页版本的阶段产物混合续传。

### 阅读交互服务（Web 同步/SSE + 例图后台任务）

选文高亮、深入解释和配图提议共用 `createMarkdownBlockAnchor` 的正文版本核验。配图在实际生成提议时重新检查，不依赖问答开始时的旧判断。

- `highlight-service.ts`：校验页面存在、单块选区与锚点；创建/改色/删除/列表只写读 DB，高亮不写正文、不记掌握度证据、不入队。
- `explain-card-service.ts` 的 `prepareExplainCard` 读取页级难点，新建时规范化块锚点。重试时复用原卡，检查主题、页面、失败状态并重新解析原锚点。匹配不唯一时拒绝重试。`finalizeExplainCard` 核验本轮开始时间和生成中状态，成功才存正文、按卡片最新页面记深挖证据并按需排 `card-image`。取消和失败都不记成功证据。
- `card-image-service.ts`：Worker 生图，复用 `ingest:image`，图片留在 DB 卡片暂存区。
- `mergeExplainCardIntoPage`：重定位锚点，保留页面其他文本；只将仍被卡片正文引用的图片转存 vault，正文+资产同一 Saga。写入前核对确认版本。成功仅移除该版本及其 DB 例图，清理失败或已变更时返回留存，不重复写入。正文写入失败保留卡片可重试。没有 `merged` 终态。

### `query-service.ts` — 任务类型 `'save-to-wiki'` + agentic 工具循环 + 多轮记忆

问答检索改为**模型自驱工具循环**（取代旧的预先 top-5 检索喂模型方案）：

- `streamAgenticQuery(opts)` — 流式 agentic 问答：
  1. 调 `createAccessedPages()` 创建访问页收集器；
  2. 每轮先由 `classifyQueryIntent(question, context)` 通过 `query` 结构化 LLM 一次分类 `read/propose/direct-reenrich/image-insert/reset-*` 和页面目标；服务端按可信当前页、选区与 reset phase 收窄结果，普通失败回退 read、确认失败回退 unclear；
  3. `read` 只有只读 evidence、History list/diff 与 `workflow.status`；`propose` 额外获得页面/move/History/workflow PendingAction 工具；`image-insert` 只在只读面上增加 `wiki.image.insert`，不携带通用提案工具；三者均由必传 `ToolExecutionPolicy` 编译；
  4. 用 `streamTextWithTools('query', { system, messages, tools, maxSteps: QUERY_MAX_STEPS })` 驱动工具循环；system prompt 只按真实 mode 构造，不描述未下发工具；
  5. 返回 `{ stream, accessed }`（`accessed` 供事后 `accessedToContext` 生成引用上下文）。
- `query-intent::resolveDirectReenrichTarget(intent, currentPageSlug?)` — 只消费结构化分类器返回的 `current-page/slug` 目标，不再解析自然语言；`/api/query` 命中后直接创建 workflow PendingAction，不运行主 Query 工具循环或 coverage。
- `runQuery(question, subject, currentPageSlug?)` — 非流式 agentic 问答：
  1. 始终进入 `generateTextWithTools` 工具循环；active Subject 为空时仍可显式查询其他 Subject；
  2. 引用使用**流后确定性解析**（零 LLM 二次调用）：`extractCitationsFromAnswer(answer, accessed, subject.slug)`（`citation-extract.ts`）。

引用不再靠模型二次结构化输出生成，而是靠 prompt 纪律 + 确定性解析（退役 `generateQueryCitations`/`QueryCitationsSchema`/`[unverified]` 前缀机制）：

- `QUERY_AGENTIC_SYSTEM_PROMPT` 的 CITE INLINE 纪律要求 active Subject 用 `[[slug]]`，其他 Subject 用 `[[subject:slug]]`；两者都必须是本轮 `wiki_read` / `wiki_read_cross_subject` 真正读过的页面；
- `extractCitationsFromAnswer(answer, accessed, subjectSlug)`（`citation-extract.ts`，纯函数）：`extractWikiLinks` 解析答案全文 → 复合页面身份与 `accessed.bodies/crossBodies` 求交集（过滤幻觉链接、错误 Subject 和未读页）→ 按 `subjectSlug + slug` 去重；`pickExcerpt(anchorText, pageBody)` 用词重叠打分在页面正文按句界切出 1-3 句，**恒为页面原文字面子串**；跨主题 citation 额外携带 `subjectSlug`；
- 流式分支（`streamAgenticQuery` + `/api/query`）与 `runQuery` 均在**流结束后**同步调用此解析，聊天 UI 正文内联 `[[slug]]` 由前端渲染层直接渲染成 wikilink，不再需要模型额外产出 citations 数组；
- **联网来源同构**：`extractWebCitationsFromAnswer(answer, accessed)`（同文件，纯函数）扫描答案里出现的所有 http(s) URL，与 `accessed.webResults` 求交——模型凭空写的 URL 一律不进来源。**不解析 Markdown 语法**：Markdown 链接、裸 URL、`<url>`、括号包裹都被同一次 URL 扫描命中，收尾括号与句末标点交给 `normalizeCitationUrl` 的括号平衡规则剥离，覆盖面比按 Markdown 结构解析更广。精确匹配之外有一层 **`origin+pathname` 回退**：实测 Tavily 会返回带跟踪参数的 URL（`…/a/20260720A09YMY00?uid[0]=…`）而模型按纪律抄的是干净 URL，只做精确匹配会把**真实来源当幻觉丢掉**；回退仅在「答案侧无 query」且「该路径只有唯一候选」时生效，多义一律不猜（否则 `?id=1` 与 `?id=2` 会被错认成同一篇）。标题取 `webResults` 里的服务端记录，**不取模型写的锚文本**（锚文本可与目标页无关）；刻意不给 web 条目做 excerpt——搜索引擎摘要不具备 wiki excerpt「恒为页面原文字面子串」的保证，混在一起会拉平两者的可信度档位；
- coverage 判定与引用解析解耦，改为**流后异步 fire-and-forget 小调用**：`assessCoverageInBackground(subject, question, answer)` 只喂问题+答案（不喂 accessed 上下文），走 `CoverageSchema`/`COVERAGE_SYSTEM_PROMPT`/`buildCoverageUserPrompt`（`query-prompt.ts`）判定 `coverageSufficient`；`false` 时经 `recordCoverageGap` best-effort 写入 `research-backlog-repo.create`（source='ask-ai'；`try/catch` 包裹，写入失败/异常只 `console.error` 不影响已返回的问答响应，也不阻塞响应本身）；`done` 事件不再携带 `coverageSufficient`（T3.2 引入时曾同步携带，现已异步化）；
- `resolveQueryTools(mode)` — `read` 包含当前 Subject 证据工具、跨 Subject 三工具、`history.list/diff`、`workflow.status` 与可选 `web.search`；`propose` 额外开放页面、`wiki.move`、History/workflow PendingAction 工具（2026-09-16 起不再含弃用别名 `wiki.reenrich`）；`image-insert` 只增加经 LLM 分类确认的 `wiki.image.insert`，复用 `query:propose` policy 但不携带其他 propose ToolDef。所有 preview 仍严格绑定 active Subject；
- 任务 `save-to-wiki`：同时支持 `params.subjectId`（来自 body）与 `job.subjectId`（来自 enqueue）；`saveQueryAsPage` 经纯函数 `buildReferencesSection(citations, webCitations, subjectSlug)` 组装 answer + `## References` 正文（wiki 引用写 wikilink、网页来源写 `- [标题](url)`，wiki 在前；两侧皆空则整节不出现）和 `query-answer` tag，再调用 `page-write::createPageInSubject(..., { jobId })`，与 `wiki.create` 共用唯一 slug、create plan/apply、Saga 和 embedding 回填。页面 citation 只保留为正文 wikilink，frontmatter `sources` 继续专用于 raw source ID（本路径为空）。若 worker 在 commit 后、job complete 前重试，则按该 job 的 applied operation 恢复唯一 canonical create slug、核对页面仍存在并补 enqueue embedding，不创建后缀重复页。

`NO_QUERY_CONTEXT_ANSWER` 常量 —— 工具循环完成后仍没有可用答案时的兜底回答，coverage 判定可据此写入 backlog。
`QUERY_MAX_STEPS = 8` 常量 —— 为 list → cross-search → cross-read 留出有界调用空间，同时防 runaway。

**`query-tools.ts`**（新增）— subject-scoped 工具上下文，经共享 registry 解析实际 ToolDef：
- `buildQueryToolContext(subject, accessed, options?)` — 默认严格只读并注入 active Subject 的 History list/diff 与脱敏 workflow status；只有传入已校验 conversationId 时才注入页面/move/History/workflow preview 与 `onPendingAction`。预览调用 `pending-action-service`，不会写 vault/index/git、入队或取消 job。
- `createAccessedPages()` — 创建 `AccessedPages` 对象（active 页面 `meta/bodies` + 以 `subjectSlug\0slug` 为键的 `crossMeta/crossBodies` + `sourceRefs`）；跨 Subject 同名 slug 不碰撞，来源正文/excerpt 不进入引用上下文。
- `accessedToContext(subject, accessed)` — 把已访问页转为 `QueryContextPage[]` 供引用生成。
- `AccessedPages.webResults` — 本轮 `web.search` **真实返回过**的网页（key 为 `normalizeCitationUrl` 规范化 URL，首次写入优先）。`webSearch` 包装只留痕、不改动交给模型的返回值，职责层级与 `onSourceAccess` 相同；未配置联网检索时该 Map 恒空，全链路行为与改动前一致。

### `pending-action-service.ts` — 持久化写入审批状态机

创建预览时以 strict schema 规范化并哈希服务端 payload，页面/move/History/workflow/TagBatch 均只生成 plan；批准前不创建或取消 job、不写 Vault。Chat action 绑定 conversation，Tags 工作台 action 以 NULL conversation 按 Subject 恢复；TagBatch 使用独立 schema，不扩张 Query 的 `wiki.preview_change` 工具面。选区配图走专用入口：服务端读取 canonical 非 meta 页，把客户端完整块 offset 规范化为原文/prefix/suffix 锚点。批准时原子 claim、复算 hash 与同一 plan，HEAD 变化会刷新 preview 并要求重新批准；配图会重新定位锚点并原子创建 `image-insert` job。页面、move、TagBatch 与 History 仍走 Saga；workflow start 的 job insert + action applied、workflow cancel 的 job 终止 + action applied 分别在同一 SQLite IMMEDIATE transaction 中提交，失败整体回滚。`pending-action-finalizer.ts` 内的取消状态与 `job:cancelled` 在同一事务提交，提交后 `reportWorkflowCancellation` 仅做 Research provenance 对账。`pending_actions.operation` CHECK 同步提供 Drizzle 迁移与启动期原子兼容重建，保留历史行并拒绝未知 operation。该能力复用现有 `query` LLM task，图片生成复用 `ingest:image`，因此 `llm-config.example.json` 无需更新。

### `image-insert-service.ts` — 任务类型 `'image-insert'`

先按 jobId 查 applied operation 做崩溃重试恢复，不重复生图；新执行在生图前后复核 stable HEAD 与块锚点，轮询取消并 abort 模型调用。生成结果只留内存，以标准 Markdown 图片直接插在锚点后（不包空 `[!diagram]` callout），最终将 stamped 页面 update 与 base64 asset create 放入同一 changeset，以 `expectedPreHead + assertCanApply` 在 vault 锁内复核；取消/验证/apply 失败走 Saga rollback，不留下孤立资产。成功后 best-effort 入队 embedding。图片模型继续复用 `ingest:image`。

### `lint-service.ts` — 任务类型 `'lint'`

扫 pages + links → 调 LLM 产出 `LintFinding[]`，补 subject 上下文与稳定 ID 后写回 `result_json` 供前端展示。十类 finding：
`broken-link` / `orphan` / `missing-frontmatter` / `stale-source` / `contradiction` / `missing-crossref` / `coverage-gap` / `orphan-source` / `thin-page` / `malformed-math`（见 `contracts.ts`）。

`malformed-math`（2026-09-16，确定性）：页面含渲染管线无法正确解析的数学定界符——LaTeX 原生 `\(…\)` / `\[…\]`，或跨行 `$$` 围栏与内容同行。**判据就是 `lib/math-delimiters::normalizeMathDelimitersWithStats` 的干跑计数**（`replaced + reflowed + skipped > 0`），不另写探测器——第二份「哪些定界符算坏」的实现必与归一的保护区规则漂移，报出来的和修的对不上。`description` 刻意不含计数（finding ID 由 description 哈希，含计数会让同页多一处坏块就换 ID），计数放 `evidence[0].quote`。

`orphan` 只在主题**至少有两篇非 meta 内容页**时判定：meta 页（index/log）出链不计入链，单篇内容页的「无入链」是必然状态而非缺陷，`checkOrphanPages` 直接返回空（2026-09-08）。

语义阶段的模型输出必须携带 `targetSlug + evidence[{ pageSlug, quote }]`，并由 `lint-semantic-validation.ts` 对当前 vault 做第二次事实校验：逐条 quote 必须是页面原文字面片段；missing-crossref 的 source/target 必须存在且当前确实没有同 Subject wikilink；coverage-gap 的目标页必须不存在且至少有两个独立证据页；contradiction 必须有两个不同页面的精确引文。无法证明的模型输出直接丢弃。调用点固定 `temperature: 0` 降低同输入漂移，但真实性只由上述服务端校验决定。

手动 Health check 使用 `discovery`，执行确定性扫描与开放式语义发现。Fix/Curate 完成后不再创建 lint job：任务内 `verifyJobPostconditions` 已产出 `perFindingOutcomes`，`remediation-status.ts` 在读取原 lint 快照时把 baseline 之后已完成验证且**确实修好**（fixed）的关联 finding 移除并重算 severity，真实结果保留在近期摘要；**未解决的 skipped / failed 留在列表并标注**（见下方状态恢复段）。Research 等 provenance run 到达验证终态后执行同样投影。若用户之后手动 discovery 又发现同一 finding，较新的 lint 结果优先并重新展示。lint 只有 discovery 一种模式：`/api/lint` 不再识别任何验证参数，残留字段按未知字段忽略（不报错，照常入队一次 discovery），job result 只返回 `findings`。

> 默认 **subject-scoped**（`params.subjectId` 必填）；`{ allSubjects: true }` 显式触发全量。deterministic 与 semantic 两阶段都按 subjectId 扫描。

`stale-source` 的缺失/哈希变化规则统一由 `sources/source-staleness.ts::isSourceStale` 提供，lint 与 `wiki.inspect` 共用，避免两份判定漂移。

**事件补充统计**（纯函数 `summarizeFindings`，按 severity/type 计数 + 拼一句可读摘要文本）：`lint:semantic:start` 携带 `pageCount`/`model`（本次将跑语义分析的页数 + 模型标签）；`lint:semantic:done`/`lint:complete` 携带 `bySeverity`/`byType`（`lint:complete` 另带 `totalFindings`），日志文案附带形如 `(2 critical, 3 warning; missing-crossref×2)` 的分类摘要。

### Health remediation Phase 2A — identity、router 与状态闭环

**稳定身份（`finding-identity.ts`）**：确定性 finding 与缺少新字段的历史快照继续使用 `lint-finding:v1 / subjectId / type / pageSlug / sourceId|sourceFilename / 规范化 description`；经验证的新语义 finding 使用 `lint-finding:v2`：missing-crossref 由 source+target、coverage-gap 由 target、contradiction 由排序后的 `pageSlug+quote` 证据确定，不再因 description 改写产生新 ID。tuple 做 SHA-256 后产出 64 位小写 hex。`identifyFindings()` 按计算 ID 去重并保留首次顺序；新旧快照读取都重算身份，不信任持久化 JSON 内的 ID。

**十类纯路由（`remediation-router.ts::routeFinding`）**：router 不读 DB、不入队、不写 Vault，只返回服务端 `RemediationPlan`；新增 finding type 会在穷尽 switch 的 `assertNever` 处暴露遗漏。

| Finding | Workflow | Action / 安全边界 |
|------|------|------|
| `missing-frontmatter` | `fix` | `fix`，确定性补齐 frontmatter |
| `broken-link` | `fix` | `fix`，复用受 Guard 保护的修复工具 |
| `missing-crossref` | `fix` | `fix`，写后继续语义校验 |
| `contradiction` | `fix` | `fix`，必须读取 page/source evidence |
| `orphan` | `curate` | `curate`，只作页面 seed，不提供删除 action |
| `stale-source` | `source-review` | 有 `sourceId` 时只提供 `review-source` 导航，否则 `skipped` |
| `coverage-gap` | `research` | `research`，候选仍需用户确认 |
| `orphan-source` | `re-ingest` | 有 `sourceId` 时提供 `re-ingest`；删除不进入通用 action，仍需专用二次确认 |
| `thin-page` | `research` | 当前零来源薄页走 `research` |
| `malformed-math` | `fix` | `fix`，确定性重写定界符（原文送 `createChangeset`，归一在漏斗完成，零 LLM） |

**统一执行（`remediation-service.ts::remediate`）**：只接受 `fix | curate | research | re-ingest`，在创建任务前通过 `queue.listLatestCompletedLint(subjectId)` 单行读取最新 lint，完成 auth/CSRF 后的 CAS 校验、1–100 个稳定 ID 格式与存在性校验、router action 校验及批量全有或全无校验；`POST /api/research` 的 finding 分支复用同一单行读取边界。规范化 `RemediationContext { lintJobId, action, sorted(unique(findingIds)) }` 既是任务 provenance，也是 `subjectId + context` 幂等键；Fix/Curate/Research 的原子 get-or-create 只把同 subject/type 的 pending/running，或 `lintRanAt` 后完成（兼容时间戳缺失）的候选交给 matcher 做精确 context 匹配，不扫描整个 subject 历史。Re-ingest 通过原子 requeue/create helper 保留 failed ingest checkpoint 并合并 context；同一事务先借助受 `json_valid` 保护的 `sourceId + status` 表达式索引读取全部 pending/running，优先复用 exact-context job，否则任取一条 active 阻止新建；只有不存在 active 时才用 `sourceId + createdAt/id` 索引读取最新 terminal，防止新 terminal 遮蔽旧在途任务。

**状态恢复（`remediation-status.ts`）**：`buildHealthSnapshot()` 将当前 lint、router plan、近期 jobs 与 route 批量注入的 `ResearchRunView[]` 合成为 `HealthSnapshot`，自身保持纯函数。`MAX_REMEDIATION_JOBS = 200`；API 先有界取 jobs，再按 subject 批量读取关联 run，避免逐 finding 查询。run 除了按 `researchJobId` 建索引，**还按各 delivery 的 `ingestJobId` 建索引**——采集 job 继承了同一份 `remediationContext`，创建时间更晚，会顶掉 research job 成为该 finding 的最新 context job；不按它反查 run，采集成功也会掉进「job 结果里没有 `candidates`」的回退判成 failed。无 job 使用 router 初始状态；pending/running 为 `queued`。Research run 映射为：`awaiting-approval` 保持待批，`importing/verifying` 为 queued，`dismissed/empty` 为 skipped，`completed/partial/failed` 对 finding run 读取已物化的逐 finding `fixed/residual/unverifiable`，topic run 按整体终态映射；没有持久化 run 的历史 Research job 继续从旧 `resultJson.candidates` 保守回退。**research context 但没有 run 的 `ingest` job ＝ 提示词采集**（不勾联网直接入队），按写入结果结算：`pagesCreated + pagesUpdated` 非空 → `fixed`（移除并进近期摘要），否则 `failed`（留列表可重试）。Fix / Curate 优先读取 `perFindingOutcomes`。关联处置在当前 lint 快照之后完成自身验证后，**只有 `fixed` 才从当前 findings 移除**并把真实结果写入 `recentOutcomes`；**Fix/Curate 的 `skipped`（未触达）与 `failed`（处置没成功）语义都是「问题还在原地」，finding 保留在列表并由 `applyCurrentJob` 标注真实状态，不进 `recentOutcomes`**（`isUnresolvedOutcome`，2026-07-30 从只放过 `skipped` 的 `isUntouchedSkip` 扩展而来）——隐藏它们等于谎报已处理，用户点完 Tidy 看到问题消失、下次 discovery 又原样发现同一稳定 ID。Research 的 `skipped` 来自 dismissed/empty run（用户显式忽略或确无候选），属于已处理，仍随 provenance run 到达验证终态后一并移除。更新的手动 lint 可重新发现并展示同一 finding，损坏或缺少验证结果的 completed job 不得误隐藏。

Research finding 的 immutable `snapshot_json` 必须无损覆盖 finding identity 所需字段：除既有 type/page/description/source 外，v2 语义身份还保存可选 `targetSlug + evidence[]`；字段保持可选以兼容旧 v1 snapshot。仓储写入与 view 读取都从 snapshot 重算 finding ID，任一字段漂移继续 fail-closed。

**Fix scope**：`remediationContext` 存在时只从指定、同 subject、completed lint job 解析所选 ID；确定性检查仍新鲜重扫，但只消费 ID 命中的 `missing-frontmatter/broken-link`，语义侧只消费 ID 命中的 `missing-crossref/contradiction`。工具 read/search/inspect/source evidence 保持 subject-wide，`updatePage/patchPage/linkEnsure(source)` 写侧收窄到 `fix-deterministic::fixWritableSlugs(worklist)`：所选 findings 的 `pageSlug`，**contradiction 额外并入 `evidence[].pageSlug`** —— 矛盾天生跨两页，而错的那页往往是对侧页（`pageSlug` 只是 lint 挂载点），只按 pageSlug 开白名单会让模型判对了也写不进去（2026-07-30 修复）。`missing-crossref` 虽也带 evidence 但不扩：它的写入落点就是源页。白名单同时经 `buildFixAgenticUserPrompt` 的 **Writable pages** 一节事前告知模型，`scopeFixWrites` 的拒绝消息也带上清单；被拒的 slug 记进闭包并 emit `fix:scope-blocked`（`fix:tool` 走 AI SDK `onStepFinish`，只报发起了哪些调用、拿不到结果，被拒写入在日志里与成功写入长得一样）。无 context 的旧 `/api/fix` 继续保持全量 Fix 行为，不收窄写侧、不输出该节。

**Research scope**：finding 分支必须同时携带稳定 `findingIds` 与当前 `lintJobId`；`research-scope.ts::resolveTopicsFromFindingIds()` 精确读取该 subject 的 completed lint 快照，并要求全部 ID 属于可 Research 的 `coverage-gap` 或 `thin-page`，混入其他类型则整体拒绝。topic 分支保持通用手动/Backlog 入口；旧数组下标协议已退役。通过统一 remediation 入口创建的 Research job 同样携带规范化 context，供刷新恢复与状态推导。

### Research brief 流程（2026-09-07）

`research-brief-service.ts::generateResearchBriefs` 为 1–10 个主题同步生成可编辑简报（路由 `research:brief`），供 `POST /api/research/brief`、Health 弹窗与聊天卡片共用；不落库。`prompt-ingest-service.ts::enqueuePromptIngest` 把用户确认的简报作为 `prompt` 类 source 落库并入队**单源** ingest job（ingest handler 据 `loadedSource.kind === 'prompt'` 给 planner 注入 `sourceDirective`、把 writer 的 `expositionDirective` 换成 `renderBriefExpansionDirective()`）。`research-service` 的 job 参数可选 `brief`，query 生成与 triage 都带上它。`remediation-service` 的 research 动作改为 400 `research-uses-brief-flow`：批量研究由客户端生成简报后逐行确认，服务端不再直接入队。

### Research approval provenance Phase 2C（2026-09-07 起：取文 → 确认 → 单个多源 ingest）

`research-import-service.ts` 现在是**取文阶段**：逐候选 claim → `persistUrlSourceOnly` 落 source 行 → `loadSourceForIngest` 现场抓取解析 → 写 reader text 置 `fetched`；`UrlAuthenticationRequiredError` 置 `auth-required`（保留 source 行）；其它失败 `rollbackUnfetchedUrlSource` 后置 `failed`。至少一篇 fetched/auth-required 时 run 置 `awaiting-ingest`（`markResearchRunAwaitingIngestAtomic`），一篇都没取到则留给 reconciler 按既有规则终结 failed（用户走既有重试/重选）。`POST /api/research-runs/:id/refetch` 重取 failed/auth-required 候选（可为一条 auth-required 候选带凭据，grant 绑定新 coordinator job 与该 source）；`POST /api/research-runs/:id/ingest` 校验所选均为 `fetched` → `enqueueResearchIngestAtomic` 创建**一个** ingest job（`params.sources[]` + `researchProvenance.candidateIds`），所选 delivery 共用 `ingestJobId`，未选置 `skipped`（终态、不算失败）。该 ingest job 与**三处 `research-import` coordinator**（approve / refetch / retry-import）一样**继承发起 research job 的 `remediationContext`**（findings 发起才有；topic 发起的 run 没有 context，也不凭空捏造）——取文与采集都是同一次处置的后半段，Health 行靠这份 context 在这两个窗口内继续禁用「研究主题」并 Stop 到对应 job。**坑**：coordinator 参数是严格白名单（`parseResearchImportParams`），继承字段必须同时加进 `OPTIONAL_PARAM_KEYS`，否则 findings 发起的取文会当场抛 `unknown or missing fields`。reconciler 逐 delivery 用 `result.pagesBySource[sourceId]` 记各自 touchedPages。下文的 child/逐候选描述为历史语义。



`research-service.ts` 完成查询与 triage 后，不再把 job `resultJson.candidates` 当批准事实，而是用稳定 run/candidate ID 持久化候选快照、finding 快照、topics 与 queries；客户端与审批链路只将 job result 的 `runId` 作为权威定位，兼容字段不能参与批准。job 级 AbortController 每秒轮询取消标记，同一 signal 贯穿 query 生成、全部 Tavily 搜索与 triage；阶段边界及 provenance 写入前再次 fail closed，取消统一抛 `AgentCancelled`，不得继续持久化候选 run。`research-approval-service.ts` 将存储行严格映射为脱敏 `ResearchRunView`，批准 API 只接受 candidate ID、expectedVersion 与 idempotency key；repo 在单个 `IMMEDIATE` transaction 内 CAS run、写 approval、冻结 selected/rejected decision、建立每候选 delivery 并创建唯一 `research-import` coordinator。

`research-import-service.ts` 只接受 run/approval/subject ID，URL 必须回读服务端候选快照。每条 delivery 用 claim token + lease CAS；coordinator 不再抓取 HTML，而是在同一事务重验 token 后完成 URL Source get-or-create、sourceId 回写和 child Ingest 入队，真正抓取由 child worker 的 `source-loader` 执行。child params 的 `researchProvenance` 由服务端注入，通用 Ingest API 不接受客户端 provenance。`research-provenance-reconciler.ts` 汇总 coordinator/child 终态，物化 source、Ingest job、operation IDs、touched pages、commit SHA 与安全错误；finding run 至少一条导入成功后唯一入队 verification lint，并用 exact finding ID 或稳定 locus 物化 `fixed/residual/unverifiable`。worker 终态 hook、启动扫描和维护 tick 共用同一幂等对账原语，补偿取消与崩溃窗口。工作台手动重试 failed child 时，`research-approval-service::retryResearchIngestJob` 先精确对账，再由 repo 在一个 IMMEDIATE transaction 内恢复同一 job、delivery 与 run；job ID、attempt 保留；URL child 因活网页面可能变化会在执行时清空旧 checkpoint，已取消、source 缺失、lineage 不匹配或 verification 已物化时 fail-closed。

Health 前端刷新时按 subject 读取 active jobs，并可从 queued 或 awaiting-approval plan 的原 Research job ID 恢复 run。Research job 完成后先从 result 提取 `runId`，再 GET 持久化 view；批准只提交 candidate ID，网络结果不确定时 GET 同一 run 对账并保留同一 selection 的幂等键。`importing/verifying` 轮询 run，终态失效 pages、active-jobs 与 lint snapshot。普通关闭不等同 dismiss，显式忽略走独立 API。切换 subject/scope 会同步作废旧请求、候选 view 与幂等键。All Subjects 只构造只读 plans，不允许执行。

### `curate-service.ts` 🆕 — 任务类型 `'curate'`

**Tool-loop 驱动**的 subject 结构策展。`params { scope: 'pages'|'subject'; slugs?: string[]; subjectId }`。

**流程**：

1. 解析 scope + seedSet：`scope:'pages'`（auto）→ seed = params.slugs，再用 `expandScopeWithNeighbors` 扩展本-subject 邻居；`scope:'subject'`（manual）→ 全 subject 非 meta 页，seedSet=null（无 seed 过滤）。**带 orphan worklist 时再经 `expandScopeWithOrphanSourceCandidates` 补候选源页**：对每个孤页用「title + summary」调 `hybridRankSlugs` 取前 `ORPHAN_SOURCE_CANDIDATES=5`（过滤 meta 与孤页自身）并入 scope，emit `curate:orphan-candidates`。理由：孤页定义上没有入链，一跳图邻居只剩它自己链出去的页，与「谁该链到它」几乎无关；「哪一页最该提到它」本质是语义相似度问题。无 worklist 时**一次检索都不发**，allowedSet 逐元素不变。
2. 读取 scope 内每页元数据（slug/title/summary/tags/bodyChars，不喂正文——模型用 `wiki.read` 自取）。
3. 令 `allowedSet = seed + 本 subject 一跳邻居`，装配 `createCurateGuard({ seedSet, allowedSet, caps })` + `buildCurateToolContext`，按 mode 解析 profile 后将同一 allowedSet 交给 `ToolExecutionPolicy`：manual 为 read/search/inspect/merge/split/metadata.patch/link.ensure/create/delete；auto 为 read/search/inspect/merge/split/metadata.patch/link.ensure，无 list/create/delete。
4. 调 `generateTextWithTools('curate', { system: CURATE_AGENTIC_SYSTEM_PROMPT, messages, tools, maxSteps: 40 })` 驱动工具循环；模型自驱读页，在已有唯一自然锚点上补/调一个链接或调整 metadata，也可执行既有结构操作；所有写临界区 job-local 串行，guard 鉴权后调 page-ops 内核 + emit 事件。**带 remediation context 时，第 0 步解析出的 orphan worklist 会经 `buildCurateAgenticUserPrompt` 的 `orphans` 参注入 user prompt**（页面 + description + suggestedFix，**不含 finding ID**——归因只靠服务端 `touchedSlugs`），允许在可写源页没有自然锚点时用 `wiki.patch` 补一句有根据的关联；证据不足时保留问题并说明原因；无 worklist 时 prompt 逐字节不变。此前 worklist 只用于结果归因、从不进 prompt，模型在信息真空里按 `When in doubt, do NOTHING` 稳定零写入。
5. guard.totals() 非零则 enqueue embed-index。
6. 按当前 `jobId + subjectId` 的 applied operations 执行共享确定性后置校验；无 operation 返回 clean，残留或校验异常返回 `completed + residual`，不回滚或重放写入。带 remediation context 时，从其精确 completed lint 快照按稳定 ID 恢复 orphan worklist，并生成逐 finding `perFindingOutcomes`：校验异常或无法归因的 residual 全 failed；其余 residual 按 `pageSlug / relatedSlugs` 只标记相关 orphan（同页多条保守同结果）；**其余按「该孤页现在是否真有非 meta 入链」判定**（`lint-deterministic::pageHasInboundLinks`，与 `checkOrphanPages` 共用 `collectInboundSlugs` 口径）——有则 fixed，无则 skipped。**不能按 `touchedSlugs` 判**：孤页的修复天然写在**源页**上，孤页自己永远不在 touchedSlugs 里，按它判会让补链成功也被记成 skipped（2026-07-29 修复）。这个判据也更强：它验的是问题本身没了。旧/manual Curate 无 worklist，状态层继续使用 job-level 兼容判定。

**护栏（`createCurateGuard`，`wiki/curate-plan.ts`）**：
- caps 计数器：merge≤5 / split≤5 / delete≤5 / create≤5 / update≤5；metadata patch、link ensure 与 **`wiki.patch`** 成功后均记一次 update，失败不计数。
- **`wiki.patch` 的忠实度护栏**：auto/manual 都有该工具（补孤页入链时源页可能压根没提过目标概念，`link.ensure` 要求的「已存在唯一锚点」不存在）。`curate-tools.ts::patchPage` 先 `readPageInSubject` → `applyPatchEdits` 在内存算出候选正文 → `checkRewriteFidelity(…, FIDELITY_PROFILES.fix)`，**不过则一次盘都不写、不计数、emit `curate:skip`**。注意 `wiki.patch` 在 fix/query 两条既有路径上都**没有**这层护栏（精确唯一替换风险面小），Curate 无人复核才补上。该护栏只拦「正文缩水 / 丢失原有链接 / frontmatter 变动」，**拦不住**「顺手改写别处、一次插多段」——那部分只有 prompt 纪律，取舍见 `docs/specs/2026-07-29-curate-orphan-autofix.md` 的 C1。
- allowedSet 强制：read/search 过滤 scope 外页；merge 两端都必须在 allowedSet 且至少一端是 seed；split 必须同时位于 allowedSet 与 seedSet；manual 删除也不得越过 allowedSet；metadata 的 slug 与 link 的 source 必须在 allowedSet，跨主题 target 只验证、不扩大写 scope。
- auto 禁 list/create/delete：三个工具均不进入 profile；Guard 另外固定拒绝 auto delete/create，形成纵深防御。
- 保护页：index/log 不可 merge/split/delete（slug 集合 = `page-identity::META_PAGE_SLUGS` 单一源）。

**事件**：`curate:start` / `curate:agent:start`（进入工具循环前，报候选页数/mode/caps）/ `curate:tool`（每次工具调用，`toolActivityLine` 渲染成可读一行，经 `generateTextWithTools` 的 `onToolCall` 回调触发）/ `curate:merge`（merge 执行前）/ `curate:split`（split 执行前）/ `curate:delete`（delete 执行前）/ `curate:create`（create 成功后）/ `curate:skip`（guard 拒绝）/ `curate:verify:start` / `curate:verify:complete` / `curate:complete`。

**`curate-tools.ts`**（新增）— worker 侧 `ToolContext` 构造：
- `buildCurateToolContext(subject, { guard, jobId, emit })` — read/search 与 merge/split/create/delete/patch/metadata/link 写能力统一经 Guard，并注入 subject evidence reader；compile policy 用同一 allowedSet 过滤 scope 外证据。所有写操作串行执行，防止并发调用越过 cap；Auto 仍无 list/create/delete。

### `fix-service.ts` 🆕 — 任务类型 `'fix'`

一键修复 lint findings。`params { subjectId }`。**Spec 3 阶段2 改造为 tool-loop**。

**工作清单构建**（`buildFixWorklist`，纯函数 `fix-deterministic.ts`）：
- **确定性 findings**：调 `runDeterministicChecksForSubject(subjectId)`（新鲜重扫，不依赖快照），取 `missing-frontmatter` + `broken-link` + `malformed-math` 类型。
- **语义 findings**：调 `selectLatestFindings(subjectId)`（最近 completed lint 快照），取 `missing-crossref` + `contradiction` 类型。
- `orphan` / `stale-source` / `coverage-gap` 不在修复范围。

**流程（两阶段）**：

1. **阶段1（确定性 pre-pass）**：`fixMissingFrontmatter(slug, doc, now)` 纯函数批量填补缺失 frontmatter 字段（title/summary/tags/created）；`malformed-math` 的页经 `readPageRawInSubject` 逐字节读出**原样**放进同一 changeset——fix 不自己改内容，定界符归一是 `createChangeset` 漏斗的职责（同一份判据、同一处实现）。两类合并为一次 Saga commit。归一会拒绝的页（`normalizeMathDelimitersWithStats(raw).text === raw`，即只有混合前缀的 `skipped` 项）不入 changeset，记进 `unresolvedDeterministicIds` 让归因标 `failed`——「修不了」与「无需更改」在 UI 上必须分得开。broken-link 在此阶段跳过（需 LLM 判断语义意图）。
2. **阶段2（LLM 工具循环修复）**：对剩余 findings 按页分组→按 `buildSubjectReportLines` 格式组装诊断清单，调 `generateTextWithTools('fix', { system: FIX_AGENTIC_SYSTEM_PROMPT, messages, tools, maxSteps: FIX_MAX_STEPS (60) })`：
   - 工具集按 finding 选择最小 profile：只有 broken-link/missing-crossref 时使用 `fix:links`（read/search/inspect、source.search/read、`wiki.link.ensure`）；含 contradiction 时使用 `fix:contradiction`，额外开放 patch/update。两者都无 list/create/metadata patch，页面 roster 已直接注入 Prompt。
   - `createFixGuard({ caps: { writes: Math.max(20, 本轮 loop 内不同 pageSlug 数 × 2) } })`（硬护栏）：写次数 cap + 保护页（index/log）+ 忠实度 `checkRewriteFidelity(…, FIDELITY_PROFILES.fix)`（`wiki/rewrite-fidelity.ts`，需现有正文，护栏不读盘；floor 0.8）。
   - broken-link/missing-crossref 只允许用 `wiki.link.ensure` 在现有唯一自然锚点上 link/unlink/retarget，禁止新建 Related 段落或用通用 patch 绕过；只有 contradiction profile 才能 `wiki.patch`/`wiki.update`。每次写操作一个 commit。
   - 所有写操作在单个 Fix job 内串行，cap 的检查→执行→record 是同一临界区；失败不计数且不阻塞后续写。校验失败/护栏拒绝时工具返回 ok:false + reason，模型物理越不过。
3. **写后定向校验与逐 finding 归因**：`operation-scope-collector` 从 applied operations 提取实际变更范围；`postcondition-verifier` 检查 broken/dangling links、新 orphan 与悬空 page_sources；语义侧由 `fix-semantic-postcondition` 按类型分流（2026-09-12）：
   - **`missing-crossref` 走确定性判据**（`fix-crossref-postcondition.ts`，零 LLM）——重读源页全文调 `wikilinks::hasSameSubjectLinkTo` 查有没有指向 `targetSlug` 的同 Subject 链接，与 lint discovery 的 `lint-semantic-validation` **共用同一函数**，两边不可能给出相反结论。判定**不看 `scope`**：本轮零写入也跑，上一轮 Fix 或人工补的链接同样算已解决。缺 `targetSlug` 的旧 v1 快照保守判 residual，不回退 LLM。
   - **`contradiction` 保留单次无工具 LLM 复检**（没有确定性判据可用），且**只在确有写入时才跑**——零写入时它的真实语义是「模型主动留着」，不值得付一次模型调用。正文不再按固定每页上限截断（原 `MAX_SEMANTIC_PAGE_CHARS=8000` 与实际页长脱节且从头截，恰好砍掉修复最常落的结尾），改为 `fix-semantic-prompt-budget.ts` 的纯函数在 `MAX_SEMANTIC_PROMPT_CHARS` 内 max-min 公平分配（贪心先到先得会让第一页吃光、对侧页拿不到正文必然误判），装不下时以 `evidence[].quote` 为中心开窗；引文定位失败（contradiction 的修复常常就是改写那句）退回从头装并标 `truncated`，system prompt 据此要求模型对残缺正文一律返 residual。
   - 模型调用失败**只污染 contradiction**，crossref 的确定性结论照常生效；该调用点已补 `schemaRetries: 1`（与 `lint-semantic` 对齐），失败原因经 `stream-aggregate::sanitizeHead` 脱敏后进 `verificationError`（原先恒是一句固定文案，真因只进 worker 终端）。
   任何不确定性保守 residual，不触发 worker retry。`fix-service` 再以实际 worklist + postcondition + `blockedWrite` 生成 `perFindingOutcomes`：**`postcondition.resolvedFindingIds`（确定性判为已解决）排在所有判据之前**——它验的是「问题现在还在不在」，比「本轮写没写到」和「模型复检跑没跑通」都强，放在后面会重演「上一轮补好的链接因零写入记 skipped、永远清不掉」与「一次网关抖动把已修好的记 failed」两个缺陷；其余顺序不变：校验异常时全 failed；同 `type + pageSlug` 残留（同页同类多条也保守全失败）只标记相关 finding；语义校验失败只污染语义 finding；**「触达」按 `fixWritableSlugs([finding])` 与权威 `scope.touchedSlugs`（旧报告回退 created/updated/deleted 并集）求交判定，不按 `finding.pageSlug` 单页** —— contradiction 的修复常常只写对侧页，按 pageSlug 判会让修好了也记成 skipped（与 2026-07-29 orphan 的 `touchedSlugs` 误判同族，2026-07-30 修复）；未触达任一可写页的 finding 里，**有写入被写白名单挡下（`blockedWrite`）的 LLM 类 finding 记 failed，其余记 skipped** —— 「被门控挡住」和「模型主动留着」都表现为零写入，只有前者是缺陷，把它记成 skipped 会在 UI 上显示成「无需更改」。归因精度如实说明：被拒 slug 按定义不在任何 finding 的可写集里，无法反查为哪条而拒，**逐条处置精确、批量处置偏保守**。实际触达且无对应 residual 才是 fixed，禁止用批次总 writes 推断未触达项已修复。

**事件**：`fix:start` / `fix:deterministic`（阶段1 commit）/ `fix:agent:start`（进入阶段2 工具循环前，报 finding 数/受影响页数）/ `fix:tool`（每次工具调用，`toolActivityLine` 渲染成可读一行，经 `generateTextWithTools` 的 `onToolCall` 回调触发）/ `fix:page`（单页阶段2 工具循环修复，仅有值的 success）/ `fix:create`（create 工具成功）/ `fix:skip`（工具拒绝 / LLM 无可修）/ `fix:verify:start` / `fix:verify:complete` / `fix:complete`。

完成后 UI 不入队任何 lint：`health-view` 只失效 Health 快照查询，由 `remediation-status.ts` 按本 job 的 `perFindingOutcomes` 投影（fixed 移除、skipped/failed 留列表标注）；用户手动重跑 Health check 才执行一次 discovery。

### `reenrich-service.ts` 🆕 — 任务类型 `'re-enrich'`

手动重新增益：现有页正文即忠实层，直接当 draft，跑**三阶段流水线** `reenrichSteps()`：

1. **`supplement`**（`skillId:'reenrich-supplement'`，新 step kind）——难点探针驱动正文缺口补全。`runtime/supplement-page.ts::runPageSupplement` 逐页调 skill 产候选 → `supplement-guard.ts::checkSupplementFidelity` 确定性护栏校验 → 不过则把违规项拼回输入重写一次 → 仍不过则**回落原文**（退化为「只叠 callout」，与改造前等价，不阻断后续阶段）。
2. **`ingest-enricher`**（fanout，复用 ingest 增益层）——叠 `[!type]` callout。
3. **`verify`**（复用 P3 联网核查/自检降级）。

`buildReenrichInitialInput` 把现有正文 seed 进 `writerOutputs`（enricher 的 `injectPriorPageAs:'draftContent'` 据此取用）；同时逐页把 `buildProfileHint(backgroundSummary, buildPageDifficulties(subjectId, slug))` 的输出作 `profileHint` 传给 supplement 阶段。

**预算**：读取现有正文后用 `countTokens` + `estimateIngestCost(..., inline=true)` 复用三轮内容流水线成本模型；估算总成本超过 `agentMaxTokensPerJob` 时在任何 LLM 调用前 fail-fast，否则通过 `estimatePerPageTokens` 注入每阶段预扣。禁止回退到单页 `maxTokensPerJob / 1`，否则第一阶段产生任意实际消费后，第二阶段都会因“实际消费 + 整份预算预扣”伪超限。

**探针提示改为难点表驱动**（`buildProfileHint(backgroundSummary, difficulties)`）：读取单租户画像（`LOCAL_USER_ID`）的 `backgroundSummary` 作读者背景，叠加该页难点表（`profile/difficulty-io.ts::buildPageDifficulties`：planner 先验 ⊕ 证据派生后验），拼成一段提示——**只用来定位读者大概率不懂的概念（优先列出的难点），补充内容本身必须写成中性、对任何读者都普遍适用的讲解**；canonical 正文永远中性是宪法边界（原「读时 Lens」一侧已随 reshape 退役删除）。无背景资料时回落「中级读者」中性假设。

**忠实度护栏**（`supplement-guard.ts::checkSupplementFidelity`，薄转发到统一模块 `wiki/rewrite-fidelity.ts::checkRewriteFidelity(…, FIDELITY_PROFILES.supplement)`，T1.4）——因允许「插入 + 局部改写」无法逐字比对，用组合式软护栏，floor=0.95：
- 不缩水：正文字数不得跌破原文 95%；
- 不丢失原有 wikilink（`linkRule:'preserve'`）——允许新增链接，但不许丢失原文已有的链接目标（早期版本反过来禁止新增，T1.4 改为对齐"改写不得丢事实"的统一语义）；
- 标题不减（`preserveHeadings`）：原文每个标题（级别+文字）须在候选正文原样出现；
- frontmatter 不变（`preserveFrontmatter`）：frontmatter 数据对象深度相等（JSON 规范序列化比对）。
全过才算通过；任一违规都会被收进 `violations[]` 用于重写反馈。

即便 subject `augmentationLevel` 为 `off` 也强制按 `standard` 跑（用户显式触发语义）。

emit `reenrich:start` 后进入 pipeline（supplement 阶段失败回落时额外 emit `reenrich:supplement-fallback`）；流水线完成后经 `commitPending` 收口提交（不重写 index/log）。（原成熟度信号回写已随定期维护退役删除。）

需要 `reenrich-supplement v1` / `ingest-enricher v6` / `ingest-verifier v2` / `ingest-verifier-triage v2` / `ingest-verifier-apply v3`（不满足则 fail-fast；未修改的内置 `ingest-enricher` v4/v5 会在 worker 启动时安全升级，用户改版继续保留）。

### `embedding-service.ts` 🆕 — 任务类型 `'embed-index'`

向量嵌入索引脱离 Saga（⑧）。`params { subjectId }`；若未配置 embedding 则 no-op。

- **回填缺/过期页**：按 `content_hash + model` 判定（hash 变 / model 更新 / 首次生成），调 `generateEmbeddings` 逐页嵌入（按 content 前 8000 token 截断），写 `page_embeddings` upsert。
- **清理孤儿**：对比 live page slugs，删除孤儿向量（如 page 被删）。
- 入队接口：`enqueueEmbedIndex(subjectId): Job`（返回 job）。
- 触发时机：
  - 写操作后 enqueue（ingest finalize / merge / split / 页面编辑 PUT/DELETE）。
  - worker 启动时对每个 subject 自愈检查。

## 关键依赖与配置

- 上游：`jobs/worker` (registerHandler)、`jobs/queue` (requeue 等)、`jobs/events` (emit)
- 下游：`wiki/wiki-transaction`、`wiki/wiki-store`、`wiki/markdown`、`sources/*`、`llm/provider-registry`、`llm/prompts/*`

## 扩展指南

- **新增服务**：
  1. `src/lib/contracts.ts::Job.type` 联合加新字面量；
  2. 新建 `src/server/services/<name>-service.ts`；
  3. 顶部 `registerHandler('<name>', async (job, emit) => {...})`；
  4. **强校验 `job.subjectId`**（除非显式是全局型任务），通过 `subjectsRepo.getById(job.subjectId)` 解析为 Subject；
  5. 在 `worker-entry.ts` import 新文件；
  6. Route Handler 里：先 `resolveSubjectFromRequest(request, { required: true, body })` → `queue.enqueue('<name>', params, subject.id)`（签名为 `enqueue(type, params?, subjectId?)`）。
- **复用 merge/split 执行逻辑**：不要在新 service 里重复 LLM+Saga 逻辑；调用 `wiki/page-ops.ts::executePageMerge` / `executePageSplit`（无 emit/enqueue，由调用方自行发事件/入队 embed）。

- **emit 事件规范**（供前端 SSE 消费）：
  - `job:started` / `job:completed` / `job:failed` / `job:retrying` 由 `worker.ts` 自动发射。
  - Service 内的业务事件建议命名 `ingest:planning` / `ingest:writing-page` / `ingest:committing` 等，便于前端 UX 映射。

## 测试与质量

已覆盖（`__tests__/`，vitest，以纯函数与编排为主）：既有 ingest/lint/query/re-enrich/Health 编排；Query agentic 覆盖空库仍执行跨 Subject 工具循环、正常空答案回落、非流式工具失败透传，以及流式 error/iterator 异常的单一错误终态；Fix/Curate 精确 profile、allowedSet、串行 cap、metadata/link 窄写与单次 embedding；PendingAction 覆盖 strict payload/hash、preview 零写入、批准重算、stale 刷新、系统页/canonical slug、防误 enqueue、原子 finalizer 与恢复重试；Research 覆盖 run/view、原子批准、租约 delivery、source/child 唯一入队、Ingest lineage、验证对账、取消/崩溃补偿与 Health 状态恢复；真实 SQLite Worker 集成测试覆盖 Saga 业务事件、failed 状态与 `job:failed` 的唯一顺序。数据库侧另有真实临时 SQLite migration/约束/事务回滚测试。ingest pipeline 另见 `src/server/agents/runtime/__tests__/`。

## 常见问题 (FAQ)

- **两个 ingest 任务能并发吗？**
  能。worker 按 `app_settings.ingestConcurrency`（默认 2，范围 1–4）并发调度 Ingest；非 Ingest job 独占。真正写 vault/git 时仍由 `vault-mutex` 串行保护。
- **LLM 生成了无效 wikilink 怎么办？**
  `validateChangeset` 会捕获（通过 `extractWikiLinks` 再次解析）；失败则整个 changeset 被拒绝。
- **如何调试 ingest 失败？**
  1. 查 `jobs` 表 `status='failed'` 的记录；
  2. 查对应 `job_events` 表里的 `data_json`（含 `finishReason`、`usage`、`cause`）；
  3. 查 worker 控制台日志；ingest pipeline 详细 step 事件在 SSE `agent:step-*` 事件流中。

### 体检详情和待处理范围

`buildHealthSnapshot` 给本次快照中按既有规则移出的问题附上可选 `handledFindings`，包含原始 finding、处置 job ID 和真实终态。列表只读。原有 `findings`、严重度、`remediations`、近期摘要和工具门控口径保持不变。Fix 或 Curate 的失败和跳过仍留在未解决列表。研究的忽略或空结果即使进入只读详情也保持 skipped。只有近期摘要而没有本次检查原文时不生成详情。`routeFinding` 在选择方案的同一分支生成 `reasonCode`，同时保留旧客户端的 `reason`。

## 相关文件清单

```
src/server/services/
├── finding-identity.ts   # 🆕 Health finding 稳定 ID（SHA-256）与快照去重
├── remediation-router.ts # 处置方案和可本地化理由的纯路由
├── remediation-context.ts # 🆕 任务 provenance 规范化、解析与幂等匹配
├── remediation-service.ts # 🆕 统一处置校验、去重与既有 workflow 委托
├── remediation-status.ts # 关联任务、未解决项与只读处置明细
├── research-scope.ts     # 🆕 稳定 findingIds + lintJobId 的 Research 范围解析
├── research-provenance.ts # Research 稳定候选/selection/finding 快照纯规则
├── research-approval-service.ts # run view、批准/忽略服务与安全错误映射
├── research-import-service.ts # 候选租约抓取、source+child Ingest 原子调度
├── research-provenance-reconciler.ts # delivery lineage、验证 lint 与终态对账
├── ingest-preview.ts    # 按任务读取计划、连续小节、已保存整页、原文摘录和成稿关系
├── ingest-service.ts    # 带轮次的多阶段摄入、可选背景和空主题快照
├── ingest-prep.ts       # 预检/预算/常量纯函数
├── subject-meta-sync.ts # project 改名后经 Saga 同步 index/log 元页面标题（Web 同步调用）
├── reading-path-service.ts # 学习路线：pathSummary 生成 + computeReadingPath（整体重排 / 标题全景 / 检索兜底）
├── reading-path-pending.ts # ingest 与 re-enrich 共用：为 ctx.pending 本批页回写 pathSummary + withCancelSignal
├── reading-path-enqueue.ts # 无 handler 副作用的入队 helper：只认 pending 去重；tryEnqueueReadingPath best-effort
├── reading-path-job.ts  # 任务类型 'reading-path'：补缺摘要 → 重排 → 现读正文一次 Saga（stale 只重做写入部分）
├── query-service.ts     # 问答 + save-to-wiki + 多轮记忆（agentic 工具循环）
├── query-tools.ts       # current/cross Subject 只读 ToolContext（wiki/source evidence + 可选 web.search，搜索结果留痕进 webResults）+ 复合身份 AccessedPages
├── image-insert-service.ts # 已批准 canonical 选区单图生成 + 页面/资产原子 Saga
├── workflow-tools.ts    # active Subject job 脱敏状态 + re-enrich/research/cancel 计划与取消通知
├── pending-action-payload.ts # 审批 payload strict normalize/canonical hash
├── pending-action-service.ts # preview/approve/reject 状态机与 stale 重算
├── pending-action-finalizer.ts # embed/workflow job + cancel 与 action applied 原子最终化
├── pending-action-maintenance.ts # TTL/崩溃恢复/finalizer 重试/GC
├── conversation-title.ts # 确定性会话标题派生纯函数
├── lint-service.ts      # 全库 lint 扫描
├── curate-service.ts    # 🆕 agent 策展（curate 任务：tool-loop 驱动，generateTextWithTools + buildCurateToolContext + CurateGuard）
├── curate-tools.ts      # worker 侧 ToolContext：evidence reader + 写能力经 guard 把守
├── fix-service.ts       # 🆕 一键修复 lint findings（fix 任务：确定性阶段1 + LLM 阶段2 tool-loop）
├── fix-deterministic.ts # 🆕 纯函数：fixMissingFrontmatter / buildFixWorklist / fixWritableSlugs（写白名单：contradiction 含 evidence 对侧页）/ buildSubjectReportLines / createFixGuard（写 cap + 保护页；忠实度已收编到 wiki/rewrite-fidelity.ts）
├── fix-semantic-postcondition.ts # 写后语义复检编排：crossref 走确定性、contradiction 走 LLM，两条路的失败互不污染
├── fix-crossref-postcondition.ts # 🆕 纯函数：missing-crossref 的确定性复检（复用 hasSameSubjectLinkTo，不看写入范围）
├── fix-semantic-prompt-budget.ts # 🆕 纯函数：contradiction 复检正文的 max-min 预算分配与证据开窗
├── fix-tools.ts         # worker 侧 ToolContext：evidence reader + 写能力经 guard 鉴权后调 page-ops
├── reenrich-enqueue.ts  # 🆕 纯函数 validateReenrichTarget + enqueueReenrich 入队 helper（供对话工具触发）
├── page-write.ts        # 共享 plan/direct 包装：系统页保护 + create（可贯通 worker jobId）/update/patch/delete/metadata/link + direct embed 回填
├── reenrich-service.ts  # 🆕 手动重新增益（re-enrich 任务：复用增益流水线、跳过 writer）
├── embedding-enqueue.ts # 无 handler 副作用的 embed-index 持久化 helper（可嵌套事务）
└── embedding-service.ts # 向量嵌入索引（embed-index 任务，Saga 外独立）（⑧）
```

### 教学背景

主题描述去除首尾空白后传给规划、写作与增益，字段为 `readerContext`。没有描述时省略。补讲优先用当前主题描述，缺省时沿用已有全局背景。核查省略读者提示字段。

## 变更记录 (Changelog)

| 日期 | 变更 |
|------|------|
| 2026-12-20 | 将尝试号传至开始、分块和规划事件、采集断点和取消轮询。异步取文返回后核对执行权。 |
| 2026-12-20 | 当前尝试控制可见稿件和配图。多源与单 URL 分块时记录来源版本摘要。多源额外标记是否复用上次检查点。未入路线清单的成稿与主题页面采用相同排序。 |
| 2026-12-20 | 采集预览按需从检查点和已保存资料读取，完成后按任务结果与主题目录交集、阅读路线和当前有效出链返回。 |
| 2026-12-17 | 区分解释卡并入前内容冲突与并入后新版留存，清理失败不再诱导重复写入。 |
| 2026-12-17 | 审批取消在最终化事务内记录 job:cancelled，回滚时一并撤回，对账在事务外。 |
| 2026-12-17 | 高亮、解释与配图审批按创建锚点时的实际正文验证选区版本。 |
| 2026-12-17 | 解释生成结束按本轮开始时间核验，未更新卡片时不写证据和例图任务。 |
| 2026-12-17 | P5 对本次体检中已移出的条目保留可追溯的只读结果，处置理由支持双语。 |
| 2026-12-16 | 解释卡重试复用原文选区和 ID，失败和中止不进入并入流程。 |
| 2026-12-16 | 采集引用的网页快照按实际版本名提交。 |
| 2026-12-15 | 成文传递可选的主题背景，补讲优先使用主题背景，核查不传该字段。 |
| 2026-12-15 | 采集把完整主题是否为空传给运行时，单页检索不改变它。 |
| 2026-09-28 | 主题学习路线：新增 `reading-path-service`（摘要生成 + 三档插入策略，输出经 `reading-path/order.ts` 确定性修复）、`reading-path-pending`（ingest/re-enrich 共用的收尾摘要回写）、`reading-path-enqueue`（`getOrCreateJobAtomic` 只认 pending 去重；`tryEnqueueReadingPath` 失败只记日志）、`reading-path-job`（任务类型 `reading-path`，worker-entry 注册）。`finalizeIngest` 内联生成摘要与重排；re-enrich 提交前重生成摘要；`page-write::createPageInSubject`、save-to-wiki 恢复分支、Curate create/split、审批新建或 move（`planCreatesPages`）与 History 回滚恢复已删页 best-effort 入队。spec 见 `docs/specs/2026-09-28-reading-path.md` |
| 2026-09-23 | 新增 `subject-meta-sync.ts::syncSubjectMetaTitles`：project 改名后把 index/log 元页面标题（及 index 首句）同步为当前名——`captureSubjectMutationEpoch` → `getVaultHead` → 现读 DB 名 → `readPageRawInSubject` → `wiki/meta-pages::retitleMetaPage` → Saga（`expectedPreHead`：读在锁外，HEAD 被并发 ingest 推进时 `ActionStalePreviewError` 重读重试一次，否则会用旧快照整篇覆盖 ingest 刚写的 index/log）；系统路径不经 `page-write` 的 META 护栏，无改动零写入。`ingest-service.ts::finalizeIngest` 渲染元页面前改为现读 DB 当前名（此前用 job 启动时捕获的 `subject.name`，运行期间改名会被盖回）。spec 见 `docs/specs/2026-09-23-subject-rename-meta-titles.md` |
| 2026-09-16 | `resolveQueryTools('propose')` 不再解析弃用别名 `wiki.reenrich`（ToolDef 已删）；`pending-action-payload.ts::PreviewChangeToolPayloadSchema` 的 `edits` / `body` 描述补上 `wiki.patch` / `wiki.update` 同款约束（oldString 逐字唯一、全有全无、body 不带 frontmatter），字段集不变。spec 见 `docs/specs/2026-09-16-tool-prompt-alignment.md` |
| 2026-09-16 | **Health 此前对「公式定界符坏了」零感知**（`cramers-rule-and-adjugate` 后半篇被未闭合 `$$` 块吞进 katex-error，面板全绿）：新增确定性 lint `malformed-math`（`lint-deterministic::checkMalformedMath`，判据直接复用 `lib/math-delimiters` 归一干跑计数，description 不含计数保 ID 稳定、计数进 evidence），`remediation-router` 路由到 `fix`，`fix-deterministic::DETERMINISTIC_FIX_TYPES` 收入该类型，`fix-service` pre-pass 把页面原文原样送 `createChangeset`（归一在漏斗完成，零 LLM）、与 missing-frontmatter 合并一个 commit；`buildPerFindingOutcomes` 新增可选 `unresolvedDeterministicIds`，归一拒绝的页零写入记 `failed` 而非 `skipped`。`fix:deterministic` 事件 data 新增 `frontmatter` / `math` 分计。spec 见 `docs/specs/2026-09-16-math-fence-reflow-and-lint.md` |
| 2026-09-12 | **修好的 missing-crossref 此前结构性清不掉**（真实 info 级：`linear-algebra` 的 `determinant-geometry` → `eigenvalues-and-eigenvectors`，job `63d65090` 已用 `wiki_link_ensure` 写成功、链接在 vault 与 `wiki_links` 里都在，却记 `failed`）：写后复检把 9718 字的页面按 `MAX_SEMANTIC_PAGE_CHARS=8000` **从头截断**送模型，修复落点在 offset 9669 根本没进 prompt，模型按「证据不足返 residual」判未解决；用户再点，链接已在、tool-loop 零写入 → `!touchedAnyWritablePage` → `skipped`，两条路都清不掉。对照实测：同一条 finding，8000 字上限判 residual（模型明说「内容在文档中途截断」），给全文判 clean。三处改动：(1) 抽出 `wikilinks::hasSameSubjectLinkTo` 作判据单一真实源，`lint-semantic-validation` 与新的 `fix-crossref-postcondition` 共用；(2) crossref 复检改确定性且**独立于写入范围**，`PostconditionReport` 新增可选 `resolvedFindingIds`，`buildPerFindingOutcomes` 把它排在**所有**判据之前；`postcondition-service` 去掉零 operation 的早退（`verifyDeterministicPostconditions` 本就对空 scope 返回空且不读库，curate 路径行为不变）；(3) contradiction 的正文改按剩余预算 max-min 公平分配 + 证据引文开窗（`fix-semantic-prompt-budget.ts`），并补 `schemaRetries: 1`、把脱敏后的真实报错落进 `verificationError`。**已知边界（spec D7）**：contradiction 无确定性判据，零写入时仍记 skipped，清除仍靠重跑 Health check——本轮不解、不假装解决。真实数据验收：零写入 + 链接已在 → `resolvedFindingIds` 命中且零 LLM 调用；换成当前确实没链的 target → residual。spec/plan 见 `docs/{specs,plans}/2026-09-11-crossref-postcondition-determinism.md` |
| 2026-09-12 | 研究的**取文与采集两段**此前在 Health 行内完全无痕：`research-import` coordinator 与 `enqueueResearchIngestAtomic` 建的多源 ingest job 都只带 provenance、没有 `remediationContext`，行内按 finding 找在途 job 因此找不到它们，「研究主题」按钮在这两段全程可点、可重复提交同一主题。现在四个创建点（approve / refetch / retry-import 三处 coordinator + 多源 ingest job）统一继承发起 research job 的 context，`parseResearchImportParams` 的白名单同步放行该字段；`buildHealthSnapshot` 相应把 run 也按 delivery 的 `ingestJobId` 建索引，否则继承后这个更晚创建的 job 成为最新 context job，采集成功会被 `researchOutcome`（结果里没有 candidates）判成 failed。同时修掉一个同源既有缺陷：不勾联网那条路的 prompt ingest job **没有 run**，此前一律掉进只认 `candidates` 的 `researchOutcome` 判 `failed`，采集成功也显示失败；现改按 job 自己的写入结果结算（有页面新建/更新 → `fixed` 并移除，与 `re-ingest` 同档证据标准；零产出或结果损坏 → `failed` 且留在列表可重试）。spec 见 `docs/specs/2026-09-12-research-row-gating.md` |
| 2026-09-11 | Lint verification 模式退役：删 `lint-verification.ts` 与 `lint-service` 的验证编排、`lint:verification:done` 事件、job result 的 `mode`；修后判定仍由处置自身 postcondition 经 `remediation-status.ts` 投影，lint 只剩 discovery 一种模式。同步修正本文档中「完成后 UI 自动入队 verification lint」的陈旧描述（2026-07-15 晚起即已不成立） |
| 2026-09-07 | 主题研究改为提示词弹窗 + 候选统一多源采集：新增 `research-brief-service`（同步生成简报）、`prompt-ingest-service`（简报作 prompt source 入队）；`ingest-service` 支持 `params.sources[]` 多源（正文取自 reader text、`attributePagesToSources` 按 planner sourceRefs 归属 page_sources 与 `result.pagesBySource`）与 prompt source 的简报展开指令；`research-import-service` 改为取文阶段 + `awaiting-ingest`；`research-approval-service` 新增 `refetchResearchCandidates` / `startResearchIngest`；`remediation-service` 的 research 动作改 400；`pending-action-service` 研究预览把生成的 brief/webSearch 写进 payload，批准接受 `payloadOverride`（重算 hash 落回记录），不勾联网时 `enqueuePromptIngest` + `finalizeWorkflowStartActionWithJob`。spec/plan 见 `docs/{specs,plans}/2026-09-07-research-brief-dialog.md` |
| 2026-09-05 | 采集失败不落库：`ingest-service` 的 `loadSourceForIngest` catch 分支拆成三条路——401/403 照旧发 `ingest:auth-required` 并保留 source（url-auth 重试要靠它）；Research child 不动（`sourceId` 是 delivery lineage 的锚）；**worker 还有自动重试额度的瞬时错误**也不动（按真实 `decideJobFailureAction(error, job.attemptCount, MAX_RETRIES)` 判定，删了会让下一次尝试死在「Source not found」并覆盖回滚标记）；其余取原文失败调 `sources/source-rollback::rollbackUnfetchedUrlSource` 回滚链接型 source，成功回滚则 emit `ingest:source-rolled-back` 并给抛出的错误挂 `sourceRolledBack`（`jobs-repo::failJob` 持久化进 `result_json.error`，供 `POST /api/jobs/[id]/retry` 区分「回滚掉的」与「用户在 Health 页主动删的」）。取原文之后的 LLM 阶段失败一律不回滚——原文已到手，重试不必重抓。spec/plan 见 `docs/{specs,plans}/2026-09-05-failed-url-ingest-no-source-row.md` |
| 2026-09-04 | 并入正文收尾：`explain-card-service.mergeExplainCardIntoPage` 改为「例图转存 vault + 删卡」——`stripCardAssetImages` 由 `rewriteCardAssetImages` 取代（DB 资产 URL 改写为 `/api/assets/<subject>/card-<id>.<ext>`，映射缺失才剥引用），资产随 `updatePageInSubject` 的新 `assets` 入参进**同一 changeset**，只写并入正文真正引用到的图；写成功后 `deleteCard`（失败则卡片原样存活）。`card-image` job 去掉 merged 分支，改为落资产前复核卡片是否还在。spec/plan 见 `docs/{specs,plans}/2026-09-04-explain-card-merge-cleanup.md` |
| 2026-09-02 | 定期维护（成熟度阶梯 + sweep）整体退役：`page_maturity` 启动期 DROP、maintenance settings key 清理、sweep/成熟度回写/邻居唤醒全链删除；re-enrich 手动/对话触发保留。spec/plan 见 `docs/{specs,plans}/2026-09-02-maintenance-retirement.md` |
| 2026-09-01 | P3 reshape 退役：删除 `reshape-service.ts` / `style-learning.ts`；reenrich `buildProfileHint` 改签名 `(backgroundSummary, difficulties)`，探针从画像 stylePrefs 改为难点表驱动（`buildPageDifficulties` 先验 ⊕ 证据派生）。见 `docs/plans/2026-09-01-reshape-retirement-p3.md` |
| 2026-09-02 | P4：ingest writer step 打开 `sectionedDeepDive` flag（deep create 页走大纲→逐节档，re-enrich 不开）；`MIN_SKILL_VERSIONS` 加 `ingest-writer-outline`/`ingest-writer-section` v1。plan 见 `docs/plans/2026-09-02-writer-sectioned-deep-p4.md` |
| 2026-09-01 | P2 深入解释卡片：新增 `explain-card-service.ts`（prepare 锚点规范化建卡 / finalize 剥例图标记+落卡+`deep-explain-request` 证据+best-effort 入队 / merge 锚点重定位+剥 DB 资产引用+`updatePageInSubject` 直接 Saga+两步确认，不借道 PendingAction——NULL-conversation 通道为 tag-batch 专用，见 plan D-P2-1）与 `card-image-service.ts`（任务类型 `card-image`：复用 `ingest:image` 生图 → asset 落 `explain_card_assets` → 卡片正文追加 `/api/card-assets/<id>`；卡片已删/已并入安全跳过）。spec/plan 见 `docs/{specs,plans}/2026-09-01-*.md` |
| 2026-09-01 | 难点锚定重构 P1：`ingest-service` 版本门 planner 2→4 / writer 6→7 / enricher 8→9（`reenrich-service` enricher 同步 9），writer step 加 `assemblePageFromText`；commit 成功后 best-effort `difficultyRepo.upsertPriors(extractDifficultyPriors(plan.pages))` 落难点先验并 emit `ingest:difficulties`（新纯函数 `ingest-difficulty.ts`，宽容过滤非法条目、同 concept 首个声明优先）。spec/plan 见 `docs/{specs,plans}/2026-09-01-difficulty-anchored-comprehensibility*.md` |
| 2026-08-03 | Ask AI 回答的来源里可以出现**联网网页**了（此前 `web.search` 结果三处断层、结构上进不了引用链路：`AccessedPages` 不留痕、`extractCitationsFromAnswer` 只认 `[[slug]]`、prompt 还明令禁止给 web 结果任何引用格式）：`query-tools` 的 `webSearch` 包装把本轮结果记进新的 `webResults`；`citation-extract` 新增 `extractWebCitationsFromAnswer` 做「答案 URL ∩ 本轮搜索结果」的确定性求交（零额外 LLM，与 wiki 引用完全同构）；`query-prompt` 的 Web search 一节改为要求 `[title](url)` 内联标注且 URL 必须逐字原样；`saveQueryAsPage` 抽出 `buildReferencesSection` 让保存页同时含 `[[slug]]` 与 markdown 链接。**真实验收发现并修掉一处误杀**：Tavily 返回的 URL 带跟踪参数（`?uid[0]=…`）、模型抄的是干净版本，纯精确匹配把真实来源判成幻觉丢弃 —— 补 `origin+pathname` 回退（仅答案侧无 query 且路径唯一候选时生效）。真实验收：world-history 问 2026-07 萨卡拉发掘 → 2 次 `web_search` → `citations` 事件 2 条网页来源、UI「来源 2」渲染 Globe+标题+域名并新标签页打开、刷新恢复正常；`saveQueryAsPage` 真实落页（vault commit `6ee2e2d`，验收后已删除 `4454edd`）References 两类行齐备且 frontmatter `sources` 保持 `[]`。spec/plan 见 `docs/{specs,plans}/2026-08-03-ask-ai-web-sources-and-tooltip.md` |
| 2026-07-31 | **Ask AI 的 propose 路径此前一次都没成功过**：`pending-action-payload.ts` 新增 `PreviewChangeToolInputSchema`（`operation` 枚举 + 全字段可选的 strict 扁平 payload），作 `wiki.preview_change` 的模型可见 schema；判别联合 `PreviewChangeInputSchema` 只留作校验（`normalizePreviewInput` 仍是唯一校验点，合法性未放宽）。原因：判别联合的 provider JSON Schema 根节点只有 `anyOf`，OpenAI 兼容接口在注册工具阶段就拒掉整个请求，凡工具集含它的请求必错。2026-07-17 那条「配图 mode 不携带 `wiki.preview_change`，避免 provider 因其顶层 union schema 拒绝工具注册」只绕开了配图一条路、没修根因，且回归断言也只覆盖 image-insert mode（该 mode 恰好过滤掉这个工具）——现补 propose mode 的根节点断言与字段集防漂移断言。用户看到的「首问必错、重试就好」是假象：重试那句被判成 `direct-reenrich`，走 `/api/query` 不跑工具循环的确定性短路。真实验收：按生产路径编译 propose ToolSet 打真实 DeepSeek，union 变体复现逐字相同的 `Invalid schema for function 'wiki_preview_change'`、当前 schema 返回 `OK.`；`npx vitest run` 334 文件 / 2985 用例全过 |
| 2026-07-30 | **contradiction 此前结构性修不动**（真实 critical：`black-death-and-silk-road` 与 `black-death-europe` 对 1377 拉古萨检疫法各说「来自疫区」与「来自非流行地区」，两次 Fix 都 `skipped`）：写白名单按 `finding.pageSlug` 单页开槽，而对侧页只存在于 `evidence[]` 里，模型判对了错在哪边、连试 `wiki_patch` + `wiki_update` 两次都被 `[PAGE_OUT_OF_SCOPE]` 拒掉，最终零写入 → 判 `skipped` → UI 显示「无需更改」。**与 7-29 orphan 同族：处置的写入落点 ≠ `finding.pageSlug`。** 四处改动：(1) 新增 `fix-deterministic::fixWritableSlugs`，contradiction 并入 `evidence[].pageSlug`（`missing-crossref` 不扩，其落点就是源页；`evidence` 缺失的旧快照回退单页）；(2) `buildPerFindingOutcomes` 的触达判据同口径改为「该 finding 任一可写页被触达」，否则只写对侧页的成功修复仍会被记成 skipped；(3) `scopeFixWrites` 闭包记账被拒 slug 并 emit `fix:scope-blocked`，被拒且零写入的 LLM 类 finding 记 `failed` 而非 `skipped`（`fix:tool` 走 `onStepFinish`，拿不到执行结果，此前失败完全无痕）；(4) `remediation-status::isUntouchedSkip` → `isUnresolvedOutcome`，`failed` 与 `skipped` 一样留在列表可重试 —— 不然这次改动会把「留着但骗人」变成「直接消失」。真实验收：新 discovery 后点该行 Fix → 模型一次 `wiki_patch` 落地 `black-death-europe`（「非流行地区」→「疫区」），零 `fix:scope-blocked`，`perFindingOutcomes=fixed`，`semanticStatus=clean`，vault commit `40c4145`，Health critical 2→1。spec/plan 见 `docs/{specs,plans}/2026-07-30-contradiction-fix-write-scope.md` |
| 2026-07-29 | **Tidy 现在能自主修掉孤页**（此前只做到「说真话」，仍需用户手动补链）：(1) 新增 `lint-deterministic::pageHasInboundLinks`，与 `checkOrphanPages` 共用抽出的 `collectInboundSlugs` 口径；(2) `buildCuratePerFindingOutcomes` 的 fixed 判据从 `touchedSlugs.has(finding.pageSlug)` 改为该判定 —— **孤页的修复天然写在源页上，孤页自己永远不在 touchedSlugs 里，旧判据让补链成功也被记成 skipped**（上一轮遗漏的真实缺陷，叠加 `isUntouchedSkip` 后会让复发闭环换形态继续存在）；(3) 新增 `expandScopeWithOrphanSourceCandidates`，带 worklist 时用 `hybridRankSlugs` 取 `ORPHAN_SOURCE_CANDIDATES=5` 个语义候选源页并入 scope（孤页无入链→一跳图邻居对它无用），emit `curate:orphan-candidates`，无 worklist 零检索；(4) `curate:auto`/`manual` profile 加 `wiki.patch`，`curate-tools::patchPage` 经 allowedSet + update cap + `FIDELITY_PROFILES.fix` 忠实度三重护栏（fix/query 的 patch 均无忠实度护栏，Curate 无人复核才补）。真实验收：`mongol-empire` 跑一次 Tidy → 模型在 `global-history-from-states-to-modernity` 的既有平行列表里加一个 bullet 带 `[[mongol-empire]]`，`perFindingOutcomes=fixed`，确定性重扫零 orphan。spec/plan 见 `docs/{specs,plans}/2026-07-29-curate-orphan-autofix.md` |
| 2026-07-28 | 修复 Tidy 修 orphan 的两处断层：(1) `curate-service` 解析出的 orphan worklist 此前只用于结果归因、从不进 prompt，模型在信息真空里按 `When in doubt, do NOTHING` 稳定零写入 —— 现经 `buildCurateAgenticUserPrompt` 的新 `orphans` 参注入 user prompt（页面/description/suggestedFix，**不含 finding ID**），并明确「邻域无自然锚点就不要写，只报告原因」，无 worklist 时 prompt 逐字节不变；(2) `remediation-status.ts` 新增 `isUntouchedSkip`，Fix/Curate 的 `skipped`（未触达）不再随 fixed/failed 一起从快照移除，改为留在列表并标注 `status:'skipped'` 且不进 `recentOutcomes` —— 此前「点 Tidy 消失 → 重新 lint 原样出现」的翻转闭环由此消除（Research 的 dismissed/empty skipped 属已处理，仍隐藏）。真实 `mongol-empire` 载荷已固化为回归用例。spec/plan 见 `docs/{specs,plans}/2026-07-28-curate-orphan-loop.md` |
| 2026-07-27 | `remediation-service.ts` 的 research 分支改为**按 finding 逐个创建单主题 job**（`remediate` 返回 `{ jobIds, deduplicated }`，`deduplicated` 仅在整批复用时为 true）：合批会让靠后主题拿不到检索，因为 `lib/research-plan.ts` 的 query/候选/结果预算是按 job 分配、且候选按压平顺序先到先得截断。新增上限 `MAX_RESEARCH_BATCH_JOBS=10`（服务端资源边界——非 ingest job 由 worker 串行独占，上百个排队 job 会堵住数小时），超限 400 `invalid-research-batch`；web search 检查**保持在 per-job `beforeCreate`**（首个创建尝试即抛 → 零 job 落库，同时保住「整批命中 duplicate 时不校验配置」的既有语义）；逐个创建不做补偿事务，重试安全由 `findDuplicateRemediationJob` 复用保证。`remediation-status.ts::applyCurrentJob` 在读到持久化 run 时把 `run.id` 写入 plan 的新字段 `runId`，供 Health 行内审批入口直接取数。spec/plan 见 `docs/{specs,plans}/2026-07-27-research-batch-per-topic-jobs.md` |
| 2026-07-20 | Research child URL 登录态授权复用 `retryResearchIngestJob` 的精确对账与原子恢复：可选 grant ID 只进入 child params，run/delivery/job 继续同进同退；Health 接收授权响应中的最新 run 后恢复既有 importing 轮询 |
| 2026-07-20 | Research discovery 接入 job 级取消：同一 AbortSignal 覆盖 query LLM、并行 Tavily 搜索与 triage LLM，`allSettled` 后和 provenance 写入前重验取消，统一抛 `AgentCancelled` 且不落候选 run；供 Health 三类处置 Stop 闭环使用 |
| 2026-07-20 | Ingest worker 接入 URL 登录态 grant：401/403 发结构化恢复事件；重排后按 job/source 解密 exact-origin Cookie/Authorization；下游失败保留、完整提交成功清理，Research child 不绕过 provenance 状态机 |
| 2026-07-20 | URL Source 改为链接型输入：Ingest worker 通过 `source-loader` 执行时临时抓取解析并写回网页标题/描述，URL 重试清空旧 checkpoint；Research coordinator 只持久化候选 URL 与 child lineage，不再下载 HTML |
| 2026-07-20 | `embed-index` 接线 `maturityRepo.pruneOrphans`（原为从未调用的死代码）：每次写后自愈清理 `page_maturity` 孤儿行，放在 embedding 配置守卫之前、未配置也生效；修复删页/merge 残留导致维护 dueCount 虚高、到期预览显示裸 slug、sweep 给已删页入队必失败 re-enrich 的问题 |
| 2026-07-20 | `image-insert` 改为在可信锚点后直接写标准 Markdown 图片，不再用无标题 `[!diagram]` callout 包装，Saga、恢复与取消边界保持不变 |
| 2026-07-17 | Query mode 增加独立 `image-insert` 工具面并删除 `imageInsertEnabled` 平行开关；配图请求不再携带 `wiki.preview_change`，避免 provider 因其顶层 union schema 拒绝工具注册 |
| 2026-07-17 | `query-intent` 收口为统一结构化分类器：普通写入、直接 Re-enrich、选区配图和重置共用一次 `query` schema 调用；删除意图正则，增加 request/reset-confirmation 上下文收窄与保守失败回退 |
| 2026-07-17 | Ask AI canonical 选区新增 `wiki.image.insert` 提案、`workflow-image-insert-start` 审批与 `image-insert` worker；完整块锚点重定位、stable HEAD、取消 rollback、页面/资产同 Changeset 与 applied operation 恢复均已覆盖 |
| 2026-07-17 | 选区配图最初从正则迁移为结构化 LLM 二分类；现已并入 `classifyQueryIntent` 统一契约，route 结合可信 canonical selection 选择独立 `image-insert` mode，普通 propose 不携带配图工具 |
| 2026-07-16 | re-enrich 生图可靠性修复：enricher v6 的页面身份改由运行时注入，Unicode slug 可安全关联 asset；视觉主题无现有位图时明确触发生图，已有位图不重复 |
| 2026-07-16 | enrich 接入 `image.generate` 图片工具；asset 与页面同一 Saga 提交，工具经 `ingest:image` 独立路由调用 Gemini 3.1 Flash Image |
| 2026-07-16 | Tags 工作台接入 `tag-batch` PendingAction：独立 strict schema、NULL conversation 的 Subject-scoped 恢复和原子在途去重；批准重算 Vault 标签计划并复用 expectedPreHead/Saga/finalizer，Query 工具 schema 保持不变 |
| 2026-07-16 | Ask AI 单页 re-enrich 命令增加确定性控制面短路：解析当前页/显式 slug 后直接持久化 workflow PendingAction，复合句、教程、否定或缺目标仍走既有 Query 语义 |
| 2026-07-16 | Maintenance sweep 接入全局 `maintenanceScope`：worker 读取 `all | subjects` 设置，调度器只从范围内到期页按既有 priority/上限入队，状态 API 与其保持同口径 |
| 2026-07-16 | 修复 re-enrich 单页三阶段预算预扣误用完整 job 上限：复用 ingest 内容成本估算做启动前预检与每阶段预扣，避免首个 supplement 后稳定伪报 `3M + actual / 3M` |
| 2026-07-15 | Research child Ingest 支持工作台原位续传：重试前精确对账，job/delivery/run 在同一事务恢复，保留 checkpoint/attempt 与既有 lineage；取消、缺源、证据错配和 verification 后状态拒绝恢复 |
| 2026-07-15 | 修复 Health 处置投影只隐藏 fixed 的契约偏差：Tidy/Fix 完成任务内验证及 Research provenance 到达验证终态后直接移除关联 finding，failed/skipped 真实结果保留在近期摘要；损坏结果 fail-closed |
| 2026-07-15 | Health 处置改为 postcondition 驱动的快照投影：Fix/Curate 直接消费逐 finding outcome；Research 导入后只目标化复核原 coverage-gap/thin-page 并原子物化终态，不再创建 verification lint；旧 verifying run 继续兼容对账 |
| 2026-07-15 | Semantic Lint 对 AI SDK JSON/schema 输出失败启用 1 次定向重试；最终失败事件保存脱敏 `finishReason/detail`，不落模型原始输出或 Wiki 正文 |
| 2026-07-15 | 修复 Research finding immutable snapshot 与 v2 identity 契约断裂：snapshot 可选保存 targetSlug/evidence，coverage-gap/contradiction 可无损重算 ID，旧 v1 snapshot 保持兼容 |
| 2026-07-15 | Health 修后验证收敛：Lint 拆分 discovery/verification；Fix/Curate 自动闭环校验 baseline/remediation 关联，只重跑确定性检查并协调原语义 findings，不再因同一 vault 的开放式复检漂移制造新 findings；并发同基线处置聚合完成结果 |
| 2026-07-15 | Health 修复收敛：语义 Lint 增加 target/evidence 结构化契约、vault 原文与 wikilink 真实性过滤、调用点 temperature=0；语义 finding identity 升级 v2 并保留历史 v1 fallback，避免全库复检因假阳性与 description 漂移不断制造“新问题” |
| 2026-07-14 | Saga/Worker 失败边界：真实 SQLite 集成测试锁定业务事件 → failed 状态 → job:failed，并验证 CAS/fencing 未命中不发布虚假终态事件；Services 编排测试清单收口 |
| 2026-07-14 | Query 编排边界：非流式工具失败原样抛出且不做 citation/coverage；流式 error part 统一抛给 Route 单点收口，失败请求不再伪装成空答案成功或错误记录 coverage gap；正常空流 fallback 行为保持 |
| 2026-07-14 | Citation 标题解析按复合身份隔离：`extractCitationsFromAnswer` 的 title candidate key 加入目标 Subject，多个 Subject 存在同名标题时仍能解析各自已读页面，不再因全局歧义丢失全部引用 |
| 2026-07-14 | 页面身份迁移 Phase 3D：Query 明确 move/rename-slug 意图后只生成 `wiki.move` PendingAction；批准重算 plan 并复用页面 Saga/finalizer，迁移 alias、引用、source sidecar 与全部 slug 派生缓存；无新增 LLM task，示例配置不变 |
| 2026-07-14 | Workflow 控制 Phase 3C：新增 active Subject 脱敏 status、re-enrich/research/cancel 计划；Query 只生成 PendingAction，start/cancel 与 action applied 原子收口，取消复用事件与 Research provenance 对账；无新增 LLM task，示例配置不变 |
| 2026-07-14 | History 工具 Phase 3B：新增 `history-tools.ts` 复用 operations/git/revert/Saga；Query 注入 list/diff 与回滚预览，PendingAction 支持 `history-revert` 的 fresh/stale/apply/恢复最终化；无新增 LLM task，示例配置不变 |
| 2026-07-14 | 跨 Subject 只读 Phase 3A：Query 新增 Subject 列举、显式跨主题混合检索与正文读取；active 空库不再提前阻断；访问与 citation 使用复合身份，Save-to-Wiki References 保留跨主题 wikilink；无新增 LLM task，示例配置不变 |
| 2026-07-14 | Query Save-to-Wiki Phase 2D：`saveQueryAsPage` 删除自建 slug/frontmatter/changeset 路径，改调可贯通真实 job ID 的 shared create command；与 `wiki.create` 统一唯一 slug、Saga 和 embedding，页面 citations 只写 References、不污染 raw `sources`；applied operation 恢复避免 worker 重试重复建页；无新增 LLM task，示例配置不变 |
| 2026-07-14 | Research 批准溯源 Phase 2C：持久化 run/candidate/finding 快照，candidate ID + version + idempotency 原子批准；`research-import` coordinator 以租约逐条导入并注入 child Ingest lineage，终态对账物化 operation/page/commit 与 verification finding；Health 从 run view 恢复批准、导入、验证和终态，旧 resultJson 仅作兼容回退；无新增 LLM task，示例配置不变 |
| 2026-07-13 | Wiki 窄写 Phase 2B：Fix links 收缩为 `wiki.link.ensure`，contradiction 保留 patch/update；Curate auto/manual 增加 metadata/link 窄写与串行 update cap；Query preview/approve 支持两个新 operation，真实写工具仍不可见；PendingAction CHECK 兼容迁移，并以原子 finalizer 保证 embed job 与 applied 同进退、崩溃可重试；LLM 示例配置不变 |
| 2026-07-12 | Health 修复闭环 Phase 2A：新增稳定 finding identity、九类纯 remediation router、统一执行与幂等 context、`MAX_REMEDIATION_JOBS=200` 状态恢复；Fix 精确消费所选 scope，Research 接受 `coverage-gap / thin-page` 的 `findingIds + lintJobId`，并与前端 active-job 恢复及 lint 复检形成闭环 |
| 2026-07-12 | Phase 1C：新增 operation scope collector、共享确定性 postcondition verifier、Fix 单次语义复检与统一报告编排；Fix / Curate 都返回 `postconditionStatus + postcondition`，residual/校验异常保持 Job completed 且不重放写入 |
| 2026-07-11 | Wiki 审批闭环 Phase 1B：Query 按 read/propose 动态编译工具，propose 仅生成持久化预览；pending-action-service 负责 hash/TTL/原子批准/陈旧刷新/恢复，re-enrich 在批准时才入队；复用 query task，LLM 示例配置不变 |
| 2026-07-10 | Wiki 证据工具 Phase 1A：Query 实际只读工具补齐 `wiki.inspect/source.search/source.read` 与可继续 `wiki.list`；Fix links/contradiction 获得页面和来源证据；Curate Auto/Manual 获得 scope 内 inspect；三类 context 复用 subject evidence reader，stale-source 判定迁入 `sources/source-staleness.ts` 供 lint/inspect 共用 |
| 2026-07-10 | 工具治理 Phase 0：Query 固定 query:read 且 ToolContext 不含写能力；Fix 按 finding 选择 links/contradiction profile 并移除 list/create；Curate 使用 mode profile + allowedSet，Auto 无 list/create/delete，读写 scope 由 compile policy 与 Guard 双重强制；ingest/re-enrich 的 commitPending 统一从 agents/runtime 导入 |
| 2026-04-22 | 初始化 |
| 2026-04-25 | Subject：三类 service 强校验 subjectId / prompt 注入 SubjectContext / lint 默认 subject-scoped |
| 2026-04-27 | ingest-service 切换为 multi-agent runtime；旧多阶段 LLM 直调与 buildLogContent helper 移除 |
| 2026-06-20 | ingest-service 接入断点续传（loadCheckpoint / steps checkpointAs / reduceCostForResume 预检折减 / emit ingest:resuming / 成功 clear）|
| 2026-06-20 | ingest 流水线扩展为 5 阶段：新增 enricher（callout 增益层）+ verifier（参数化自检，P2），均为结构化输出无 tools；CONTENT_STAGE_FACTOR=3 预算估算 + DEFAULT_AGENT_MAX_TOKENS_PER_JOB 500k→1.2M |
| 2026-06-22 | ingest 增量合并：writer fanout step 加 `injectExistingPageForUpdate:true`，更新已有页时 orchestrator 注入现有正文，writer 并入新材料而非整页覆盖（⑤）|
| 2026-06-22 | query-service 多轮记忆：answerQuery/streamQueryAnswer 加 history 参（注入 transcript），conversations-repo CRUD 落库多轮；新增 conversation-title.ts deriveConversationTitle 确定性派生（⑦）|
| 2026-06-22 | 新增 `embedding-service`（任务类型 `embed-index`）：向量嵌入回填/清理（content_hash+model 判过期，FK CASCADE，未配置 no-op）；query-service prepareQueryContext 改 async 走 hybridRankSlugs（RRF 合并 FTS+向量）；写操作后 enqueue（⑧）|
| 2026-06-22 | ingest verifier 阶段→ P3 联网核查（⑨）：steps 第4步改 `verify` step kind（`verify-page.ts::runPageVerification` 两段式 triage→Tavily→apply，全程无 tools）；`finalizeIngest` 把 `ctx.citedSources` 经 `extractContent`+`buildWebSourceImports`+`saveRawSource` 导入为 source，作 `commitPending` 第三参随同一 commit 落地；`MIN_SKILL_VERSIONS` 加 triage/apply；未配置 web 搜索退化为 P2 自检 |
| 2026-06-23 | 删除 `merge-service`（任务类型 `'merge'`）与 `split-service`（任务类型 `'split'`）；merge/split 执行逻辑内化至 `wiki/page-ops.ts`；新增 `curate-service`（任务类型 `'curate'`：triage→confirm→execute，seed 护栏，caps merge≤5/split≤5）；ingest finalize 在 `agentAutoCurate=true` 时自动入队 curate（scope:'pages', touchedSlugs）|
| 2026-06-23 | 新增 `reenrich-service`（任务类型 `'re-enrich'`）：手动重新增益，复用 ingest 增益流水线（enricher→verify），跳过 writer，commitPending 收口；P4 增益强度（`subjects.augmentation_level`）贯穿服务层（off→standard 降级） |
| 2026-06-24 | 新增 `fix-service`（任务类型 `'fix'`）：两阶段修复 lint findings——阶段1 确定性补 frontmatter（`fix-deterministic.ts` 纯函数，1 commit）；阶段2 按页 `generateStructuredOutput('fix')` 逐页修复（`proceed` 自我门控 + `validateChangeset` 拦坏链，每页 1 commit）；orphan/stale-source/coverage-gap 不修；完成后 UI 自动重跑 lint |
| 2026-06-24 | 性能：`lint-deterministic` 确定性检查一次性取数（`getAllPages` 3→1、跨主题 meta 扫描 2→1，行为不变）；落地 `lint-deterministic` 单测 |
| 2026-06-25 | Ask AI 问答从预先 top-5 检索改为 agentic 工具循环：新增 `query-tools.ts`（`list_pages`/`search_wiki`/`read_page` subject-scoped 三工具 + `AccessedPages` + `subjectHasContent` 空库守卫）；`query-service` 重构为 `streamAgenticQuery`/`runQuery`（均走 `streamTextWithTools`/`generateTextWithTools`）；引用来自 `accessedToContext` 实际访问页；删除旧死代码 `prepareQueryContext`/`streamQueryAnswer`/`QUERY_STREAM_SYSTEM_PROMPT`；新增 `query-tools.test.ts` + `query-service-agentic.test.ts` |
| 2026-06-25 | 工具体系收敛：`query-tools.ts` 改用共享 `createBuiltinToolRegistry`（`agents/tools/registry.ts`），删内联 `tool()` 孤岛；新增 `buildQueryToolContext(subject, accessed)` 构造 `ToolContext`；`wiki.read/search/list` 工具定义来自 `agents/tools/builtin/wiki-*.ts` 单一源；双 runner（`streamTextWithTools`/`generateTextWithTools`）保留 |
| 2026-06-28 | 对话触发 Re-enrich：新增 `reenrich-enqueue.ts`（纯函数 `validateReenrichTarget` + `enqueueReenrich` 入队 helper，供 `wiki.reenrich` 对话工具触发）；`query-tools.ts::buildQueryToolContext` 新增 `reenrich` 能力（注入来自 `enqueueReenrich`）；删除 `/api/re-enrich` 路由（入口改为对话工具） |
| 2026-06-27 | Cognitive Lens：新增 `reshape-service.ts`（整页重塑）+ `apply-signal.ts`；均为读侧，不写 vault/不经 Saga |
| 2026-06-30 | 新增 `page-write.ts`（`validateDeleteTarget` 删除守卫单一真实源 + `deletePageInSubject`/`createPageInSubject`，同步 Saga+embed 回填，供 DELETE 路由 DRY 复用与 `wiki.delete`/`wiki.create` 对话工具复用） |
| 2026-06-30 | `curate-service` 由 triage→confirm→execute 结构化流水线改造为 tool-loop 驱动：`generateTextWithTools('curate')` + `buildCurateToolContext` + `createCurateGuard` 硬护栏；新增 `curate-tools.ts`（worker 侧 ToolContext，读已提交 vault + 写能力经 guard 鉴权后调 page-ops 内核 + emit 事件）；退休 triage/confirm 三套 schema+prompt |
| 2026-06-30 | curate follow-up：auto 模式不再解析 `wiki.create` 工具（按 `seedSet===null` 条件化 `resolve`，省模型试探步数；`guard.canCreate` 仍兜底）；`['index','log']` 保护页常量统一为 `wiki/page-identity::META_PAGE_SLUGS` 单一源（`curate-service`/`page-write`/`lint-deterministic`/`reenrich-enqueue` 不再各持副本）|
| 2026-06-30 | Fix tool-loop（Spec 3）：`fix-service` 阶段2 由逐页 `generateStructuredOutput('fix')` 改为 `generateTextWithTools('fix')` 自驱 `wiki.update`/`wiki.create`；新增 `fix-tools.ts::buildFixToolContext`（读侧同构 curate-tools + 写经 `createFixGuard`+忠实度护栏调 page-ops 内核）；`fix-deterministic` 加 `createFixGuard`、退休关联页提取（`findRelatedPageSlugs`/`mentions`/`MAX_RELATED_PAGES`）；`fix-prompt` 退休逐页 `FixPageSchema` 三件套、新增 agentic prompt；每写一次一 commit |
| 2026-07-01 | reenrich-service 加画像驱动正文补全 supplement 首阶段（`reenrich-supplement` skill + `runPageSupplement` 护栏 + `buildProfileHint` 探针提示 + `deriveMaturityUpdate` 并入正文增长）；流水线三步（supplement→enricher→verify），仅 re-enrich，ingest 不变 |
| 2026-07-06 | T1.8 成熟度信号质量化：`nextMaturity` 新增 `qualityDelta`/`staleSource` 输入，质量优先——`qualityDelta<=0` 时体量信号（callout+正文增长折算）清零，纯长肉不再续命，直接走 saturation；`staleSource=true` 时前置阻断毕业（也不快进间隔，留在当前档）。新增 `page-quality-signal.ts`（IO 层，单页确定性 findings 计数 + 单页 stale 判定，均不跑全库）；`lint-deterministic.ts` 抽出可复用的 `checkStaleSourcesForPage`；`reenrich-service.ts::deriveMaturityUpdate` 改纯函数（qualityDelta/staleSource 由调用方在 handler 里用 `page-quality-signal` 算好传入），quality 分量 = 单页确定性 findings「修复前−修复后」+ 本轮 `ctx.citedSources` 新增证据条数（未接入 verify 结构化"修订计数"，因 apply 只回传最终正文不单独暴露修了几处——用引用证据数作确定性代理，零额外 LLM 调用）；`page_maturity` 表结构不动（质量信号现场重算，无迁移）|
| 2026-07-06 | T1.4 统一保真护栏：`fix-tools.ts`（profile `fix`，floor 0.5→0.8）与 `reshape-service.ts`（profile `reshape`，新增长度 floor 0.8）改调 `wiki/rewrite-fidelity.ts::checkRewriteFidelity`；`fix-deterministic.ts::bodyShrankTooMuch` 退役（收编）；`supplement-guard.ts::checkSupplementFidelity` 收编为薄转发（profile `supplement`），链接规则由「禁止新增」改为「禁止丢失」（preserve）|
| 2026-07-17 | Reshape 从 canonical 保真护栏中移除，整页改走带 `image_generate` 的工具流；生图二进制暂存于请求结果，完整成功后由 API 与 Markdown 原子持久化 |
| 2026-07-17 | Reshape 成功判定收紧：工具流必须产出非空 Markdown；服务解析 Markdown 图片节点，只持久化本次生成且被最终正文实际引用的 rendition 资产，并拒绝未知资产 ID |
| 2026-07-07 | T3.2 Ask AI 未命中 → 待研究队列 + 联网检索：`generateQueryCitations` 二次结构化输出 schema 加 `coverageSufficient`/`suggestedResearchQuestion`（`query-prompt.ts`），不足或空库短路时 best-effort 写入 `research-backlog-repo`；新增只读 `web.search` 工具（`agents/tools/builtin/web-search.ts`，包装 `search/web-search.ts::webSearch`，`sideEffect:'none'`），仅 `isWebSearchConfigured()` 为真时经新导出的 `resolveQueryTools()` 注入 query 工具集（未配置时模型不可见）；`ToolContext` 加可选 `webSearch?`，`query-tools.ts::buildQueryToolContext` 接入；`QUERY_AGENTIC_SYSTEM_PROMPT` 补 web 结果标注纪律（不得与 wiki 引用混淆）|
| 2026-07-07 | 新增 `research-service.ts`（任务类型 `'research'`，T3.1）：缺口/主题→联网研究→候选清单，只发现不写入。三阶段：`generateStructuredOutput('research:queries')` 生成 query → `web-search.ts::webSearch` 逐条搜索 → `generateStructuredOutput('research:triage')` 打分（失败降级为按排名取前 3 未评分）；query/候选去重截断与 triage 纯函数收在 `src/lib/research-plan.ts`。最初的 findings 位置索引和客户端 URL 直提交流程已分别被 Phase 2A 稳定 ID 与 Phase 2C 专用 candidate ID 批准/coordinator 取代 |
| 2026-07-06 | T2.1 ingest finalize 去 LLM 化：`finalizeIngest` 不再调 `ingest-indexer`，改用 `wiki/meta-pages.ts` 纯函数 `renderIndexPage`/`renderLogPage` 确定性渲染 index/log（按 tag 分组+标题排序+`[[slug\|Title]]`；log 保留最近 50 条、新条目在前，解析既有 log 正文 bullet 行还原历史）；`MIN_SKILL_VERSIONS` 去掉 `ingest-indexer` 项，skill 文件已删（`examples/skills/ingest-indexer.md`）；`llm-config.example.json` 去掉 `ingest:indexer` 路由项。索引每页 tags 优先取本次 `ctx.pending` 内容实际写入的 frontmatter，未触碰页沿用 DB 既有 tags。动机：原方案每次 ingest 都要把全 subject 页清单塞进 prompt，页数上几百后单调膨胀直至超上下文窗口且重复付费——目录/日志本质是数据库可确定性派生的数据 |
| 2026-07-07 | Ask AI 内联引用 + 确定性解析：引用生成从"模型二次结构化输出 `generateQueryCitations`"改为"prompt 纪律要求模型正文内联 `[[slug]]` + 流后确定性解析"——新增 `citation-extract.ts::extractCitationsFromAnswer`（`extractWikiLinks` 解析答案 ∩ `accessed.bodies` 已读页，过滤幻觉链接）+ `pickExcerpt`（词重叠定位 + 原文偏移切片，excerpt 恒为页面原文字面子串），零额外 LLM 调用；`streamAgenticQuery`/`runQuery` 流末同步调用。coverage 判定与引用解耦为独立异步小调用：新增 `assessCoverageInBackground(subject, question, answer)`（fire-and-forget，只喂问题+答案，走 `CoverageSchema`/`COVERAGE_SYSTEM_PROMPT`），`false` 时仍走 `recordCoverageGap` 写 backlog；退役 `generateQueryCitations`/`QueryCitationsSchema`/`[unverified]` 前缀机制；`done` 事件不再携带 `coverageSufficient` |
| 2026-07-09 | 新增 `page-write.ts::updatePageInSubject`（校验目标页存在 + 非保护页 `META_PAGE_SLUGS`（终审发现的保护不对称补丁，对齐 `validateDeleteTarget`/fix 的 `createFixGuard`）+ 忠实度护栏 `FIDELITY_PROFILES.fix` + 调 `executePageUpdate`（支持改标题）+ `enqueueEmbedIndex`）；`query-tools.ts::buildQueryToolContext` 接入 `updatePage`（委托上述函数）；`query-service.ts::BASE_QUERY_TOOL_NAMES` 追加 `'wiki.update'`——问答（Ask AI）首次获得改写页面标题+正文的能力；`QUERY_AGENTIC_SYSTEM_PROMPT` 补 "Updating a page" 确认纪律（与 `wiki_delete` 一致，须后续轮确认）|
| 2026-07-10 | 新增 `wiki.patch` 局部更新工具：`page-write.ts::patchPageInSubject`（同 `updatePageInSubject` 的 META 保护 + `enqueueEmbedIndex`，但委托 `wiki/page-ops.ts::executePagePatch`，**不接忠实度护栏**——old_string/new_string 精确唯一替换天然风险面小于整页重写）；`fix-tools.ts::buildFixToolContext` 与 `query-tools.ts::buildQueryToolContext` 均接入 `patchPage`；`query-service.ts::BASE_QUERY_TOOL_NAMES` 追加 `'wiki.patch'`；fix/Ask AI 两侧 prompt 补写作指导：局部改动优先 `wiki.patch`，仅整页重写/改标题才用 `wiki.update` |
| 2026-07-09 | 任务日志可读性改进：`fix-service`/`curate-service` 新增 `fix:agent:start`/`fix:tool`、`curate:agent:start`/`curate:tool` 事件（`generateTextWithTools` 新增 `onToolCall?` 回调，配合新增 `lib/tool-activity.ts::toolActivityLine` 把工具调用渲染成可读一行）；`lint-service` 新增导出 `summarizeFindings`，`lint:semantic:start` 补 `pageCount`/`model`，`lint:semantic:done`/`lint:complete` 补 `bySeverity`/`byType` 分类统计。spec/plan 见 `docs/superpowers/{specs,plans}/2026-07-09-job-log-clarity*` |

---

_生成时间：2026-04-22 00:25:29_
