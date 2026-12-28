[根目录](../../AGENTS.md) > [src](../) > **app**

> 一旦本文件夹内的页面路由、API 契约、样式入口或架构边界发生变化，请同步更新本文档。

# `src/app/` — Next.js App Router

## 模块职责

`globals.css` 按 `wiki-reader` 容器宽度切换单页纸面和窄栏阅读，按 `paper-meta` 的实际行宽排列标签与日期等信息。书签、两层页边和公式分隔线用 CSS 绘制。行内复制图标与反馈仍用空伪元素，避免向选区注入文字。浮动滑块的固定原点为视口左上角，仅在滑块上用 `touch-action: none` 保留触摸拖动，正文仍走原生滚动。

练习卡内原题和新题沿用同一正文字体及答案分隔线。`globals.css` 将题号导航和按钮按界面字体显示。

正文保留原生 `thead`。仅在 `screen and (overflow-block: scroll)` 显式使用默认的 `break-inside: auto`，避免 Chromium 为每个表头保留分页查询。打印和分页设备沿用浏览器规则。

承载全应用的路由层与 HTTP 接口层，分为两部分：
1. **页面路由**（`(app)/` 路由组）— 基于 `Shell` 布局的桌面/移动界面，所有私有子组件置于 `(app)/_components/`。
2. **API 路由**（`api/`）— Next.js Route Handlers（全部声明 `export const runtime = 'nodejs'`）。后台长任务只入队交给独立 worker 并立即返回 `202 + jobId`；同步编辑、审批执行、应用状态写入由 Web 调 `src/server/*` 完成；Query 与解释卡片正文在 Web 侧流式生成。

## 核心约束与边界

- **探索首页** 局部图的空白处允许浏览器纵向滚动与双指缩放。扩大节点触控区时，`map-label` 的平移原点须匹配节点半径。中心点与周边节点共用直径，供拖动、缩放和旋转时校验间距和边界。使用 44 px 热区时给画布保留至少 200 px 高，图例换行时让外层图谱随之增高。横屏时给缩放工具留出空间。移动端双栏预览跟随图谱的实际高度，长预览在右栏内滚动。

