<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/weftwise-mark-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/brand/weftwise-mark.svg">
    <img src="docs/brand/weftwise-mark.svg" alt="weftwise 标志" width="96" height="96">
  </picture>

  # weftwise 织识

  **Knowledge, woven. —— 让读过的一切，织成一张布。**

  一个由 AI 持续构建、校验和维护的本地优先个人知识库。
  将 Markdown、HTML、PDF、纯文本与网页资料，编织成可追溯、可搜索、彼此链接的 Wiki。
</div>

---

## 为什么是 weftwise

传统笔记工具把整理工作留给人，普通 AI 问答又往往在会话结束后失去上下文。weftwise 把两者之间缺失的那一层补了起来：它不只回答问题，而是让一组受约束的 AI agent 将资料转化为长期存在的知识网络。

- **从资料到知识网络**：解析来源、规划主题、分工写作、内容增益、事实核查，再生成带 wikilink 的页面。
- **本地优先且可恢复**：Markdown 正文存放在本地 vault，Wiki 页面和随附资产变更有 git 历史；SQLite 同时保存可重建索引与独立应用数据。
- **不让模型直接写盘**：模型生成结构化结果或正文文本，页面文件由服务端确定性组装，真正写入经过校验、权限策略和 Saga 事务。
- **持续维护而非一次生成**：Health、Fix、Curate、Research、手动重新增益与历史回滚共同维护知识库质量。
- **面向多个知识领域**：每个 Subject 都是独立工作区，同名页面互不污染，也能显式跨主题引用。

## 项目原则

- **内容质量优先。** Weftwise 的核心目标是生成高质量、可信、容易理解的知识内容。
- **完全 AI-Native。** 用户只需提供资料或提出学习目标。AI 自主完成规划、写作、核查和必要的修订。用户可以主动反馈或编辑，文章生成不依赖用户逐步确认、标注或盲审。
- **让护栏和校验保持轻量。** 随着模型能力和输出准确率持续提升，优先用真实文章验证问题，再选择足够简单、有效的解决办法。模型升级后重新评估已有检查，简化或移除收益有限的规则，避免把当前模型的局限固化为长期的系统复杂度。

**需求取舍。** 每项需求都先对照以上三条原则，说明它如何服务于核心目标。若与任一原则冲突，明确说明原因，建议暂停开发或调整方案。

## 核心体验

| 能力 | 你可以做什么 |
|------|--------------|
| **Explore** | 打开首页浏览当前主题的知识图谱，选中节点预览关联页面。按 Ctrl/⌘ + K 搜索全部主题，也能切回当前主题 |
| **Ingest** | 导入 Markdown、HTML、PDF、纯文本、URL 或多份资料；大文件自动分块，多 agent 并行生成页面 |
| **桌面布局** | 左上角切换或管理主题。文章工具栏切换普通、阅读、专注模式，Esc 返回普通模式。拖动分隔线或聚焦后按方向键调整宽度，双击复位。设置 → 通用 → 恢复默认布局可重置本机左右栏 |
| **任务中心** | 点顶部任务按钮，查看近期任务和待登录的来源。打开全部任务后，可按主题、状态、文件名或编号查找，查看日志与结果 |
| **设置与快捷键** | 从侧栏打开设置，可用中英文搜索。点键盘按钮或按 ⌘/Ctrl + / 打开本机快捷键速查 |
| **Read & Navigate** | 在纸面阅读区查看 Wiki，沿目录、标签和反向链接继续探索。书签形状标示当前文章与章节。编辑时可按 Ctrl/⌘ + S 保存 |
| **Ask AI** | 基于当前 Subject 和页面上下文问答；引用 Wiki 证据，并将写操作转成可审阅的 PendingAction |
| **Research** | 从健康检查发现知识缺口，联网检索候选资料，人工批准后再进入 Ingest 流水线 |
| **Health & Fix** | 发现断链、孤立来源、内容矛盾等问题；按精确工具权限修复并再次验证 |
| **Curate** | 整理标签与链接，辅助合并、拆分页面，保持知识结构清晰；页面移动通过 Ask AI 提案审批执行 |
| **History** | 在版本历史中搜索文章、查看差异，确认后回滚。阅读记录可以续读。Ask AI 发起的回滚先生成审批预览 |
| **跨设备续读** | 从侧栏回到上次阅读的段落，查看最远进度、组内完成数和已读文章的正文变更 |
| **阅读与学习** | 选中文本添加四色高亮、生成深入解释卡片；编辑卡片后可连同例图并入正文，并入期间另一窗口保存的新稿继续留在卡片中 |
| **掌握度与复习** | 根据阅读、问答和测验证据查看掌握度图层与证据解释，在首页查看到期复习清单 |
| **Subject 迁移** | 导入和导出 Subject ZIP。包含主题标识、Wiki、原始资料、vault 资产、来源 sidecar 和学习路线 |

