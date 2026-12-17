# weftwise — 项目架构导航

> 个人知识管理 Web 应用：由 LLM 从原始资料（Markdown / HTML / PDF / 纯文本 / URL）增量构建并维护一个可持久化、相互交叉引用的 Wiki 系统。

> [项目原则](README.md#项目原则)　核心目标是生成高质量、可信、容易理解的知识内容。完全 AI-Native，成文无需用户介入。内容护栏和校验保持轻量，随模型进步精简。
>
> 每项需求在设计和开发前，先判断是否符合这三条原则。若有冲突，说明原因并建议暂停开发或调整方案。

---

## 一、项目愿景

- **目标**：将"读到的任何东西"通过 LLM 代理自动组织成一个带 wikilink 的知识网络。
- **核心工作流**：读资料 → LLM 规划变更 → 校验 → 写入 vault → Drizzle/SQLite 索引 → git 提交（Saga 事务）。
- **UX 原型**："The Triad" 三联布局：左导航树 / 中央阅读或对话区 / 右侧上下文面板（反向链接、元数据、迷你图）。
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
| LLM | Vercel AI SDK 5 + 多供应商（Anthropic / OpenAI / Google / DeepSeek / Mistral / xAI / Ollama / OpenAI-compatible）|
| Markdown | unified / remark / rehype + gray-matter（frontmatter）+ rehype-pretty-code（Shiki 高亮）+ @uiw/react-md-editor |
| 其它 | simple-git（Vault git 提交）、pdf-parse、turndown（HTML → MD）、cytoscape（图可视化）、zod（Schema）|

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
           │     ┌──────────────── 共享卷 ──────────┼─────────────┐
           └────▶│ vault/  (git repo)               │  wiki.db    │◀────┘
                 │ ├── wiki/<subject>/*.md          │  SQLite +   │
                 │ ├── raw/<subject>/...            │  FTS5       │
                 │ └── .llm-wiki/sources/<subject>/ │             │
                 └──────────────────────────────────┴─────────────┘
```

### 关键架构决策

| 决策 | 选择 | 理由 |
|------|------|------|
| 长任务执行 | 独立 worker 进程（`src/server/worker-entry.ts`）| Route Handler 生命周期不可靠；worker 提供清晰的任务管理 |
| Wiki 写入 | Saga 事务模式：内存 changeset → validate → fs → SQLite tx → git commit | fs + SQLite + git 无法组成真正的 ACID；需要可恢复的补偿流 |
| LLM 产出 | 结构化结果经 Zod 校验；Writer 文本经 `assembleWriterPage` 组装 | 底层统一 `streamObject` / `streamText` + 聚合；模型不负责 frontmatter/path，长文避免 JSON 封套 |
| Wikilink 解析 | 单一 `resolveWikiLinkTarget()`（`src/server/wiki/wikilinks.ts`）| 避免前端/indexer/lint/LLM 校验多份实现语义漂移 |
| 并发控制 | `vault-mutex.ts` + worker 的 Ingest 有界并发/非 Ingest 独占 + SQLite WAL | Ingest 可并发处理，所有 vault 写入仍由进程内队列和跨进程文件锁串行保护 |
| 源数据 | `vault/.llm-wiki/sources/<subject>/*.json` 同时落地 | 仅页面/来源等索引可重建；会话、设置、阅读记录、证据、高亮和未并入的解释卡片以 DB 为主存 |
| Subject 隔离 | first-class `subjects` 表 + `pages` 复合 PK `(subject_id, slug)` + `path UNIQUE` | 跨主题同名 slug 合法；fs 路径仍唯一；删除 subject 级联清理全部关联数据（DB 单事务 + vault 目录 + git commit），仅「有 active job」与「被跨主题引用」禁删 |
| 默认 Subject 的形态 | `general` 是**零 project 时的自动兜底**，不是受保护的特例 | 任何 project（含 `general`、含当前 active）都可删；不变量是「**至少有一个 project**」，由 `subjectsRepo.ensureDefaultSubject()` 在**删除路径尾部**与**启动期**（`db/client.ts::ensureSubjectsAndGeneral` 判据＝零 project 才建）两处维护。判据必须是「零 project」而非「没有 general」——后者会让用户删掉的 `general` 在下次启动原地复活。`general` 缺失是合法状态，读路径统一走 `subjectsRepo.getFallbackSubject()`（general → 第一个 project → null）**只读不补建**。唯一仍要求具体 general 的是全局 `/api/reset`（保留它的行、重建 stub 页、拿它的 id 当 vault staging marker），故另有 `ensureGeneralSubject()` |
| Subject 解析 | `src/server/middleware/subject.ts::resolveSubjectFromRequest()`（先取 ID：`?subjectId ?? body.subjectId`；ID 候选为空再取 slug：`?s ?? body.subjectSlug ?? cookie wiki_subject`；缺省 general → 第一个 project）| 服务端唯一真实源；ID 候选先于 slug，故 body ID 优先于 `?s=`；未知 ID 返回 404。前端通过 store + cookie 同步 |
| 逐页掌握度 | append-only `page_evidence` 证据流 + 读时纯函数派生（`server/profile/mastery.ts`），**不建物化表** | 判定规则一定会迭代，物化就要全量重算；衰减天然按 `now` 计算无需调度；**证据即解释**——任何结论都能回溯到原始条目与时间戳 |
| 数学定界符归一的落点 | **落库侧**（Saga `createChangeset` + Subject ZIP 导入），渲染侧刻意不兜底 | 渲染管线的 remark-math 只认 `$…$` / `$$…$$`，而 LLM 有概率吐 LaTeX 原生的 `\(…\)` / `\[…\]`。归一函数（`lib/math-delimiters.ts`）会改变字符串长度，与阅读页正文的 `selectionBlocks` 互斥——透传到 DOM 的块级 offset 会与服务端切片的原文错位，整页选区失效。既然渲染端这条路封死，不变量就只能是「**vault 里不存在渲染管线认不出的定界符**」，由写入侧保证。`createChangeset` 是 13 个正文写入点的唯一漏斗，ZIP 导入是唯一绕过它的一条，两处合起来就是全集；归一排在 `validateChangeset` 之前，「校验过的 / diff 预览的 / 写下去的」因此是同一份内容。**prompt 禁令是第二道防线不是第一道**：同一批采集里 prompt 一字不差，18:33 那轮产出 `$`、21:52 那轮产出 `\(`，纯模型抖动。**公式体内的 `\(` 不在治理范围**——`\text{第 \(m\) 行}` 是 KaTeX 合法写法（实测与 `$m$` 产出相同 MathML），既有的「已有公式区原样拷贝」是必需而非保守。存量走 `npm run vault:repair-math-delimiters`。**2026-09-16 补第二类坏形态**：跨行 `$$` 块的围栏与内容同行（`$$\begin{aligned}…\end{aligned}$$`）——remark-math 把开栏同行文字当 meta 丢弃、闭合不独占行则块开到文末，后半篇正文整段被吞。同一归一函数在 `$$` 保护区内重铺为首尾独占行（`reflowed` 计数），单行 `$$…$$` 与行首带正文的跨行 `$$` 是合法行内公式不动。**Health 同步可见**：确定性 lint `malformed-math` 直接复用归一干跑计数报 finding（description 不含计数保 ID 稳定），处置走 Fix 确定性 pre-pass——原文原样送 `createChangeset`，归一在漏斗完成，不走 LLM；归一拒绝的页零写入并记 `failed` 不隐藏。见 `docs/specs/2026-09-16-math-fence-reflow-and-lint.md` |
| 正文交互能力 | 由最外层知道语境的调用方**显式授予**（`renderMarkdown(..., { interactive })`），中间层与展示层不得推断 | `renderMarkdown` 有 6 个消费方，其中 4 个没有页面身份；让 `PageRenderer` 自行构造，编辑器预览会立刻长出判分按钮 |
| Health 处置的写范围与归因 | 都按**该 finding 的处置落点**（`fixWritableSlugs` / `pageHasInboundLinks` 等按类型的判据），**不按 `finding.pageSlug`** | `pageSlug` 只是 lint 的挂载点，不等于修复要写哪一页：orphan 的补链写在**源页**上（7-29），contradiction 的错常常在**对侧页**上（7-30）。按 pageSlug 开写白名单会让模型判对了也写不进去，按 pageSlug 判 `touchedSlugs` 会让修好了也记成 `skipped`——两次真实缺陷同一个根因 |
| 处置未解决时的可见性 | `fixed` 才从 Health 列表移除；`skipped`/`failed` 留在列表标注真实状态并可重试（`isUnresolvedOutcome`） | 隐藏未解决的 finding 等于谎报已处理：用户看到问题消失、下次 discovery 又原样发现同一稳定 ID。零写入必须能区分「被门控挡住」（failed）与「模型主动留着」（skipped），否则「改不了」会被渲染成「无需更改」 |
| 选中文本高亮的落点 | 独立表 `page_highlights`（DB 主存），**不改写 vault 正文**；块级复用 `PersistedMarkdownBlockAnchor`，块内用**渲染文本**坐标（`quote` + `occurrence`） | 写正文等于每次高亮都过一遍 Saga + git commit，且标记会进 LLM 输入、被 writer/enricher 重写吞掉。块内坐标刻意不反算 Markdown 源码 offset——`**`/链接/公式让源码与渲染文本长度不一致，反算在页面重写后必然错位。代价明示：不受 git 版本控制、`db:rebuild` 不可重建（与 explain_cards 同）。高亮是**用户标记**，故不写 `page_evidence`（不抬难度、不算掌握）、不入队任何 job；上色走**几何覆盖层**（`Range.getClientRects()` → 按行合成等高色带 → 画在正文下方的独立层）而非 `::highlight()` 或包 span：`::highlight()` 只涂文本字形盒子，KaTeX 用空的 `.mspace` 元素加 margin 撑符号间距、字号 1.21× 正文，混排时高亮会碎成一串高低不齐的小色块；包 span 则会与 rehype-react 的重渲染打架。块内坐标建立在**可见文本投影**上（跳过 KaTeX 为无障碍保留的隐藏 MathML），否则存下的 quote 会含符号重复与 LaTeX 源码。见 `docs/specs/2026-09-04-highlight-overlay.md` |
| 主题学习路线（推荐阅读顺序） | **单一主题级有序清单** `vault/.llm-wiki/reading-path/<subject>/order.json`（Saga auxiliary，与 index.md 同一次提交）+ 逐页 frontmatter `pathSummary`（从最终正文生成、不渲染）；规模只决定新页的**插入策略**：≤ n 篇整体重排（带当前顺序、要求最小改动），> n 篇用标题级全景选锚点，标题也放不下才退到检索候选 | 两套数据（≤N 整体顺序 / >N 局部依赖）在阈值处会断层，故数据模型只有一份。n = min(输出预算, 输入预算, 质量上限 `fullRerankLimit`=80)：AI SDK 的 `LanguageModelV2` 不暴露上下文窗口，输入预算来自路由新增的 `contextWindow`（缺省 32k）；「装得下」不等于「排得好」故另设质量上限。**检索候选不能当主路径**：FTS 表是默认 `unicode61` 分词（连续中文成单 token）+ 引号词隐式 AND，中文主题下长查询基本零召回，而 embedding 可能未配置。LLM 输出一律经 `reading-path/order.ts` 确定性修成页面集合的排列，渲染侧因此永远完整；清单是软顺序——界面无编号、页面无序号字段。ingest 在 `finalizeIngest` 内联（避免双提交与错序窗口），其他建页路径入队去重的 `reading-path` job。见 `docs/specs/2026-09-28-reading-path.md` |

### 当前阅读与数据边界

- 跨设备阅读按主题与页面在 `page_reading_progress` 独立记录最后位置、最远进度与已确认正文基准。侧栏恢复未完成位置，阅读状态与掌握度分开。详见 [桌面工作台 P3](docs/specs/2026-12-16-desktop-workspace.md)。
- 阅读页支持选区深入解释卡片、四色高亮、quiz 判分、掌握度图层与到期复习清单。解释卡片及例图通过同一 Saga 并入 vault。成功后仅删除与并入版本一致的卡片，另一窗口保存的新稿仍保留。失败可核对后重试。
- `db:rebuild` 只恢复 vault 可推导的数据；Subject ZIP 只迁移 manifest、Wiki、raw、vault 资产和来源 sidecar，不包含独立 DB 应用状态或 git 历史。备份边界见 [README](./README.md#数据目录)。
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

    Server --> SrvDb["db/<br/>Drizzle + repos"]
    Server --> SrvWiki["wiki/<br/>Saga 事务核心"]
    Server --> SrvJobs["jobs/<br/>任务队列"]
    Server --> SrvLlm["llm/<br/>多供应商路由"]
    Server --> SrvSrc["sources/<br/>原始文档解析"]
    Server --> SrvSvc["services/<br/>任务处理器"]
    Server --> SrvGit["git/<br/>vault 版本控制"]
    Server --> SrvMw["middleware/<br/>鉴权+CSRF"]
    Server --> SrvCfg["config/<br/>env 与路径"]

    Components --> CompLayout["layout/<br/>Shell/Header/Sidebar/ContextPanel"]
    Components --> CompUi["ui/<br/>设计系统原语"]
    Components --> CompWiki["wiki/<br/>页面渲染"]
    Components --> CompChat["chat/<br/>对话 UI"]
    Components --> CompSearch["search/<br/>命令面板"]
    Components --> CompGraph["graph/<br/>图可视化"]
    Components --> CompShared["shared/<br/>全局组件"]

    click App "./src/app/CLAUDE.md" "查看 App 模块文档"
    click Server "./src/server/CLAUDE.md" "查看 Server 模块文档"
    click Components "./src/components/CLAUDE.md" "查看 Components 模块文档"
    click Lib "./src/lib/CLAUDE.md" "查看 Lib 模块文档"
    click SrvDb "./src/server/db/CLAUDE.md" "查看 DB 子模块文档"
    click SrvWiki "./src/server/wiki/CLAUDE.md" "查看 Wiki 子模块文档"
    click SrvJobs "./src/server/jobs/CLAUDE.md" "查看 Jobs 子模块文档"
    click SrvLlm "./src/server/llm/CLAUDE.md" "查看 LLM 子模块文档"
    click SrvSvc "./src/server/services/CLAUDE.md" "查看 Services 子模块文档"
    click SrvSrc "./src/server/sources/CLAUDE.md" "查看 Sources 子模块文档"
```

---

## 四、模块索引

| 路径 | 一句话职责 | 文档链接 |
|------|------------|----------|
| `src/app/` | Next.js App Router，包含页面（含 `(app)/subjects` 管理页）与 `/api/*` Route Handlers（含 `/api/subjects`） | [查看](./src/app/CLAUDE.md) |
| `src/server/` | 所有后端业务代码（"server-only"），分层为数据/事务/任务/LLM/服务/中间件 | [查看](./src/server/CLAUDE.md) |
| `src/server/agents/` | Ingest multi-agent runtime + 全 runner 共用的 29 个 builtin tool、9 个 ToolProfile 与执行策略 | [查看](./src/server/agents/CLAUDE.md) |
| `src/server/db/` | Drizzle schema、SQLite 单例、subjects/pages/jobs/sources/embeddings repos + FTS5 | [查看](./src/server/db/CLAUDE.md) |
| `src/server/wiki/` | Saga 事务核心 + page plan/apply + metadata/link 窄写内核（subject-aware） | [查看](./src/server/wiki/CLAUDE.md) |
| `src/server/search/` | 向量语义检索：vector-math / semantic-search / hybrid-retrieval（⑧） | N/A |
| `src/server/jobs/` | 任务队列（SQLite 持久化）+ worker 轮询 + SSE 事件发射 | [查看](./src/server/jobs/CLAUDE.md) |
| `src/server/llm/` | 多供应商路由、task-router（defaults < task < override）、结构化输出、向量嵌入（⑧） | [查看](./src/server/llm/CLAUDE.md) |
| `src/server/services/` | 任务/工作流编排：ingest/query/lint/fix/curate/research/re-enrich/embedding + PendingAction/Research 审批与 provenance 对账（强制 subjectId） | [查看](./src/server/services/CLAUDE.md) |
| `src/server/sources/` | 上传文件解析与持久化 + URL 引用实体 + worker 侧 SSRF-safe 临时抓取（URL 不落 raw HTML） | [查看](./src/server/sources/CLAUDE.md) |
| `src/server/subjects/` | Subject ZIP 导入导出（manifest + wiki/raw/assets/sources）；导入前校验路径，持锁写入、索引与提交，失败补偿 | `src/server/subjects/subject-archive.ts` |
| `src/server/profile/` | 读者背景、逐页掌握度和难度后验纯函数及 I/O 适配 | `src/server/profile/` |
| `src/server/eval/` | 可理解性 rubric 聚合与对比指标 | `src/server/eval/comprehensibility-metrics.ts` |
| `src/server/git/` | vault 仓库初始化、commit、restoreToHead（用于 Saga 回滚）| `src/server/git/git-service.ts` |
| `src/server/middleware/` | `requireAuth` + `requireCsrf` + `resolveSubjectFromRequest`（subject 解析单一真实源）| `src/server/middleware/{auth,subject}.ts` |
| `src/server/config/` | env schema（zod）+ `vaultPath()` 辅助 | `src/server/config/env.ts` |
| `src/components/` | React UI 组件（布局 / 设计系统 / wiki 渲染 / chat / search / graph / SubjectSwitcher）| [查看](./src/components/CLAUDE.md) |
| `src/lib/` | 共享工具：`contracts.ts`（所有 domain 类型，含 `Subject`）、`cn.ts`、`slug.ts`、`api-fetch.ts`、`markdown-client.ts`、`theme/` | [查看](./src/lib/CLAUDE.md) |
| `src/hooks/` | 客户端 hooks：`use-job-stream`（SSE）、`use-wiki-search`、`use-current-subject` | `src/hooks/` |
| `src/stores/` | Zustand 客户端状态：`ui-store`（侧边栏、上下文面板、暗黑模式、`currentSubjectId/Slug`）| `src/stores/ui-store.ts` |
| `scripts/` | 一次性维护脚本：`migrate-introduce-subject.ts`（legacy → subject-aware vault + DB） | `scripts/` |

---

## 五、运行与开发

### 必备环境变量

```bash
VAULT_PATH=./data/vault          # vault 目录（含 git 仓库）
DATABASE_PATH=./data/wiki.db     # SQLite 数据库文件
WIKI_API_KEY=<可选>              # 不设置 = 本地开发放行；设置 = 需要 Bearer / cookie 鉴权
WORKER_POLL_INTERVAL_MS=2000     # worker 轮询间隔（默认 2s）
```

LLM 配置存放于 `llm-config.json`（参考 `llm-config.example.json`），不入版本库。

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
| `npm run db:seed-mastery-evidence` | 掌握度验证用的证据播种（会写 DB，参数见脚本 Usage） |
| `npm run vault:repair-quiz-separator` | 存量 quiz 分隔符修复；先用 `-- --dry-run` 检查 |
| `npm run db:generate` | drizzle-kit 生成迁移 |
| `npm run db:migrate` | drizzle-kit 应用迁移 |
| `npm run db:migrate-subjects` | 一次性脚本：legacy DB/vault → subject-aware（备份 → backfill → git mv）|
| `npm run db:rebuild` | 灾难恢复：从 vault 全量重建 SQLite 缓存（`scripts/rebuild-cache.ts`，运行前自动抢 vault 写锁，抢不到会报错提示先停 worker）|
| `npm run db:backfill-source-presentation` | 存量回填：为 Ingest 联网核查导入的 `web-*.md` 网页快照补写标题/描述（`scripts/backfill-source-presentation.ts`，支持 `--dry-run` / `--force`，只写展示字段、可重复执行）|
| `npm run eval:retrieval` | 检索评估基线：临时 DB/vault 上跑 FTS / 向量 / 混合 RRF 三路 recall@5/10 + MRR（`scripts/eval-retrieval.ts` + `scripts/fixtures/retrieval-golden.json`，未配置 embedding 时向量路跳过、混合路退化为纯 FTS）|
| `npm run eval:comprehensibility` | 可理解性评估：对指定页面 md 文件按五维 rubric（难点展开/案例走通/推理连贯/术语先定义/结构）LLM 逐页打分，支持 `--out`/`--label`/`--compare`（`scripts/eval-comprehensibility.ts`，指标纯函数在 `src/server/eval/comprehensibility-metrics.ts`，基线留底 `docs/eval-baselines/`）|

---

## 六、测试策略

> vitest 已配置（`vitest.config.ts`），测试文件分布在各模块 `__tests__/` 目录；当前测试数量与通过状态以本轮 `npm test` 或 `npm run test:report` 输出为准。默认环境 `node`；组件级测试用 `.test.tsx` + 文件头 `// @vitest-environment jsdom` + `@testing-library/react`（首例 `src/components/__tests__/subjects-bootstrap.test.tsx`）。**坑**：Node ≥22 自带实验性 `globalThis.localStorage`（无 `--localstorage-file` 时为 `undefined`），vitest 的 jsdom 环境不覆盖已存在的全局键，zustand persist 会拿到 `undefined` storage——在所有 `@/stores/*` import **之前** `import '@/test/local-storage-shim'`（ESM 按源顺序求值）；`rerender` 必须传**新建**的 JSX 元素，复用同一对象 React 会按引用相等 bail-out。
> 已覆盖：既有 Wiki/Saga/agents/ingest/DB/search/lint/Health 全链路，以及 29 个 builtin 的 registry/Profile/compile policy、跨 Subject 只读/复合引用、History list/diff/revert 审批、workflow status/start/cancel 审批、Ask AI canonical 完整块选区配图审批/原子 job/页面+资产 Saga、`wiki.move` 页面身份迁移（alias/旧 URL/跨 Subject 链接/source sidecar/派生缓存/回滚）、frontmatter emoji/fenced code/CRLF 往返与跨 Subject 同名 title resolver、metadata/link 窄写纯函数与 plan/apply、Fix/Curate 串行 Guard、Query PendingAction preview/approve/stale、Research run 原子批准/候选租约/Ingest lineage/验证对账/Health 恢复、URL Source 引用持久化/worker 临时抓取/网页标题描述/远程沙箱预览、逐跳 SSRF 防护、旧 CHECK 原子迁移和 job/embedding + applied 原子最终化；worker 心跳生命周期、双进程 job claim、到期租约、Saga 失败终态/事件顺序、job_events 同毫秒续播、pages 复合 PK/path unique 与手动 FTS update/delete 一致性也已由真实 SQLite/WAL 测试锁定。

---

## 七、编码规范

- **强 TypeScript**：所有领域类型集中在 `src/lib/contracts.ts`（避免循环依赖与双向漂移）。
- **"server-only" 屏障**：`src/server/**` 不得被客户端组件直接 import（靠 Next.js 的 `runtime = 'nodejs'` + 路径约定）。
- **Wikilink / slug 规则**：唯一真实源为 `src/server/wiki/wikilinks.ts` 与 `src/server/wiki/page-identity.ts`，不得在其他模块复刻；跨主题用 `[[other-subject:Page]]`，无前缀=本 subject。
- **Subject 解析规则**：使用当前工作区上下文的 API 必须经 `resolveSubjectFromRequest()` 解析；`/api/subjects/[id]` 等资源路由按路径 ID 定位，全局设置/会话认证等接口不强加 subject。写接口在缺失 subject 时按需 `required:true` 直接 400；客户端只读 `useUIStore::currentSubject*` 与 `useApiFetch()`，不要手写 cookie/query 拼装。
- **全局设置规则**：`wikiLanguage` 等"全 app 单实例"配置存放在 `app_settings` 表，统一通过 `db/repos/settings-repo.ts` 读写；服务层（ingest / query / lint）每次调用时实时读取，UI 修改无需重启 worker；server 是唯一真实源，**不要**镜像到 Zustand。
- **LLM 输出**：**模型不负责文件格式**——结构化任务用 `streamObject` 聚合 + Zod schema；长文任务（ingest writer v7 起）允许 `streamText` 文本产出，但必须经服务端确定性组装 frontmatter/path（`agents/runtime/assemble-writer-page.ts`）与 parse 往返校验后才进 changeset，禁止让模型直出完整 markdown 文件落盘。
- **Saga 顺序**：`createChangeset(jobId, subject, entries)` → `validateChangeset` → （获取 vault 锁）→ 写 fs → 写 SQLite 事务 → git commit（message 含 `[subject:<slug>]`）→ 释放锁；失败分支必调 `rollbackChangeset`。
- **工具治理规则**：Query 永远只持有 read/propose 工具，写入必须先生成 PendingAction 并由独立批准 API 消费；Fix/Curate 真实写工具必须同时经过精确 ToolProfile、job capability、allowedSet/Guard。metadata/link 小改优先使用 `wiki.metadata.patch` / `wiki.link.ensure`，不得用通用正文重写扩大权限面。
- **路径风格**：TS 路径别名 `@/*` → `src/*`。
- **检索改动纪律**：改动 `src/server/search/**`（hybrid-retrieval / semantic-search / vector-math）或调整其参数（如 `RRF_K`/`VEC_K`）时，须附带 `npm run eval:retrieval` 前后对比数字（recall@5/10 + MRR），指标计算纯函数见 `src/server/search/eval-metrics.ts`。
- **可理解性改动纪律**：改动 writer / enricher 的 prompt 或 exposition/augmentation 指令时，须附带 `npm run eval:comprehensibility` 同源样本前后对比分（五维 rubric，指标纯函数见 `src/server/eval/comprehensibility-metrics.ts`；基线留底在 `docs/eval-baselines/`）。
- **难点表**：概念难度先验存 `concept_difficulties`（planner v4 产出，`db/repos/difficulty-repo.ts`）；ingest 流水线内难点经 plan 条目透传（先验-only），writer 按**条目粒度**（难度 + explainForms）分配讲解预算，verifier 搜索预算与 writer 深挖档触发共用页级 `derivePageDepthTier(difficulties)` 聚合判定——档位规则不得在别处复刻。**deep create 页走逐节档**（P4，2026-09-02）：`agents/runtime/sectioned-writer.ts` 大纲（`ingest-writer-outline`）→ 逐节顺序生成（`ingest-writer-section`，前节结尾注入）→ 确定性拼装，产物过同一 `assembleWriterPage`；update 语义与非 deep 页保持单发；断点续传按节（checkpoint kinds `writer-outline`/`writer-section`）。后验从 `page_evidence` 读时派生（`profile/difficulty.ts::deriveConceptDifficulty`，只升不降，**不写回表**），生产消费者为 `profile/difficulty-io.ts::buildPageDifficulties`（P2 深入解释卡片的 prompt 输入；`deep-explain-request` / `selection-ask` / `quiz-wrong` 证据按页聚合抬档）。

---

## 八、AI 使用指引

当改动涉及以下场景时，请先阅读对应模块的 `CLAUDE.md`：

- 触到 **vault / git / 数据库** 任一环节 → 阅读 `src/server/wiki/CLAUDE.md` 与 `src/server/db/CLAUDE.md`（Saga 不能绕过；subject 必须贯通到底）。
- 新增 **LLM 任务类型** → 阅读 `src/server/llm/CLAUDE.md`（新增内置 task 时更新 `LLMTaskSchema`；开放 `<pipeline>:<stage>` key 无需扩 schema；同步 `llm-config.example.json` 与对应 prompt。如需带 subject 上下文请在 prompt header 注入）。
- 新增 **Route Handler** → 阅读 `src/app/CLAUDE.md`：
  - 写操作必须 `requireAuth(request)` + `requireCsrf(request)`；
  - subject-scoped 路由顶部调 `resolveSubjectFromRequest(request, { required: true, body })`；
  - 长任务只入队 `queue.enqueue(...)`，立即返回 202 + `jobId`，并把 `subjectId` 写到 job params。
- 新增 **客户端组件** → 阅读 `src/components/CLAUDE.md`，优先复用 `components/ui/*` 设计系统原语；数据请求一律 `useApiFetch()` 自动带 subject。

**文档同步纪律**：每次开发新功能或修复问题后，须在同一分支内同步更新所有涉及的文档，文档过期视为改动未完成：

- 改动模块的行为、接口、状态机或判定口径 → 更新该模块的 `CLAUDE.md`（含模块索引表与变更记录）；
- 面向用户可感知的变化 → `CHANGELOG.md` 追加一行，并视情况更新 `README.md` / `docs/TOUR.md`；
- 新增或改动环境变量 / LLM 路由 → 同步 `.env.example` / `llm-config.example.json`；
- 有 spec 的需求 → 把评审处置、实现偏差与验证记录回填到 `docs/specs/` 对应文件；
- 提交前用 `git diff --stat` 对照改动路径逐个检查对应文档是否已更新。

---

## 九、Git 协作约定

- 小型维护变更可直接在当前分支完成；新功能基于当前分支创建 `feat/<需求描述>` worktree。
- commit message 使用英文 Conventional Commit 前缀 + 中文一句话摘要，例如 `feat: 新增页面证据工具`、`fix: 修复任务终态竞态`、`docs: 同步架构文档`。
- 特性分支使用 `--no-ff` 合回基线；merge message 使用 `merge: 合并 feat/<需求描述>：<中文摘要>`，清理 worktree 与分支前先征得用户同意。
- 禁止使用 `功能：`、`修复：`、`文档：`、`重构：`、`测试：`、`合并 feat/...` 等中文类别前缀。

### 版本号自动化（SemVer）

- `post-commit` hook（`.githooks/post-commit` → `scripts/version/post-commit-bump.ts`）在提交后按类型自增 `package.json` 版本，同步 `package-lock.json` 顶部与根包版本号，并 amend 回同一提交。升至 1.0.0 由人工决定。自 1.0.0 起，`feat:` 升次版本，`fix:` 升补丁版本，这两类提交若以 `!` 或 `BREAKING CHANGE:` 标明破坏性变更则升主版本。其余类型不自增。
- 自增规则唯一真实源为 `scripts/version/compute-next-version.ts`（纯函数，有单测）；hook 经 `npm install` 的 `prepare` script 自动接线（`core.hooksPath .githooks`）。
- merge / rebase / cherry-pick、`reset --soft` 压缩重建、amend 均不会重复自增；暂存区不干净时安全跳过；特殊场景用 `SKIP_VERSION_BUMP=1 git commit ...` 显式跳过。设计稿见 `docs/specs/2026-07-20-semver-version-automation.md`。