- **鉴权与 CSRF**：写接口与敏感读接口顶部必须调用 `requireAuth(request)`；浏览器发起的 POST/PUT/PATCH/DELETE 同时调用 `requireCsrf(request)`。SSE 因 EventSource 无法发自定义 header，允许 `?apiKey=` 兜底（`src/server/middleware/auth.ts`）。
- **Subject 解析**：工作区上下文路由统一调用 `resolveSubjectFromRequest(request, { required, body })`（ID 优先于 slug；未知 ID 404；缺失且 `required: true` 返回 400，非必填走只读 `getFallbackSubject()`）。路径资源 ID 路由按实体归属校验，跨 subject 统一 404。
- **页面身份同步**：`(app)/page.tsx`、`(app)/wiki/[...slug]/page.tsx`、`(app)/sources/[id]/page.tsx` 由服务端解析主题后挂载 `PageSubjectSync` 同步客户端 store/cookie；Wiki 路由共用 `locatePage`（当前主题 → alias 重定向 → 无显式 `?s=` 且仅一个其他主题命中时直接渲染 → 多命中提示 → 404）。
- **禁止客户端越界**：前端组件与页面客户端代码禁止直接 import `@/server/*`。
- **加载与动效**：`(app)/loading.tsx` 复用 `PageSkeleton` 承担导航过渡态。`motion.css` 跟随系统减少动效偏好，单栏阅读页只做淡入避免扰动段落高度计算。两侧停靠栏仅由动画外壳消费 `--dock-width`，子树重置该变量，内容宽度由 Shell 单独传入。
- **手机导航** `globals.css` 的顶栏按可用宽度收起主题徽章。手机侧栏将非当前文章分块交给 `content-visibility: auto`，占位高度须与 `SidebarArticle` 的固定行高同步。高度不超过 540 px 且宽度足够时，工具和文章并排，来源独立滚动。
- **软键盘** `useMobileViewport` 在窄屏且未缩放时向根节点同步视觉视口的偏移与高度。弹层只调整自身，主栏内聚焦输入时调整工作台。横屏输入时保留一行，位移需兼顾 Safari 已滚动的文档距离。设置搜索和提纲文本框先于按钮点击失焦时，保留原操作区的布局。手动缩放、切回宽屏或键盘收起时清除覆盖值和编辑标记。问答草稿始终受面板高度约束，适应 Chrome 旋转时收起键盘的情况。短而窄的竖屏分行排列按钮。会话菜单为末项留出可滚动空间，打开保存标题弹层时保留工具栏，短屏下输入、保存与取消并排。无键盘且面板高度为 170 至 311 px 时，最小化、关闭与会话操作共用一行，双草稿和超限警告不挤掉工具栏。正文行内输入时目录不吸顶，解释卡文本框按主栏可见高度限高。低矮窗口中搜索结果按容器高度滚动。搜索容器不足 112 px 高时，即使窄屏也让输入与可滚动结果并排，保留范围、摘要、另开标签与关闭按钮。键盘挤压上下分屏时按编辑区实高临时收起预览。收起键盘后，低于 250 px 的窄编辑区改用左右分屏。标题栏与保存提示为源码留出一行，提示可独立滚动。设置保存栏与主题、研究提纲表单可随内容滚动，多行输入限高适应键盘。采集登录和标签管理表单共用 `.form-dialog`，窄屏下即使收起键盘也限制在遮罩内并可独立滚动。
- **窄屏工作台** 采集页使用主栏滚动区，避免键盘收窄主栏后表单留在另一个看不到的滚动区域。键盘上方可见高度不足 184 px 时，`data-viewport-short` 让主题筛选与可滚动的候选区并排，无需根据布局视口猜测键盘高度。顶栏的容器查询边界放在主题按钮上，避免移动浏览器按按钮父元素定位浮层。
- **标签路由** `/tags` 和 `/tags/[tag]` 从客户端目录计算筛选、组合和排序。连续搜索合并历史写入，浏览器限流时保留本地结果。若将来服务端也依赖这些查询条件，须同步调整客户端的历史记录更新方式。窄屏标签列表按行延后屏外排版。
- **原文与公式** 窄屏原文面板的切换、引用和缩放控件与正文滚动区分开设置触控范围。块级公式右侧为复制按钮保留等宽的独立空间。
- **`POST /api/health/remediations` 契约**：`lintJobId` 作 CAS token，`findingIds`（1–100 条 64 位小写 hex）去重排序后写入 `job.paramsJson.remediationContext`；仅接受 `fix | curate | re-ingest`（`research` 固定返回 400 `research-uses-brief-flow`，走 `/api/research/brief` → 弹窗确认 → `/api/research` 或 `/api/ingest`）；快照过期或 finding 缺失整体 409 `stale-snapshot`。

## 成员清单

### 根布局、资产与样式

| 文件 | 职责 |
|------|------|
| `layout.tsx` | 根布局：服务端注入阅读字体/字号/行距/宽度，内联初始化配色与减少动效，挂载 `Providers` |
| `icon.svg` / `apple-icon.png` / `opengraph-image.png` / `opengraph-image.alt.txt` | 自适应双带 w 图标、Apple touch icon 与分享图资产 |
| `globals.css` | Tailwind、明暗配色、纸面、高亮混合与全局样式令牌。正文与设置样张用 `data-reading-font` 切换字体。文楷的样式表由已选文楷的根布局及设置面板引入，浏览器按需加载本地分片。根布局中的字体入口在工作区错误边界外，字体分包失败时保留正文和偏好，许可见 `public/fonts/lxgw-wenkai-LICENSE.txt`。编辑器第三方样式仅从编辑路由引入。 |
| `exploration.css` | 探索首页、续读卡片与局部图容器样式 |
| `workspace-tools.css` | 编辑、采集、书架与知识管理页布局样式，含按容器宽度排布的主题列表和主题弹窗样式 |
| `workspace-settings.css` | 设置中心双栏布局、预览、AI 与模型页签、任务行与 API 列表的小屏适配样式 |
| `workspace-tasks.css` | 顶栏任务面板、消息提示与阶段指示样式 |
| `motion.css` | 路由、弹窗、抽屉、侧栏与按钮过渡动画（110/180/220ms 令牌） |
| `mobile-workspace.css` | 窄屏抽屉、表单字号、管理详情与练习触控区。WebKit 的原生单选下拉框显式指定 44px 高度。按键盘上方空间调整问答、待审批提纲、全屏图谱查找、搜索、设置和编辑布局。编辑器横排且宽度不足时只隐藏保存或比较操作的文字，对比弹窗按实际空间整窗滚动。表单弹层按实际高度切换整窗滚动，收起键盘后也避免错误栏挤掉输入项。全屏图谱的检索框与列表按可见高上下或左右排列，画布保持原尺寸。设置按分类栏下面的实高限制文本框与保存栏，跨分类错误由面板补偿高度，关闭该面板的浏览器滚动锚定。引用列表与超限提示各自滚动。窄屏每条引用至少宽 6rem，整条横滚，避免相邻条目盖住移除键。存在审批卡时，问答历史与审批区共享剩余高度。短窗只要有审批卡、备用草稿或警告，就按高度先限制输入行数，再让切换键与警告并排，给历史消息留出滚动空间。短屏先收起辅助行，极低时把警告移到输入框旁，保留发送操作。窄行给引用列表至少 37px，横向滚到末尾能点到完整移除键。长草稿按整行限高，键盘升降时保持输入行高为 22px，避免截断中段选区。保留发送、保存热区。问答在 52px 及以下靠上对齐，阈值与 `useMobileViewport` 同步 |

