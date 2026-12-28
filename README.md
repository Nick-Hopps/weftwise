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

传统笔记工具把整理工作留给人，普通 AI 问答又在会话结束后失去上下文。weftwise 让一组受约束的 AI agent 将读过的资料转化为长期维护的知识网络：

- **自动编织知识网**：从原始资料出发，自动规划主题、撰写正文、补充示例与图示、核查事实，并建立双向链接。
- **本地优先且可追溯**：正文以兼容 Obsidian 的 Markdown 存于本地 vault，页面与资产变更自动记录 Git 历史。
- **持续维护**：支持健康体检、自动修复、策展整理、联网补全与历史回滚，而非一次性生成。
- **多主题隔离**：按 Subject 划分独立知识工作区，互不污染，也支持跨主题显式引用。

## 项目原则

- **内容质量优先。** 核心目标是生成高质量、可信、容易理解的知识内容。
- **完全 AI-Native。** 用户只需提供资料或学习目标，AI 自主完成规划、写作、核查与必要修订；用户可随时反馈或编辑，成文不依赖人工逐步确认或盲审。
- **让护栏和校验保持轻量。** 优先用真实文章验证问题，选择足够简单有效的解决办法；随模型能力提升持续精简规则，避免把旧模型局限固化为长期复杂度。

## 核心体验

| 能力 | 说明 |
|------|------|
| **资料采集（Ingest）** | 导入 Markdown、HTML、PDF、纯文本、网页链接或研究主题，后台多 agent 自动规划、写作、增益与核查，实时查看草稿与原文对照 |
| **阅读与学习** | 纸面阅读体验、跨设备续读、划词高亮与深入解释卡片（可并入正文）、随文测验（在原卡片生成新题，用左右箭头回看）与掌握度复习 |
| **检索与图谱** | 跨主题全文与语义检索（`⌘/Ctrl + K`）、交互式知识图谱、主题学习路线与关联导航 |
| **问 AI（Ask AI）** | 基于当前主题与页面上下文引用作答，涉及写入知识库的操作先生成可审阅的审批提案 |
| **维护与研究** | 知识库健康体检（断链、矛盾、孤立来源等）、定向修复与策展整理、联网 Research 补全知识缺口、版本差异对比与回滚 |
| **多主题工作区** | 按 Subject 管理不同知识领域，支持自定义外观以及 Subject ZIP 导入导出 |

### 资料采集

文字资料优先按 BOM 及明确声明的字符集读取。网页里的字符集声明只在文档头生效。未声明时只接受有效的 UTF-8。若提示编码错误，请核对声明或把原件转成 UTF-8 后重新上传。系统不会猜测编码，无法取到有效正文时也不会调用写作模型。

上传的 HTML 和通过 URL 获取的静态网页会保留表格空列、合并范围、上下标及常见 MathML 结构。跨行、跨列或包含代码的表格以文本显示结构和数据。采集会核对内联隐藏声明，并尽量采用完整的公式。如果复杂公式只剩依赖排版位置的零散文字，采集会停止并提示提供含 TeX 的版本。本地阅读模式保留外站图片说明，不请求外站图片。抓取不会执行页面脚本。若正文需要运行脚本才能加载，可直接粘贴正文或上传文件。

单个网页的抓取上限仍为 5 MB，阅读预览保留最多 12 万个 UTF-16 码元，遇到跨界字符时提前结束。多来源研究按完整解析正文分块并预估用量，长网页可能占用更多本地空间和模型额度。旧网页如果只保存了截断预览，需要重新获取，系统不会用预览代替全文。

纯文本保留 `10²`、`3½`、制表符和缩进。Markdown 与 MDX 的合法 YAML 文件头仅作本地元数据，不随正文交给模型。开头的分隔线和代码块按正文处理。若提示文件头不完整，请核对字段和结束标记。若代码里的分隔线也能结束合法的 YAML 映射，采集会暂停并说明原因。文件头可改用 `--- yaml` 开头，正文示例可在首条分隔线前加上标题。研究简报中的分隔线和代码缩进会随指令发送。采集页保留原有的单行简报尾部空格清理。

带文字层的 PDF 由后台 Worker 在本地读取。解析时会按版面分隔相邻数值，保留表格行和可识别的上下标。扫描件需要先做 OCR。复杂公式、合并单元格和图内文字仍建议对照原件。

