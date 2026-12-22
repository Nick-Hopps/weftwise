[根目录](../../CLAUDE.md) > [src](../) > **app**

# `src/app/` — Next.js App Router

## 模块职责

承载整个应用的路由层与 HTTP 接口层。包括两部分：

1. **页面路由**（`(app)/` 路由组）— 基于 Shell 布局的用户界面。
2. **API 路由**（`api/`）— Next.js Route Handlers，对外暴露 REST 接口。后台任务先入队交给独立 worker；同步编辑、审批执行、应用状态写入由 Web 调服务层完成，Query 与解释卡片正文在 Web 内流式生成。

## 入口与启动

| 文件 | 作用 |
|------|------|
| `layout.tsx`（根） | 服务端首屏注入阅读字体、字号、行距和正文宽度。内联初始化本机配色与减少动效，然后由 Providers 接手 |
| `icon.svg`、`apple-icon.png`、`opengraph-image.png` | 自适应双带 w、Apple 主屏幕图标及中英文分享卡片，由 Next.js 自动声明 |
| `(app)/layout.tsx` | 带 `Shell` + `ErrorBoundary` 的主应用布局 |
| `(app)/loading.tsx` | (app) 段导航过渡态：复用 `PageSkeleton`，切换 subject / 页面时 RSC 往返期间显示骨架屏，而非原地保留旧页与已切换的侧栏并存。Next 15 的 `router.refresh()` 在 reducer 内等数据再写 cache，**不会**触发它；Next 16 segment-cache 路由器把 refresh 改成 pending，升级后 `page-editor` / `revert-button` / `subject-dialog` / `wiki-reading-view` 里的 `router.refresh()` 会整页闪骨架，需重新评估 |
| `(app)/page.tsx` | 探索首页。当前主题的真实名称、文章、有效有向关联和来源数。按 `listProgress` 和有效页面给出最多三篇未读完文章及阅读记录，另有局部图、到期复习、最近四篇更新。首页和空主题都用 `PageSubjectSync` 同步主题。空主题显示首份采集和跨主题搜索 |
| `(app)/wiki/[...slug]/page.tsx` | 动态 wiki 页面与同主题学习关系（SSR）：`locatePage` 统一定位（`generateMetadata` 与页面共用）——`?s=<slug>` 优先于 cookie；当前 subject 缺页时依次：alias 永久重定向 → **`?s=` 未显式生效且恰有一个其他 subject 拥有该 slug 则直接渲染那一页**（`server/wiki/page-subject-fallback.ts`；cookie 只反映最后一次切换，历史里无 `?s=` 的 URL 切换后都会失效，Back / 刷新不该落到提示页）→ 多 subject 同名（`index`/`log`）渲染「位于另一个主题」提示 → 404。正常渲染分支挂 `PageSubjectSync` 自报 subject，客户端 store / cookie / 记忆页跟随。普通文章下发最终主题 ID、正文版本和文末导航。`resume=1` 为侧栏续读意图，别名跳转也保留，系统页不接入阅读记录。spec 见 `docs/specs/2026-09-03-page-declared-subject.md` |
| `globals.css` 的导航断点 | 高度不超过 540px 或手机高度不超过 700px 时，整栏滚动，避免文章区被来源挤占。 |
| `(app)/tasks/page.tsx` | 跨主题任务中心。`?task=<id>` 精确打开记录，窄屏展开抽屉。目标缺失时说明并提供返回全部任务入口 |
| `(app)/ingest/page.tsx` | 自动识别入口与文件、文本、URL、研究主题共用工作台。按工作主题暂存草稿，最近记录跟随归档目标，`?task=<id>` 可恢复详情 |
| `(app)/sources/page.tsx` | 来源目录按格式与关键词过滤。点击查看预览、关联和原文入口。未引用来源可重采或确认删除 |
| `(app)/sources/[id]/page.tsx` | 来源原文，标题换行，Markdown 与纯文本使用纸面阅读样式 |
| `(app)/subjects/page.tsx` | 书架或列表按名称、描述、slug 搜索。打开主题、设置图标与颜色、导入导出及管理删除。视图仅本机保存 |
| `(app)/health/page.tsx` | 🆕 知识库体检工作台：触发 lint（当前 subject / 全量）+ 摘要带 + 类型筛选 + 按严重度分组的紧凑 findings 列表 + 逐条/批量处置（页面底部含 Research backlog；「自定义研究」入口已于 2026-09-17 迁到采集页）|
| `(app)/history/page.tsx` | 版本历史与阅读记录。当前主题操作按新到旧，支持检索、摘要、完整差异与确认回滚。阅读记录只列仍存在的知识页 |
| `(app)/wiki/edit/[...slug]/page.tsx` | 校对 URL 中明确的目标主题，按主题与规范 slug 读取完整文件。源码、分屏、预览共用草稿和版本，保存成功且没有新输入才返回读页 |
| `(app)/tags/page.tsx` | 标签工作台：当前 Subject 标签覆盖统计、可搜索/排序目录和 Review 治理（Rename/Merge/Delete 服务端预览审批）|
| `(app)/tags/[tag]/page.tsx` | 标签组合浏览：页面摘要列表、相关标签叠加、AND/OR、搜索与排序 |
| `motion.css` | 路由内容、图谱、弹窗、抽屉、侧栏、标签页和按钮的过渡。单栏阅读页只淡入，两侧拖动禁用宽度过渡，复用 110、180、220 毫秒令牌，跟随系统动效偏好 |
| `globals.css` | Tailwind、雾白导航和暖墨纸面令牌。检查器停靠时目录采用紧凑形式，专注模式暂时隐藏目录。图谱按容器宽度排布，纸面、标签孔和当前位置书签由 CSS 绘制 |

## 对外接口 —— `src/app/api/*`