### 页面路由（`(app)/`）

| 文件 | 职责 |
|------|------|
| `(app)/layout.tsx` | 主应用骨架（`Shell` + `ErrorBoundary`） |
| `(app)/loading.tsx` | 导航过渡骨架屏（复用 `PageSkeleton`） |
| `(app)/page.tsx` | 探索首页（Server Component）：统计、未读完续读、局部图、到期复习、最近更新与空主题引导 |
| `(app)/wiki/[...slug]/page.tsx` | Wiki 阅读页（SSR）：metadata 与正文按请求复用主题和页面定位，按同主题目录给无别名的已知 slug 提供 `slugTitles`，首屏只交付来源数量，省略页头原始来源列表。传单份正文与目录、正文版本、学习路线导航与 `resume=1` 续读 |
| `(app)/wiki/edit/[...slug]/page.tsx` | 整文件编辑页：校验目标主题与规范 slug，源码/分屏/预览共用草稿与版本 |
| `(app)/ingest/page.tsx` | 资料采集工作台（自动识别、文件、文本、URL、研究主题与 `?task=` 详情恢复） |
| `(app)/sources/page.tsx` | 来源目录（按格式/关键词筛选、预览、关联与孤儿来源重采/删除） |
| `(app)/sources/[id]/page.tsx` | 单来源原文阅读页 |
| `(app)/subjects/page.tsx` | 主题书架/列表管理、外观配置与 ZIP 导入导出 |
| `(app)/health/page.tsx` | 知识库体检工作台（lint 触发、findings 筛选、逐条/批量处置与 Research backlog） |
| `(app)/history/page.tsx` | 当前主题版本历史（diff / 确认回滚）与阅读记录 |
| `(app)/tags/page.tsx` | 标签目录、覆盖统计与 Review 治理工作台 |
| `(app)/tags/[tag]/page.tsx` | 单标签及多标签 AND/OR 组合浏览页 |
| `(app)/tasks/page.tsx` | 跨主题任务中心（`?task=` 精确定位与日志详情） |

### 路由私有组件（`(app)/_components/`）

| 文件 | 职责 |
|------|------|
| `(app)/_components/dashboard-hero.tsx` | 空主题引导卡片 |
| `(app)/_components/dashboard-ingest-hero.tsx` | 首页快速选文件与运行中采集进度 |
| `(app)/_components/ingest-workbench.tsx` | 采集工作台主容器，含自动/手动入口、草稿、目标主题和多文件上传。遇到同名、同大小、同修改时间的文件，等字节比较完成后再开放提交，比较期间追加的拖放和粘贴依次处理。上传按服务端 multipart 解析后的文件名排队处理可能重名的请求，按选择顺序汇总，复用任务按 ID 去重，部分失败只保留失败文件。当前任务订阅 SSE，后台未结束标签按任务和主题匹配全局摘要及补查结果。批量回执中复用的活跃任务也登记补查，覆盖等待慢文件时已结束的任务。正文冲突、无效计划或资料分块不匹配会显示重跑原因和额度提示，普通重试收到 409 也不自动重发 |
| `(app)/_components/ingest-entry.tsx` | 自动输入识别/纠正与近期采集列表 |
| `(app)/_components/ingest-task-switcher.tsx` | 并行 Ingest 任务切换条 |
| `(app)/_components/cancelled-ingest-actions.tsx` | 已取消采集的继续、断点不可用、资料分块不匹配或正文变更时的从头运行确认、彻底删除确认，回执按任务 ID 更新近期缓存并通知工作台重连当前详情 |
| `(app)/_components/ingest-live-view.tsx` | 实时采集视图（计划、阶段、同页等待、首读选择、续跑与独立错误展示） |
| `(app)/_components/ingest-paper.tsx` | 只读草稿纸面、实时大纲、带认证配图与原文对照（容器查询自适应双栏） |
| `(app)/_components/ingest-auth-dialog.tsx` | URL 401/403 登录授权弹窗（按任务/挑战/来源隔离输入） |
| `(app)/_components/use-research-brief-draft.ts` | 「研究主题」提示词弹窗状态与 sessionStorage 暂存/去重。确认时清理单行简报尾部空格，保留首行缩进和多行简报的尾部空白 |
| `(app)/_components/source-viewer.tsx` | 按来源格式渲染原文与 Markdown 纸面视图，原件无法解码时提示检查字符集或转换 UTF-8 |

