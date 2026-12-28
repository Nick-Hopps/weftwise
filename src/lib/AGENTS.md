[根目录](../../AGENTS.md) > [src](../) > **lib**

> 一旦本文件夹内的契约类型、纯函数工具或子目录成员发生变化，请同步更新本文档。

# `src/lib/` — 共享工具与契约

## 模块职责

存放**前后端共用**的领域类型契约与纯函数工具，任何 `src/*` 模块均可 import。原则：**不依赖 DB、不依赖 LLM、不依赖 server-only 逻辑**（仅 `i18n/server.ts` 例外用于服务端 locale 读取）。

## 核心约束与边界

- **契约单一真实源**：`contracts.ts` 定义所有跨前后端共享的类型与 Zod schema（Subject、WikiPage、Job、Source、HealthSnapshot、PendingAction、ResearchRun、ReadingProgress、ExplainCard、Highlight、ModelSettings 等），不得在 `src/server/` 下定义跨端契约。
- **模型连接** `MODEL_API_PROVIDERS` 列出八种 HTTP 接口。`ModelApiEditSchema` 定义页面写入，`ModelProfileView.api` 只提供可编辑连接的非敏感字段。地址与模型 ID 校验在前后端共用。`modelApiBaseURL` 统一处理 Ollama 的空地址。双语文案 `settings.models.cliDefault` 表示由 CLI 选择模型，与任务是否继承默认配置分开。
- **联网搜索** `WebSearchProviderSchema` 是设置、双语服务名和服务端适配器的枚举来源。工作台用 `webSearchConfigured` 与 `webSearchConfiguredProviders` 表达实际可用性，可选的 `webSearchModelAccounts` 提供脱敏的账号选择与失效状态。写入用 `AppSettingsPatchSchema`，`webSearchModelProfile` 字符串表示手选，null 表示明确恢复独立密钥，省略时保持绑定。`webSearchAccountRevisions` 提供不含连接名的版本标识，工作台切换或编辑 DeepSeek、智谱时必须携带 `webSearchAccountRevision`，只改条数不需要。`canRemoveIndependentKey` 表示暂停时可直接清除旧密钥。双语消息区分暂停恢复、需核对后保存、草稿已全部撤销。工作台对 409 抛出 `SettingsConflictError`。
- **讲解起点** `ReaderSettings` 与 `TeachingStartSchema` 供全局 `/api/profile` 读取和差量保存，起点独立于 Subject 和 ZIP，按主题 ID 区分，最多 2000 字符。个性化中英文文案区分还原全部和仅移除失效草稿。
- **主题描述** `Job.type` 包含 `subject-description`，中英文任务名称同步维护。`Subject` 与列表项的 `descriptionGenerated` 仅自动生成时为 true，旧数据缺省视为手填。
- **正文字体**：`ReadingFontSchema` 在设置接口和全局偏好存储中共用，允许 `serif`（默认宋体）、`sans`（黑体）和 `wenkai`（霞鹜文楷）。
- **客户端通信**：`api-fetch.ts` 统一封装 `apiFetch` 与 `useApiFetch()`（GET 自动附 `?subjectId=`，跳过 `SUBJECT_AGNOSTIC` 路径；POST/PUT/PATCH 由调用方在 body 显式传 `subjectId`），禁止组件手写裸 `fetch('/api/...')`。
- **数学定界符零依赖**：`math-delimiters.ts` 必须保持零 React / 零 DOM 依赖，因为服务端 Saga（`createChangeset`）、Subject ZIP 导入与 repair 脚本都会在 Node 进程中 import 它。
- **正文交互显式授予**：`markdown-client.ts::renderMarkdown` 通过模块级稳定组件与每次渲染独立的 MarkdownRenderContext 传递参数，`interactive` 能力只由 Wiki 阅读页显式传入；`createRemarkQuiz` 按 blockquote 内首个 `thematicBreak` 切分问题与答案（语言无关）；wikilink 扫描成链范围保证是提取侧 `server/wiki/wikilinks.ts` 的子集。
- **练习正文定位** `selection-text.ts` 跳过带 `data-md-transient` 的临时题和操作区，阻止选区两端借用原题的 Markdown 块坐标，也避免原题高亮落在同词的新题上。原题折叠答案仍参与文本定位。中英文题目导航名称由 `wiki.quiz.previous` 和 `wiki.quiz.next` 提供。
- **Subject 同步决策**：`subject-bootstrap.ts` 与 `subject-follow.ts` 以服务端页面自报 subject 为事实源，守卫「切换 subject 时 store 先变、URL 后到」的竞态窗口。