| 路由 | 方法 | 说明 |
|------|------|------|
| `/api/subjects` | GET / POST | 按名称列出主题，含 `icon`、`color`、非 meta 页面数及来源数。创建接受 `{slug, name, description?, augmentationLevel?, icon?, color?}`，同一次提交，无效标识 400，slug 冲突 409 |
| `/api/subjects/[id]` | GET / PATCH / DELETE | 详情及计数 / 更新名称、描述、增强级别与标识（带 `name` 时经 Saga 同步 index/log 元页面标题，响应附 `metaPagesSynced`，失败为 `false` 但不回滚改名）/ 删除（级联清理 DB+vault；有 active job / 有入站跨主题引用 → 409；**`general` 与当前 active 都可删**）。删完为零时仍在 vault 锁内经 `ensureDefaultSubject()` 补一个空 `general`，响应体附 `replacement`（仅新建时才有）供前端切换 |
| `/api/sources` | GET | 无 `slug` 时返回左侧 Sources 轻量列表：任何 Source 优先使用已持久化的展示元数据（`readSourcePresentation`）——URL Source 由 worker 抓取写回，Ingest 联网核查导入的网页快照在 finalize 写入；缺失时 URL Source 回退 hostname，普通文件回退 filename；带 `slug` 时返回页面 Sources 分栏文档 DTO，URL Source 同时携带有界本地阅读正文与截断状态 |
| `/api/usage` | GET | app 级 LLM 用量统计；`window=7d\|30d\|all` 控制时间范围，可选 `subjectId` 精确筛选项目；未知项目返回 400，缺省项目包含历史/全局未归因记录 |
| `/api/ingest` | GET | 显式主题的最近六条采集摘要，另含在途、可续传和待授权的较早任务。只返回 `IngestTask`，取消单独标记。选中后才请求单任务事件与结果，登录挑战失效后清空旧事件并重新获取 |
| `/api/ingest` | POST | JSON `{ prompt, topic, findingIds?, lintJobId? }` 提示词分支：简报作 `prompt` 类 source 入队单源 ingest job（带 finding 时服务端规范化 `remediationContext`，lint 过期 409）；普通文件 multipart 的 file 或 JSON 的 text + filename 按主题保存版本，返回 jobId、sourceId 和实际 filename。在途复用返回 202，已收录复用返回 200，均含 reused 和 status。force=true 可显式重新采集已完成的版本；或 JSON `{ urls: string[], subjectId }` 批量 URL（≤20），只持久化规范化网页链接与 source sidecar，不下载 raw HTML；每 URL 独立 ingest job，worker 执行时临时抓取并解析；202 部分成功 `{ results: [{url, jobId?, sourceId?, error?}], subjectId, subjectSlug }` 或 422 全失败 `{ error, results }` |
| `/api/query` | POST | Chat 流式问答：每轮先由统一结构化 LLM 分类 `read/propose/direct-reenrich/image-insert/reset-*` 与可选页面目标，服务端再按可信 page/selection/context 收窄能力；可选 `messageReferences` 按条绑定本主题文章或来源，服务端复核后补标题。流式提问和一次性提问的 `selection.sourceVersion` 与真实正文不符时在模型调用前返回 409 和 `SELECTION_CHANGED`。明确单页 re-enrich 直接创建 PendingAction，canonical 选区配图才进入独立 `image-insert` mode，工具面仅为只读工具加 `wiki.image.insert`。重置请求以 `reset-confirmation` SSE 进入二次确认，后续 body 用 `intentContext:'reset-confirmation'` 复用同一分类入口；确认后前端仍调用受鉴权/CSRF/Subject 守卫的 `/api/reset`。分类失败时普通请求回退 read、重置确认回退 unclear。三种 Query mode 均可跨 Subject 只读、读取 active Subject History 与脱敏 workflow status；也支持两种 subject-scoped `save-to-wiki` 入队模式，Route 不直接写 vault |
| `/api/pending-actions` | GET | 按 `conversationId` 列出当前 subject 审批操作，供聊天刷新恢复；会话不存在/跨 subject 统一 404 |
| `/api/pending-actions/[id]/approve` | POST | 批准服务端持久化的预览；忽略客户端 operation/payload（唯一例外：研究卡的 `payloadOverride: { brief, webSearch }`，服务端重算 hash 落回记录后重规划），重新规划后执行页面/move/History Saga，或原子 start/cancel workflow job；选区配图批准时重新验证 canonical 块锚点并启动 `image-insert`，批准前零生图；陈旧预览 409 返回刷新 action |
| `/api/pending-actions/[id]/reject` | POST | 拒绝仍为 pending 的审批操作；幂等边界与 subject 隔离由 service/repo 状态机保证 |
| `/api/tag-actions` | GET / POST | Tags 工作台审批恢复 / 创建批量治理预览；POST 接受 `{ action:'rename'|'merge'|'delete', sourceTag, targetTag?, subjectId }`，只持久化无 conversation 的 `tag-batch` PendingAction，不直接写 Vault |
| `/api/lint` | POST | 入队 `lint` 任务；默认 subject-scoped 发现，`{ allSubjects: true }` 显式全量发现；只有这一种模式，Health 处置终态不入队 lint（修后判定走 postcondition 投影）；返回 `jobId`（subject 版附 `subjectId + subjectSlug`，全量版附 `scope`）|
| `/api/lint/latest` | GET | 最近一次 completed lint 的 `HealthSnapshot`。未解决项保留真实状态和动作。`handledFindings` 可选，只有本次已移出且可追溯的条目才有只读明细。近期计数另算。已失效孤儿来源按当前关系排除。`?allSubjects=1` 使用全库只读快照 |
| `/api/health/remediations` | POST | Phase 2A 统一处置入口：`{ subjectId, lintJobId, findingIds, action:'fix'\|'curate'\|'re-ingest' }`；服务端重新校验当前 subject 最新 lint、稳定 ID 与 router action，原子去重后委托既有 workflow；202 返回 `{ jobIds, deduplicated }`（长度恒为 1）。`action:'research'` 自 2026-09-07 起 400 `research-uses-brief-flow`——研究改走 `/api/research/brief` → 弹窗确认 → `/api/research` 或 `/api/ingest` |
| `/api/curate` | POST | 校验 `{ subjectId }` 后入队 `curate` 任务（对当前 subject 全量页面做 agent 策展：tool-loop 自驱 `wiki.merge/split/delete/create`，`createCurateGuard` 硬护栏 caps 各≤5）；返回 202 + `{ jobId }` |
| `/api/fix` | POST | 入队 `fix` 任务修复当前 subject lint findings（确定性+LLM 两阶段）；返回 202 + `{ jobId }` |
| `/api/research/brief` | POST | 同步为主题生成可编辑的研究提示词：`{ topics }`（1–10 条）或 `{ findingIds, lintJobId }`（复用 finding scope，409 stale）→ `{ briefs }`；不入队不落库；LLM 失败 502 `brief-generation-failed` |
| `/api/research-runs/[id]/refetch` | POST | awaiting-ingest 阶段重取 failed/auth-required 候选：`{ subjectId, candidateIds, expectedVersion, credentials? }`；凭据只能配一条 auth-required 候选（grant 绑定新 coordinator 与该 source）→ 202 `{ run, coordinatorJobId }` |
| `/api/research-runs/[id]/ingest` | POST | 用户确认后把所选 `fetched` 候选交给**一个**多源 ingest job：`{ subjectId, candidateIds, expectedVersion, idempotencyKey }` → 202 `{ run, ingestJobId, replayed }`；未选的 fetched 置 skipped |
| `/api/research` | POST | 入队 `research` 任务（缺口/薄页/主题→联网研究候选快照，只发现不写入）；body 二选一 `{ findingIds, lintJobId, subjectId }` 或 `{ topic, subjectId }`；完成后持久化 run/candidate/finding evidence，job result 只用 `runId` 定位；旧 `gapIds` 400，web search 未配置 422；body 可选 `brief`（≤4000 字，用户确认的提示词，喷给 query/triage） |
| `/api/research-runs/[id]` | GET | 按 required subject 读取脱敏 `ResearchRunView`；包含稳定 candidate ID、批准、逐 candidate delivery lineage 与逐 finding 验证结果，跨 subject/不存在统一 404 |
| `/api/research-runs/[id]/approve` | POST | 只接受 `{ candidateIds, expectedVersion, idempotencyKey, subjectId }`；candidate ID 必须为稳定 64 位 hex，服务端回读 URL 快照；原子 CAS 批准并创建唯一 `research-import` coordinator，首次 202、幂等 replay 200 |
| `/api/research-runs/[id]/reselect` | POST | 导入阶段失败且尚未 verification 的 run 可携带 `{ expectedVersion, subjectId }` 回到候选选择；事务内归档失败审批/delivery、解冻原候选并 CAS 回 `awaiting-approval`，不重新搜索或接受客户端 URL |
| `/api/research-runs/[id]/dismiss` | POST | 显式忽略仍为 awaiting-approval 的 run；普通 UI 关闭不会调用；写请求要求 auth + CSRF + required subject |
| `/api/research-backlog` | GET | 🆕 T3.2：列出当前 subject 待研究问题队列（`?status=open\|researched\|dismissed` 过滤，缺省返回全部） |
| `/api/research-backlog/[id]` | PATCH | 🆕 T3.2：更新一条待研究问题状态（`{ status, researchJobId? }`）；跨 subject/不存在 → 404 |
| `/api/sources/[id]/reingest` | POST | 🆕 孤儿 source 重摄入：有可续传 failed job → requeue（checkpoint 续传）；查无 job/completed/cancelled → 新建 ingest job；已被页面引用 409 `already-referenced`、在途 409 `in-flight`；source 本身已被删（`id` 查无）404 |
| `/api/sources/[id]` | GET | 显式主题下单个来源的有界预览、关联页面、零引用标记与在途任务 ID。跨主题返回 404，响应禁止缓存 |
| `/api/sources/[id]` | DELETE | 🆕 删除孤儿 source（零关联守卫 409 `already-referenced`；同源查询 active 优先，故即使存在更新 terminal，只要任意旧 pending/running 仍返回 409 `in-flight`）：vault 锁内先取候选落点的 git 已跟踪子集（URL 型 source 从不写 raw 文件，`git add` 遇未跟踪 pathspec 会整体 fatal）→ 删 raw 文件+sidecar（best-effort）→ 删 sources 行 → 有跟踪落点才 git commit `[subject:<slug>]` |
| `/api/jobs/[id]/retry` | POST | ingest workbench 通用重试：普通 failed Ingest 直接 requeue；source 已被**采集失败回滚**（`result_json.error.sourceRolledBack`）时凭 `params.originUrl` 重建 URL source 行再原子重排（Research child 不走此路）；携带服务端 `researchProvenance` 的 Research child 经 run/delivery/job 原子状态机恢复同一 job 与 checkpoint；cancelled、source 已删除、provenance 损坏或已进入 verification 均 409 |
| `/api/jobs/[id]/url-auth` | POST | failed URL Ingest 的 401/403 恢复入口：校验任务自身 Subject 及请求体 `challengeId` 与最新 `ingest:auth-required` 事件 ID，缺少、失效、被取消或替换时返回 409，创建 job/source/origin 绑定的短期加密 grant；普通 Ingest 以 grant ID 原子重排，Research child 则经 provenance 原语同步恢复同一 job/delivery/run |
| `/api/history` | GET | 列出当前 subject 操作时间线（rowid DESC，类型/受影响页/时间，status=applied 或 reverted） |
| `/api/history/[id]/diff` | GET | 单次操作的 unified diff（从 preHead → postHead）；404 未知/跨 subject |
| `/api/history/[id]/revert` | POST | 回滚操作（前向 Saga 还原：复用 `services/history-tools` 从 preHead 重建 inverse changeset、锁内核对当前 HEAD、apply、commit）；requireAuth+requireCsrf+resolveSubject；404 未知/跨 subject，409 已回滚，422 校验失败 |
| `/api/jobs` | GET | 保留旧任务列表。`view=overview` 提供在途、最近和需登录摘要。`view=tracked` 分批补查至多 40 个已知 ID。`view=center` 支持 `status`、`q`（含中英文任务名称）、`subjectId`、`before` 游标与 `selected` 定位，显式主题走统一解析，摘要不含原始参数、完整结果或错误详情 |
| `/api/jobs/[id]/preview` | GET | 登录和目标主题校验。按 slug 选篇，sources=1 附已保存的摘录，asset 按文章取临时 WebP，directory=1 只返回已完成任务的有效 slug。私有、禁止缓存，取消后不可访问 |
| `/api/jobs/[id]` | GET | 取单个任务详情 |
| `/api/jobs/[id]/events` | GET (SSE) | 默认使用命名事件。`format=history` 按批返回完整历史，每批至多 100 条。`Last-Event-Id` 优先于 `lastEventId` 查询参数，按上一批最后一条真实 ID 续播 |
| `/api/pages` | GET | 列出当前 subject 的 wiki 页面：内容页按主题学习路线清单（`reading-path/store` + `sortByReadingPath`）排列、不在清单的按标题追加，meta 页（index/log）排在最后（此前文档写「排除 meta」与实现不符，实现一直是全量返回） |
| `/api/pages/[...slug]` | GET | 默认含 frontmatter、正文、raw、links、backlinks 与去重的 outgoing。预览用 `view=preview`，仅返回标题、主题名、摘要、至多两个标签和去重的相邻页数，不读 vault。`view=edit` 返回 `EditorSnapshot`（主题、slug、标题、完整原文、版本及可选旧路径 `previousSlugs`），禁止缓存。搜索专用 `view=search-preview` 仅读取目标页并返回 subjectId、slug、短标题和短摘录，禁止缓存。保留别名跳转和 404 的 otherSubjects |
| `/api/pages/[...slug]` | DELETE | 删除单个页面；DRY 复用 `services/page-write.ts::validateDeleteTarget`（守卫：`index`/`log` 系统页及 meta-tag 页禁删，404 不存在）+ `executePageDelete`（Saga 事务 + embed 回填 enqueue）；响应附 `brokenBacklinks: number`（原来指向被删页的同-subject 链接数，供调用方提示用户清理）|
| `/api/pages/[...slug]` | PUT | `{subjectId,content,baseVersion,refreshReferences?}`。缺少基准返回 428，正文或需要同步的引用页冲突返回 409 及 `latest`，目标已删除返回 404。标题变化默认同步本主题内引用旧标题的其他文章。Saga 成功后返回归一原文、版本及 `referencesUpdated`，slug 保持不变 |
| `/api/assets/[...path]` | GET | 读取 enrich 生成的 subject-scoped PNG/JPEG/WebP 图片；只允许 `assets/<subject>/<filename>` 安全路径 |
| `/api/search` | GET | 已鉴权的页面搜索。`q` 为查询词，默认仅当前主题。界面初始显式传 `scope=all`，可切为 `scope=current`。传入的当前主题仍需解析成功。标题片段与全文结果按页面身份去重，最多 50 项，附 `subjectSlug`、`subjectName` 和 `appearance`。留空且 `recent=1` 才返回范围内最近阅读的 12 篇及最远进度。两种响应均不缓存 |
| `/api/graph` | GET | `getSubjectGraph` 只读当前主题。`linkCount` 为有效入链数。节点带最多 360 字的摘要和前两个标签。剔除元页面、自环、跨主题和缺失页面，按有向边去重 |
| `/api/conversations` | GET | 🆕 列出当前 subject 会话（`updated_at DESC, rowid DESC`）|
| `/api/conversations/[id]` | GET / PATCH / DELETE | 🆕 读单个会话含 messages / 重命名（仅 title）/ 删除（跨 subject→404，PATCH 空 title→400）|
| `/api/query` | POST | 默认流式分支扩展：body 加 `conversationId?`（无/跨 subject 静默当新会话防泄漏）与 `messageReferences?`（最多 40 条，按条指定 `pageSlug` 或 `sourceId`，省略时沿用请求级 `pageSlug`。服务端在本主题核对并补标题，失效返回 400 和 `REFERENCE_UNAVAILABLE`，文件不记页面追问证据）→ 载末 8 条历史注入 prompt → 仅在 SDK finish 后落库 role-aware 消息证据 → done 回传 `{subjectId, conversationId}`；save-as-page/save-to-wiki 模式不持久化 |
| `/api/evidence` | POST | 追加一条逐页掌握度证据；`requireAuth` + `requireCsrf` + `resolveSubjectFromRequest(required)`；body `{ slug, kind, anchor?, strength?, detail? }`。**写前用 `getPageBySlug` 校验 slug 在该 subject 内存在，不存在 404 不落行**（否则陈旧客户端会持续累积指向幽灵页的证据，生命周期闭合兜不住从未存在过的 slug） |
| `/api/mastery` | GET | **无参**：全量 `slug → MasteryVerdictLite`（**不含 `recent`**，否则响应体随使用量线性膨胀）；**带 `slug`**：单页完整 `MasteryVerdict` 含 `recent`，供审计面；**带 `due=1`**：复习清单 `{ entries, total, limit }`——`mastered` 且已过 `dueAt` 的页按 `dueAt` 升序、上限 20（已失效回落 `exposed` 的**不含**，否则清单会单调膨胀成清不完的待办）。三条分支共用同一份 meta 页排除口径（同 `/api/graph`）与同一个 `deriveMastery`；空库返回空，下游按全 `unknown` 处理（冷启动零回归） |
| `/api/settings/models` | GET / PUT / POST | 全局、本机使用。读取脱敏模型视图，按 revision 写单行，POST 管理 status/start/poll/cancel/logout。取消等待终态，写锁忙返回 423，版本冲突返回 409。写入仅接受同源 JSON，认证链接禁止缓存 |
| `/api/settings` | GET / PUT | 全局设置。工作台用 `?view=workspace`，返回 `webSearchConfigured` 并省略密钥。默认视图兼容旧客户端。PUT 仅写提交字段，全部校验后在同一事务提交。阅读配置含 `readingFont`、`bodyFontSize`、`readingLineHeight`、`readingWidth` |
| `/api/profile` | GET / PUT | 读取/更新本地用户读者背景与引导状态 |
| `/api/quiz-variant` | POST | 登录、CSRF、显式主题校验。按当前页顶层测验块范围与指纹确认原题，用 `explain:card` 返回临时题与参考答案，无文章写入或自动判分。 |
| `/api/explain-cards` | GET / POST / PATCH | 按主题与 pageSlug 列表或整页折叠。POST 只接受 `selection` 或 `retryCardId` 其一，选区沿用渲染正文的 `sourceVersion`，SSE 仅在 SDK 正常 stop 且正文非空时完成。取消 HTTP 或 reader 会中止生成并保留失败卡 |
| `/api/explain-cards/[id]` | PATCH / DELETE | 按 ID 编辑、折叠、单独结束超时生成或删除。修改正文必须传 `base` 校验原页、状态和内容，旧标签页未提供基准时也返回 409，结束需传 `releaseGeneration`。冲突返回 409，删除后返回 404 |
| `/api/explain-cards/[id]/merge` | POST | 必填 `base.pageSlug`、`base.contentMd`。确认版本已变化或无基准返回 409。正文与引用例图同一 Saga 入 vault，成功后仅删除匹配版本，`cardRetained` 表示卡片仍在或清理未确认 |
| `/api/card-assets/[id]` | GET | 读取 DB 中未并入正文的卡片例图 |
| `/api/reading-progress` | GET / POST | 必选主题，响应禁止缓存。GET 不带 slug 返回轻量 `items` 和最多三条 `continuing`，带 slug 读取单篇，额外 `diff=1` 才对比已确认正文。POST 经鉴权与 CSRF，接受 `{subjectId, write}` 中的 `save` 或 `acknowledge`。400 为参数错误，404 为无对应文章，正文或记录版本冲突返回 409 和当前详情。只写独立 DB 数据，重置同步清理 |
| `/api/highlights` | GET / POST | 按 pageSlug 列出高亮或创建单块选区高亮，创建时校验传入的原始正文指纹。DB 主存，不写正文/证据、不入队 |
| `/api/highlights/[id]` | PATCH / DELETE | 修改颜色或删除高亮 |
| `/api/subjects/[id]/export` | GET | 持 vault 锁导出带主题标识的 manifest 和 wiki/raw/assets/sources/reading-path ZIP，不含独立 DB 应用数据与 git 历史 |
| `/api/subjects/import` | POST | multipart `file` + 可选 `slug`，导入为新 Subject；201 成功、409 slug 冲突、413 超过 200MB |
| `/api/sources/[id]/raw` | GET | 读取原始来源；HTML 响应带沙箱限制，URL 引用无 raw HTML 文件 |
| `/api/research-runs/[id]/retry` | POST | 通过 Research 专用状态机重试失败导入，校验 run 版本与 Subject |
| `/api/jobs/[id]/cancel` | POST | 协作式取消任务并在同一事务内写入终态事件，提交后同步触发 Research provenance 对账 |
| `/api/session` | POST | 使用 `WIKI_API_KEY` 换取 HttpOnly `wiki_session` cookie |
| `/api/reset` | POST | **危险**操作：默认全量重置（保留 general 不删；general 已被用户删掉时先经 `ensureGeneralSubject()` 补回，否则 vault staging marker 会空指针）；带 `subjectId` 时仅删该 subject 的 SQLite 行 + vault 子目录；两种模式都按外键顺序清理 Research provenance 五表（需 auth + CSRF） |

