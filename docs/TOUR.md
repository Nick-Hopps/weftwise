# weftwise 代码导览

> 面向首次熟悉项目的开发者，按数据模型、事务、任务、业务和 UI 顺序阅读。当前行为核对于 2026-09-07；以文件与导出符号定位，不固定源码行号或测试数量。历史 spec/plan 与各模块 Changelog 记录当时决策，现行行为以代码及模块正文为准。

## 1. 全景与运行入口

先读 [AGENTS.md](../AGENTS.md) 的架构决策和 [package.json](../package.json) 的 scripts。`npm run dev:all` 同时启动 Next.js 与 Worker，两者共享 vault 和 SQLite。

Web 负责页面、读接口、同步编辑/审批、应用状态写入、流式 Query/解释卡片以及后台任务入队。Worker 执行 Ingest、Fix、Curate、Research、re-enrich、保存回答、embedding 和生图等 job。两进程的页面写入共用 Saga 与跨进程 vault 锁。

## 2. 领域契约

浏览 [contracts.ts](../src/lib/contracts.ts) 中的 `Subject`、`WikiPage`、`Job`、`ChangesetEntry`、`Changeset`、`HealthSnapshot`、`PendingActionView` 与 `AppSettings`，再看解释卡片、选区锚点、高亮和掌握度契约。

重点理解 `(subjectId, slug)` 页面身份、job 租约与 attempt fencing、changeset 的 `preHead/postHead`、附属资产标记，以及前后端如何共用同一份业务类型。内部 runtime 类型另见 `src/server/agents/types.ts`。

## 3. 数据库与恢复边界

阅读 [db/schema.ts](../src/server/db/schema.ts)、[db/client.ts](../src/server/db/client.ts) 与 [DB 模块说明](../src/server/db/CLAUDE.md)。每个进程持有自己的 SQLite 单例连接，WAL 与事务协调并发。

| 数据 | 真源与恢复方式 |
|------|----------------|
| Wiki 正文、vault 图片、上传原文、来源 sidecar | vault 文件；页面和来源索引可从这些文件重建 |
| 页面、链接、FTS、来源关联 | `wiki/rebuild.ts::rebuildDatabaseFromVault` 重建 |
| 向量索引 | `embed-index` 按当前模型与内容 hash 回填 |
| 会话、设置、读者背景、阅读进度与正文基准、证据、高亮、未并入解释卡片/例图、审批与任务状态 | DB 独立应用数据；不能只靠 vault 恢复 |

`subjects/subject-archive.ts` 的 ZIP 导入导出包含 manifest + wiki/raw/assets/sources，不是完整应用备份，也不携带 git 历史。不要把 `db:rebuild` 或 ZIP 导出当成 SQLite 备份的替代品。

## 4. Wikilink 与页面身份

阅读 [wikilinks.ts](../src/server/wiki/wikilinks.ts) 的 `resolveWikiLinkTarget`、`extractWikiLinks`，以及 [page-identity.ts](../src/server/wiki/page-identity.ts) 的 `parseWikiPath`、`buildWikiPath`、`assertCanonicalPageSlug`、`deriveUniqueSlug`。

`[[Page]]` 默认本 Subject，`[[other-subject:Page]]` 显式跨主题；title resolver 必须按目标 Subject 隔离。`META_PAGE_SLUGS` 只包含 `index`/`log`，Subject `general` 本身可以删除。零 project 时才补默认 general，读路径只选兜底，不补建。

## 5. 页面 Saga 与崩溃恢复

先读 [Wiki 模块说明](../src/server/wiki/CLAUDE.md)，再按 `createChangeset → validateChangeset → applyChangeset` 追踪 [wiki-transaction.ts](../src/server/wiki/wiki-transaction.ts)。

执行路径是：获取 vault 锁、复核 HEAD/写资格、登记 pending operation、写文件、SQLite 索引事务、git commit、最终化 applied。失败按阶段补偿；来源关联 sidecar 的提交后同步失败另行对账，不撤销已成功提交。

[recovery.ts](../src/server/wiki/recovery.ts) 的 `recoverPendingOperation` 不会把 pending 一律回滚：找到 `[cs:<id>]` 提交标记则前滚；无标记且 HEAD 仍为 preHead 才常规回滚；HEAD 已被后续提交推进则告警并保留后续提交。`vault-mutex.ts` 同时提供进程内队列和跨进程文件锁。