## 成员清单

### 契约、通信与核心基础设施

| 文件 | 职责 |
|------|------|
| `contracts.ts` | 全应用领域类型与 Zod schema 单一真实源，`PageSourceDoc.encodingError` 区分解码错误与缺失原件。含用量时间窗 `UsageWindow`、任务与模型分组及服务器时间趋势 `UsageReport`、云模型 `MODEL_OAUTH_PROVIDERS` 与脱敏状态 `ModelOAuthConnections`（`stored` 表示有可移除的本地记录，解密失败时不表示可用）、九种 CLI 白名单 `MODEL_CLI_IDS` 与发现响应 `ModelDiscoverySchema`，以 `ModelAccount` 区分可路由的七种客户端（含 Pi、Qwen Code、OpenCode）与 `ModelConnections` 中可主动查询的登录状态 |
| `api-fetch.ts` | 客户端 `apiFetch` 与自动注入 `subjectId` 的 `useApiFetch()` hook |
| `cn.ts` | `tailwind-merge` + `clsx` 类名合并器 |
| `concurrency.ts` | `runConcurrent` 有界领取就绪项，首错停发并等待在途项，`mapConcurrent` 按输入顺序返回结果，并让各项在追加请求前检查同批首错，`joinConcurrent` 等待固定数量的并行步骤退出 |
| `slug.ts` | 生成值和手填值共用的主题 slug 规范化、长度上限与 `SUBJECT_SLUG_RE`（与 `server/wiki/page-identity.ts` 配合） |
| `route-params.ts` | `wikiSlugFromPath` 逐段解码阅读/编辑路径 slug |
| `path-display.ts` | 安全解码路径 slug，并在同批结果中给同主题同名页补路径 |
| `title-slug-map.ts` | 构建大小写兼容的 `title → slug` 映射 |
| `stable-hash.ts` | 同步非加密 32 位 FNV-1a（`fnv1a`），用于 remark 同步插件内的 quiz 身份 |
| `sse-parser.ts` | 客户端 SSE 帧解析器（`/api/query` 与 `/api/explain-cards` 共用） |
| `error-format.ts` | `describeErrorMessage` 补全 AI SDK `RetryError` 丢失的 `.lastError` 真因 |
| `format.ts` | token 计数等通用数值/文本格式化纯函数 |
| `keyboard.ts` | 键盘事件判定（过滤输入法组合、修饰键与重复按键） |

### Markdown、阅读与批注