### `POST /api/health/remediations` 错误契约

- `400`：`invalid-json`、`invalid-body`、`invalid-lint-job-id`、`invalid-action`、`invalid-finding-count`（1–100）、`invalid-finding-id`（64 位小写 hex）、`invalid-reingest-scope`（Re-ingest 必须恰好一个带 sourceId 的 finding）或 `action-not-allowed`。
- `401/403`：沿用 Auth / CSRF 拒绝；subject 解析错误直接透传。
- `409 stale-snapshot`：`lintJobId` 已不是当前快照，或任一 ID 已消失/属于其他 subject；批量请求整体拒绝，不部分入队。
- `409 source-not-found | already-referenced | in-flight | requeue-conflict`：Re-ingest 来源前提或原子 requeue 冲突；同 remediation context 的在途任务则成功返回原 `jobId` 与 `deduplicated:true`。
- `400 invalid-research-batch`：Research 一次最多 `MAX_RESEARCH_BATCH_JOBS`(10) 个 finding——拆分后一个主题一个 job，而非 ingest job 由 worker 串行独占执行。
- `422 web-search-not-configured`：Research 所需 Web Search 未配置；检查在 per-job `beforeCreate`，首个创建尝试即抛，零 job 落库。
- `500 internal-error`：未知服务编排异常，响应不泄漏内部错误细节。