在左上角的主题菜单选择「管理主题」。书架和列表都能按名称、描述或 slug 搜索，视图偏好保存在本机。通过主题旁的更多菜单更改图标、颜色和内容增强级别。外观随主题保存，旧主题默认使用靛蓝书本。

「新建采集」默认自动识别。粘贴一行或多行独立网址、输入文本或 Markdown，也可以拖入或粘贴文件。先检查类型和「归档到」，再点「开始采集」。需要指定文件名或生成研究提纲时，切到对应入口。下方展示目标主题的最近六次采集，以及较早的进行中、可续传或待授权任务。点击任务看实际状态和结果。

采集开始后，点击文章查看选题、已保存的小节、草稿和配图。逐节写作会逐步开放预览，一次生成的文章在初稿保存后可读。原文对照只显示已保存的摘录，临时网页只给来源链接。网页版本无法确认或已变化时也只提供链接。多源续跑会逐份核对历次复用的版本。任务日志过期后，未提交的稿件要等续跑确认后才能预览。单份来源元数据超过 512 KiB 时，可从对照区的链接打开来源查看。草稿会继续变化，入库后以成稿为准。

「设为首读」只改变完成后的阅读入口，同一标签页内刷新、离开页面和断点续跑仍会保留。转到后台后可以从顶栏查看进度。断线时点「重新连接」，任务失败时按提示续跑。完成后可打开所选文章，或按主题学习路线阅读，查看文章当前引用的页面。

首页选文件会直接采集到按钮标出的主题。「新建采集」可先填资料，再用「归档到」单独指定本次目标。侧栏保持原主题，打开成稿才进入目标主题。任务排队时可以继续添加。文件名、文本、链接和研究主题只暂存于当前标签页，按工作主题隔离。刷新后需重新选择本地文件，强制重采也需重新勾选。

首页「继续阅读」显示当前主题最近三篇没读完的文章。点「阅读记录」也能找到读完的文章。「最近更新」按文章更新时间排列。局部图可拖动节点、平移、缩放和复位。进入「完整图谱」后，输入标题或 slug，用方向键和 Enter 选中节点，再从预览打开文章。掌握度视图可查看判定依据。

按 ⌘/Ctrl + K 搜索。留空可查看最近阅读，默认跨主题。桌面上左右两栏分别显示结果与预览。用方向键切换，按 Enter 打开，按 ⌘/Ctrl + Enter 在新标签打开。手机直接在列表中显示摘要。没有匹配时可以将关键词带到问答输入框，确认后再发送。

点来源数量或工具栏的「来源对照」核对原文。左右两栏独立滚动。拖动分隔线调宽，双击复位。原文可切换文件、缩放或展开，按 Esc 逐层返回。选中正文后点「查找原文」，只有完整可读文件里唯一匹配的选文才会定位。PDF、实时网页等仅显示来源文件。手机使用抽屉。

「问 AI」默认悬浮。窗口宽度从 1280px 起可停靠在右侧，原文对照、专注与编辑时仅悬浮。最小化后仍可继续生成，恢复后可以停止。同一主题内切页保留会话和选文。当前文章和每条引用都能单独移除。更换主题会取消旧请求。返回主题再打开问答可恢复会话，未发送的文字和引用按主题及会话暂存在当前标签页内。

在阅读页点「编辑」，可切换源码、分屏和预览。编辑的是包含文件头的 Markdown 全文。返回阅读会保留当前标签页的草稿，点「取消」并确认才丢弃。本地存储不可用时请先复制内容。草稿按主题和文章隔离，关闭标签页前请保存。发现版本变化时可对比、继续编辑或选择新版本。合并结果先回到编辑器，确认并再次保存才会写入。

「历史记录」「标签」「来源 → 全部来源」和「健康检查」共用列表与详情。聚焦记录后用 ↑、↓、Home、End 选择，手机点开详情后按 Esc 返回列表。来源目录按需读取预览，网页优先展示已保存的正文。只有未被引用且没有在途任务的资料才提供重新采集和确认删除。体检的待处理列表保留修复失败或跳过的问题，已解决记录可查看原检查内容。

