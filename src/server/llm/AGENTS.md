[根目录](../../../AGENTS.md) > [src](../../) > [server](../) > **llm**

> 一旦本文件夹内的供应商适配、路由字段、CLI 协议、模型设置或 Prompt 契约发生变化，请同步更新本文档。

# `src/server/llm/` — 多供应商 LLM 抽象

## 模块职责

在 Vercel AI SDK 5 之上提供**多供应商 Profile + 按任务路由 + 结构化/流式统一调用 + 本机 CLI 适配**，支持 18 种 Provider（Anthropic / OpenAI / Google / DeepSeek / Mistral / xAI / Ollama / OpenAI-compatible / Codex CLI / Claude Code / Antigravity CLI / GitHub Copilot CLI / Pi / Qwen Code / OpenCode / Google Cloud OAuth / OpenRouter OAuth / Hugging Face OAuth）以及全应用 Prompt/Schema 集中管理。

## 核心约束与边界

- **任务路由合并序**：`defaults < tasks[key] < call-site override`（`task-router.ts::resolveTask`）；仅匹配精确顶层 key，无前缀回退。`LLMTaskSchema` 接受 7 个内置任务（`query` / `lint` / `merge` / `split` / `curate` / `fix` / `embedding`）及开放 `<pipeline>:<stage>` 阶段键（如 `ingest:*`、`research:*`、`reading-path:*`、`reenrich:supplement`、`explain:card`、`eval:rubric`）。
- **默认模型调用** `generateStructuredOutput` 的 `useDefaultRoute` 直接解析 `defaults`，保留业务 task 用于日志和用量。主题信息使用 `subject:slug` 和 `subject:description` 记账，无单独任务路由或配置项。
- **新增路由字段三处同步**：新增任务路由配置项时，必须同步更新 `config-schema.ts`、`task-router.ts` 的显式拷贝以及仓库根目录 `llm-config.schema.json`（`additionalProperties: false`）。
- **流式聚合与用量**：`generateStructuredOutput` / `generateTextWithTools` / `streamTextResponse` / `streamTextWithTools` / `generateEmbeddings` 底层统一流式聚合与超时控制，并在成功路径经 `usage-repo` 记账；`generateStructuredOutput` 可选开启 `schemaRetries`（上限 2，仅重试 JSON/Zod 校验失败）。
- **生图与视觉核查**：`getImageModel` 支持 openai / google Imagen / xai / openai-compatible（openai gpt-image 型号经 `stripImageResponseFormat` 去 `response_format`），Gemini image 走 `getLanguageModel` + IMAGE 模态；`ingest:image-check` 必须显式配置、不继承 `defaults`。
- **本机 CLI 供应商（`codex-cli` / `claude-code` / `antigravity-cli` / `github-copilot-cli` / `pi-cli` / `qwen-code` / `opencode-cli`）**：不经 shell 启动，使用环境变量白名单与 16 MiB stdout 上限；通过 `cli-model.ts` 实现 `LanguageModelV2`（工具模式经 `WEFTWISE_CALL` / `WEFTWISE_TEXT` 协议交回 SDK 校验执行，不直触 vault）；专用 Codex 登录态存放在 `data/codex-home/`（0700 权限，拒绝与 vault 重叠）。
- **单轮 CLI** Antigravity 仅收 stream-json 单条 user 消息，用会话 deny 规则禁止文件、命令、URL 及 MCP。Copilot 从 stdin 读入，工具白名单使用未注册保留名（空参数会恢复内置工具）。两者只接受回答增量、成功终态和正常退出。拒绝客户端工具事件。Copilot 仅从私有临时目录的用量文件读取 modelMetrics，不能重复计算 agentMetrics 或以 premiumRequests 代替 Token。收到首条 Copilot result 后若取消、出现异常事件或进程异常退出，仍需在 close 后结算一次已写入的用量，再抛出原错误，禁止交付工具请求。客户端的用户级 hooks 和历史仍属于本机信任边界。
- **Pi、Qwen Code、OpenCode** Pi 禁工具、扩展、上下文和落盘会话。优先按 message_end 结算，缺失时回退到本轮最近有效的 message_update 累计用量，agent_settled 才确认结束。Qwen Code 安全模式下逐项排除原生工具，限制调用数为零，init 仍有工具或 MCP 时拒绝。Qwen 同一轮允许纯思考和正文两条 assistant 快照，只交付正文。先校验会话归属，优先按有效 result 总量结算，缺失时回退到本轮 assistant 用量，不接受重试拼接。OpenCode 用 pure 模式、专用主代理和拒绝所有工具的权限，仅接收同一次 step 的文本与 stop 终态。OpenCode 可能启动全局配置中的 MCP 进程，不能把权限拒绝等同于进程隔离。三者只复用 CLI 登录和配置，文本任务仍由应用授予工具权限。
- **云 OAuth** `google-cloud-oauth`、`openrouter-oauth`、`huggingface-oauth` 只支持文本。显式选择和取消单独配置均按生效目标检查本地授权，调用前按需刷新。云模型适配器通过 SDK 中间件处理流内错误、解析失败和 HTTP 错误，禁止向任务或页面转发供应商原始异常。SDK 原始帧仅在适配器内检查，含 error 或 finish_reason=error 即按失败处理，即使同时包含 choices。只有 stop 或 tool-calls 才视作完整结束，不能让用量尾帧覆盖先前的失败终态。工具终态还必须有 SDK 可执行的 tool-call。工具事件暂存到本步正常结束后再交给 SDK，错误或截断时丢弃，避免执行和续步。令牌刷新遇到 HTTP 400 invalid_grant 时清除令牌并保留过期标记，临时失败保留重试能力。仅使用各自官方 Chat Completions 端点，忽略路由中的 headers 与 providerOptions。工厂不得缓存令牌。凭据独立于 Wiki DB、vault 和路由文件，Web 与 Worker 共用 `<DATABASE_PATH>.oauth/`，刷新使用每家独立的 SQLite 写锁。遇到短暂读锁时在同一事务中限时重试提交，不能重复换发。仅对已安全读取但密钥缺失或解密失败的记录返回 error 和 stored=true，供用户确认移除。
- **热重载与原子写回** `config-loader.ts` 按文件元数据判断版本刷新缓存。`model-settings.ts` 用 SHA-256 修订号防冲突，借 `llm-config.json.mutex.db` SQLite IMMEDIATE 事务与临时文件 rename 原子写回，禁止把私有请求头迁往其他 API。临时切换到 CLI 后，恢复私有头需核对原连接与请求头。候选模型不参与比较，换密钥和恢复默认同次提交也按密钥变更处理。
- **页面管理的 API** 仅 HTTP 供应商支持 `apiConnection`，与 `apiKeyEnv` 互斥。候选模型供任务编辑预填，仅显式设为默认或初始化时更新 defaults。手写连接只读。GET 不返回手写地址、密钥、密文、私有头或环境变量名。改址需要重填已有密钥，且不转发原服务的私有头。Ollama 地址留空按本机默认地址判断是否改址。密钥用 AES-256-GCM 绑定连接 ID、接口类型及地址，解密文件在数据库同目录，须与 vault 隔离。解密失败不回退到匿名或环境变量。每次获取使用密文的文本模型时重新读取解密文件，不长期缓存含密钥的工厂。页面连接的 OpenAI 和 Anthropic 地址留空时固定使用官方端点，手写连接继续遵循 SDK 环境变量。
- **语言与上下文注入**：`prompts/prompt-context.ts` 统一注入 `wikiLanguage`（实时读取 `app_settings`）与主题上下文，明确禁止翻译 slug、`[[wikilink]]` 目标、frontmatter 键与代码块。