请求中的 `lintJobId` 是 compare-and-set token；`findingIds` 在服务端去重排序后写入 `job.paramsJson.remediationContext`。`review-source` 是只读导航，不允许提交到此端点；orphan-source 删除也不属于通用 remediation action。

> **鉴权约定**：所有 **写** 或 **敏感读** 路由都在顶部调 `requireAuth(request)`；浏览器发起的 POST/PUT/PATCH/DELETE 还要调 `requireCsrf(request)`（Origin 校验）。SSE 因 EventSource 不能发 header，允许 `?apiKey=` query 兜底（见 `src/server/middleware/auth.ts:55`）。
>
> **Subject 解析约定**：使用工作区上下文的路由调用 `resolveSubjectFromRequest(request, { required, body })`；路径资源 ID 路由按各自资源校验。当前实现先选 ID（`query.subjectId ?? body.subjectId`），ID 候选为空时才选 slug（`query.s ?? body.subjectSlug ?? cookie wiki_subject`），因此 body ID 优先于 `?s=`；未知 ID 总是 404，未知 slug 在 required 模式返回 404、否则走兜底。没有候选时 `required:true` 返回 400，否则经 `getFallbackSubject()` 选 general → 第一个 project，无 project 返回 500；读路径不补建。

## 关键依赖与配置

- 所有 Route Handler 文件必须显式 `export const runtime = 'nodejs'`（better-sqlite3 不兼容 Edge）。
- 使用 `@/server/...` 调用后端逻辑；**禁止**在客户端组件中直接 import `@/server/*`。
- 根布局在 `globals.css` 后加载 `motion.css`。动效只作用于新挂载的页面内容，保留 `#main-content` 作为滚动区。采集按方式切换内容区，文件与文本仍存放在工作台。方向键切换保留标签焦点，指针切换可直接输入。
- `(app)/page.tsx` 是 **Server Component**。依次选取有效的 `?s=`、主题 cookie 和默认主题，通过 `pagesRepo.getSubjectGraph()` 同步读取当前主题，首次渲染即有局部图。

### 采集进度

首页快捷选文件直接投递当前主题。`ingest-workbench.tsx` 使用目标 ID 提交，任务结果按目标目录过滤 meta 和已删除页面，合并新建、更新并按 slug 去重。`ingest-live-view.tsx` 和首页、任务详情复用 `lib/ingest-phase.ts`。排队和无已知阶段的启动状态分开显示。离开页面后收到成功回执只处理原草稿快照，停止回执只移除指定任务。结果读取失败可以单独重试。失败与手动取消共用底层 failed 状态，界面根据摘要、取消事件和 final 中的 resultJson 区分。两种终态都停止进度动效，只有失败保留恢复入口。失败提示只取本轮错误摘要，不带调试堆栈。时间线只展示持久化事件，SSE 的 final 标记只用于判定终态与读取结果。切篇时预览区域使用骨架过渡并保留上一篇正文直至新预览就绪；原文对照由纸面外框的 `[container-type:inline-size]` 驱动，窄屏上下堆叠，宽屏并排且各栏独立滚动；多文件提交后自动回到自动入口，选文件支持追加去重与清空。

进度时间线消费 `ingest:verify` 事件，优先使用 `payloadOf` 中的核查范围和当前语言显示说明。没有完整字段的旧事件仍显示原消息。单页结果不影响提交、重试或后续调度。

## 扩展指南

- **新增写操作 API**：
  1. 新建 `src/app/api/<name>/route.ts`；
  2. 顶部加 `export const runtime = 'nodejs'`；
  3. 先 `requireAuth` 再 `requireCsrf`；
  4. 解析 body 后 `resolveSubjectFromRequest(request, { required: true, body })`；error 非空直接 `return error`；
  5. 后台长任务调用 `queue.enqueue(type, params, subject.id)`，在对应 service 注册 handler；同步页面操作复用 service 的 Saga 内核，应用状态写入复用 repo。流式 Query/解释卡片属于 Web 请求生命周期，不注册成 worker job。
- **新增页面**：在 `(app)/` 下新建目录或文件；默认会套用 `Shell` 布局。私有子组件放 `_components/`。

## 相关文件清单