阅读助手默认打开「目录」。切到「关联」可查看本页引用和反向链接，切到「信息」可查看阅读状态、日期、字词数、标签、来源和批注数量，或打开对照与主题历史。顶部和助手底部的进度只反映当前滚动位置。把鼠标停在正文双链上或用 Tab 聚焦，可预览实际摘要。按 Esc 收起，用 ⌘ 或 Ctrl 点击在新标签打开。

「设置 → 外观与阅读」可预览宋体或黑体、字号、行距和正文宽度。默认宋体、18px、1.9 倍行距和 740px 宽度。已保存的字号保留，窗口不足时自动收窄。正文偏好保存在服务端。配色和动效跟随本机设置，系统要求减少动态效果时始终生效。标题使用无衬线字体，公式可复制 LaTeX，代码可一键复制，宽表可以单独横向滚动。点图片或图解放大后可以拖动，用 +、−、0 缩放和复位。

在设置中切换分类或检索时，未保存的表单会保留。阅读偏好自动保存。个性化、模型路由、自动化和联网配置需要点击保存。已配置的联网密钥留空即保留，清除时需要勾选并保存。

在输入框外，按 ⌘/Ctrl + K 搜索，按 ⌘/Ctrl + Shift + K 切换主题，按 ⌘/Ctrl + I 新建采集。用 ⌘/Ctrl + Shift + Enter 打开问答，按 Esc 逐层返回。Windows 和 Linux 用 Ctrl，Mac 用 ⌘。浏览器已经接管组合键时，可以从界面按钮执行同一操作。

在 `/tasks` 查看跨主题任务。排队、执行、完成、失败、取消和需要登录使用不同标识。点任务可查看数据库中保留的执行记录，后台按七天保留期清理旧事件。研究取文分别列出获取、失败、需登录和跳过的数量。相关链接会打开对应主题中仍然存在的文章。失败采集可确认重试，需登录时主动打开登录窗口。确认取消会清除该任务的断点。专注阅读和来源对照时保留顶部状态，收起浮动提醒。

划词后可以按 Tab 进入工具栏，用方向键切换操作，按 Esc 收起。高亮限同一段，默认沿用此设备上次选择的颜色。解释可逐条或整页收起。生成时能停止，连接中断且卡片仍在生成时，超过十分钟可手动结束这一次生成。失败后可在原卡重试，重试会再次调用模型。继续追问会引用选文和批注。并入正文需确认，写入成功后只移除已确认的版本。若提示卡片仍保留，请先核对正文和卡片内容，避免重复并入。

**从上次的位置继续**。侧栏用空心圆、进度环和勾选标出未读、阅读中和已读，书签表示当前页。组名旁显示已读数和总数。点未读完的文章会回到最后阅读的段落，也可以选择「从头阅读」。回看前文时保留最远进度。搜索优先定位命中段落，章节链接直达标题，浏览器前进后退恢复当次现场。普通链接、图谱和已读文章默认从头打开。

首次启用时所有文章从未读开始。主动移动并可见停留至少 2.5 秒后才保存中途位置。可见停留累计 30 秒且到达正文的 98% 才记作已读，一屏内的短文也需要停留。进度按主题和文章保存在当前服务的 SQLite 中，同一服务的其他设备可读取。它与掌握度分别记录，已有证据、高亮、解释和对话保留。

**已读后的变化**。正文更新后，侧栏会显示提示点，已读数不变。打开文章可「查看变更」，「暂时关闭」仅对本次打开生效。「标记已查看」或完整重读会更新对比基准。只改标题、标签和日期不会提醒。阅读中碰到新版本，可以等处理完当前选文再点击「加载新版」。

标题下可查看先修知识和相关背景。文末按已有学习路线提供相邻文章，并从明确标注的应用、正文出链与反向链接中选出最多三篇不同的关联阅读。没有路线时仍可自由跳转。摘要来自现有文章，时间为估算，不额外调用模型。

选区的深入解释会按需参考主题描述。阅读页点“换个例子练习”才会用当前解释模型生成一道临时练习，消耗一次生成所需的模型额度。原题与新题均可自评，临时练习不改写文章。自评记录沿用已有掌握度规则。报告中的隔日统计指同一页同一原题及其变化题距上次自评已过至少 24 小时。没有题干指纹的旧记录无法可靠区分仅公式或链接不同的题，故不计入隔日统计。自评不等同于考试成绩。