升级后不会自动改写已生成的文章。所有格式的资料都按任务记录分块。若正文或分块与上次不同，或旧进度缺少可核对的记录，采集页和任务中心会提示从头运行和额度消耗。确认前保留旧进度。

首次采集也会核对原件。排队时若本地文件被替换，请核对后重新上传。同一网址被其他研究刷新后，若与本轮取回的正文不符或缺少可核对的版本，任务会停止。研究任务须在看到来源变更提示后确认，才会使用当前保存的完整正文。单独提交的网址从头采集时会重新抓取。

### 并行采集

一次选择多个文件时，最多同时上传 3 份。同名文件及其版本按选择顺序上传。任务栏按选择顺序显示，当前任务实时推送详情，其他标签跟随全局任务列表刷新。

在「设置 → AI 与模型 → 自动化」中可以分别调整两项上限。

- **采集并发数**控制一个 Worker 同时运行多少个采集任务，默认 2，可设为 1–4。它也限制每批已批准的研究候选同时抓取的网页数。调低上限时，在途任务会继续完成。
- **并行子智能体数**控制单次任务同时处理的页数，默认 3，可设为 1–10。某篇写完就可进入增强、核查，已定稿页可以用空余名额生成路线摘要。依赖整批草稿的自定义技能仍逐阶段执行，深度文章的各节仍依次撰写。

不同任务可以同时写不同的文章。同一主题中的同页按计划登记顺序排队，前一任务提交后，下一任务会读取最新正文再写。等待期间其他文章照常处理。若继续采集或提交时发现原页面已有变化，任务会停止并保留库里的最新版本。任务中心和采集工作台会提示重跑的额度消耗，选择「从头采集」后才会重新运行。旧计划包含无效或重复的页面时，也需要确认后从头采集。

每个任务的所有文章准备好后统一排序并提交。调高两项上限会增加同时发送的请求，遇到模型服务限流时可以先调低采集并发数。

### 采集核查与图片保护

开启增强后，内置核查会对照分给本页的材料，检查正文、表格和图注里的数字、时间、适用范围与实验条件。主题研究简报只提供写作目标，其中的假设和问题不会作为原文证据。能从原文判断的转述错误可以直接修正。遇到原文给出的数字相互矛盾时，保留原话，在引号外注明疑点或更正依据。仅凭文中数字推算的比例会标明计算条件。

配置联网搜索后，普通文章最多发起 3 个不同的查询，深挖文章最多 6 个。网页修订必须指明原句，并附上对应搜索结果中的网址和摘录。已经按本地材料修改的位置不再外查。取不到网页全文时，同一网址的来源快照会保留核查采用的多段摘录。没有合适的外查项、未采纳网页修改或后续自检失败时，已经按本地材料修订的内容仍会保留，核查提示会说明这一点。材料覆盖范围和模型判断会影响核查效果。关闭增强时，采集跳过核查。

增量采集和断点续传会对照原有图片。写作时若图片被误写为同一资源的独立裸路径，系统会自动还原引用，保留主动替换或移除的图片所对应的新稿内容。已有的同名链接、代码示例、表格，以及仅凭地址无法判定原图注的行保持原样。

### 继续或删除已取消的采集

停止采集后，可以在采集详情中选择「继续」或「彻底删除」。也可以从近期采集或任务中心重新打开详情。「关闭」只离开详情。

- 「继续」沿用原任务和已保存的进度。旧版本取消时已清空进度，单个网页也需要重新抓取。多来源采集会核对网页正文，内容有变或无法确认版本时需要从头采集。遇到这些情况，应用会说明从头采集将再次消耗模型额度，确认后才运行。
- 「彻底删除」需要再次确认。应用会删除任务、日志和断点，同时清理任务独占且未被引用的来源、原文件、核查快照和元数据。手工修改过的原件会保留。其他任务、页面或研究记录仍引用的资料会保留。已写入的 Wiki、历史用量和 Git 历史保持不变。

### 主题名称和描述

新建主题时，默认模型会根据名称生成英文 slug。重名时系统依次添加 `-2`、`-3` 等后缀。生成失败可以重试，也可直接指定 slug 跳过模型调用。创建后改名不改变 slug 和跨主题链接。