```
src/app/
├── layout.tsx
├── icon.svg / apple-icon.png / opengraph-image.png / opengraph-image.alt.txt
├── globals.css                         # 明暗配色、纸面、高亮混合与全局样式
├── workspace-tools.css                 # 编辑、采集、书架和管理页布局
├── workspace-settings.css              # 设置窗口、预览与小屏适配
├── workspace-tasks.css                 # 顶栏任务、消息和阶段显示
├── motion.css
├── (app)/
│   ├── layout.tsx
│   ├── page.tsx                         # 探索或空主题引导
│   ├── tasks/page.tsx                   # 跨主题任务中心
│   ├── ingest/page.tsx                  # 资料采集
│   ├── sources/page.tsx                 # 来源目录与预览
│   ├── sources/[id]/page.tsx            # 原文阅读
│   ├── wiki/edit/[...slug]/page.tsx     # 编辑与预览
│   ├── wiki/[...slug]/page.tsx          # Wiki 渲染（?s= 优先）
│   ├── subjects/page.tsx                # 🆕 Subject 管理页
│   ├── health/page.tsx                  # 🆕 知识库体检中心
│   ├── history/page.tsx                 # 版本与阅读历史
│   ├── tags/page.tsx                    # 🆕 标签索引
│   ├── tags/[tag]/page.tsx              # 🆕 单标签页
│   └── _components/
│       ├── dashboard-hero.tsx           # 空主题引导
│       ├── dashboard-ingest-hero.tsx    # 快速选文件与采集进度
│       ├── source-viewer.tsx            # 按来源格式展示
│       ├── ingest-workbench.tsx         # 自动与四种手动入口、草稿、归档目标、任务状态和按来源重试
│       ├── ingest-entry.tsx             # 输入纠正与最近采集
│       ├── use-research-brief-draft.ts   # 「研究主题」Tab 的提示词弹窗状态（生成 → 编辑 → 确认即 prompt ingest；提示词按 subject + 主题暂存 sessionStorage）
│       ├── ingest-task-switcher.tsx      # 并行 Ingest 任务切换条
│       ├── ingest-live-view.tsx          # 按预览轮次显示计划、阶段、首读和续跑，错误信息独立展示
│       └── ingest-paper.tsx              # 只读草稿、实时大纲、带认证的配图、来源对照和成稿关联
└── api/
    ├── subjects/route.ts                # 🆕 GET 列表 / POST 创建
    ├── subjects/[id]/route.ts           # 🆕 GET / PATCH / DELETE
    ├── sources/[id]/route.ts            # 预览与孤儿来源删除
    ├── history/route.ts                 # 🆕 GET 列表（⑥）
    ├── history/[id]/route.ts            # 🆕 GET diff（⑥）
    ├── history/[id]/revert/route.ts     # 🆕 POST 回滚（⑥）
    ├── ingest/route.ts                  # GET 近期采集摘要 / POST 持久化并入队
    ├── query/route.ts
    ├── lint/route.ts
    ├── lint/latest/route.ts
    ├── health/remediations/route.ts       # 🆕 Phase 2A 统一 Health 处置入口
    ├── curate/route.ts                  # 🆕 POST 入队 curate（agent 策展）
    ├── fix/route.ts                     # 🆕 POST 入队 fix（一键修复 lint findings）
    ├── research/route.ts                # 联网研究：稳定 finding scope 或自由 topic
    ├── research-runs/[id]/route.ts      # Research run view
    ├── research-runs/[id]/approve/route.ts # candidate ID 原子批准
    ├── research-runs/[id]/dismiss/route.ts # 显式忽略
    ├── jobs/route.ts
    ├── jobs/[id]/route.ts
    ├── jobs/[id]/events/route.ts        # SSE
    ├── jobs/[id]/retry/route.ts         # 🆕 POST 重试（含 source 存在性校验，防重试已删 source 的孤儿 job）
    ├── jobs/[id]/url-auth/route.ts      # 🆕 POST URL 登录态授权并重排同一 job
    ├── pages/route.ts
    ├── pages/[...slug]/route.ts
    ├── search/route.ts                  # 当前主题或显式全部主题搜索
    ├── graph/route.ts                   # 当前主题的有效页面与有向边
    ├── quiz-variant/route.ts             # POST 主动换情境练习
    ├── evidence/route.ts                 # 🆕 POST 追加掌握度证据（写前存在性校验）
    ├── mastery/route.ts                  # 🆕 GET 全量 lite / 单页完整 verdict
    ├── session/route.ts
    └── reset/route.ts
```

## 常见问题 (FAQ)

- **为什么 /api/ingest 不等 LLM 结束？**
  Route Handler 生命周期（尤其在 serverless / standalone 部署）对长连接不友好。解法是：POST → 入队 → 立即返回 `jobId` → 前端用 SSE 追踪。
- **SSE 断线怎么办？**
  `use-job-stream` hook 带自动重连（最多 5 次，2s 间隔），并用 `Last-Event-Id` 续播；服务端在 `job_events` 表中持久化所有事件。

## 变更记录 (Changelog)