## 从一份资料到一张知识网

同一主题上传同名文件或命名文本时，不同内容会分别保存（如 `手册.md` 与 `手册-v2.md`）。相同版本仍在处理时显示已有进度，已成功且仍关联知识页时显示已有结果。勾选重新采集可再次生成。失败或已经没有关联知识页时允许重新入队。此前已被覆盖的文件无法自动还原。

主题描述可填写已有知识和目标，也可留空。描述会随规划、写作、增益和补讲请求发给对应模型，请避免填写敏感信息。采集进度显示各页实际检索与引用范围。模型只抽查部分内容，引用数不代表已证实的结论数。生成图片不可用时优先展示文字说明，旧格式保留图注。

```mermaid
flowchart LR
    A["资料<br/>Markdown · HTML · PDF · Text · URL"] --> B["解析与分块"]
    B --> C["Planner<br/>规划页面与关系"]
    C --> D["Writers<br/>并行生成忠实正文"]
    D --> E["Enrichers<br/>示例 · 图示 · 测验 · 图片"]
    E --> F["Verifier<br/>核查可疑事实与来源"]
    F --> G["结构化 Changeset"]
    G --> H["校验与权限边界"]
    H --> I["Saga 写入"]
    I --> J[("Markdown Vault")]
    I --> K[("SQLite · FTS5 · Vector")]
    I --> L[("Git History")]
```

流水线中的 agent 可以读取 Wiki、生成结构化结果或正文文本；Enricher 可生成暂存图片，不能任意修改文件。深挖档新页面按大纲逐节生成，Writer 正文统一经服务端组装 frontmatter/path 并校验。写入在 service 层统一收口，按 `validate → fs → SQLite transaction → git commit` 执行；任一步失败都会进入补偿流程。

## 架构

weftwise 将短生命周期的 Web/API 与长时间运行的 AI 任务拆成两个进程。Web 进程负责页面、读取、同步编辑、流式 Query/解释卡片生成以及后台任务入队；Worker 从 SQLite 领取带租约的 Ingest、Lint、Curate、Research、Fix、Save-to-Wiki、重新增益、embedding 和生图等任务。两进程的 vault 写入共用跨进程锁。

```mermaid
flowchart TB
    Browser["Browser<br/>Next.js UI · React · Zustand"]

    subgraph Web["Next.js Web / API"]
      Pages["App Router"]
      Routes["Route Handlers<br/>Auth · CSRF · Subject resolution<br/>Query / Explain SSE · Sync writes"]
    end

    subgraph Worker["Worker Process"]
      Queue["Job lease · heartbeat · retry"]
      Services["Ingest · Save-to-Wiki · Research<br/>Lint · Fix · Curate · Re-enrich<br/>Embedding · Image / Card Image"]
      Agents["Multi-agent runtime<br/>ToolProfile · execution policy"]
      Saga["Shared Wiki Saga<br/>validate · apply · rollback"]
    end

    subgraph Storage["Shared persistent storage"]
      Vault[("Obsidian-compatible Markdown vault")]
      DB[("SQLite · WAL · FTS5 · embeddings")]
      Git[("Git repository")]
    end

    Providers["Anthropic · OpenAI · Google<br/>DeepSeek · Mistral · xAI<br/>Ollama · OpenAI-compatible<br/>Codex CLI · Claude Code"]

    Browser <-->|"HTTP · SSE"| Pages
    Pages --> Routes
    Routes -->|"enqueue / read / app state"| DB
    Routes -->|"page save / approved writes"| Saga
    Routes -->|"Query / Explain SSE"| Providers
    DB --> Queue
    Queue --> Services
    Services --> Agents
    Agents --> Providers
    Services --> Saga
    Saga --> Vault
    Saga --> DB
    Saga --> Git
```

### 几条不能绕过的不变量