| 文件 | 职责 |
|------|------|
| `markdown-client.ts` | 客户端 unified/remark/rehype 渲染管线（GFM、KaTeX 静态叶子（仅注入 renderToString 输出，保留 MathML）、wikilink、callout、quiz、2x 资产图）。网页本地阅读通过 `sourceReader` 保留表内换行、实际序号、尖括号术语、MathML 结构文本、含定界符和转义字符的 TeX 原文（原生定界符用位置映射取回）与可点击链接，图片只显示说明。`DensityImage` 对 SSR 和水合保留 2x 声明，纯客户端创建时在 ref 挂载后才写 `srcset`，避免未提交的树被图片视口监听保留 |
| `math-delimiters.ts` | 零依赖数学定界符归一（`normalizeMathDelimiters` / `normalizeMathDelimitersWithStats`）。`normalizeMathWithOffsets` 用同一次扫描记录公式内容的原始位置，供核查在归一后定位原稿，已独占一行的公式围栏在 CRLF 下也逐字保留 |
| `frontmatter-colons.ts` | 首个 frontmatter 中 ASCII 键后全角冒号的轻量修复（服务端与编辑预览共用） |
| `article-toc.ts` | 正文与目录共用 `createArticleParser`，默认解析 GFM 与数学公式。已取文的网页不再次剥离文件头。`visibleText` 供标题提取和采集比较链接标签共用。`isSafeAliasNode` 供阅读页与采集核查共用，避免把链接、图片或脚注当成可嵌入的 Wiki 别名。mdast 标题标注与目录提取（`remarkArticleHeadings` / `extractArticleToc`）共用唯一 ID。重复序号与自然数字标题冲突时保留首个目标，仅对后来的冲突项使用双短横线后缀 |
| `block-anchor-resolve.ts` | 客户端 Markdown 块锚点定位（解释卡片与高亮共用） |
| `highlight-range.ts` | 可见文本投影（跳过 KaTeX 隐藏 MathML）与块内 `quote + occurrence` DOM Range 解析 |
| `highlight-geometry.ts` | `Range.getClientRects()` 行聚类等高色带合成与几何命中判定 |
| `selection-text.ts` | 正文选区归一化、截断（4000 字）、去重 ID 与最近标题提取 |
| `reading-media.ts` | 生成公式叶子，保留 UTF-16 锚点，隔离链接内媒体操作 |
| `render-cache.ts` | 静态标记 LRU 同时限制条数与键值合计的 UTF-16 码元数，超限单项只展示不缓存。KaTeX 上限为 2,000 项、4,194,304 码元 |
| `reading-metrics.ts` | 中英文词数与阅读分钟估时（250 单位/分钟） |
| `reading-navigation.ts` | 侧栏续读地址、未读完筛选与跨标签一次性搜索定位通道 |
| `reading-notes.ts` | 阅读助手「批注」页签汇总（高亮 + 未并入解释卡）与锚点定位 |
| `scroll-anchor.ts` | `firstBlockBelow` 按有序正文块的实时底边二分定位，重排/切栏位置补偿与 `SCROLLBAR_DRAG` 事件定义。按下时通知阅读意图，移动时在写入位置后用 `CustomEvent.detail` 向当前容器同步传递实际滚动量，上负下正。`followOutlineBy` 和 `consumeOutlineScroll` 按元素和实际位置区分目录自动跟随与手动滚动 |
| `body-font-size.ts` | 阅读字号/行距/宽度 CSS 值与偏好应用（首屏与设置预览共用） |
| `mastery-due.ts` | 复习到期状态与文案派生（`describeMasteryDue`） |

### Subject、搜索、标签与工作台

| 文件 | 职责 |
|------|------|
| `subject-nav.ts` | 可记忆路径判定、`withSubjectParam` 与逐段编码的 `wikiPagePath` / `wikiPageHref` |
| `subject-bootstrap.ts` | `SubjectsBootstrap` 的纯决策（`decideBootstrapSubject`） |
| `subject-follow.ts` | `PageSubjectSync` 的纯决策（`decidePageSubjectSync` / `isRememberablePagePath`） |
| `augmentation.ts` | `AugmentationLevel` 选项表与展示文案 |
| `command-items.ts` | 命令面板快捷指令表与 `>` 指令模式解析/匹配 |
| `search-snippet.ts` | 受控 FTS `<mark>` 片段安全分段解析 |
| `tags.ts` | 标签目录、覆盖率、组合筛选与 Review 清理队列纯分析 |
| `device-appearance.ts` | 首屏明暗配色、跟随系统与本机减少动效判定 |
| `model-tasks.ts` | 任务模型分组和双语用途、场景示例索引。仅供展示，实际任务和读写权限由服务端决定 |
| `workspace-settings.ts` | 工作台脱敏设置查询键与按字段提交逻辑 |
| `workspace-shortcuts.ts` | 12 项全局快捷键定义、平台显示与分发映射 |
| `settings-validation.ts` | 设置表单整数范围校验（`validateIntInRange`） |

### 对话、采集、体检与任务