## 成员清单

### 路由、配置、调用与 CLI 适配

| 文件 | 职责 |
|------|------|
| `config-schema.ts` | Zod schema：`LLMProviderKindSchema`（18 种）、`LLMTaskSchema`、各 provider profile 与路由覆盖 |
| `config-loader.ts` | 按文件元数据版本缓存并加载 `llm-config.json` |
| `task-router.ts` | `resolveTask` 三层合并（defaults / task / override）与路由字段拷贝 |
| `route-options.ts` | 设置页与运行时共用的文本/向量/生图/核查路由规则与启用判定 |
| `provider-factory.ts` | `getLanguageModel` / `getEmbeddingModel` / `getImageModel` 模型实例工厂 |
| `dispatch-guard.ts` | 每次 `doStream`、`doGenerate` 和 `doEmbed` 前复核派发条件，包括 SDK 在 503 等错误后的内部重试。停止只拦截新请求，保留已返回的响应。`trackStreamUsage` 在供应商 `finish` 时扣减额度，在每步回调和总量返回时只补差，按尝试记录一次，即使收到用量后断连也保留。`isDispatchFailure` 识别同批停派抛出的原始异常，不把其用量或输出归给另一个请求 |
| `provider-registry.ts` | 统一调用入口（`resolveModel`、`generateStructuredOutput`、`streamTextResponse`、`streamTextWithTools`、`generateTextWithTools`、`generateEmbeddings`）与用量记账。`generateStructuredOutput` 可在每次调用、结构化重试和 CLI 分步前用 `assertCanDispatch` 检查任务是否仍可执行，保留调用方的停止原因。启用该检查时，API 的 `onUsage` 只传已报告的用量增量，格式错误和断连也按尝试结算。适用于图片核查等共享采集预算的请求 |
| `stream-aggregate.ts` | 流式文本/对象聚合、取消/超时完整性校验（`checkedTextStream`）与头信息脱敏（`sanitizeHead`） |
| `client.ts` | 低层 LLM 客户端封装 |
| `errors.ts` | `LLMConfigError` 等配置错误类型 |
| `generation-error.ts` | 结构化输出失败的稳定错误摘要与可选脱敏 |
| `json-value.ts` | 首个配平 JSON 片段提取与结构化输出恢复 |
| `cli-process.ts` | 本机 CLI 子进程启动、环境变量白名单、专用 `codex-home`、取消与进程组清理 |
| `cli-events.ts` | 七种 CLI 的 JSONL 流解析、终态选取与用量提取 |
| `cli-turn.ts` | Pi、Qwen Code 与 OpenCode 的单轮事件顺序、消息身份、原生工具拒绝及成功条件 |
| `cli-model.ts` | 本机 CLI 的 `LanguageModelV2` 适配、`WEFTWISE_CALL`/`WEFTWISE_TEXT` 协议与 `writerBody` 模式 |
| `cli-run.ts` | 单次 CLI 业务调用内的取消传播、预算扣减、用量累计与校验错误脱敏 |
| `model-discovery.ts` | 在 Web 进程 PATH 的绝对目录中检查九种固定 CLI 的文件类型和执行权限。只返回工具标识，不执行命令、不读取凭据或判断订阅 |
| `model-auth.ts` | Codex、Claude、agy 本机 CLI 状态探测（Copilot、Pi、Qwen Code、OpenCode 仅检测安装）与 Codex App Server stdio 登录/轮询/取消/注销状态机 |
| `model-api-settings.ts` | 页面连接的脱敏投影、凭据状态、编辑边界与地址切换检查 |
| `model-api-key.ts` | 读取环境变量或解密页面凭据，按需创建本机解密密钥。联网搜索仅对匹配官方地址的连接调用只读的 `profileApiKey` |
| `model-oauth.ts` | 三家云模型的十分钟单次授权、取消、浏览器绑定与状态投影 |
| `oauth-client.ts` | 固定授权地址、PKCE、换码、验证、令牌续期及 SDK 请求适配 |
| `oauth-store.ts` | 云凭据的加密保存、断开和跨进程刷新互斥 |
| `model-settings.ts` | 脱敏模型视图投影、SHA-256 revision 冲突检查与加锁原子写回 |