### HTTP API 路由（`api/`）

| 路径 | 方法 | 职责 |
|------|------|------|
| `api/subjects/route.ts` | GET / POST | 列出主题（含外观/页数/来源数）/ 创建时省略 slug 则由默认模型生成并自动避重，失败返回 502；手填重名返回 409 |
| `api/subjects/[id]/route.ts` | GET / PATCH / DELETE | 主题详情 / 更新信息（改名经 Saga 同步元页面标题，清空描述按正文情况入队补全）/ 级联删除（写锁内先恢复未决发布，零主题时补 `general`） |
| `api/subjects/[id]/export/route.ts` | GET | 持 vault 锁导出主题 ZIP 归档 |
| `api/subjects/import/route.ts` | POST | 导入主题 ZIP 归档（上限 200MB，冲突 409） |
| `api/pages/route.ts` | GET | 列出当前主题页面（按学习路线排序，meta 页置后）。原始 JSON ≥ 8 KiB 且明确接受 gzip、未优先 identity 时异步快速压缩。明确接受 gzip 并禁用 identity 时小响应也压缩，`*;q=0` 只排除未单列的 identity。成功响应均带 Vary: Accept-Encoding，字段与顺序不变 |
| `api/pages/[...slug]/route.ts` | GET / PUT / DELETE | 读取（默认 / `view=preview\|edit\|search-preview\|meta`，默认与 meta 有资料时附轻量 `sourceInfo`，meta 其余字段为身份、标题、frontmatter、字数与出入链，展示名称和网址隐藏地址中的账号、查询和片段，meta 中手写的截断标题也按相同规则处理，编辑和全文仍保留原始页头）/ 带版本整文件保存（标题联动 relink）/ 删除页面 |
| `api/assets/[...path]/route.ts` | GET | 读取 vault 内 subject-scoped 图片资产 |
| `api/card-assets/[id]/route.ts` | GET | 读取 DB 中未并入正文的解释卡片例图 |
| `api/sources/route.ts` | GET | 来源列表（无 `slug`）或页面 Sources 分栏文档 DTO（带 `slug`） |
| `api/sources/[id]/route.ts` | GET / DELETE | 单来源有界预览 / 删除孤儿来源（写锁内先恢复未决发布，零关联且无在途任务守卫） |
| `api/sources/[id]/raw/route.ts` | GET | 按采集时的解码依据读取上传文件，无法解码返回 422，HTML 仍带沙箱限制 |
| `api/sources/[id]/reingest/route.ts` | POST | 孤儿来源重采集（可续传则 requeue，否则新建 ingest job） |
| `api/ingest/route.ts` | GET / POST | 近期采集摘要 / 文件、文本、批量 URL（≤20）或提示词简报持久化并入队。上传保留原始字节和明确声明的字符集。JSON 严格解码，无法表示的粘贴字符拒绝入队 |
| `api/query/route.ts` | POST | 流式 agentic 问答（统一意图分类、选区版本校验、引用落库、重置确认与 `save-to-wiki` 入队） |
| `api/conversations/route.ts` | GET | 列出当前主题会话 |
| `api/conversations/[id]/route.ts` | GET / PATCH / DELETE | 读取会话消息 / 重命名 / 删除会话 |
| `api/pending-actions/route.ts` | GET | 按 `conversationId` 列出待审批操作 |
| `api/pending-actions/error-response.ts` | — | `PendingActionError` 到 HTTP 响应的统一映射 |
| `api/pending-actions/[id]/approve/route.ts` | POST | 重新规划并执行已持久化预览（Saga 或原子工作流启停，陈旧 409） |
| `api/pending-actions/[id]/reject/route.ts` | POST | 拒绝 pending 审批操作 |
| `api/tag-actions/route.ts` | GET / POST | Tags 工作台 `tag-batch` 预览创建与审批恢复 |
| `api/lint/route.ts` | POST | 入队 `lint` 发现任务（单主题或 `{ allSubjects: true }`） |
| `api/lint/latest/route.ts` | GET | 最近一次 completed lint 的 `HealthSnapshot`（含未解决项与只读 `handledFindings`） |
| `api/health/remediations/route.ts` | POST | Health 统一处置入口（`fix \| curate \| re-ingest`，CAS 校验与原子去重） |
| `api/curate/route.ts` | POST | 入队当前主题 `curate` 策展任务 |
| `api/fix/route.ts` | POST | 入队当前主题 `fix` 修复任务 |
| `api/research/route.ts` | POST | 入队联网研究任务（`findingIds + lintJobId` 或 `topic`，可选 `brief`） |
| `api/research/brief/route.ts` | POST | 同步生成 1–10 条可编辑研究简报（不落库） |
| `api/research-backlog/route.ts` | GET | 列出当前主题待研究问题队列 |
| `api/research-backlog/[id]/route.ts` | PATCH | 更新待研究问题状态 |
| `api/research-runs/error-response.ts` | — | `ResearchApprovalServiceError` 与非法选区响应映射 |
| `api/research-runs/[id]/route.ts` | GET | 读取脱敏 `ResearchRunView` |
| `api/research-runs/[id]/approve/route.ts` | POST | 按稳定 candidate ID 原子批准并入队取文 coordinator |
| `api/research-runs/[id]/refetch/route.ts` | POST | `awaiting-ingest` 阶段重取失败/需登录候选（支持凭据 grant） |
| `api/research-runs/[id]/ingest/route.ts` | POST | 确认已取文候选并入队单个多源 ingest job |
| `api/research-runs/[id]/reselect/route.ts` | POST | 导入失败后归档旧审批并解冻原候选快照重选 |
| `api/research-runs/[id]/retry/route.ts` | POST | 经 Research 专用状态机重试失败导入 |
| `api/research-runs/[id]/dismiss/route.ts` | POST | 显式忽略 `awaiting-approval` 的 run |
| `api/jobs/route.ts` | GET | 任务列表与 `view=overview\|tracked\|center` 摘要/分页查询 |
| `api/jobs/[id]/route.ts` | GET / DELETE | 读取单个任务详情 / 按所属主题删除已取消的采集、事件、断点及其独占且无引用的来源 |
| `api/jobs/[id]/resume/route.ts` | POST | 按所属主题继续已取消的采集，原 ID 重新入队返回 202。不可续传时先返回 409 `restart-required`（分块无法核实时附带 `reason=pdf-changed` 或 `source-changed`）或 `page-changed`，仅显式传 `allowRestart: true` 才可重跑。多源正文更换时还须确认 `acceptSourceChange: true` |
| `api/jobs/[id]/events/route.ts` | GET | SSE 任务事件流（支持 `Last-Event-Id` 续播与 `format=history` 批量回放） |
| `api/jobs/[id]/preview/route.ts` | GET | 采集任务只读预览（按 slug、来源摘录、临时 WebP 或已完成目录） |
| `api/jobs/[id]/cancel/route.ts` | POST | 协作式取消任务，采集进入 Wiki 提交后返回 409，取消成功保留采集断点，同事务写终态事件，提交后触发 Research 对账 |
| `api/jobs/[id]/retry/route.ts` | POST | 失败 Ingest 重试（含回滚源重建与 Research child 原子恢复）。正文冲突返回 409 `page-changed`，无效计划或不可复用的旧断点返回 409 `restart-required`（分块问题附带 `reason=pdf-changed` 或 `source-changed`），只有显式传 `allowRestart: true` 才可核对来源后从头采集。研究快照变更时需另传 `acceptSourceChange: true`，否则继续返回 409 |
| `api/jobs/[id]/url-auth/route.ts` | POST | 401/403 URL 凭据授权（校验最新挑战事件、建加密 grant 并重排） |
| `api/history/route.ts` | GET | 当前主题 Saga 操作时间线 |
| `api/history/[id]/diff/route.ts` | GET | 单次操作 `preHead..postHead` unified diff |
| `api/history/[id]/revert/route.ts` | POST | 前向 Saga 回滚操作 |
| `api/search/route.ts` | GET | 当前主题或 `scope=all` 跨主题搜索（`recent=1` 返回最近阅读） |
| `api/graph/route.ts` | GET | 当前主题有效页面与去重有向边图谱数据 |
| `api/evidence/route.ts` | POST | 追加逐页掌握度证据（写前校验 slug 存在） |
| `api/mastery/route.ts` | GET | 全量 lite / 单页完整 verdict / `due=1` 到期复习清单 |
| `api/quiz-variant/route.ts` | POST | 校验测验块指纹后生成临时换情境练习题（无写入） |
| `api/reading-progress/route.ts` | GET / POST | 跨设备阅读进度读取/差异对比与 `save`/`acknowledge` 写入 |
| `api/explain-cards/route.ts` | GET / POST / PATCH | 读者背景仅取本主题的讲解起点。列出、流式生成/重试或整页折叠深入解释卡片 |
| `api/explain-cards/[id]/route.ts` | PATCH / DELETE | 带基准编辑、折叠、释放超时生成或删除解释卡片 |
| `api/explain-cards/[id]/merge/route.ts` | POST | 带基准将解释卡片与引用例图经同一 Saga 并入正文 |
| `api/highlights/route.ts` | GET / POST | 列出或创建单块选区高亮（DB 主存）。创建时可带 `selection.linkPoint`，首字符和可选末字符（`last`）的原链接偏移与标题内偏移均须为非负安全整数 |
| `api/highlights/[id]/route.ts` | PATCH / DELETE | 修改高亮颜色或删除高亮 |
| `api/profile/route.ts` | GET / PUT | 全局读者设置，返回个人背景、引导状态和各主题讲解起点。PUT 将纯空白个人背景清空，其他文本保留原格式。按显式主题 ID 差量提交，重复 ID 返回 400，失效 ID 返回 404，整批原子保存 |
| `api/settings/route.ts` | GET / PUT | 全局设置。工作台视图 `?view=workspace` 返回生效的联网状态、已配置服务及脱敏账号状态。旧视图只返回当前服务的独立密钥。联网搜索与模型设置共用 `api/settings/local-model-request.ts` 约束，本机同源方可查看或选择连接名。指定服务、选择账号及更新独立密钥在同一事务处理，过期或跨服务选择返回 409。工作台在本机和非本机切换或编辑 DeepSeek、智谱时都须核对计费来源与密钥版本，缺失或过期整批返回 409。单账号自动复用不产生手选绑定。旧设置接口兼容无版本的写入。暂停且无可用账号时两端均可清除旧独立密钥，保留失效绑定。缺服务名的旧式密钥写入只允许当前为 Tavily |
| `api/settings/models/route.ts` | GET / PUT / POST | PUT 接受单条模型路由或 `createApi` / `editApi`，按 revision 原子保存连接及可选默认模型。GET/PUT 仅投影页面管理的地址和候选模型，密钥只写。脱敏模型路由读写。PUT 的最终目标（含取消单独配置后继承的默认服务）缺少可用本地 OAuth 授权时返回 409 notReady，原配置不变。GET `?view=oauth` 返回云授权本地状态与回调 URI，POST 支持 `oauthStart/Finish/Poll/Cancel/Verify/Disconnect`，回调校验服务、来源、浏览器与一次性 state。保留本机 Codex 独立登录状态机与只读的 POST `discover` 操作，后者只接受 action 并返回已安装的 CLI 标识。status 另含 agy 连接状态，Copilot、Pi、Qwen Code 和 OpenCode 仅检测安装，不通过推理探测登录（即使未配 `WIKI_API_KEY` 仍强制回环 Host、存在时的 `Sec-Fetch-Site: same-origin` 与同源 `Origin`；写请求仅接受同源 `application/json`；经本路由 `json()` 返回的响应（含认证链接）均设置 `Cache-Control: no-store, private`） |
| `api/settings/models/oauth/[provider]/route.ts` | GET | 仅返回无应用数据的中转页，清除回调参数后同源提交。换码在受保护的模型管理 POST 中执行 |
| `api/usage/route.ts` | GET | 全局或按 `subjectId` 查询 LLM 用量，返回任务和模型明细及趋势。`today` 从服务器本地零点按小时统计，滚动 7/30 天和全部时间按日统计，默认 30 天 |
| `api/session/route.ts` | POST | 用 `WIKI_API_KEY` 换取 HttpOnly `wiki_session` cookie |
| `api/reset/route.ts` | POST | 写锁内先恢复未决发布。单主题重置时指定的 slug 不存在则返回 404，禁止回退到其他主题。全局重置仅保留或重建 `general`。清理正文的事务同时移除保留主题的自动简介和来源标记，保留手填描述 |