描述可以留空。Worker 启动时检查存量主题，此后在页面写入、ZIP 导入或清空描述时检查对应主题。只有已有正文页且描述为空时，才会调用默认模型生成描述。输入限于主题名和最多 32 页的标题与摘要，输出使用知识库语言。生成时保留非空描述。重置主题时只清空自动简介，手填或手动改写的描述会保留。全局重置时，这一规则适用于保留的 `general`，其他主题仍会被删除。ZIP 导出和导入会保留简介的自动生成标记。生成失败时正文不受影响，后续写入或重启 Worker 时可再次补全。

### 讲解起点

打开「设置 → 个性化」，选择主题，填写你已经掌握的内容和希望从哪里开始学。例如「我会解一元方程，还没学过函数，希望从图像讲起」。可以切换主题分别填写，最后一起保存。切换选择不会改变当前工作区。

导入资料、选区深入解释和页面补讲会参考该主题的讲解起点来选择难度和例子。起点留空时，只有补讲会参考全局个人背景。修改设置仅影响后续生成。

每个主题的起点初始为空。旧描述保留原文，手填和自动生成的描述都只介绍主题内容。讲解起点保存在 SQLite，随主题删除，重置保留的主题仍保留起点。主题 ZIP 包含描述，不包含讲解起点。

## 快速开始

### 环境要求

- Node.js 22.22+、npm、git
- 至少一种可用的模型服务（模型 OAuth、API 密钥、Ollama / OpenAI-compatible 服务，或本机 Codex CLI / Claude Code / Antigravity CLI / GitHub Copilot CLI）

### 本地运行

```bash
# 1. 安装依赖
npm install

# 2. 创建本地配置
cp .env.example .env.local
# 3. 启动后可以在页面直接添加模型 API。若要手动配置，先复制下列文件并修改路由和环境变量
# cp llm-config.example.json llm-config.json
#    若仅使用本机 CLI，可改用 llm-config.cli.example.json

# 4. 初始化数据库
npm run db:migrate

# 5. 同时启动 Web 与后台 Worker
npm run dev:all
```