页面/随附资产写入走 Saga；Subject 导入/删除、来源清理、reset 使用各自持锁与补偿流程。阅读进度、高亮和未并入的解释卡片由 DB 独立保存。

## 6. 队列与 Worker

阅读 [jobs/CLAUDE.md](../src/server/jobs/CLAUDE.md)、`jobs/queue.ts`、`jobs/worker.ts` 与 [worker-entry.ts](../src/server/worker-entry.ts)。

重点看 `decideClaim`、`isRetryableError`、`decideJobFailureAction`、`runJob`：Ingest 有界并发，非 Ingest 独占；每次 claim 递增 attempt，心跳和终态更新必须匹配本次 attempt。业务事件先于终态状态迁移，CAS 未命中不发布虚假终态事件。

启动时初始化 DB/技能/工具、补零 project 兜底、修复 FTS、回收过期租约、恢复 pending operations、对账 sidecar，再开始轮询。运行数据清理 tick 仍处理事件、操作记录、用量、审批 TTL 和 Research 对账；内容维护 sweep 已退役。当前 job 联合类型和注册列表分别以 contracts 与 worker-entry 为准。

## 7. LLM 路由与流式聚合

阅读 [LLM 模块说明](../src/server/llm/CLAUDE.md)、`llm/task-router.ts`、`provider-registry.ts` 与 `stream-aggregate.ts`。

路由合并为 `defaults < task < call-site override`；skill frontmatter 可覆盖阶段配置。`<pipeline>:<stage>` 是开放命名空间，无 pipeline 前缀回退。内置任务枚举与示例配置应随新增能力同步。

AI SDK 5 底层使用 `streamObject` / `streamText`，一次性结果也先流式调用再聚合。结构化对象用 Zod 校验；Writer 可输出正文文本，由服务端组装 frontmatter/path。工具循环以 `stopWhen: stepCountIs(...)` 限步，组合输出用 `finish` 工具。超时、取消、错误与用量记录在服务端统一处理。