| 日期 | 变更 |
|------|------|
| 2026-12-22 | 三档体验改进（P0–P2）：采集工作台支持多文件追加去重/清空并在提交后回到自动入口，顶栏单/多任务自适应并保留返回探索与并行采集，原文对照改用纸面外框容器查询（1440 宽屏双栏并排、独立滚动，窄屏堆叠），切篇与完成态改用骨架过渡；首页复习链接保留主题参数并支持嵌套 slug 编码，运行中可并行新建采集；主题导入冲突改用对话框（`subjects/page.tsx`）；`globals.css` / `exploration.css` 补对照容器查询、统一气泡与探索行样式。spec 见 `docs/specs/2026-12-22-ux-improvements.md` |
| 2026-12-20 | 采集失败时优先提供认证，单网页显示重新抓取，来源不明时只显示重试。 |
| 2026-12-20 | 兼容 Bearer 部署时通过 apiFetch 读取受限预览图并释放对象地址，Cookie 模式仍使用原生图片。 |
| 2026-12-20 | 首页按任务摘要轮次过滤活动，失败或断线且无法取得快照时隐藏旧进度。首页断线提示重连，有界事件保留本轮规划。配图保存不结束增强。预览降级时沿用主题阅读顺序。按本次事件隔离预览，目录切换保持推荐顺序，空目录不回退，打开中的大纲与正文同步。 |
| 2026-12-20 | 采集工作台按真实任务和目标主题展示原文摘录、计划、进度、预览及成果。断线仅重连，保留独立的任务重试和网页授权。 |
| 2026-12-17 | 浏览器和 Apple 图标改用双带 w，分享卡使用新横版组合。保留原有品牌色与口号。 |
| 2026-12-17 | 单栏阅读页单独淡入，防止入场动画改变首次读取的段落高度和位置。 |
| 2026-12-17 | 解释卡并入校验当前可见基准，返回本次是否保留卡片。 |
| 2026-12-17 | 任务中心取消与取消事件在同一事务中提交，对账仍在提交后。 |
| 2026-12-17 | 任务详情可选用批量 SSE 续播，普通连接协议不变。 |
| 2026-12-17 | 任务中心 q 同时匹配中英文任务类型。 |
| 2026-12-17 | 一次性提问亦在模型调用前检查选文版本。 |
| 2026-12-17 | 阅读页传递原始正文指纹，提问校验过期选区，解释与高亮传给锚点校验。 |
| 2026-12-17 | 低矮手机导航整栏滚动，可达文章、来源和设置。 |
| 2026-12-17 | 编辑视图按需附带可重定向的旧路径，便于查找同一主题的草稿。 |
| 2026-12-17 | 卡片 PATCH 原子检查编辑基准或超时的生成轮次，冲突返回 409。 |
| 2026-12-17 | 跨主题最近采集按任务所属主题恢复。URL 授权提交必须匹配最新登录事件，挑战失效后先清空游标再回放。 |
| 2026-12-17 | 调整深色橙黄高亮与浅色成功、提醒文字，保证普通正文和选中任务行的文字对比度。 |
| 2026-12-17 | P6 新增任务页与三种摘要查询。工作台读取脱敏设置，排版参与首屏，全局变更按请求原子保存。 |
| 2026-12-17 | P5 接入版本化编辑、采集摘要、主题标识、来源目录和可追溯的体检详情。 |
| 2026-12-17 | P4 更新探索首页、最近阅读、搜索短摘录、图谱预览和问答引用身份校验。 |
| 2026-12-17 | P3 下发正文版本和文末路线，新增阅读记录与差异接口。系统页和编辑器不记录阅读，重置按范围清除。 |
| 2026-12-16 | 桌面阅读 P2。正文启用字体偏好，增加出链和双链预览。解释卡支持重试、批量折叠，截断不能进入可并入状态。 |
| 2026-12-16 | 统一桌面导航、内容工具栏与明暗色令牌。阅读列按右栏占用和专注状态整理目录，保留手机布局。 |
| 2026-12-16 | 分开新建与任务详情。归档按次选择，研究提纲和投递共用目标。任务完成时按目的地目录解析文章。 |
| 2026-12-16 | 普通上传按内容版本保存并复用已有任务。显式重采只跳过已完成复用。 |
| 2026-12-16 | 解释卡片按需参考主题背景，增加只读换题 POST，先确定 Subject 再核对单个测验块。 |
| 2026-12-16 | Wiki 页在服务端读取本主题的页面目录和阅读清单，派生学习导航。 |
| 2026-12-15 | 采集详情区分检索有结果、仅自检、未发起检索与本轮未采纳。 |
| 2026-12-13 | 统一页面与控件动效，复用系统减少动态效果偏好。更新采集切换与认证浮层的退出行为。认证按任务、主题、挑战及来源隔离输入，切换目标后旧响应不得接管新表单。 |
| 2026-12-12 | 首页改为知识探索，来源、采集、管理页统一布局。增加跨主题搜索选项，统一首页与全图的主题解析、查询及统计。 |
| 2026-12-12 | Models 接口分开表示占锁和版本冲突，取消返回该会话实际终态。 |
| 2026-12-12 | 新增 Models 管理接口。登录回调由 Codex 子进程接收，Web 只处理临时链接和状态，接口不返回原始配置或登录详情。 |
| 2026-12-12 | Query 和解释卡片共用 `checkedTextStream`，超时、错误、未收到 finish 的中断不得按成功收尾。用户断连中止解释生成。SDK 返回 length 时沿用已有处理。 |
| 2026-12-02 | 采集页「研究主题」提示词暂存：`use-research-brief-draft` 把生成 / 编辑过的提示词按 subject + 主题写 sessionStorage（复用 `lib/research-brief-storage` 的 topic 键），同主题再 `open` 直接取回不调模型；**暂存与界面代数解耦**——`generationRef` 只决定响应写不写回弹窗，生成中关闭 / 组件卸载后到的结果照样暂存；同主题在途请求用模块级 `inflightBriefs` 去重（关了立刻重开不发第二次，否则弹窗与暂存可能各是一份）；新增 `regenerate`（成功才覆盖，失败保留原文）；确认入队后清提示词与「最近未提交主题」，后者供 `ingest-workbench` 挂载 / 切 subject 时填回输入框。spec/plan 见 `docs/{specs,plans}/2026-12-02-ingest-research-brief-persist.md` |
| 2026-09-28 | 修复 subject 删除、`/api/reset` 与 ZIP 导入在提交路径含从未存在目录时整次提交静默失败：过滤收口到 `git-service::commitVaultChanges`，下一行学习路线条目里「清单目录只在存在时才进 commit」的判断随之删除，清单目录与 `raw/`、`.llm-wiki/sources/` 一样固定进提交路径。spec 见 `docs/specs/2026-09-28-vault-commit-missing-paths.md` |
| 2026-09-28 | 学习路线：`GET /api/pages` 按主题路线清单排序（meta 页置后）；`DELETE /api/subjects/[id]` 与 `/api/reset` 一并清理 `.llm-wiki/reading-path/<slug>`，且**只在目录确实存在时才进 commit 路径**（从未存在的路径会让暂存整体失败——既有的 `raw/`、`.llm-wiki/sources/` 路径同样有此隐患，未在本次处理）；`POST /api/history/[id]/revert` 在逆操作恢复了已删页时入队 `reading-path` job。spec 见 `docs/specs/2026-09-28-reading-path.md` |
| 2026-09-23 | `PATCH /api/subjects/[id]` 带 `name` 时在改名后调 `services/subject-meta-sync::syncSubjectMetaTitles`，把 index/log 元页面标题同步为新名（幂等，同名零写入）；响应附 `metaPagesSynced`，同步失败（如 subject 维护中）记 `false` 并 warn，改名本身不回滚。spec 见 `docs/specs/2026-09-23-subject-rename-meta-titles.md` |
| 2026-09-17 | 「自定义研究」入口从 Health 迁到采集页：`ingest-workbench` 新增第四个 Tab「研究主题」，输入主题 → 复用 `ResearchBriefDialog`（`allowWebSearch=false`，无联网选项）→ 确认即 `POST /api/ingest` 的 prompt 分支，与文本模式一样切到任务详情；状态在新 hook `use-research-brief-draft.ts`（刻意不与 health-view 的 `openBriefDialog` 共用）。零 API 改动。spec/plan 见 `docs/{specs,plans}/2026-09-17-ingest-research-topic-entry.md` |
| 2026-09-11 | `/api/lint` 删除 verification 模式与响应 `mode` 字段：请求只区分 subject-scoped 与 `allSubjects`，带 `verification` 的请求按未知字段忽略而非报错 |
| 2026-09-07 | 主题研究提示词弹窗：新增 `POST /api/research/brief`、`POST /api/research-runs/[id]/refetch`、`POST /api/research-runs/[id]/ingest`；`/api/research` 可选 `brief`；`/api/ingest` 新增 `{ prompt, topic }` 分支；`/api/health/remediations` 的 research 动作改 400；`/api/pending-actions/[id]/approve` 接受研究卡 `payloadOverride`。spec/plan 见 `docs/{specs,plans}/2026-09-07-research-brief-dialog.md` |
| 2026-09-02 | 定期维护（成熟度阶梯 + sweep）整体退役：`page_maturity` 启动期 DROP、maintenance settings key 清理、sweep/成熟度回写/邻居唤醒全链删除；re-enrich 手动/对话触发保留。spec/plan 见 `docs/{specs,plans}/2026-09-02-maintenance-retirement.md` |
| 2026-09-01 | P3 reshape 退役：删除 `GET/POST /api/lens/[...slug]` 与 `GET /api/rendition-assets/[id]`；`/api/evidence` 不再跑风格 reducer（`self-report-*` 只剩历史行读侧识别）；`/api/profile` 保留（`backgroundSummary` 是 reenrich 探针活依赖）。见 `docs/plans/2026-09-01-reshape-retirement-p3.md` |
| 2026-08-03 | `POST /api/query`：流式 `citations` SSE 事件新增 `webCitations`（**所有分支恒有该字段**，包括 reset 确认、Reshape 选区拒绝、direct-reenrich 等短路分支都发空数组，客户端不必判 undefined）；落库把 wiki 与 web 条目写进**同一个** `citations_json` 数组（判别字段 `pageSlug` / `url`，不加列不写迁移）；掌握度证据仍只由 wiki 引用产生（web 条目没有 slug 可归属）。body 新增可选 `webCitations`，两处 `save-to-wiki` enqueue 透传（缺省显式落 `[]`）。`globals.css` 新增 `tip-br` tooltip 变体。spec/plan 见 `docs/{specs,plans}/2026-08-03-ask-ai-web-sources-and-tooltip.md` |
| 2026-08-03 | `general` 可删除：`DELETE /api/subjects/[id]` 去掉 409 `protected`，成功路径在 vault 锁内补齐「至少一个 project」并把新建的 general 放进响应 `replacement`；全局 `/api/reset` 先 `ensureGeneralSubject()`（否则 `generalMarker.id` 空指针 500）；`(app)/page.tsx` 与 `(app)/wiki/[...slug]/page.tsx` 的 `getBySlugOrThrow(general)` 兜底改为 `getFallbackSubject()`，general 缺失时不再 SSR 抛错。spec/plan 见 `docs/{specs,plans}/2026-08-03-deletable-general-project.md` |
| 2026-07-27 | `POST /api/health/remediations` 响应从 `{ jobId, deduplicated }` 改为 `{ jobIds, deduplicated }`，并新增 400 `invalid-research-batch`（research 单次最多 10 个 finding）；`GET /api/lint/latest` 的 research plan 在有持久化 run 时附带 `runId`。spec/plan 见 `docs/{specs,plans}/2026-07-27-research-batch-per-topic-jobs.md` |
| 2026-07-27 | `POST /api/evidence` 身份字段加上限（`slug` ≤512 / `anchor` ≤256，超限 400 不落行——App Router 无默认 body 上限而 `page_evidence` 永不删除）；`GET /api/mastery` 新增 `?due=1` 复习清单分支（`mastered` 且已过 `dueAt`，按 `dueAt` 升序，上限 20 带 `total`），与全量分支共用同一次 `listForSubject`、同一份 meta 页口径与同一个 `deriveMastery`；Dashboard 挂载「该复习了」区块。spec/plan 见 `docs/{specs,plans}/2026-07-27-mastery-model-tuning.md` |
| 2026-07-26 | Lens 接入已知概念地图：`POST /api/lens/[...slug]` 算邻域地图注入重塑 prompt（抛错按无地图继续，**不阻断重塑**）并把快照写进 `page_renditions.known_concepts_json`；`GET` 的 `assumedKnown` **从存储列派生而非重算**（必须是当初真正告诉模型的那一份），并补算当前地图与之比对纳入 `stale`——掌握度变化不改 `profileVersion`，没有这一项纠错闭环在 UI 上无从触发。`known_concepts_json` 为 null 的旧行不参与比对，存量重塑版不会一上线全变 stale。spec/plan 见 `docs/{specs,plans}/2026-07-26-known-concept-map-surfaces.md` |
| 2026-07-26 | 证据流与逐页掌握度：新增 `POST /api/evidence`（写前 slug 存在性校验 + style-bearing 证据顺带跑风格 reducer）与 `GET /api/mastery`（全量 lite / 单页含 `recent`，排除 meta 页）；`/api/query` 在既有落库点追加 `selection-ask` / `citation-hit`（跨 subject 引用不记），`POST /api/lens/[...slug]` 成功后追加 `reshape-request`，三处均 best-effort；`/api/profile/signals` **已删除**（`profile_signals` 退役，反馈改走 `/api/evidence`）。spec/plan 见 `docs/{specs,plans}/2026-07-26-mastery-evidence-model.md` |
| 2026-07-20 | URL 登录态授权扩展到 Research child：`POST /api/jobs/[id]/url-auth` 识别服务端 provenance 后把 grant ID 与 job/delivery/run 放在同一事务恢复，失败补偿新 grant；响应附最新 run 供 Health 即时恢复 importing 轮询。spec/plan 见 docs/{specs,plans}/2026-07-20-url-auth-auto-recovery-research.md |
| 2026-07-20 | URL Source 增加本地阅读模式：`/sources/[id]` 与页面 Sources 分栏均可在实时 sandbox iframe 和摄入时保存的 Markdown 正文间切换；只读预览不重新联网，旧 sidecar 从 chunks 去重回退。spec/plan 见 docs/{specs,plans}/2026-07-20-url-source-reader-mode.md |
| 2026-07-20 | 新增 `POST /api/jobs/[id]/url-auth`：只接受当前 Subject 的普通 failed URL Ingest 与最新 401/403 challenge，敏感头写短期 AES-GCM grant，job params 只保存 grant ID；CAS 失败补偿密文，Research child 保持 provenance 专用 retry 边界。spec/plan 见 docs/{specs,plans}/2026-07-20-url-authenticated-ingest.md |
| 2026-07-20 | URL Source 改为链接型实体：`POST /api/ingest` 与 Research 导入只保存规范化 URL 并原子入队，worker 开始 Ingest 时才临时抓取并写回网页标题/描述；左侧 Sources 列表展示标题+描述；`/sources/[id]` 与页面 Sources 分栏直接在无同源权限的远程 sandbox iframe 中加载原网页，默认禁用脚本，显式允许后也只开放 `allow-scripts`；旧 `originUrl` sidecar 自动兼容。spec/plan 见 docs/{specs,plans}/2026-07-20-url-source-live-preview.md |
| 2026-07-20 | 新增 `GET /api/maintenance/due-pages`（到期页面明细预览，最多 100 条 + total）：`maturity-repo.listDueDetailed` JOIN pages/subjects，scope 与 `/api/maintenance/status` 同源；Settings Maintenance 状态行新增 View 展开列表。spec/plan 见 docs/{specs,plans}/2026-07-20-maintenance-due-pages-preview.md |
| 2026-07-20 | `GET /api/usage` 新增可选 `subjectId` 项目筛选与存在性校验；不传项目时保持全局统计，旧版未归因用量不会被错误归入任一项目 |
| 2026-07-17 | `/api/query` 流式分支接收有界 `messageReferences`；非空时要求当前 `pageSlug`，并由服务端当前 Subject/page 补全用户引用身份后随问题持久化，客户端不能用该字段伪造跨 Subject 来源 |
| 2026-07-17 | 标志 v2：`icon.svg`/`apple-icon.png`/`opengraph-image.png` 随织纹 mark 改版重生成（三经 + 波形纬线，小尺寸可读），几何与 `shared/weftwise-mark.tsx` 保持一致 |
| 2026-07-17 | canonical 选区配图改用独立 `image-insert` Query mode，只注册只读工具与 `wiki.image.insert`，避免无关 `wiki.preview_change` union schema 导致 provider 拒绝整批工具 |
| 2026-07-17 | `/api/query` 统一使用结构化 LLM 分类普通提案、Re-enrich、选区配图与 Wiki 重置；新增 `intentContext:'reset-confirmation'` 和 `reset-confirmation` SSE，删除服务端/客户端自然语言意图正则，失败保持 fail-closed |
| 2026-07-17 | Subject 导出/导入：新增 `GET /api/subjects/[id]/export`（vault 锁内打 zip：manifest + wiki/raw/assets/sources 侧车）与 `POST /api/subjects/import`（multipart zip，manifest/formatVersion/zip-slip 校验，slug 冲突 409 可换名重试，失败清理回滚）；Subjects 页加 Import 按钮、编辑弹窗加 Export。spec/plan 见 docs/{specs,plans}/2026-07-17-subject-export-import.md |
| 2026-07-17 | 全站主题色切换 weftwise 双色语法：`globals.css` BASE 层 violet 家族 → weft（纬线朱=动作，UI 主档 `#CC3F27` 白字 4.87:1）+ warp（经线靛=连接）两家族；accent/focus/selection/input-focus → weft，新增 `--color-link(-hover)` → warp，graph 节点 → warp、active → weft；danger 移向绯红 `#DB374F` 拉开色相；亮 canvas 贴品牌纸 `#F6F5F2`，暗色底面/边框整体带品牌蓝调（canvas `#131315`）；暗色主按钮前景改深墨。plan 见 docs/plans/2026-07-17-brand-theme-colors.md |
| 2026-07-17 | Ask AI 结构化选区支持 canonical 完整 Markdown 块锚点；`wiki.image.insert` 只创建配图 PendingAction，批准后才原子启动 `image-insert` job，Reshape 配图命令拒绝写 canonical |
| 2026-07-17 | Ask AI 选区配图意图由 `query` 结构化 LLM 分类 `image-insert/other`，API 以 `userQuestion` 接收未拼 Passage 的原始问题；分类失败保守回退 read，工具授权不再依赖自然语言正则 |
| 2026-07-17 | 品牌落地 weftwise（织识）：根 layout metadata 改 `title: {default:'weftwise 织识', template:'%s · weftwise'}` + 品牌 description；新增 `icon.svg`（自适应 favicon）、`apple-icon.png`、`opengraph-image.png(+alt)`；ingest 与 wiki not-found 标题去手写后缀交给 template；`globals.css` BASE 层新增 `--brand-warp`/`--brand-weft` token（`.dark` 覆盖）。plan 见 docs/plans/2026-07-17-brand-weftwise.md |
| 2026-07-16 | Tags Review 增加 Rename/Merge/Delete 治理入口；`/api/tag-actions` 只创建/恢复服务端 PendingAction，批准继续复用通用 approve/reject API，批量写入由单 changeset Saga 原子执行 |
| 2026-07-16 | Tags 两路由升级为目录/组合浏览工作台，筛选状态 URL 化并增加 Suspense 加载边界；仍复用 subject-aware `/api/pages`，不新增写接口 |
| 2026-07-16 | 明确的“重新丰富当前页面 / 重新丰富页面 `<slug>`”由 `/api/query` 确定性创建 workflow PendingAction，不再等待 Query LLM 首次 tool-call；仍须独立批准才入队 |
| 2026-07-28 | `GET /api/lint/latest` 的处置投影收紧：Fix/Curate 逐 finding 结果为 `skipped`（未触达）时 finding 保持可见并带 `status:'skipped'`，不再进 `recentOutcomes`；fixed/failed 仍移除 |
| 2026-07-15 | 修正 `GET /api/lint/latest` 处置投影：Tidy/Fix 完成任务内验证、Research provenance 到达验证终态后均直接移除关联 finding，真实 fixed/failed/skipped 结果保留在近期摘要 |
| 2026-07-15 | `GET /api/lint/latest` 改为基于处置 postcondition 投影当前快照，fixed finding 直接移除；Health Fix/Tidy/Research 终态不再自动请求 `/api/lint`，显式 verification API 仅保留兼容 |
| 2026-07-15 | Ingest 工作台支持并行任务切换：批量文件/URL 提交后展示全部成功入队任务，刷新时恢复当前 Subject 的 running + pending + 可续传 failed；仅选中任务建立 SSE，任务条显示 queued/running/completed/failed，排队详情不再误报为正在解析 |
| 2026-07-15 | `/api/lint` 新增 subject-scoped verification 模式，严格校验 completed baseline lint 与 completed Fix/Curate 的 RemediationContext 关联；All Subjects 禁止 verification，普通请求保持 discovery |
| 2026-07-14 | Query 编排边界：流式 `error` part、迭代器异常与初始化异常统一为单一 SSE error 终态；失败后不再回落空答案、发送 citations/done、持久化部分回答或触发 coverage；正常空流仍按 `NO_QUERY_CONTEXT_ANSWER` 成功收口 |
| 2026-07-14 | 页面身份迁移 Phase 3D：`/api/query` 可生成 `wiki.move` PendingAction；旧 slug 的页面 API 返回 308 canonical redirect，阅读页永久重定向并保留 Subject 查询参数 |
| 2026-07-14 | Workflow 控制 Phase 3C：`/api/query` 可读 active Subject job 脱敏状态，re-enrich/research/cancel 只生成 PendingAction；批准 API 原子启动或取消 job，不信任客户端工作流参数 |
| 2026-07-14 | History 工具 Phase 3B：`/api/history*` 改复用共享 History 服务，既有响应/人工确认保持兼容；`/api/query` 可读取 history list/diff，回滚只生成 PendingAction 并由独立批准 API 消费 |
| 2026-07-14 | 跨 Subject 只读 Phase 3A：`/api/query` 不再因 active Subject 为空提前退出；流式工具循环可读取其他 Subject，citation schema/persistence 透传可选 subjectSlug，写预览仍绑定 active Subject |
| 2026-07-14 | Query Save-to-Wiki Phase 2D：补齐 `/api/query` save-only 与 question+save 入队契约测试；两种模式继续只创建 subject-scoped `save-to-wiki` job，页面创建统一由 worker 的 shared create command 执行 |
| 2026-07-15 | 修复 Research child Ingest 在工作台无法重试：`POST /api/jobs/[id]/retry` 识别服务端 provenance，先终态对账，再通过 repo 原子恢复同一 child job、delivery 与 run；保留 checkpoint/attempt，拒绝 cancelled、缺失 source、证据不匹配或 verification 后重试 |
| 2026-07-14 | Research 批准溯源 Phase 2C：新增 run 读取/批准/忽略 API，批准只接受稳定 candidate ID + version + idempotency key；`lint/latest` 批量注入 run 状态；通用 Ingest route 拒绝客户端 provenance，Research child retry 必须经过 provenance 状态机，coordinator cancel 后立即对账；reset/subject 删除覆盖 provenance 五表 |
| 2026-07-12 | Health 修复闭环 Phase 2A：`GET /api/lint/latest` 升级为完整 `HealthSnapshot`；新增 `POST /api/health/remediations` 统一校验、幂等执行入口；`POST /api/research` 改用稳定 `findingIds + lintJobId` 并接受 `coverage-gap / thin-page`，旧数组下标协议退役 |
| 2026-07-11 | Wiki 审批闭环 Phase 1B：`/api/query` 新增 read/propose 模式与 `pending-action` SSE；新增 pending-actions 列表/批准/拒绝三个 subject-scoped API，写请求均 requireAuth+CSRF，批准只消费服务端预览而不信任客户端 payload |
| 2026-04-22 | 初始化：根据实际路由结构生成文档 |
| 2026-04-25 | Subject：新增 `/api/subjects` + `(app)/subjects` 管理页；既有路由全部 subject 化（`resolveSubjectFromRequest`） |
| 2026-06-22 | 新增 `(app)/history/page.tsx` + `/api/history*` 三个路由（GET 列表、GET diff、POST 回滚），支持前向 Saga 还原（⑥ 版本历史/diff）|
| 2026-06-22 | 新增 `/api/conversations` + `/api/conversations/[id]` 四个路由（GET 列表、GET/PATCH/DELETE 详情）；`POST /api/query` 默认流式支持 conversationId 多轮 + 落库（⑦ 对话持久化 + 多轮记忆）|
| 2026-06-23 | 删除 `/api/merge` 和 `/api/split` 路由（逐页按钮已移除）；新增 `POST /api/curate`（全 subject agent 策展，入队 curate 任务）；merge/split LLM 逻辑内化为 page-ops 供 curate-service 调用 |
| 2026-06-24 | 新增 `POST /api/fix`（入队 fix 任务，一键修复 lint findings）；`(app)/health/page.tsx` 加 "Fix issues" 入口 |
| 2026-06-28 | 对话触发 Re-enrich：删除 `/api/re-enrich` 路由（`src/app/api/re-enrich/route.ts`）；触发入口改为 Ask AI 对话中的 `wiki.reenrich` 写工具；`POST /api/query` route 导入 `summarizeToolArgs` 从 `@/lib/tool-activity` 共用工具名摘要 |
| 2026-06-27 | Cognitive Lens：新增顶层 `GET /api/lens/[...slug]`、画像与反馈 API；新增 `middleware/user.ts::resolveUserId` |
| 2026-07-17 | Lens API 拆为纯读取 GET 与强制刷新 POST：GET 返回 saved/canonical，POST 走 auth+CSRF、生成成功后原子替换持久化版本；新增 `/api/rendition-assets/[id]` 读取重塑专属图片，取消/失败不覆盖旧版本 |
| 2026-07-17 | Reset 补齐 Reshape 资产清理：单 Subject 与全局 reset 均在清理事务中先删除 `page_rendition_assets` 再删除 `page_renditions`，不再留下不可达图片 |
| 2026-06-28 | Subject 体验重做：`(app)/subjects/page.tsx` 改可点卡片+gear+空态；创建/编辑/删除迁到全局 `SubjectDialog`（`src/components/subjects/`），切换器 "New subject…" 改唤起弹窗（删 `?new=1`）。零 API 改动 |
| 2026-06-29 | Subject 级联删除：`DELETE /api/subjects/[id]` 改为级联删除——`subjectsRepo.deleteWithContents(id)` 单事务清全部 subject-scoped 行 + `fs.rmSync` 删 vault `wiki\|raw\|.llm-wiki/sources/<slug>` + `commitVaultChanges`；守卫 `general`→409 `protected`、有入站跨主题引用→409 `has-inbound-refs`、不存在→404；移除旧 `deleteIfEmpty`/`renditions-repo` 调用。spec/plan 见 docs/superpowers/{specs,plans}/2026-06-29-subject-cascade-delete* |
| 2026-06-30 | `DELETE /api/pages/[...slug]` DRY 重构：改用 `services/page-write.ts::validateDeleteTarget`（守卫单一真实源）+ `executePageDelete`（Saga+embed 回填）；响应新增 `brokenBacklinks: number`（同-subject 内原指向被删页的链接数，供 chat UI 提示清理）。spec/plan 见 docs/superpowers/{specs,plans}/2026-06-30-weftwise-write-tools* |
| 2026-07-03 | Ingest URL 输入：`POST /api/ingest` 新增 JSON `{ urls: string[] }` 批量分支（≤20，最初在路由内同步抓取并落 raw；2026-07-20 已由链接型 Source 取代），每 URL 独立 ingest job；新增 sources/url-fetcher、url-ingest 与 workbench URL tab。spec/plan 见 docs/superpowers/{specs,plans}/2026-07-03-ingest-url-input* |
| 2026-07-07 | T3.2 Ask AI 未命中 → 待研究队列：新增 `GET /api/research-backlog`（列出当前 subject 待研究问题，可按 status 过滤）+ `PATCH /api/research-backlog/[id]`（更新状态/回填 researchJobId，requireAuth+CSRF+resolveSubject，跨 subject/不存在→404）；`(app)/health/page.tsx` 新增 "Research backlog" 区块（逐条 Research 复用现成 `POST /api/research` topic 分支 / Dismiss）；`POST /api/query` 流式 `done` 事件新增 `coverageSufficient` 透传 |
| 2026-07-09 | 修复 orphan-source Delete 与 Retry 竞态：`POST /api/jobs/[id]/retry`（ingest workbench 通用重试，与 orphan-source 专用的 `/api/sources/[id]/reingest` 是两条独立路径）此前不校验 job 引用的 source 是否还在，Health 页删完源文件后若经此端点重试会立即 requeue、worker 在 `loadCleanText` 报 "Source file not found"；补上与 reingest 端点一致的存在性校验（解析 `job.paramsJson.sourceId` → `sourcesRepo.getSource` 查无则 409 友好提示，不 requeue）。 |

---

_生成时间：2026-04-22 00:25:29_