### 任务 Prompt 与输出 Schema（`prompts/`）

| 文件 | 职责 |
|------|------|
| `prompts/subject-metadata.ts` | 主题 slug 与短描述的结构化提示和校验 |
| `prompts/prompt-context.ts` | `PromptContext`、语言指令、讲解深度、简报展开与增益指令构建。深度写作和深度增强各自在相应指令中显式标明 `DEEP MODE`。复用已有推导，已有题答计入练习覆盖。文件和网页的 `off` 指令优先于难点、大纲和示例中的教学要求，只按原文整理，不补算或推广结论。简报使用独立指令，更新时补齐缺失解释 |
| `prompts/ingest-prompt.ts` | Ingest 规划、正文与元页相关 prompt/schema |
| `prompts/query-prompt.ts` | Ask AI 工具循环 system/user prompt、统一意图分类（`QueryIntentSchema`）与 coverage 判定 |
| `prompts/lint-prompt.ts` | 语义体检比较相同版本、条件、分母和表格行列。提示词与校验共用可见原文片段，输出含 `targetSlug + evidence` |
| `prompts/lint-excerpts.ts` | 每页最多 10,000 个 UTF-16 码元。长页按 Markdown 块抽取首尾、表格、定义、数字和跨页术语。保留标题、相邻条件、表头和可识别的注释。片段按原文起止位置传递，行内正负号前保留句界。`[…]` 代表省略处 |
| `prompts/fix-prompt.ts` | Agentic 修复 system/user prompt（含可写页面白名单声明） |
| `prompts/curate-prompt.ts` | Agentic 策展 system/user prompt（支持注入 Health 孤页工单） |
| `prompts/merge-prompt.ts` | 页面融合 prompt 与 `MergeResultSchema`（由 `wiki/page-ops.ts` 调用） |
| `prompts/split-prompt.ts` | 页面拆分 prompt 与 `SplitResultSchema`（由 `wiki/page-ops.ts` 调用） |
| `prompts/research-prompt.ts` | Research 查询生成（`ResearchQueriesSchema`）、候选评分（`ResearchTriageSchema`）与简报生成 |
| `prompts/reading-path-prompt.ts` | 学习路线摘要（`reading-path:summary`）与排序/锚点选择（`reading-path:order`）三组 prompt/schema |
| `prompts/explain-card-prompt.ts` | 选区深入解释卡片流式 prompt、文末例图指令解析（`parseImageDirective`）与换情境练习 prompt |
| `prompts/figure-check-prompt.ts` | 视觉核查 prompt（`FigureCheckSchema`）与逐项规格判定（`figureCheckVerdict`） |