打开 [http://localhost:3000](http://localhost:3000)，在「设置 → AI 与模型 → 模型连接」添加 API 或配置本机模型，再创建 Subject，通过「新建采集」导入第一份资料。没有 `llm-config.json` 时 Worker 等待首次保存，配置文件损坏时仍报错退出。

> 仅运行 `npm run dev` 不会消费采集、体检、研究等后台任务，日常运行请使用 `npm run dev:all`（生产构建后使用 `npm run start:all`）。

### Docker Compose

```bash
cp .env.example .env
cp llm-config.example.json llm-config.json

# 编辑 .env 与 llm-config.json 后构建并启动
docker compose up --build
```

服务监听 `http://localhost:3000`。vault 挂载于 `./data/vault`，SQLite 数据保存在 Docker volume `wiki-db`。

## 配置 LLM

### 从页面添加模型 API

1. 在运行 Web 的机器上通过 `localhost` 或 `127.0.0.1` 访问，打开 **设置 → AI 与模型 → 模型连接 → 添加 API**。选择接口类型，连接名称可留空自动命名。OpenAI 兼容接口要填写服务商提供的完整 Base URL（例如 `https://api.example.com/v1`），原生服务可留空。页面添加的 OpenAI 和 Anthropic 连接留空时使用官方地址，不采用服务器上的 `OPENAI_BASE_URL` 或 `ANTHROPIC_BASE_URL`。手写连接的行为保持不变。仅本机回环地址可用 HTTP，地址中不要放凭据、查询或片段。
2. 填写 API Key 和模型 ID。Ollama 与无鉴权的兼容接口可留空密钥。保存操作本身不会调用模型或验证额度。已有配置时默认只保存连接和候选模型，到「任务模型」选择该连接即可预填模型。勾选「设为默认文本模型」会同时更新默认路由，跟随默认值的任务可能产生费用，单独指定的配置继续生效。没有配置文件时，首个连接将设为默认。等待配置的 Worker 随后会启动，积压任务或已有主题的简介补录可能立即调用模型并产生费用。
3. 点击连接旁的「更改」可调整候选模型、地址和密钥。连接名和接口类型固定。只修改候选模型不会改写已分配的模型。地址和密钥变更对使用该连接的任务生效。留空保留现有密钥，改地址时需重填，存在可能转发的私有头时拒绝改址。手写连接只读，仍可分配任务。

页面将密钥加密后随连接写入 `llm-config.json`。解密密钥在数据库同目录的 `.model-api-key`，仅在首次保存密钥时生成。Web 和 Worker 必须共用这两个文件。配置文件所在目录须允许创建锁、写临时文件和原子替换，容器重建时也需保留配置目录。迁移时请分开保管并恢复这两个文件，缺少解密密钥时需重新输入 API Key。请勿把解密密钥放入 vault 或分享给他人。

### 手动配置

手写连接用 `apiKeyEnv` 引用 `.env.local`（Docker 使用 `.env`）中的密钥，模型与任务路由统一配置在 `llm-config.json`（均不提交到仓库）。示例中的 `local-example` 展示页面管理的无密钥兼容连接。手写连接请省略 `apiConnection`。支持 Anthropic、OpenAI、Google、DeepSeek、Mistral、xAI、Ollama、OpenAI-compatible，以及本机 Codex CLI / Claude Code / Antigravity CLI / GitHub Copilot CLI。

```jsonc
{
  "defaults": {
    "profile": "anthropic-default",
    "model": "claude-sonnet-4-6",
    "maxTokens": 4096
  },
  "tasks": {
    "query": { "profile": "anthropic-default", "model": "claude-sonnet-4-6" },
    "embedding": { "profile": "openai-default", "model": "text-embedding-3-small" }
  },
  "providers": {
    "anthropic-default": { "provider": "anthropic", "apiKeyEnv": "ANTHROPIC_API_KEY" },
    "openai-default": { "provider": "openai", "apiKeyEnv": "OPENAI_API_KEY" }
  }
}
```

- 完整示例见 [`llm-config.example.json`](./llm-config.example.json)，字段说明见 [`llm-config.schema.json`](./llm-config.schema.json)。未配置 `embedding` 时，检索自动回退为全文检索。
- **设置 → 用量统计** 可按项目查看调用次数、输入和输出 Token。当天从服务器本地零点起按小时展示，滚动 7 天、30 天（默认）和全部时间按日期展示。图表下方按任务和模型排列用量，可切换到表格核对明细。记录保留 90 天。
- 在 **设置 → 联网搜索** 选择 Tavily（默认）、DeepSeek、Brave Search、Exa、Serper、博查或智谱并保存。问答、研究和采集核查每次查询只调用选中的服务。
- DeepSeek 和智谱优先复用官方模型 API key，支持在「AI 与模型 → 模型连接」中加密保存的密钥，也支持 `llm-config.json` 中通过 `apiKeyEnv` 指定的环境变量。只有一个可用账号时会直接显示复用状态。多个账号时请在本机的联网搜索设置中选定计费账号并保存。若手选账号失效，搜索暂停，需重新选择。切换或编辑时如账号或密钥发生变化，过期的密钥输入和移除勾选会清除，需核对后重新保存。中转服务和订阅专用地址不参与复用。
- 没有可用模型账号时，可填写该服务的独立 API key。每家独立密钥分别保存在服务端 SQLite，切换服务会保留。手选账号失效后，使用原有独立密钥需在本机勾选确认并保存。也可从本机或其他设备直接清除独立密钥。清除密钥或只改结果条数会保留暂停状态。未配置的服务不会发起搜索。
- DeepSeek 使用[官方独立 Search API](https://api-docs.deepseek.com/zh-cn/guides/search/)，按成功搜索请求计费。可搭配任意问答模型。采集核查的引用保存链接和搜索摘要，只有 Tavily 会尝试提取全文。Research 仍在批准候选后取文。
- **设置 → AI 与模型** 中，「任务模型」按用途分组，可搜索使用场景、模型或任务 ID，展开后可查看示例和调整分配。「自动化」集中设置采集并发、自动整理、智能体上限和技能覆盖模式。
- **模型连接** 默认显示 OAuth 和单独计费的 API。每次打开设置都会检查 Web 服务进程的 PATH，检测到支持的 CLI 才显示「本地订阅」。容器部署检查的是容器内的工具。本机访问限制仍适用。安装状态不能证明已登录或拥有会员、Coding Plan 额度。云服务授权不依赖 CLI。
- **使用本机 Codex / Claude Code**：可在应用内 **设置 → AI 与模型** 管理本机 Codex 独立授权与模型路由，或直接参考 [`llm-config.cli.example.json`](./llm-config.cli.example.json)。仅建议在个人受信任的本机环境启用；独立授权凭据位于 `data/codex-home/`，切勿共享或同步到 vault；图片生成、核查与向量嵌入仍需单独配置支持对应能力的模型。

### 使用本机 CLI 分配文本任务

在运行 Web 和 Worker 的环境中准备同一套可执行文件与登录配置。容器须在容器内配置，宿主机或编辑器能运行 CLI 并不保证服务也能调用。

| 客户端 | 终端准备 | 任务模型中的配置 | Provider |
|---|---|---|---|
| [Antigravity CLI](https://antigravity.google/docs/cli/headless/) | `agy login`，用 `agy login --status` 检查 | `local-agy` | `antigravity-cli` |
| [GitHub Copilot CLI](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference) | `copilot login` 并确认账号有模型访问权限 | `local-copilot` | `github-copilot-cli` |
| [Pi](https://github.com/earendil-works/pi/tree/main/packages/coding-agent) | 在 `pi` 内用 `/login`、`/model` 配置服务，支持 `provider/model` | `local-pi` | `pi-cli` |
| [Qwen Code](https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/) | 在 `qwen` 内完成登录或服务配置，确认套餐或按量 API | `local-qwen` | `qwen-code` |
| [OpenCode](https://opencode.ai/docs/cli/) | `opencode auth login`，从 `opencode models` 中选择 `provider/model` | `local-opencode` | `opencode-cli` |

在 **设置 → AI 与模型 → 任务模型** 选择默认文本模型或展开单项任务，选择服务商配置，模型名称填 `default` 或客户端支持的模型 ID，保存后下次调用生效。文本任务按字段继承默认值。只配置模型名称的任务仍跟随默认服务商，切换后请检查模型 ID 是否适用。要固定两者，需同时指定 `profile` 和 `model`。设置只读检测安装和支持查询的登录状态，Copilot、Pi、Qwen Code 和 OpenCode 在调用时验证权限。使用 Copilot 专用环境变量时见 `.env.example`，不透传通用 GitHub 令牌。

- 填写 `default` 时，任务列表会显示客户端名称（如「Codex · 本机终端」）和「CLI 默认」。实际型号由客户端在调用时决定。可以按客户端名称搜索这些任务。填写具体模型 ID 时，列表直接显示该 ID。
- 按 agy 1.6.2、copilot 1.0.129、pi 1.10.0、qwen 0.31.0 和 opencode 1.19.6 的参数与事件格式适配。请使用支持相应选项的版本。旧版、仅编辑器内可用的转发程序或无账号权限的安装可能无法运行。
- Pi 支持通过 `PI_CODING_AGENT_DIR` 选择配置目录。Qwen Code 在安全模式下运行，若新版本仍宣布有可用的原生工具，调用会失败。OpenCode 按完整文本块输出，可能在请求结束时才看到回答。OpenCode 的本次代理禁止模型调用原生工具，但客户端启动时仍可能启动用户全局配置的 MCP 服务。三者均不透传应用的通用 API Key，请在客户端配置凭据。使用客户端默认模型前，请确认实际服务商和计费方式。
- 应用从临时目录单轮启动 CLI，限制客户端工具。账号、使用额度、客户端全局 hooks、插件和历史记录受本机配置影响。仅在可信环境使用，先确认允许把资料交给该客户端。Copilot 关闭本次会话同步。未返回的用量不做估算。图片、核查和向量模型须另配。

### OAuth 模型授权

在受信任的本机打开 **设置 → AI 与模型 → 模型连接**，展开服务可查看当前地址对应的回调 URI。使用同一浏览器完成授权。连接和验证都不会发送推理请求。要开始使用，请在 **任务模型** 选择默认或单项文本任务，选择对应配置，填写服务支持的模型 ID 后保存。图片、视觉核查和向量嵌入仍需独立配置。

| 连接 | 准备工作 | 默认配置名及模型 ID |
|------|----------|---------------------|
| ChatGPT | 安装 Codex CLI，在应用内通过原有专用账号授权 | `weftwise-codex`，填 `default` 或 Codex 模型名 |
| [Google Cloud](https://developers.google.com/identity/protocols/oauth2/web-server) | 注册 Web 应用并登记回调 URI。配置 `GOOGLE_OAUTH_CLIENT_ID`、`GOOGLE_OAUTH_CLIENT_SECRET`、`GOOGLE_CLOUD_PROJECT`。启用 Vertex AI 与 Cloud Resource Manager API。授权使用 `cloud-platform`，检查项目的 `aiplatform.endpoints.predict` 权限 | `google-cloud-oauth`，使用 [global 端点](https://cloud.google.com/vertex-ai/generative-ai/docs/start/openai)支持的 `google/模型名`，按云项目计费 |
| [OpenRouter](https://openrouter.ai/docs/guides/overview/auth/oauth) | 直接连接。授权会生成专用 API Key，可在授权时设置额度。验证会查询当前密钥 | `openrouter-oauth`，填 `组织名/模型名`，使用 OpenRouter 余额 |
| [Hugging Face](https://huggingface.co/docs/hub/oauth) | 注册 OAuth 应用并登记回调 URI，允许 `openid` 和 `inference-api`。配置 `HF_OAUTH_CLIENT_ID`，私密应用还要填 `HF_OAUTH_CLIENT_SECRET` | `huggingface-oauth`，填 [Inference Providers](https://huggingface.co/docs/inference-providers/en/tasks/chat-completion) 支持的完整模型 ID |

- Web 与 Worker 读取相同的环境变量和 `DATABASE_PATH`。改动环境变量后重启两者。示例回调为 `http://localhost:3000/api/settings/models/oauth/google-cloud-oauth` 和 `http://localhost:3000/api/settings/models/oauth/huggingface-oauth`。主机名和端口请以展开后的显示为准。
- 云授权窗口有效期 10 分钟。短暂断网后会自动重试查询授权状态。关闭后可以在设置中取消并重试。已保存表示本地有授权，点击「验证授权」可重新检查。余额、特定模型访问权、结构化输出和工具调用能力需另行确认。
- 云服务按需刷新令牌。服务商明确拒绝刷新授权后，设置会提示重新连接，无法再把任务分配给该连接。授权过期且无法续期、变更客户端或计费项目时，先断开再重新连接。断开仅移除织识本地授权，使用它的任务将失败。彻底撤销请到服务商账户设置移除授权或删除密钥。
- 云凭据加密存放在 `<DATABASE_PATH>.oauth/`，默认是 `data/wiki.db.oauth/`。解密密钥也在此私有目录中，能读取整个目录的用户可以使用这些账号。请勿分享、提交或放入 vault。仅丢失本地密钥时，可恢复备份的原密钥，或在「模型连接」逐个断开无法解密的授权并重新连接。

## 数据目录

```text
data/
├── vault/                         # Git 仓库：Wiki 内容真源
│   ├── wiki/<subject>/*.md        # 兼容 Obsidian 的 Markdown 页面
│   ├── raw/<subject>/...          # 导入的原始资料
│   ├── assets/<subject>/...       # Wiki 图片资产
│   └── .llm-wiki/                 # 来源元数据、学习路线与技能配置
├── .model-api-key                 # 可选，页面保存的模型 API 密钥的解密文件，随 DATABASE_PATH 所在目录移动
├── wiki.db.oauth/                 # 可选的云模型凭据和本地密钥
└── wiki.db                        # SQLite 索引、任务记录与应用状态
```

**备份与恢复边界**：`npm run db:rebuild` 只能从 vault 重建页面、链接、全文索引与来源关联。若有未完成的发布或来源关联尚未写回，命令会在清空索引前停止。先确认来源文件可写，启动 Worker 完成恢复，停掉 Worker 后再重建。Subject ZIP 导出仅包含主题内的 Wiki、原始资料、vault 资产、来源元数据与学习路线。会话、阅读进度与正文对比基准、掌握度证据、高亮、未并入的解释卡片、任务记录及 Git 历史不包含在两者之内。完整备份应同时保留 `vault/`、`wiki.db`（运行中请使用 SQLite 一致性备份）与本地配置文件。

常用环境变量（均可在 `.env.local` / `.env` 中覆盖）：

```bash
VAULT_PATH=./data/vault
DATABASE_PATH=./data/wiki.db
WIKI_API_KEY=                      # 可选；设置后受保护的接口与页面写入均需认证
WORKER_POLL_INTERVAL_MS=2000
```

## 文档与资源

- 架构设计、模块导航、常用脚本、测试与开发规范见 [`AGENTS.md`](./AGENTS.md)。
- 品牌资产与使用规范见 [`docs/brand/README.md`](./docs/brand/README.md)。