1. **Vault 是 Wiki 内容真源**：页面、vault 资产和来源 sidecar 可以用于恢复内容索引；阅读进度与上次已读正文基准、高亮、未并入的解释卡片、会话、证据与设置等应用数据仍需备份 SQLite。
2. **页面写入走 Saga**：正文及随附资产通过校验、锁、SQLite 索引与 git 提交形成可补偿事务；Subject 导入/删除、来源清理、reset 则使用各自受锁保护的生命周期流程。
3. **模型不负责文件格式**：结构化任务经 Zod 校验；Writer 可输出正文文本，由服务端组装文件并往返校验。底层通过 AI SDK 的 `streamObject` / `streamText` 调用并按需聚合。
4. **工具权限按运行上下文收缩**：Query 只能读取或提案；Fix、Curate 等写工具还需要匹配的 profile、页面范围和 job capability。
5. **Subject 贯穿全链路**：API、任务、检索、页面身份、文件路径和提交记录都携带 Subject，跨主题链接必须显式声明。

完整架构导航见 [`AGENTS.md`](./AGENTS.md)。

## 快速开始

### 环境要求

- Node.js 22.22+（最低版本见 `package.json#engines`；`.nvmrc` 选择 Node 22 系列）
- npm
- git
- 至少一种可用的模型服务，可选本机 Codex CLI / Claude Code、API 密钥或 Ollama / OpenAI-compatible 服务

### 本地运行

```bash
# 1. 安装依赖
npm install

# 2. 创建本地配置
cp .env.example .env.local
cp llm-config.example.json llm-config.json

# 3. 在 llm-config.json 设置模型和任务路由。使用 API 时在 .env.local 填密钥
#    只用本机 CLI 时可改用下方的 llm-config.cli.example.json

# 4. 初始化数据库
npm run db:migrate

# 5. 同时启动 Web 与 Worker
npm run dev:all
```

