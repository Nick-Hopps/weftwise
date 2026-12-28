# weftwise — 项目架构导航

> 个人知识管理 Web 应用：由 LLM 从原始资料（Markdown / HTML / PDF / 纯文本 / URL）增量构建并维护一个可持久化、相互交叉引用的 Wiki 系统。

> [项目原则](README.md#项目原则)　核心目标是生成高质量、可信、容易理解的知识内容。完全 AI-Native，成文无需用户介入。内容护栏和校验保持轻量，随模型进步精简。
>
> 每项需求在设计和开发前，先判断是否符合这三条原则。若有冲突，说明原因并建议暂停开发或调整方案。

---

## 一、项目愿景

- **目标**：将"读到的任何东西"通过 LLM 代理自动组织成一个带 wikilink 的知识网络。
- **核心工作流**：读资料 → LLM 规划变更 → 校验 → 写入 vault → Drizzle/SQLite 索引 → git 提交（Saga 事务）。
- **UX 原型**：自适应工作台——桌面端为可折叠左导航栏 / 中央阅读或工作区 / 右侧可停靠或抽屉式 `ContextPanel`（目录、批注、关联、信息）与悬浮/可停靠 `AskAiFloatingPanel`；窄屏与移动端切换为 `MobileSidebar` + `ContextDrawer` 抽屉与底部问答面板。
- **多主题（Subject）**：知识库按 **Subject** 划分独立工作区（`general` / `<custom>`），同名 slug 在不同 subject 中互不污染；跨主题用 `[[other-subject:Page]]` 显式引用。
- **部署**：Next.js 15（App Router）全栈 + 独立 worker 进程 + 共享 vault/SQLite 数据卷。

---

## 二、技术栈

| 分类 | 选型 |
|------|------|
| 框架 | Next.js 15 (App Router) + React 19 + TypeScript 5 |
| 样式 | Tailwind CSS 3.4 + class-variance-authority + 自定义 CSS 变量主题 |
| 状态 | Zustand（客户端 UI 状态，持久化版本以 `src/stores/ui-store.ts::UI_STORE_VERSION` 为准，当前 v9）+ TanStack React Query |
| 数据库 | better-sqlite3 12 + Drizzle ORM 0.38 + FTS5 全文检索 + 向量语义检索（page_embeddings BLOB + JS cosine） |
| LLM | Vercel AI SDK 5 + 18 种供应商（Anthropic / OpenAI / Google / DeepSeek / Mistral / xAI / Ollama / OpenAI-compatible / Codex CLI / Claude Code / Antigravity CLI / GitHub Copilot CLI / Pi / Qwen Code / OpenCode / Google Cloud OAuth / OpenRouter OAuth / Hugging Face OAuth）|
| Markdown | unified / remark / rehype + gray-matter（frontmatter）+ rehype-pretty-code（Shiki 高亮）+ @uiw/react-md-editor |
| 其它 | simple-git（Vault git 提交）、PDF.js 6（`pdfjs-dist`）、turndown（HTML → MD）、cytoscape（图可视化）、zod（Schema）|

---

## 三、架构总览

### 进程与职责分离

```
┌──────────────────────────┐        ┌────────────────────────────┐
│ Next.js (Web / API)      │        │ Worker Process (tsx)        │
│ ──────────────────────   │        │ ──────────────────────────  │
│ · App Router 页面        │        │ · 从 jobs 表拉取任务        │
│ · /api/* Route Handlers  │──enq──▶│ · 多阶段 LLM 调用           │
│ · 读/同步写/流式问答/入队 │        │ · 写 vault + SQLite + git   │
└──────────┬───────────────┘        └──────────┬──────────────────┘
           │                                   │
           │     ┌────────────────────── 共享卷 ───────────────────┼─────────────┐
           └────▶│ vault/  (git repo)                              │  wiki.db    │◀────┘
                 │ ├── wiki/<subject>/*.md                         │  SQLite +   │
                 │ ├── raw/<subject>/...                           │  FTS5       │
                 │ ├── assets/<subject>/...                        │             │
                 │ └── .llm-wiki/{sources,reading-path}/<subject>/ │             │
                 └─────────────────────────────────────────────────┴─────────────┘
```

### 关键架构决策

| 决策 | 选择 | 理由 |
|------|------|------|
| 长任务执行 | 独立 worker 进程（`src/server/worker-entry.ts`）| Route Handler 生命周期不可靠；worker 提供清晰的任务管理 |
| Wiki 写入 | Saga 事务模式：内存 changeset → validate → fs → SQLite tx → git commit | fs + SQLite + git 无法组成真正的 ACID；需要可恢复的补偿流 |
| LLM 产出 | 结构化结果经 Zod 校验；Writer 文本经 `assembleWriterPage` 组装 | 底层统一 `streamObject` / `streamText` + 聚合；模型不负责 frontmatter/path，长文避免 JSON 封套 |
| Wikilink 解析 | 单一 `resolveWikiLinkTarget()`（`src/server/wiki/wikilinks.ts`）| 避免前端/indexer/lint/LLM 校验多份实现语义漂移 |
| 并发控制 | `vault-mutex.ts` + Worker 的 Ingest 有界并发/非 Ingest 独占 + SQLite WAL | Worker 按设置连续领取和补位。单次采集按页衔接写作、增强与核查，定稿摘要可用空余名额。同主题同页按计划登记顺序写作，恢复和提交时核对正文版本。提交中断时先核对 Git 和发布记录，已提交的采集只补记结果。所有 vault 提交仍由进程内队列和跨进程文件锁串行保护。见[采集并行化](docs/specs/2026-12-27-ingest-parallelism.md) |
| 源数据 | `vault/.llm-wiki/sources/<subject>/*.json` 同时落地 | 仅页面/来源等索引可重建；会话、设置、阅读记录、证据、高亮和未并入的解释卡片以 DB 为主存 |
| Subject 隔离 | first-class `subjects` 表 + `pages` 复合 PK `(subject_id, slug)` + `path UNIQUE` | 跨主题同名 slug 合法；fs 路径仍唯一；删除 subject 级联清理全部关联数据（DB 单事务 + vault 目录 + git commit），仅「有 active job」与「被跨主题引用」禁删 |
| 默认 Subject 的形态 | `general` 是**零 project 时的自动兜底**，非受保护特例 | 任何 project（含 `general` 与当前 active）均可删；不变量「**至少有一个 project**」由 `subjectsRepo.ensureDefaultSubject()` 在删除尾部与启动期（`db/client.ts::ensureSubjectsAndGeneral`，仅零 project 才建）维护；读路径统一走只读 `subjectsRepo.getFallbackSubject()`（general → 首个 → null）；仅全局 `/api/reset` 经 `ensureGeneralSubject()` 确保 `general` 存在 |
| Subject 解析 | `src/server/middleware/subject.ts::resolveSubjectFromRequest()`（先 ID：`?subjectId ?? body.subjectId`，空再 slug：`?s ?? body.subjectSlug ?? cookie wiki_subject`，缺省走 fallback）| 服务端唯一真实源；body ID 优先于 `?s=`，未知 ID 返回 404；前端通过 store + cookie 同步 |
| 逐页掌握度 | append-only `page_evidence` 证据流 + 读时纯函数派生（`server/profile/mastery.ts`），**不建物化表** | 规则可迭代无需重算，衰减按 `now` 计算，结论可回溯到原始条目与时间戳 |
| 数学定界符归一的落点 | **落库侧**（Saga `createChangeset` + Subject ZIP 导入），渲染侧刻意不兜底 | remark-math 只认 `$…$` / `$$…$$`，而归一函数（`lib/math-delimiters.ts`）会改字符串长度、破坏阅读页 `selectionBlocks` offset。不变量由写入侧守住：`createChangeset`（15 处写入漏斗）在 `validateChangeset` 前与 ZIP 导入处统一归一 `\(…\)`/`\[…\]` 并重铺同行跨行 `$$` 围栏（公式体内 `\(` 原样保留）；存量走 `npm run vault:repair-math-delimiters`；Health 确定性 lint `malformed-math` 复用同一干跑计数，Fix pre-pass 原文送漏斗归一、拒绝页零写入记 `failed`。见 `docs/specs/2026-09-16-math-fence-reflow-and-lint.md` |
| 正文交互能力 | 由最外层调用方**显式授予**（`renderMarkdown(..., { interactive })`），中间层与展示层不得推断 | `renderMarkdown` 有 7 个外部消费方，其中 6 个无页面身份；若由 `PageRenderer` 自行构造，编辑器预览会错长判分按钮 |
| Health 处置写范围与归因 | 按**该 finding 的处置落点**（`fixWritableSlugs` / `pageHasInboundLinks` 等），**不按 `finding.pageSlug`** | `pageSlug` 只是挂载点：orphan 补链写在源页，contradiction 常改对侧页；按 `pageSlug` 控写白名单或归因会拒写或误标 `skipped` |
| 处置未解决时的可见性 | 仅 `fixed` 从 Health 列表移除；`skipped`/`failed` 保留标注并可重试（`isUnresolvedOutcome`） | 隐藏未解决项等于谎报已处理；零写入需区分门控阻断（`failed`）与模型主动留置（`skipped`） |
| 选中文本高亮的落点 | 独立表 `page_highlights`（DB 主存），**不改写 vault 正文**；块级复用 `PersistedMarkdownBlockAnchor`，块内用可见文本 `quote` + `occurrence`，有自动标题时另存链接字面坐标 `linkPoint` | 避免每次高亮走 Saga/git 或被重写吞掉，也避免 Markdown 源码 offset 错位（代价：无 git、`db:rebuild` 不可重建）。高亮不写 `page_evidence`、不入队 job；上色走几何覆盖层（`Range.getClientRects()` 合成等高色带，规避 `::highlight()` 与 KaTeX 混排碎块及包 span 冲突），可见文本投影跳过 KaTeX 隐藏 MathML。见 `docs/specs/2026-09-04-highlight-overlay.md` |
| 主题学习路线（推荐阅读顺序） | **单一有序清单** `vault/.llm-wiki/reading-path/<subject>/order.json`（Saga auxiliary，与 `index.md` 同提交）+ 逐页 frontmatter `pathSummary`（不渲染） | 避免双套数据在阈值处断层；≤ n 篇整体重排，> n 篇标题全景选锚点，放不下才退检索候选（`n = min(输出预算, 输入预算 contextWindow 缺省 32k, 质量上限 fullRerankLimit=80)`；FTS `unicode61` 中文长查询召回差不能当主路径）。LLM 输出经 `reading-path/order.ts` 确定性修成完整排列（软顺序无编号）；ingest 在 `finalizeIngest` 内联，其他建页路径入队去重 `reading-path` job。见 `docs/specs/2026-09-28-reading-path.md` |

### 当前阅读与数据边界

- 跨设备阅读按主题与页面在 `page_reading_progress` 独立记录最后位置、最远进度与已确认正文基准。侧栏恢复未完成位置，阅读状态与掌握度分开。详见 [桌面工作台 P3](docs/specs/2026-12-16-desktop-workspace.md)。
- 阅读页支持选区深入解释卡片、四色高亮、quiz 判分、掌握度图层与到期复习清单。解释卡片及例图通过同一 Saga 并入 vault。成功后仅删除与并入版本一致的卡片，另一窗口保存的新稿仍保留。失败可核对后重试。
- `db:rebuild` 只恢复 vault 可推导的数据；Subject ZIP 只迁移 manifest、Wiki、raw、vault 资产和来源 sidecar，不包含独立 DB 应用状态或 git 历史。备份边界见 [README](./README.md#数据目录)。
- 讲解起点在「设置 → 个性化」按主题独立保存于 SQLite，初始为空。主题描述不提供读者背景。仅补讲在没有起点时使用全局个人背景。见 [按主题设置讲解起点](docs/specs/2026-12-24-teaching-start.md)。
- 主题创建未指定 slug 时由 Web 调默认模型生成，冲突自动加数字后缀。Worker 以 `subject-description` 任务为已有正文的主题补空描述，包含启动时的存量检查。重置时仅清除保留主题的自动简介及来源标记。见 [主题信息自动生成](docs/specs/2026-12-24-subject-metadata.md)。
- 取消采集会保留可复用的断点。继续时沿用原任务，需从头采集时先确认额度消耗。彻底删除只清理任务、日志、断点及独占且无引用的来源和原文件。见 [已取消采集的继续与彻底删除](docs/specs/2026-12-27-cancelled-ingest-actions.md)。
- Web 直接处理流式 Query/解释卡片以及同步页面与应用状态写入；Ingest、Lint、Curate、Research、Fix、Save-to-Wiki、re-enrich、embedding 和生图等 job 交给 Worker。页面/资产写入共用 Saga；Subject 导入/删除、来源清理与 reset 有各自受锁保护的生命周期流程。
- Cognitive Lens / reshape 和定期维护 sweep 已退役；手动/对话触发 re-enrich 保留。

### 模块结构图

```mermaid
graph TD
    Root["(根) weftwise"] --> App["src/app<br/>Next.js App Router"]
    Root --> Server["src/server<br/>后端业务逻辑"]
    Root --> Components["src/components<br/>React UI 组件"]
    Root --> Lib["src/lib<br/>共享工具"]
    Root --> Hooks["src/hooks<br/>React Hooks"]
    Root --> Stores["src/stores<br/>Zustand 客户端状态"]

    App --> AppApi["api/<br/>Route Handlers"]
    App --> AppRoutes["(app)/<br/>页面路由"]

    Server --> SrvAgents["agents/<br/>多 Agent 与工具"]
    Server --> SrvDb["db/<br/>Drizzle + repos"]
    Server --> SrvWiki["wiki/<br/>Saga 事务核心"]
    Server --> SrvJobs["jobs/<br/>任务队列"]
    Server --> SrvLlm["llm/<br/>多供应商路由"]
    Server --> SrvSrc["sources/<br/>原始文档解析"]
    Server --> SrvSvc["services/<br/>任务处理器"]
    Server --> SrvReadingPath["reading-path/<br/>学习路线与进度"]
    Server --> SrvSearch["search/<br/>混合与联网检索"]
    Server --> SrvSubjects["subjects/<br/>ZIP 导入导出"]
    Server --> SrvProfile["profile/<br/>掌握度与难度"]
    Server --> SrvEval["eval/<br/>可理解性指标"]
    Server --> SrvGit["git/<br/>vault 版本控制"]
    Server --> SrvMw["middleware/<br/>鉴权+Subject"]
    Server --> SrvCfg["config/<br/>env 与路径"]

    Components --> CompLayout["layout/<br/>Shell/Header/Sidebar/ContextPanel"]
    Components --> CompUi["ui/<br/>设计系统原语"]
    Components --> CompWiki["wiki/<br/>阅读与编辑"]
    Components --> CompChat["chat/<br/>对话 UI"]
    Components --> CompSearch["search/<br/>命令面板"]
    Components --> CompGraph["graph/<br/>图可视化"]
    Components --> CompDash["dashboard/<br/>探索首页"]
    Components --> CompHealth["health/<br/>知识库体检"]
    Components --> CompHistory["history/<br/>版本与阅读历史"]
    Components --> CompSources["sources/<br/>来源目录"]
    Components --> CompSubjects["subjects/<br/>主题管理"]
    Components --> CompTags["tags/<br/>标签治理"]
    Components --> CompTasks["tasks/<br/>任务中心"]
    Components --> CompShared["shared/<br/>全局组件"]

    click App "./src/app/AGENTS.md" "查看 App 模块文档"
    click Server "./src/server/AGENTS.md" "查看 Server 模块文档"
    click Components "./src/components/AGENTS.md" "查看 Components 模块文档"
    click Lib "./src/lib/AGENTS.md" "查看 Lib 模块文档"
    click SrvAgents "./src/server/agents/AGENTS.md" "查看 Agents 子模块文档"
    click SrvDb "./src/server/db/AGENTS.md" "查看 DB 子模块文档"
    click SrvWiki "./src/server/wiki/AGENTS.md" "查看 Wiki 子模块文档"
    click SrvJobs "./src/server/jobs/AGENTS.md" "查看 Jobs 子模块文档"
    click SrvLlm "./src/server/llm/AGENTS.md" "查看 LLM 子模块文档"
    click SrvSvc "./src/server/services/AGENTS.md" "查看 Services 子模块文档"
    click SrvSrc "./src/server/sources/AGENTS.md" "查看 Sources 子模块文档"
```

---

## 四、模块索引

| 路径 | 一句话职责 | 文档链接 |
|------|------------|----------|
| `src/app/` | Next.js App Router，包含页面（含 `(app)/subjects`、`(app)/tasks` 等工作台）与 `/api/*` Route Handlers | [查看](./src/app/AGENTS.md) |
| `src/server/` | 所有后端业务代码（"server-only"），分层为数据/事务/任务/LLM/服务/中间件 | [查看](./src/server/AGENTS.md) |
| `src/server/agents/` | Ingest/Re-enrich multi-agent runtime + 全 runner 共用的 29 个 builtin tool、9 个 ToolProfile 与执行策略 | [查看](./src/server/agents/AGENTS.md) |
| `src/server/db/` | Drizzle schema、SQLite 单例、20 个领域 repos + FTS5 | [查看](./src/server/db/AGENTS.md) |
| `src/server/wiki/` | Saga 事务核心 + page plan/apply + metadata/link 窄写内核（subject-aware） | [查看](./src/server/wiki/AGENTS.md) |
| `src/server/reading-path/` | 主题学习路线（容量推算/排序修复/文件存储/连接与文末导航）与跨设备阅读进度纯逻辑 | 见 `src/server/AGENTS.md` |
| `src/server/search/` | 向量语义检索与七种联网搜索服务：vector-math / semantic-search / hybrid-retrieval / web-search / web-search-accounts / web-search-providers / eval-metrics | 见 `src/server/AGENTS.md` |
| `src/server/jobs/` | 任务队列（SQLite 持久化）+ worker 轮询 + 原子状态迁移 + SSE 事件发射 | [查看](./src/server/jobs/AGENTS.md) |
| `src/server/llm/` | 18 种供应商路由（含本机 CLI 与云 OAuth）、task-router（defaults < task < override）、结构化输出、向量嵌入与 Prompts | [查看](./src/server/llm/AGENTS.md) |
| `src/server/services/` | 任务/工作流编排：ingest/query/lint/fix/curate/research/re-enrich/reading-path/embedding + PendingAction/Research 审批与 provenance 对账（强制 subjectId） | [查看](./src/server/services/AGENTS.md) |
| `src/server/sources/` | 上传文件解析与持久化 + URL 引用实体 + worker 侧 SSRF-safe 临时抓取与加密认证 grant | [查看](./src/server/sources/AGENTS.md) |
| `src/server/subjects/` | Subject ZIP 导入导出（manifest + wiki/raw/assets/sources/reading-path）；导入前校验路径，持锁写入、索引与提交，失败补偿 | `src/server/subjects/subject-archive{,-core}.ts` |
| `src/server/profile/` | 读者背景、逐页掌握度、掌握度报告与难度后验纯函数及 I/O 适配 | `src/server/profile/` |
| `src/server/eval/` | 可理解性 rubric 聚合与对比指标 | `src/server/eval/comprehensibility-metrics.ts` |
| `src/server/git/` | vault 仓库初始化、commit、restoreToHead 与 runtime excludes | `src/server/git/{git-service,vault-runtime-excludes}.ts` |
| `src/server/middleware/` | `requireAuth` + `requireCsrf` + `resolveSubjectFromRequest` + 单租户 user 解析 | `src/server/middleware/{auth,subject,user}.ts` |
| `src/server/config/` | env schema（zod）、`vaultPath()` 与 Codex、云模型凭据目录安全检查 | `src/server/config/{env,codex-home}.ts` |
| `src/components/` | React UI 组件（布局 / 设计系统 / wiki 阅读与编辑 / chat / search / graph / dashboard / health / history / sources / subjects / tags / tasks / shared）| [查看](./src/components/AGENTS.md) |
| `src/lib/` | 共享工具：`contracts.ts`（所有 domain 类型）、`cn.ts`、`slug.ts`、`api-fetch.ts`、`markdown-client.ts`、`i18n/`、`theme/` 等 | [查看](./src/lib/AGENTS.md) |
| `src/instrumentation-client.ts` | App Router 开始站内跳转时发出本地通知，供标签页取消延迟写入 | `src/lib/workspace-navigation.ts` |
| `src/hooks/` | 客户端 hooks，含任务流（`use-job-stream`，含采集同页等待事件）、搜索、主题切换、阅读进度/列表、高亮（`use-text-selection` 与 `use-highlights` 同步链接坐标）/解释卡/证据、目录、弹层焦点、快捷键及高频事件值去重（`use-distinct-state`） | `src/hooks/` |
| `src/stores/` | Zustand 客户端状态：`ui-store`（侧边栏、上下文面板、暗黑模式、`currentSubjectId/Slug`、`conversationBySubject` 等）| `src/stores/ui-store.ts` |
| `scripts/` | 18 个顶层维护/修复/回填/评估脚本（`rebuild-cache`、`repair-*`、`backfill-*`、`eval-*`、`test-report` 等）、3 个版本脚本（`version/*`）与 Docker 启动脚本（`docker-start.sh`） | `scripts/` |

---

## 五、运行与开发

### 必备环境变量

```bash
VAULT_PATH=./data/vault          # vault 目录（含 git 仓库）
DATABASE_PATH=./data/wiki.db     # SQLite 数据库文件
WIKI_API_KEY=<可选>              # 不设置 = 本地开发放行；设置 = 需要 Bearer / cookie 鉴权
WORKER_POLL_INTERVAL_MS=2000     # worker 轮询间隔（默认 2s）
```

LLM 配置存放于 `llm-config.json`（参考 `llm-config.example.json`；纯本机 Codex CLI / Claude Code / Antigravity CLI / GitHub Copilot CLI / Pi / Qwen Code / OpenCode 参考 `llm-config.cli.example.json`），不入版本库。页面可添加和编辑模型 API，密钥加密写入连接，解密密钥在数据库同目录的 `.model-api-key`。手写连接使用 `apiKeyEnv`，页面只读。首次未配置时 Worker 等待页面或手动创建配置文件。见 [模型 API 配置](docs/specs/2026-12-27-model-api-settings.md)。

### 常用脚本（来自 `package.json`）

| 命令 | 说明 |
|------|------|
| `npm run dev` | 仅启动 Next.js 开发服务器 |
| `npm run dev:all` | **同时启动 Next.js + worker 进程**（推荐开发使用）|
| `npm run build` | 生产构建（`next build`，`output: 'standalone'`）|
| `npm run start` | 启动已构建的 Next.js |
| `npm run start:all` | 同时启动 Next.js + worker |
| `npm run lint` | ESLint（`eslint-config-next`）|
| `npm test` / `npm run test:watch` | Vitest 全量运行 / 监听 |
| `npm run test:report` | 运行 Vitest 并生成按功能聚合的 HTML 报告 |
| `npm run mastery:report` | 逐页掌握度与证据报告（参数见脚本 Usage） |
| `npm run vault:repair-bare-callouts` | 给缺 `> ` 引用标记的存量 callout 补引用块；**默认 dry-run**，`-- --apply` 才持锁落盘并 reindex（不 commit）。`[!diagram]` 的尾随段落不吸收，落盘后需人工核对归属 |
| `npm run vault:repair-math-delimiters` | 存量 LaTeX 原生定界符归一（`\(…\)` / `\[…\]` → `$…$` / `$$…$$`）；**默认 dry-run 只打印报告**，`-- --apply` 才持锁落盘并按 subject reindex（不 commit）|
| `npm run vault:backfill-reading-path` | 存量主题学习路线回填：为需要的 subject 入队 `reading-path` job 补齐 `pathSummary`、生成 `order.json` 并重渲染 `index.md`；**默认 dry-run**，`-- --apply` 才入队（需 worker 运行）|
| `npm run vault:repair-figure-whitespace` | 存量白底核查位图裁留白并把长边缩至 640px（跳过满幅插画）；**默认 dry-run**，`-- --apply` 持 vault 锁原地改写（不 commit）|
| `npm run db:seed-mastery-evidence` | 掌握度验证用的证据播种（会写 DB，参数见脚本 Usage） |
| `npm run vault:repair-quiz-separator` | 存量 quiz 分隔符修复；先用 `-- --dry-run` 检查 |
| `npm run db:generate` | drizzle-kit 生成迁移 |
| `npm run db:migrate` | drizzle-kit 应用迁移 |
| `npm run db:migrate-subjects` | 一次性脚本：legacy DB/vault → subject-aware（备份 → backfill → git mv）|
| `npm run db:rebuild` | 灾难恢复：从 vault 全量重建 SQLite 缓存（`scripts/rebuild-cache.ts`，运行前自动抢 vault 写锁，抢不到会报错提示先停 worker）|
| `npm run db:backfill-source-presentation` | 存量回填：为 Ingest 联网核查导入的 `web-*.md` 网页快照补写标题/描述（`scripts/backfill-source-presentation.ts`，支持 `--dry-run` / `--force`，只写展示字段、可重复执行。按来源声明解码，损坏文件逐份告警并跳过）|
| `npm run eval:retrieval` | 检索评估基线：临时 DB/vault 上跑 FTS / 向量 / 混合 RRF 三路 recall@5/10 + MRR（`scripts/eval-retrieval.ts` + `scripts/fixtures/retrieval-golden.json`，未配置 embedding 时向量路跳过、混合路退化为纯 FTS）|
| `npm run eval:comprehensibility` | 可理解性评估：对指定页面 md 文件按五维 rubric（难点展开/案例走通/推理连贯/术语先定义/结构）LLM 逐页打分，支持 `--out`/`--label`/`--compare`（`scripts/eval-comprehensibility.ts`，指标纯函数在 `src/server/eval/comprehensibility-metrics.ts`，基线留底 `docs/eval-baselines/`）|

---

## 六、测试策略

> vitest 已配置（`vitest.config.ts`），测试位于各模块 `__tests__/`，数量与结果以本轮 `npm test` / `npm run test:report` 为准。默认环境 `node`；组件测试用 `.test.tsx` + `// @vitest-environment jsdom` + `@testing-library/react`。**坑**：Node ≥22 自带实验性 `globalThis.localStorage`（无 `--localstorage-file` 时为 `undefined`），jsdom 不覆盖已有全局键，须在所有 `@/stores/*` import **之前** `import '@/test/local-storage-shim'`；`rerender` 须传新建 JSX 元素防 React 按引用相等 bail-out。
> 已覆盖：Wiki/Saga/agents/ingest/DB/search/lint/Health 全链路、29 个 builtin 与 9 个 Profile/compile policy、跨 Subject 只读/History/workflow/选区配图审批、`wiki.move`、frontmatter 往返、窄写与串行 Guard、Research provenance、URL 抓取与 SSRF、以及真实 SQLite/WAL 锁定的 worker 心跳、双进程 claim、租约、终态顺序、同毫秒续播与手动 FTS 一致性。

---

## 七、编码规范

- **强 TypeScript**：所有领域类型集中在 `src/lib/contracts.ts`（避免循环依赖与双向漂移）。
- **"server-only" 屏障**：`src/server/**` 不得被客户端组件直接 import（靠 Next.js 的 `runtime = 'nodejs'` + 路径约定）。
- **Wikilink / slug 规则**：唯一真实源为 `src/server/wiki/wikilinks.ts` 与 `src/server/wiki/page-identity.ts`，不得在其他模块复刻；跨主题用 `[[other-subject:Page]]`，无前缀=本 subject。
- **Subject 解析规则**：使用当前工作区上下文的 API 必须经 `resolveSubjectFromRequest()` 解析；`/api/subjects/[id]` 等资源路由按路径 ID 定位，全局设置/会话认证等接口不强加 subject。写接口在缺失 subject 时按需 `required:true` 直接 400；客户端只读 `useUIStore::currentSubject*` 与 `useApiFetch()`，不要手写 cookie/query 拼装。
- **全局设置规则**：`wikiLanguage` 等"全 app 单实例"配置存放在 `app_settings` 表，统一通过 `db/repos/settings-repo.ts` 读写；服务层（ingest / query / lint）每次调用时实时读取，UI 修改无需重启 worker；server 是唯一真实源，**不要**镜像到 Zustand。
- **LLM 输出**：**模型不负责文件格式**——结构化任务用 `streamObject` 聚合 + Zod schema；长文任务（ingest writer v7 起）允许 `streamText` 文本产出，但必须经服务端确定性组装 frontmatter/path（`agents/runtime/assemble-writer-page.ts`）与 parse 往返校验后才进 changeset，禁止让模型直出完整 markdown 文件落盘。
- **Saga 顺序**：`createChangeset(jobId, subject, entries)` → `validateChangeset` → `applyChangeset` 获取 vault 写锁并恢复遗留的 pending 操作，再做本次前置检查（`assertCanApply` / `expectedPreHead` / 主题维护态与 epoch / `assertBaseVersion`；前置检查失败直接抛错并释放锁，不触发回滚）→ 写 `operations.pending` + `preHead` → 写 fs → SQLite 事务 → git commit（message 含 `[subject:<slug>]` 与 `[cs:<id>]`）→ 标记 `applied` → 释放锁；进入写入区后任一步失败由 `applyChangeset` 内部自动调用 `rollbackChangeset` 补偿并外层释放锁，调用方不得重复回滚。
- **工具治理规则**：Query 永远只持有 read/propose 工具，写入必须先生成 PendingAction 并由独立批准 API 消费；Fix/Curate 真实写工具必须同时经过精确 ToolProfile、job capability、allowedSet/Guard。metadata/link 小改优先使用 `wiki.metadata.patch` / `wiki.link.ensure`，不得用通用正文重写扩大权限面。
- **路径风格**：TS 路径别名 `@/*` → `src/*`。
- **检索改动纪律**：改动 `src/server/search/**`（hybrid-retrieval / semantic-search / vector-math）或调整其参数（如 `RRF_K`/`VEC_K`）时，须附带 `npm run eval:retrieval` 前后对比数字（recall@5/10 + MRR），指标计算纯函数见 `src/server/search/eval-metrics.ts`。
- **可理解性改动纪律**：改动 writer / enricher 的 prompt 或 exposition/augmentation 指令时，须附带 `npm run eval:comprehensibility` 同源样本前后对比分（五维 rubric，指标纯函数见 `src/server/eval/comprehensibility-metrics.ts`；基线留底在 `docs/eval-baselines/`）。
- **难点表**：概念难度先验存 `concept_difficulties`（`db/repos/difficulty-repo.ts`）；ingest 内由 plan 透传，writer 按条目分配讲解预算，verifier 预算与 writer 深挖档共用 `derivePageDepthTier(difficulties)`。deep create 走 `agents/runtime/sectioned-writer.ts`（大纲 `ingest-writer-outline` → 逐节 `ingest-writer-section` → 拼装并过 `assembleWriterPage`，支持节级续传）；update 与非 deep 保持单发。后验从 `page_evidence` 读时派生（`profile/difficulty.ts::deriveConceptDifficulty`，只升不降、不写回），经 `profile/difficulty-io.ts::buildPageDifficulties` 供深入解释卡片使用。

---

## 八、AI 使用指引

当改动涉及以下场景时，请先阅读对应模块的 `AGENTS.md`（同目录 `CLAUDE.md` 均指向 `./AGENTS.md`）：

- 触到 **vault / git / 数据库** 任一环节 → 阅读 `src/server/wiki/AGENTS.md` 与 `src/server/db/AGENTS.md`（Saga 不能绕过；subject 必须贯通到底）。
- 新增 **LLM 任务类型** → 阅读 `src/server/llm/AGENTS.md`（新增内置 task 时更新 `LLMTaskSchema`；开放 `<pipeline>:<stage>` key 无需扩 schema；同步 `llm-config.example.json` 与对应 prompt。如需带 subject 上下文请在 prompt header 注入）。
- 新增 **Route Handler** → 阅读 `src/app/AGENTS.md`：
  - 写操作必须 `requireAuth(request)` + `requireCsrf(request)`；
  - subject-scoped 路由顶部调 `resolveSubjectFromRequest(request, { required: true, body })`；
  - 长任务只入队 `queue.enqueue(...)`，立即返回 202 + `jobId`，并把 `subjectId` 写到 job params。
- 新增 **客户端组件** → 阅读 `src/components/AGENTS.md`，优先复用 `components/ui/*` 设计系统原语；数据请求一律 `useApiFetch()` 自动带 subject。

**文档同步纪律**：每次开发新功能或修复问题后，须在同一分支内同步更新所有涉及的文档，文档过期视为改动未完成：

- 改动模块的行为、接口、状态机或文件成员 → 更新该模块的 `AGENTS.md`（同步核心约束与成员清单，保持同目录 `CLAUDE.md` 指向 `./AGENTS.md`）；
- 面向用户可感知的变化 → `CHANGELOG.md` 追加一行，并视情况更新 `README.md`；
- 新增或改动环境变量 / LLM 路由 → 同步 `.env.example` / `llm-config.example.json`；
- 有 spec 的需求 → 把评审处置、实现偏差与验证记录回填到 `docs/specs/` 对应文件；
- 提交前用 `git diff --stat` 对照改动路径逐个检查对应文档是否已更新。

---

## 九、Git 协作约定

- 小型维护变更可在当前任务子分支完成；新功能基于当前分支创建 `feat/<需求描述>` worktree。
- commit message 使用英文 Conventional Commit 前缀 + 中文一句话摘要，例如 `feat: 新增页面证据工具`、`fix: 修复任务终态竞态`、`docs: 同步架构文档`。
- 特性分支使用 `--no-ff` 合回基线；merge message 使用 `merge: 合并 feat/<需求描述>：<中文摘要>`，清理 worktree 与分支前先征得用户同意。
- 禁止使用 `功能：`、`修复：`、`文档：`、`重构：`、`测试：`、`合并 feat/...` 等中文类别前缀。

### 版本号自动化（SemVer）

- `post-commit` hook（`.githooks/post-commit` → `scripts/version/post-commit-bump.ts`）在提交后按类型自增 `package.json` 版本，同步 `package-lock.json` 顶部与根包版本号，并 amend 回同一提交。升至 1.0.0 由人工决定。自 1.0.0 起，`feat:` 升次版本，`fix:` 升补丁版本，这两类提交若以 `!` 或 `BREAKING CHANGE:` 标明破坏性变更则升主版本。其余类型不自增。
- 自增规则唯一真实源为 `scripts/version/compute-next-version.ts`（纯函数，有单测）；hook 经 `npm install` 的 `prepare` script 自动接线（`core.hooksPath .githooks`）。
- merge / rebase / cherry-pick、`reset --soft` 压缩重建、amend 均不会重复自增；暂存区不干净时安全跳过；特殊场景用 `SKIP_VERSION_BUMP=1 git commit ...` 显式跳过。设计稿见 `docs/specs/2026-07-20-semver-version-automation.md`。