本机 CLI 从 `provider-factory.ts` 进入 `cli-model.ts`，后者把当前可用工具和消息发给隔离的 CLI 子进程。工具调用仍由原 SDK 循环校验和执行，`cli-events.ts` 只解析客户端回复。`cli-run.ts` 按每个终态分别记账，累计返回多轮及重试用量。见 [本机配置](../README.md#复用个人电脑上的-codex-和-claude-code)。

## 8. 检索与评估

界面搜索从 `components/search/command-palette.tsx` 经 `useWikiSearch` 进入 `GET /api/search` 和 `pages-repo.ts::searchWorkspacePages`。每次打开默认显式传 `scope=all`，切回当前主题后按 `subjectId` 限定。标题片段和 FTS 结果按页面身份合并，跳转带目标主题。问答检索仍限当前主题。空输入显式传 `recent=1`，借助 `recentlyReadPages` 按主题和 slug 关联阅读清单。桌面预览缺少命中段落时才请求目标文章的 `view=search-preview`。新标签通过 15 秒内有效的同源 BroadcastChannel 接手定位词，失败仍可打开文章。

阅读 `search/vector-math.ts`、`semantic-search.ts`、`hybrid-retrieval.ts`、`web-search.ts`、`eval-metrics.ts`。

理解 Float32 向量存储、cosine topK、FTS/向量 RRF 合并，以及未配置 embedding 时退化为 FTS。Web Search 设置实时从 `app_settings` 读取，查询与抓取分别通过统一搜索边界。

修改检索算法/参数须附 `npm run eval:retrieval` 的前后 recall@5/10 与 MRR；修改 writer/enricher 的讲解指令须附 `npm run eval:comprehensibility` 同源样本五维评分。指标实现分别在 `search/eval-metrics.ts` 与 `eval/comprehensibility-metrics.ts`。

## 9. Ingest 与 URL 失败恢复

从 `src/app/(app)/_components/ingest-live-view.tsx` 进入实时工作台。`use-ingest-preview.ts` 用目标主题和任务读取 `/api/jobs/[id]/preview`。`ingest:summarized` 报告分块进度，`ingest:planned`、`ingest:outline`、`ingest:section`、`ingest:saved` 驱动快照刷新，`ingest:working` 只表示开始。`ingest:saving` 在提交前发出，已有 `ingest:committing` 在提交后发出。最终按 job 状态切换到正式目录。单 URL 在重新抓取成功后清空旧断点，失败时提示重新抓取。若需要登录，优先显示认证。单 URL 和多源任务记录分块版本摘要，多源复用检查点时按来源取整条复用链的一致版本，原文更新或证据过期后不回显旧摘录。复用核查检查点由 `ingest:reused` 确认。预览按尝试和最新里程碑读取，事件重放不累加完成数，详见[实时采集工作台](specs/2026-12-20-ingest-studio.md)。

阅读 [services/ingest-service.ts](../src/server/services/ingest-service.ts) 的 `buildIngestSteps`、Ingest handler 与 `finalizeIngest`，配合 `ingest-prep.ts` 和 [Sources 模块说明](../src/server/sources/CLAUDE.md)。

流程为：加载来源 → 清洗/切块 → 检查点与预算 → 大文件分块摘要 → Planner → Writer → 可选 Enricher/Verifier → service finalize。Writer 按难点分配讲解预算；deep create 先生成大纲再逐节生成，update 与非 deep 页面保持单发。Verifier 搜索预算复用 `derivePageDepthTier`。

上传文件从 raw 读取；URL 在 Worker 临时抓取，保存有界本地阅读正文与展示元数据，不保存 raw HTML。URL 重抓会清旧 checkpoint，避免混用网页版本。401/403 可补短期加密授权重试。

`source-rollback.ts` 只回滚符合条件的未取到原文 URL 来源；有页面引用/其他在途任务、Research child、仍可自动重试的瞬时错误保留。已回滚来源的人工 retry 用服务端保存的 `originUrl` 重建，再重排任务。孤立来源删除只提交 git 已跟踪的实际落点。

## 10. Runtime、技能与工具治理

阅读 [Agents 模块说明](../src/server/agents/CLAUDE.md)，再看 `runtime/orchestrator.ts::runPipeline`、`agent-loop.ts::runAgentLoop`、`assemble-writer-page.ts` 与 `sectioned-writer.ts`。

Runtime 支持 sequence/map/fanout/verify/supplement；阶段页面经 overlay 与 `ctx.pending` 按 path 暂存，service 最后统一提交。检查点覆盖块摘要、plan、整页与大纲/单节。预算预留在并发派发前执行，避免所有 writer 同时越限。

`skills/builtin-manifest.ts` 是内置技能与历史原版 hash 的来源；用户改版不被自动升级覆盖。`tools/profiles.ts` + `compile.ts` 强制工具 allowlist、sideEffect、Subject、page scope 与 job capability。Query 只有 read/propose；Fix/Curate 才有受 Guard 限制的真实写工具。Ingest Enricher 的图片也先暂存，不任意写盘。

## 11. Ask AI 与批准执行

`ask-ai-floating-panel.tsx` 在悬浮、停靠、收起时保留同一聊天实例。停靠宽 400px，与阅读助手互斥。Zustand 记住各主题最后的会话 ID，`use-chat-draft.ts` 按主题和会话把草稿与引用写入 sessionStorage。首张审批卡或回答结束首次提供会话编号时迁移下一问。被拒的问题和新输入若同时存在，通过切换草稿分别取回，保持各自的摘录。恢复会话并行加载消息和待审批操作，切换时终止旧流，恢复失败可以重试。

`messageReferences` 中的文章或文件由 Web 端在当前主题重新查证。明确的摘录可脱离当前文章，只有仍附加的本页正文选区能提供 `selection` 块坐标。新选段按原始正文指纹校验，失效时保留摘录，需重新选取才能用于配图。来源不会写入页面追问证据。草稿、手动选文和回答 citations 的用途各自独立。

阅读 `services/query-service.ts`、`query-intent.ts`、`query-tools.ts`、`citation-extract.ts`、`pending-action-service.ts` 与 `pending-action-finalizer.ts`。

Query 在 Web 请求中流式执行。结构化意图分类后按可信页面/选区授予工具；页面、移动、历史回滚与工作流命令先生成 PendingAction。批准时重新校验 payload/锚点/HEAD，陈旧预览要求重批；页面类走 Saga，工作流类原子提交 job 与 action 状态。

引用由答案中的页面/URL 与本轮实际读取/搜索记录求交，避免未访问来源进入 citations；覆盖不足另行 best-effort 写 Research backlog。保存回答以 `save-to-wiki` job 执行，重试检查既有 applied operation 避免重复建页。

## 12. Health、Fix、Curate 与 Research

阅读 `services/lint-*`、`finding-identity.ts`、`remediation-router.ts`、`remediation-service.ts`、`remediation-status.ts`，再浏览 fix/curate/research 的 service。

Lint 组合确定性扫描与语义证据校验。finding 身份包含 v1 描述哈希与 v2 结构化证据元组；处置以最新 lint、稳定 ID、CAS 和幂等去重约束。修复的可写范围按实际处置落点定义，不能只按 finding 挂载页。

只有 `fixed` 从旧快照移除，`skipped/failed` 留在列表可重试。Research 从提示词弹窗开始：先为主题生成可编辑简报，不勾联网则简报作 prompt source 直接采集；勾联网才发现候选，用户批准稳定 candidate ID 后 coordinator 逐篇取文（失败可重取、需登录可授权），run 停在 `awaiting-ingest` 等确认，确认后入队一个多源 ingest job，run/delivery/job 与实际写入 provenance 持续对账。Curate 可在 allowedSet 内补链、patch、治理标签、合并/拆分；页面移动由 Ask AI 提案审批触发。

## 13. 阅读、深挖与掌握度

在 Wiki 页从标题下的先修、相关背景或文末的下一篇、关联阅读跳转。路线来自 `reading-path/store.ts`，`connections.ts` 解析相邻页面和明确标注，`footer.ts` 排除重复、元页和失效目标，跨主题链接携带目标主题。打开一道自测题，点击“换个例子练习”会使用解释模型生成新题。揭晓答案后可自评。用 `npm run mastery:report` 查看原题、换题和隔日统计。

阅读 `components/wiki/wiki-reading-view.tsx`、`explain-cards-layer.tsx`、`highlights-layer.tsx`、`quiz-block.tsx`，以及 `services/explain-card-service.ts`、`highlight-service.ts`、`profile/mastery.ts`、`profile/difficulty-io.ts`。

解释卡片正文通过 Web SSE 生成。停止或异常结束保留失败卡，重试重新校验原文锚点并复用同一 ID。整页折叠按主题与页面一次更新，跳过生成中的卡片。追问只传引文和批注，不授予正文编辑能力。例图由 `card-image` job 生成并暂存 DB。并入时重定位块锚点，正文及仍引用的例图一起走 Saga。写入成功后仅删除版本仍然匹配的卡片，期间保存的新稿和例图继续保留。写入失败可核对后重试。

高亮以块锚点 + 可见文本 quote/occurrence 定位，跳过 KaTeX 隐藏 MathML，使用 `Range.getClientRects()` 合成等高覆盖色带。高亮不改正文，也不算学习证据。

从侧栏打开文章后滚动，停留几秒，回看一段再切页。重开会恢复最后位置，侧栏和信息栏仍保留最远进度。查看 `hooks/use-reading-session.ts`、`components/wiki/reading-tracker.ts`、`reading-visit.ts` 和 `server/reading-path/progress.ts`。访问 `/api/reading-progress` 取得当前主题轻量清单和最近三篇未完成文章。单页读取通过 `slug` 选择，`diff=1` 才返回上次确认后的正文差异。冲突返回当前版本，不用旧记录覆盖其他设备。

掌握度从 append-only `page_evidence` 读时派生，不建物化表；Graph 掌握度图层可回溯证据，Dashboard 显示到期复习清单。难度后验只读时组合、不写回 planner 先验。Cognitive Lens/reshape 与定期维护 sweep 已退役；re-enrich 保留手动/对话触发，读者背景只帮助定位难点，正文保持中性。

## 14. API 的三种入口

完整清单见 [App 模块说明](../src/app/CLAUDE.md)。对照 `api/ingest/route.ts`（持久化来源+入队）、`api/pages/[...slug]/route.ts`（同步 Saga）与 `api/explain-cards/route.ts`（Web SSE）理解边界。

写请求先 auth + CSRF；工作区接口用 `middleware/subject.ts::resolveSubjectFromRequest`。当前解析先选 ID（query ID ?? body ID），ID 候选为空才选 slug（query s ?? body slug ?? cookie），所以 body ID 优先于 `?s=`。无候选时 required 返回 400，否则选 general → 第一个 project；未知 ID 返回 404。按路径资源 ID 定位的接口和全局设置接口有各自规则。

设置 `WIKI_API_KEY` 后，受保护 GET 也要求认证。`runtime = 'nodejs'` 是数据库接口的运行环境要求，不代替客户端/服务端 import 边界检查。

## 15. 客户端状态与请求

阅读 `stores/ui-store.ts` 的 `UI_STORE_VERSION`、`migratePersisted`、`setCurrentSubject` 与 partialize；以及 `lib/api-fetch.ts`、`hooks/use-switch-subject.ts`、`components/subjects/page-subject-sync.tsx`。

UI 状态放 Zustand，当前 persist v9。全局设置/读者背景由服务器保存，不镜像进 store。`useApiFetch` 为适用的 GET 自动添加 Subject，写请求由调用方显式提供作用域。页面自报的 Subject 用来同步 store/cookie 与记忆路径，切换过程必须避免旧页面 effect 把新选择写回。

`hooks/use-job-stream.ts` 消费持久化 SSE；服务端按 `Last-Event-Id` 对应 rowid 续播。解释卡片与高亮分别由 `use-explain-cards`、`use-highlights` 管理。

## 16. 布局与工作台

阅读 [Components 模块说明](../src/components/CLAUDE.md)，再看 `layout/shell.tsx`、`ask-ai-floating-panel.tsx`、`context-panel-context-tab.tsx` 和各工作台组件。

首页用 `getSubjectGraph` 获取当前主题页面与有向边。`dashboard/exploration.ts` 选取相邻页面最多的起点。`explorer.tsx` 提供局部图、关联列表和前一步，打开全图才载入 Cytoscape。窄屏预览移到图下。首页和侧栏用 `use-reading-list.ts` 共享主题进度，首页首屏可用服务端记录。完整图谱的 `GraphNavigator` 按节点 slug 定位，图例和证据位于绘图区外。结构色取关联页中最常见的三个首标签，掌握度只用原有证据。

桌面布局由 `layout/workspace-layout.ts` 根据窗口、阅读模式、来源对照和本机偏好推导。普通模式在 1440px 起默认停靠右栏，1280–1439px 默认只显示左栏，1024–1279px 按需从右侧打开抽屉。阅读模式收起左栏，专注模式隐藏两栏及目录。Esc 优先退出浮层和来源对照，再退出临时布局。左栏收起时，主题和搜索入口移到内容工具栏。窄于 1024px 继续使用手机抽屉。

侧栏宽度分别记忆，拖动分隔线或聚焦后按左右方向键调整，Home / End 到达当前边界，双击恢复单侧默认宽度。设置 → 通用 → 恢复默认布局重置本机左右栏。应用主题、字号与阅读记录保持不变。

阅读布局由导航、正文与阅读助手组成。`layout/reading-dock.tsx` 把同一套目录、进度和页面动作接到右栏、抽屉及桌面工具栏。普通视图跟踪主滚动区，来源对照单独跟踪正文列。顶部和助手底部显示本次滚动到的正文比例，文末导航不计入分母。侧栏状态独立持久化，信息栏显示最远进度。单栏正文淡入时保持位置不变。浏览器历史额外保存距段首 48px 以内的留白，匹配不到原段落时退到章节或比例。短文在入场结束后复测。

正文偏好通过全局设置注入根属性和 CSS 变量。阅读页显式传入 `interactive`，`lib/reading-media.ts` 在 KaTeX 处理前保留代码、公式、表格的块锚点。双链预览使用 `view=preview`，仅返回索引摘要等字段。阅读助手的出入链可能来自其他主题，`useSubjectDirectory` 用来源主题 ID 查找名称和跳转所需的 slug。`wiki/source-comparison.tsx` 负责分栏、调宽、文件滚动位置及缩放。选文定位限定在本地可见文本，`source-position.ts` 验证唯一匹配后创建 DOM Range。HTML 和 PDF 沿用独立预览。正文选区/空白双击触发问答，Graph 显示结构或掌握度。解释卡并入前核对所见版本，写入期间有新稿时旧版已进正文，新版与卡片例图仍保留。Subjects 支持创建、切换、删除和 ZIP 迁移，Tags/Health/History 复用工作台布局，Settings 汇集全局参数、读者背景、Web Search、模型和用量。Models 通过 `/api/settings/models` 检查本机 CLI、管理独立 Codex 授权和编辑文本路由。账号由 CLI 管理，路由以项目目录的 `llm-config.json` 为准。专用凭据目录必须与 vault 分离。修改默认文本模型会固定原有生图选择，向量和图片任务只读。

### 设置、快捷键与任务

打开设置，输入「行距」后快速调整并刷新文章。`layout/use-reading-preferences.ts` 合并连续修改，`lib/workspace-settings.ts` 读取工作台的脱敏视图，根布局读取同一份服务端排版。切到另一个浏览器时能读到相同正文设置。`lib/device-appearance.ts` 负责首帧配色与减少动效，`DeviceAppearance` 继续监听系统配色。`lib/workspace-shortcuts.ts` 提供速查、提示和按键匹配，`layout/use-workspace-shortcuts.ts` 统一处理导航。编辑器在本地处理保存。

从顶栏打开 `/tasks`，对照 `shared/global-job-tracker.tsx` 和 `server/db/repos/task-center-repo.ts`。首页和菜单共用摘要，首批列表与摘要状态冲突时补查一次。历史可搜索中英界面中的任务类型。排队任务在执行前不占 SSE，详情与日志共用 `format=history` 流，按批取回保留期内的所有记录。研究结果按本次取文实际状态分别统计。旧事件可能先回放上次失败，再出现重试。`tasks/task-detail.tsx` 只在服务端发出 `final` 时确认本次结果。后台按七天保留期清理旧事件。`server/jobs/transition.ts` 让 Worker 的状态改变与事件对读取方同时可见，取消审批回滚时也一起撤回。任务 ID 可以跨主题定位，打开文章前还要按任务的主题核对页面目录。登录恢复必须同时匹配任务主题和最新登录请求的事件 ID。

### 编辑和管理

从文章工具栏进入编辑，观察 `wiki/reading-tracker.ts` 与 `wiki/editor-state.ts` 的一次性位置交接。用两个标签打开同一文件，在一个标签保存后再提交另一个。编辑基准覆盖含文件头的完整内容。查看 `wiki/editor-version.ts`、页面 PUT 和 Saga 锁内的 `assertBaseVersion`。409 不产生写操作。前端对照本地与远端，非重叠改动可以合并后检查。已写入的 `raw` 才是保存期间新增输入的下一次基准。

从「管理主题」改图标后观察切换菜单、内容工具栏、全局搜索和采集目标。主题外观写在 `subject_appearance`，归档随 manifest 往返。新建采集的 `ingest-input.ts` 只负责类型提示，归档 ID 随显式提交发送。最近列表从 `GET /api/ingest` 读取，详情复用任务 SSE 和结果目录。

打开 `/history` 的两个视图。版本记录可查短提交号、只看改动或查看完整 diff，回滚走原有确认。阅读记录从 `useReadingList` 和当前目录取交集。继续阅读保留未读完文章的位置。再打开 `/tags`、`/sources` 和 `/health`，用方向键移动，缩小窗口，在详情抽屉按 Esc。共用组件是 `ui/management-browser.tsx`，窄屏打开前不挂载详情。标签治理仍需批准。来源详情沿用原文对照的读取上限。体检把本次检查里已移出的条目单独保存在 `handledFindings`，只读查看，过滤后的未解决条目决定批量操作范围。

## 17. 跟踪与验证

沿以下链路核对模块边界：

1. Ingest：来源/入队 → claim/租约 → Planner/Writer/增益/核查 → pending → finalize → Saga → embedding → job 终态 → SSE。
2. 对话写入：意图分类 → read/propose 工具 → 持久化预览 → 用户批准 → 重算并复核 HEAD → Saga 或原子工作流调度。
3. 解释卡片：选区锚点 → SSE 文本 → 可选例图 job → 编辑/确认并入 → 页面与资产 Saga → 有条件地删除已确认的卡片版本。
4. 高亮：可见文本选区 → 单块锚点 → DB 标记 → DOM Range → 几何覆盖层；不经过 LLM、job 或 vault 写入。

从各模块 `__tests__/` 查看边界用例。与其记住测试数量，更应保留本轮实际运行的命令、输出与退出码：

```bash
npm test
npm run test:report
npm run lint
npm run build
```

检索和讲解质量变更另跑对应 eval。`npm run db:rebuild` 会修改数据，仅在需要恢复内容索引时使用；先停止并发写入并保留一致性备份。若有阅读记录的主题目录缺失或尚有未完成的维护，先检查挂载并完成恢复。恢复边界见第 3 步。