打开 [http://localhost:3000](http://localhost:3000)。首次进入后可以新建 Subject，再通过 **New Ingest** 导入第一份资料。

> 只运行 `npm run dev` 会启动 Web 进程，但 Ingest、Research、Fix 等后台任务不会被消费。日常开发建议始终使用 `npm run dev:all`。

### Docker Compose

```bash
cp .env.example .env
cp llm-config.example.json llm-config.json

# 编辑 .env 与 llm-config.json 后构建并启动
docker compose up --build
```

服务监听 `http://localhost:3000`。vault 挂载到 `./data/vault`，SQLite 数据保存在 Docker volume `wiki-db`。

### 自定义编辑客户端

先用 `GET /api/pages/<slug>?subjectId=<id>&view=edit` 取得完整的 `raw` 与 `version`。保存时发送 `PUT /api/pages/<slug>`，JSON 包含 `subjectId`、`content`、`baseVersion`。以响应中的 `raw` 和 `version` 作为后续编辑基准。缺少版本返回 428。原页或需同步的引用页已变化时返回 409，保留草稿并重新核对差异后再保存。

升级前已打开的窗口请先复制未保存的卡片草稿，再刷新。自定义客户端还需核对三个写入入口。

| 操作 | 随请求提交的校验信息 | 发生冲突时 |
|---|---|---|
| `PATCH /api/explain-cards/<id>` 修改正文 | 编辑开始时的 `base.pageSlug`、`base.status`、`base.contentMd`。单独折叠时无需提供 | 收到 409 后保留手稿，重新读取当前卡片 |
| `POST /api/explain-cards/<id>/merge` 并入正文 | 当前主题及确认时的 `base.pageSlug`、`base.contentMd` | 409 需重新核对。成功且 `cardRetained: true` 代表正文已写入，需核对保留的卡片，勿自动重试 |
| `POST /api/jobs/<id>/url-auth` 恢复 URL 采集 | 任务所属主题及最新 `ingest:auth-required` 事件的 ID，放在 `challengeId` | 409 后重新获取任务事件，核对来源后再确认 |

## 配置 LLM

密钥只放在 `.env.local`（Docker 使用 `.env`）；模型、参数与任务路由统一放在不会提交的 `llm-config.json`。

```jsonc
{
  "defaults": {
    "profile": "anthropic-default",
    "model": "claude-sonnet-4-6",
    "maxTokens": 4096
  },
  "tasks": {
    "query": {
      "profile": "anthropic-default",
      "model": "claude-sonnet-4-6"
    },
    "embedding": {
      "profile": "openai-default",
      "model": "text-embedding-3-small"
    }
  },
  "providers": {
    "anthropic-default": {
      "provider": "anthropic",
      "apiKeyEnv": "ANTHROPIC_API_KEY"
    },
    "openai-default": {
      "provider": "openai",
      "apiKeyEnv": "OPENAI_API_KEY"
    }
  }
}
```

路由合并顺序为 `defaults < task < 调用点 override`。完整示例见 [`llm-config.example.json`](./llm-config.example.json)，字段约束见 [`llm-config.schema.json`](./llm-config.schema.json)。Embedding 未配置时，语义检索会安全降级为 FTS 全文检索。

联网 Research 与事实核查使用独立的 Web Search 设置，可在应用内 **设置 → 联网搜索** 配置，设置保存在服务端，保存后实时生效。

### 在 Settings → Models 管理账号与路由

适用于在同一台个人电脑运行 Web、Worker 和浏览器的场景。通过 `localhost`、`127.0.0.1` 或 `[::1]` 访问。请仅向受信任的本机用户开放服务，配置 `WIKI_API_KEY` 保护站点。Host 与 Origin 检查无法代替网络访问控制。

1. 打开 **设置 → AI 与模型**。在 **Codex · 独立授权** 点 **连接**，在官方页面完成 ChatGPT 登录。若浏览器拦截了新窗口，点 **在浏览器中继续**。可以取消，等待超过五分钟后重新发起。授权回调、凭据保存和刷新由 [Codex App Server](https://developers.openai.com/codex/app-server/) 处理。
2. **Codex · 本机终端** 仍用原有登录。Claude Code 用户在终端运行 `claude auth login`，完成后点 **重新检测**。有自定义网关时沿用本机设置。[Claude Code 授权规则](https://code.claude.com/docs/en/legal-and-compliance)要求用户在官方客户端完成登录。检测只反映客户端报告的状态，不会试发模型请求。
3. 在默认模型或具体文本任务旁点编辑，选择服务商配置和模型，点 **保存**。独立账号的预设配置名为 `weftwise-codex`。CLI 的 `default` 代表让客户端选择模型。登录和断开不会改动路由，断开后请调整仍在使用该账号的任务，或重新连接。
4. 保存会更新选中行的模型选择，按需添加 CLI 配置。取消单独配置会移除该任务的 profile 和 model，保留其他参数。带有自定义请求头的配置切到 CLI 时，页面会用 `headersProfile` 和 `headersFingerprint` 记住原 API 及配置和请求头的指纹。若期间改过这些设置或旧配置归属不明，请先在文件中核对。启用技能覆盖时，技能文件里指定的模型优先生效。页面不接收 API 密钥或网关地址。
5. 图片和向量任务只读。更改默认值时，原先由默认值决定的生图模型会显式写回原选择。图片核查仍需单独配置。向量任务只在明确指定 `model` 时启用。

Web 与 Worker 应使用同一项目目录。模型路由保存到 `llm-config.json`，下一次解析生效。修改环境变量后仍需重启相应进程。若文件已变化，请重新加载并核对新的分配。若提示正在写入，保留草稿稍后重试即可。配置旁的 `.mutex.db` 仅用于协调写入，进程退出时自动释放锁。旧版 `.lock` 文件超过五分钟后不再阻止保存。首次安装没有配置文件时也可在本页先建默认路由，再启动 Worker。

独立授权用的 `data/codex-home/` 是敏感目录，包含 Codex 管理的本地凭据。不要共享、同步到 Wiki 或公开备份。它与终端登录目录分离，只有该目录中的账号能从本页断开。请将 `VAULT_PATH` 和专用目录分开放置，两者不能互相包含。授权期间使用单个 Web 实例。若点取消时授权已完成，页面会提示已连接。如需退出，请点「断开连接」。

### 复用个人电脑上的 Codex 和 Claude Code

先在启动 Web 和 Worker 的系统账户下确认所需的 `codex` 或 `claude` 已能独立工作。两边的 PATH 都要找得到对应命令。浏览器访问远程服务或 Docker 时，调用发生在服务端运行环境，无法直接使用浏览器所在电脑的登录。

新安装可以使用 [纯 CLI 示例](llm-config.cli.example.json) 作为 `llm-config.json`。它将问答交给 Codex，其他文本任务默认使用 Claude Code。已有配置可以仅在 `providers` 增加以下两项，再选择要切换的任务。

```json
{
  "local-codex": { "provider": "codex-cli" },
  "local-claude": { "provider": "claude-code" }
}
```

例如，把 `tasks.query` 设为 `{ "profile": "local-codex", "model": "default" }`。要切换撰写，分别设置 `ingest:writer`、`ingest:writer-outline` 与 `ingest:writer-section`。已有任务的显式配置会覆盖 defaults，Web 和 Worker 下次解析路由时读取变化。模型填 `default` 时不传模型参数，填具体名称会传给客户端的 `--model`。

- **认证与隔离**　仅在自己控制的本地实例启用。每次推理使用空临时目录和独立会话。Codex 复用保存的登录，为避免启动个人 MCP、插件和钩子，跳过用户 config.toml；其中的默认模型和自定义供应商也不会加载。Claude Code 保留用户级登录、网关和模型别名，启用安全模式并关闭内置工具及 MCP。应用不会把 `OPENAI_API_KEY`、`CODEX_API_KEY` 或 `ANTHROPIC_API_KEY` 注入 CLI。Claude 网关可由用户级设置或 `ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN` 指定。
- **范围与用量**　模型请求仍会发送到对应客户端的服务。导入、问答和工具往返各自消耗额度，每步都带上所需历史。工具仍由 Weftwise 执行。CLI 的模型和采样支持由客户端决定，`maxTokens` 可供应用估算预算，无法硬性限制 CLI 输出。Codex 在最终消息到达后显示正文，Claude Code 可增量显示。登录或额度错误会明确失败。用量页按每次 CLI 报告的终态统计，包含失败后重试的用量。进程在返回终态之前中断时，应用无法确认消耗。
- **自动写作**　新主题还没有页面时，CLI 整页和逐节写作省去本主题查页。已有页面仍可查阅。完整正文缺少文本标记时可继续，工具请求和结构化输出仍按原协议校验。
- **其他能力**　图片生成、图片核查和向量嵌入仍需分别设置支持该能力的 `ingest:image`、`ingest:image-check`、`embedding`。纯 CLI 示例仅覆盖文本。
- **可选验收**　`node --import tsx scripts/smoke-cli-provider.ts codex-cli object` 会发出一次合成请求。可将 provider 换成 `claude-code`，模式可选 `text`、`object` 或 `tool`（最多两步）。这些命令会消耗客户端额度。

## 数据目录

```text
data/
├── vault/                         # Git 仓库；Wiki 内容的持久化真源
│   ├── wiki/<subject>/*.md        # Obsidian-compatible Wiki 页面
│   ├── raw/<subject>/...          # 导入的原始资料
│   ├── assets/<subject>/...       # 已写入 Wiki 的图片
│   └── .llm-wiki/
│       ├── sources/<subject>/*.json
│       └── skills/*.md
├── wiki.db                        # SQLite 索引、任务、事件与应用状态
├── .source-auth-key               # URL 登录态临时 grant 主密钥（0600）
└── source-auth/                   # 任务级 AES-GCM 临时密文（成功/过期清理）
```

**恢复边界**：`db:rebuild` 重建页面、链接、FTS 和来源关联，不能从 vault 恢复独立应用数据。Subject ZIP 也不是完整应用备份，不包含会话、阅读进度和正文对比基准、掌握度证据、高亮、未并入的解释卡片、任务和 git 历史。完整备份应保留 vault、SQLite 及所需本地配置；运行中复制 SQLite 时需使用一致性备份方式，不能只复制 WAL 模式下的主数据库文件。

需要登录的 URL 只把短期 Cookie/Authorization 加密保存在数据库同目录；这些凭证不会进入
vault/Git 或明文 SQLite，也不会自动复用于其他来源。

默认路径可以通过环境变量覆盖：

```bash
VAULT_PATH=./data/vault
DATABASE_PATH=./data/wiki.db
WIKI_API_KEY=                      # 可选；设置后写接口及受保护的 GET 接口均需认证
WORKER_POLL_INTERVAL_MS=2000
```

## 常用命令

| 命令 | 说明 |
|------|------|
| `npm run dev:all` | 同时启动 Next.js 与 Worker |
| `npm run build` | 构建生产版本并执行 Next.js 类型检查 |
| `npm run start:all` | 同时启动已构建的 Web 与 Worker |
| `npm test` | 运行 Vitest 全量测试 |
| `npm run lint` | 运行 ESLint |
| `npm run db:generate` | 根据 Drizzle schema 生成迁移 |
| `npm run db:migrate` | 应用数据库迁移 |
| `npm run db:rebuild` | 从 vault 全量重建 SQLite 缓存。已有阅读记录的主题目录缺失、只剩同名扁平旧副本或仍有待恢复的操作时中止，请核对挂载和工作进程恢复状态 |
| `npm run db:migrate-subjects` | 将旧版单主题数据迁移到 Subject 架构 |
| `npm run eval:retrieval` | 对 FTS、向量和混合检索运行基准评估 |
| `npm run eval:comprehensibility` | 对同源页面按五维 rubric 评估讲解质量 |
| `npm run test:report` | 运行测试并生成按功能聚合的 HTML 报告 |
| `npm run mastery:report` | 输出掌握度证据分析和练习自评报告 |
| `npm run vault:repair-quiz-separator -- --dry-run` | 检查存量 quiz 答案分隔符 |

## 技术栈

| 层次 | 技术 |
|------|------|
| Web | Next.js 15 · React 19 · TypeScript 5 |
| UI | Tailwind CSS · Zustand · TanStack React Query · Lucide · Cytoscape |
| AI | Vercel AI SDK 5 · Zod structured output · 多供应商 task router |
| 内容 | unified / remark / rehype · Shiki · KaTeX · Mermaid · Obsidian wikilink |
| 数据 | SQLite · better-sqlite3 · Drizzle ORM · FTS5 · 向量余弦检索 |
| 可靠性 | 持久化 Job Queue · Lease / Heartbeat · Saga · Git |

## 项目结构

```text
src/
├── app/             # Next.js 页面与 API Route Handlers
├── components/      # 布局、阅读器、Ask AI、Health、Graph 与设计系统
├── hooks/           # SSE、搜索、Subject、画像等客户端 hooks
├── lib/             # 领域 contracts 与前后端共享纯函数
├── server/
│   ├── agents/      # Multi-agent runtime、skills、tools 与权限策略
│   ├── db/          # Drizzle schema、SQLite client 与 repositories
│   ├── jobs/        # 持久化队列、worker、租约、心跳与 SSE events
│   ├── llm/         # Provider registry、task router 与 prompts
│   ├── search/      # FTS、向量检索与 RRF 混合排序
│   ├── services/    # Ingest、Query、Research、Lint、Fix、Curate 等编排
│   ├── sources/     # 文件解析、URL 抓取与来源持久化
│   ├── subjects/    # Subject ZIP 导入导出
│   ├── profile/     # 证据驱动的掌握度与难度派生
│   ├── eval/        # 可理解性评估指标
│   └── wiki/        # 页面身份、wikilink、changeset、Saga 与回滚
└── stores/          # Zustand 客户端 UI 状态
```

各模块的边界和开发约定记录在对应目录的 `AGENTS.md` 中（同目录 `CLAUDE.md` 指向 `./AGENTS.md`）：

- [`src/app/AGENTS.md`](./src/app/AGENTS.md)
- [`src/components/AGENTS.md`](./src/components/AGENTS.md)
- [`src/lib/AGENTS.md`](./src/lib/AGENTS.md)
- [`src/server/AGENTS.md`](./src/server/AGENTS.md)
- [`src/server/agents/AGENTS.md`](./src/server/agents/AGENTS.md)
- [`src/server/db/AGENTS.md`](./src/server/db/AGENTS.md)
- [`src/server/jobs/AGENTS.md`](./src/server/jobs/AGENTS.md)
- [`src/server/llm/AGENTS.md`](./src/server/llm/AGENTS.md)
- [`src/server/services/AGENTS.md`](./src/server/services/AGENTS.md)
- [`src/server/sources/AGENTS.md`](./src/server/sources/AGENTS.md)
- [`src/server/wiki/AGENTS.md`](./src/server/wiki/AGENTS.md)

## 开发约定

- 领域类型集中在 `src/lib/contracts.ts`，避免跨层重复定义。
- 新增写接口必须经过认证、CSRF 与 Subject 解析；后台长任务只入队，不在 Route Handler 内执行，同步页面/应用状态写入复用服务层与 repo。
- 新增 LLM 任务需要同步示例配置与 prompt；新增内置 task 才扩展 schema，开放的 `<pipeline>:<stage>` 路由复用现有规则。结构化结果和正文文本分别走对应的校验与组装路径。
- 修改检索算法或参数时，必须附带 `npm run eval:retrieval` 的前后指标；修改 writer/enricher 讲解指令时，附带 `npm run eval:comprehensibility` 同源样本前后评分。
- 修复缺陷先写失败测试；完成前至少运行相关测试、类型检查和 `git diff --check`。

欢迎从 [`AGENTS.md`](./AGENTS.md) 开始了解代码结构。品牌资产与使用规范位于 [`docs/brand/`](./docs/brand/README.md)。