| 文件 | 职责 |
|------|------|
| `chat-reference.ts` | Ask AI 选区与页面/来源有界引用构造（上限 40 条） |
| `wiki-citation.ts` | Ask AI 内联引用路径、`normalizeCitationUrl` 与 wiki/web 混存拆分 |
| `ask-ai-floating-panel.ts` | 悬浮问答面板定位、尺寸约束与移动 Sheet 手势阈值，快速下拉至少移动 12 px 才关闭 |
| `ingest-input.ts` | 自动采集输入识别（纯 URL / Markdown / 文本）。粘贴与解析共享起始标记，带 YAML 文件头的无标题资料也经 Markdown 解析 |
| `ingest-draft.ts` | 按工作主题暂存与恢复采集草稿 |
| `ingest-files.ts` | 追加时仅对名称、大小、修改时间相同的文件分片比对，类型声明一致且原始字节相同才去重。无法确认时保留选择。`uploadSelectedFiles` 最多并行上传 3 份，按 multipart 解码后的名称判断冲突，同名和版本号相关文件顺序提交。追加版本号可能超过 255 字节时，同扩展名文件顺序提交，结果按选择顺序返回 |
| `pending-ingest-file.ts` | 首页快捷选文件到 `/ingest` 的一次性内存交接 |
| `url-list.ts` | 多行 URL 解析、去重与 `http(s)` 前缀校验 |
| `ingest-auth.ts` | 从持久化事件提取最新 URL 401/403 登录挑战 ID |
| `ingest-phase.ts` | 按持久化事件流推导采集阶段与重试轮次，多页并行时以最早在途阶段为准 |
| `ingest-studio.ts` | 采集工作台里程碑、同页排队提示、预览轮次校验、核查稿恢复与首读存储 |
| `ingest-task-list.ts` | 采集任务列表合并、复用回执恢复与删除、失败摘要、重跑提示与请求参数。任务中心和采集工作台统一识别终态与重试接口返回的失效原因。网页在确认前后被覆盖、PDF 及其他资料的分块变化或无法核实时，中英文失败摘要与重跑提示区分展示。事件和 409 响应都显示原因与额度提示。重跑与采用已变更的研究正文分别由 `allowRestart` 和 `acceptSourceChange` 标记。中英文文案区分继续、重跑确认和彻底删除 |
| `ingest-verification.ts` | 采集核查范围与结果的时间线文案格式化。按 `localRevised` 区分已保留的本地修订和底稿，旧事件不推断修订或检索次数 |
| `health-snapshot.ts` | Health 快照校验与未解决/只读 `handledFindings` 互斥检查 |
| `research-plan.ts` | Research query/候选去重、截断、降级排序与共享上限常量 |
| `research-question.ts` | 待研究问题去重归一化（`normalizeResearchQuestion`） |
| `research-brief-storage.ts` | 研究提示词 sessionStorage 暂存与状态读取（隐私模式安全降级） |
| `research-run-updated-event.ts` | Research run 更新自定义浏览器事件派发与匹配 |
| `job-log.ts` | 任务事件过滤、错误码和摘要提取、时间与语气格式化。`isLogEvent` 排除合成终态，`lastLogError` 只格式化最后一条真实错误 |
| `job-started-event.ts` | 客户端后台任务启动事件契约与类型映射 |
| `workspace-navigation.ts` | 站内导航开始和工作台刷新前的浏览器事件。可能在标签页触发的刷新用 `refreshWorkspace`，使客户端筛选先同步到 App Router |
| `tool-activity.ts` | 工具活动语义图标键、可读日志行与敏感参数脱敏 |
| `task-search.ts` | 任务中心中英文类型匹配与摘要缺项核对 |
| `task-results.ts` | 任务结果页面身份提取、去重与研究候选状态文案 |

### 子目录：`i18n/` 与 `theme/`

| 文件 | 职责 |
|------|------|
| `i18n/config.ts` | 支持的 locale（`en` / `zh-CN`）、cookie 名与规范化 |
| `i18n/server.ts` | 服务端读取 cookie / header locale 与 `getServerI18n()`（`server-only`） |
| `i18n/translator.ts` | 翻译器 `createI18n` 与占位符完整性校验 |
| `i18n/messages/index.ts` | 语言包聚合导出与 `MessageKey` 类型 |
| `i18n/messages/en.ts` | 英文界面文案目录，含编辑预览失败提示、采集并发与子智能体设置说明、设置分类与模型页签搜索关键词 |
| `i18n/messages/zh-CN.ts` | 简体中文界面文案目录，含编辑预览失败提示、采集并发与子智能体设置说明、设置分类与模型页签搜索关键词 |
| `theme/graph-groups.ts` | 图谱三组标签色变量定义（独立于掌握度） |
| `theme/read-theme-vars.ts` | 从 `document.documentElement` 读取运行时 CSS 变量 |
