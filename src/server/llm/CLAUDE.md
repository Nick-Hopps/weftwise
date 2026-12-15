[根目录](../../../CLAUDE.md) > [src](../../) > [server](../) > **llm**

# `src/server/llm/` — 多供应商 LLM 抽象

## 模块职责

在 Vercel AI SDK 5 的基础上，提供**按任务路由 + 多供应商 profile** 的统一入口，支持：

- 10 种 Provider（Anthropic / OpenAI / Google / DeepSeek / Mistral / xAI / Ollama / OpenAI-compatible / Codex CLI / Claude Code）。
- 内置任务 —— `query` / `lint` / `merge` / `split` / `curate` / `fix` / `embedding` —— 每类可单独指定模型、温度、超时、provider options 等；多阶段流水线（ingest）按 `ingest:<stage>` 逐阶段路由。
- 结构化输出（`streamObject` + Zod schema + 流后聚合）、流式文本与工具循环（`streamText`）。函数名 `generateStructuredOutput` / `generateTextWithTools` 保留，底层也走流式聚合。

### 主要 task（`llm-config.json::tasks` 可路由的 key）

`tasks` 是扁平 `z.record`，key 分两类。`resolveTask` / `resolveSkillModel` 均**只读完全匹配的顶层 key**（无前缀回退；多阶段流水线的某阶段用 `<pipeline>:<stage>`，由 agent-loop 从 skill id 派生）。

| 类别 | task key | 用途 |
|------|----------|------|
| 内置 | `query` | Ask AI 工具循环问答 + 引用 |
| 内置 | `lint` | 体检：扫全库 findings |
| 内置 | `merge` | 融合两页（由 `wiki/page-ops.ts` 内部调用，非独立 job） |
| 内置 | `split` | 拆一页为多页（由 `wiki/page-ops.ts` 内部调用，非独立 job） |
| 内置 | `curate` | agent 策展：tool-loop（模型自驱读页后调 wiki.merge/split/delete/create） |
| 内置 | `fix` | 体检修复：逐页修 lint findings |
| 内置 | `embedding` | 向量嵌入（仅 openai / openai-compatible / ollama 供应商） |
| 阶段 | `research:brief` | Research：为主题生成可编辑的概括性提示词（弹窗，先于检索/采集） |
| 阶段 | `research:queries` | Research：生成联网检索 query |
| 阶段 | `research:triage` | Research：候选证据评分与筛选 |
| 阶段 | `ingest:planner` | ingest：规划页面切分 |
| 阶段 | `ingest:chunk-summarizer` | ingest：大文件分片摘要（map 阶段） |
| 阶段 | `ingest:writer` | ingest：写/并入页面正文（fanout 阶段） |
| 阶段 | `ingest:writer-outline` | Ingest：深挖页大纲（结构化，P4）|
| 阶段 | `ingest:writer-section` | Ingest：深挖页单节正文（文本，P4）|
| 阶段 | `ingest:enricher` | ingest：叠加 callout 增益层 |
| 阶段 | `ingest:image` | ingest enrich、解释卡片例图与已批准选区配图：生成 PNG/JPEG/WebP。**支持四家 profile**：openai（dall-e / gpt-image 全系）、google（`imagen-*` 走 image 接口；`gemini-*-image` 走 generateText+IMAGE 模态）、xai（grok-2-image）、openai-compatible（任意 `/images/generations` 中转）。示例默认 openai `gpt-image-2.5`，独立 profile（示例名 `openai-image-default`）读 `OPENAI_API_IMAGE_KEY`；切换 = 改 `profile` + `model` 并重启 worker |
| 阶段 | `ingest:image-check` | 生成图片的核查：能看图的模型对照逐项规格逐条判定（`generateStructuredOutput` 附带图片）。**必须显式配置、不继承 defaults**（`isImageCheckConfigured`）；未配置时图位全部退化成文字说明。提问见 `prompts/figure-check-prompt.ts` |
| 阶段 | `ingest:verifier` | ingest：参数化自检（联网核查降级回落） |
| 阶段 | `ingest:verifier-triage` | ingest：联网核查 triage（挑存疑断言+query） |
| 阶段 | `ingest:verifier-apply` | ingest：联网核查 apply（证据驱动改 callout） |
| 阶段 | `reenrich:supplement` | Re-enrich：补充现有页面正文缺口 |
| 阶段 | `explain:card` | 选区深入解释卡片正文（Web SSE，可选主题背景），主动换题用同一路由的结构化输出。卡片例图复用 `ingest:image` |
| 阶段 | `eval:rubric` | 可理解性五维评分；缺省继承 defaults |
| 阶段 | `reading-path:summary` | 学习路线：从最终正文生成一句不渲染的排序摘要（frontmatter `pathSummary`）；ingest 收尾 / re-enrich / `reading-path` job 共用 |
| 阶段 | `reading-path:order` | 学习路线：整体重排或为新页选插入锚点；读本路由的 `maxTokens` / `contextWindow` / `fullRerankLimit` 推算整体重排容量。**只作 `generateStructuredOutput` 的 task 名，不做成 skill**——`skillTaskKey` 只换首个连字符，skill id `reading-path-order` 会路由成 `reading:path-order` |

> **没有 `ingest` 这个整体 task**——multi-agent 重构后流水线按 `ingest:<stage>` 逐阶段路由（由 `agent-loop::skillTaskKey(skill.id)` 把 skill id `ingest-<stage>` 的首个连字符换冒号派生；id/文件名仍用连字符，冒号只在路由 key）。`<pipeline>:<stage>` 是**开放命名空间**（schema 正则 `^[a-z0-9][a-z0-9-]*:[a-z0-9][a-z0-9-]*$`），上表 10 个 ingest 路由是 `examples/skills/` 与 enrich 生图工具使用的路由。每个阶段的 task 配置**可选**：缺省则继承 `defaults`，skill frontmatter 可再覆盖（合并序 `defaults < tasks['<pipeline>:<stage>'] < frontmatter`）。`llm-config.example.json` 把这些 ingest 路由列出作参考，并演示按阶段分层路由（机械阶段如 summarizer / triage 走便宜模型，重推理阶段走强模型）。

## 入口与启动

- 配置加载：`config-loader.ts::getLLMConfig()`（读 `llm-config.json`，无文件报错。Models 可先创建默认配置）。
- 语言模型工厂：`provider-factory.ts::getLanguageModel(route)`。
- 任务解析：`task-router.ts::resolveTask(task, overrides?)` —— **合并顺序 defaults < task < call-site override**。

## 对外接口

### `provider-registry.ts`

```ts
generateStructuredOutput<T>(
  task: LLMTask,
  schema: ZodType<T>,
  systemPrompt: string,
  userPrompt: string,
  overrides?: LLMRouteOverride,
  options?: { schemaRetries?: number; abortSignal?: AbortSignal },
): Promise<T>

streamTextResponse(task, systemPrompt, userPrompt, overrides?): StreamTextResult

streamTextWithTools(task, opts: { system, messages, tools, maxSteps, abortSignal? }): StreamTextResult

generateTextWithTools(task, opts: { system, messages, tools, maxSteps, shouldCancel?, onToolCall? }): Promise<{ text: string }>
// shouldCancel?: () => boolean — 传入时每 2s 轮询一次，为真则 abort 并抛出 AgentCancelled（复用 agents/runtime/agent-loop.ts）；不传则零开销、行为不变。curate/fix 传 () => queue.isCancelRequested(jobId)。
// onToolCall?: (info: { tool: string; args: unknown }) => void — 经 `onStepFinish` 在每次工具调用落地时同步触发（每个 toolCall 一次），供调用方（fix/curate service）emit 可读的任务日志事件；不传则零开销、行为不变。

generateEmbeddings(texts: string[]): Promise<number[][]>

isEmbeddingConfigured(): boolean

embeddingModelId(): string
```

`streamTextWithTools` / `generateTextWithTools` 是工具循环版入口（供 query agentic 问答使用）：
- 接受 `tools`（AI SDK `Tool` 字典）与 `maxSteps` 最大步数；
- 底层统一调 AI SDK 5 `streamText`：应用参数 `maxSteps` 转为 `stopWhen: stepCountIs(maxSteps)`，`maxTokens` 转为 `maxOutputTokens`；`generateTextWithTools` 聚合流后返回完整结果；
- 同样自带超时 AbortController + 统一日志。

前两个（非工具循环）自带：
- AbortController 超时（`route.timeoutMs`，默认 8 分钟）。
- 统一日志前缀 `[LLM][Task: ...][Model: ...]`。
- 错误上下文补全（`usage` / `finishReason` / `cause`）。
- `generateStructuredOutput` 可按调用点开启 `schemaRetries`（上限 2）；仅 AI SDK 的 JSON 解析/schema 校验失败会重试，网络与超时错误不重试，所有尝试共享同一个总超时。

后三个（向量模型，⑧）：
- `generateEmbeddings` — embedMany 包装，支持 openai / openai-compatible / ollama；其余供应商抛 `LLMConfigError`。
- `isEmbeddingConfigured` — 检查 `tasks.embedding.model` 是否配置，不配置 false（允许优雅降级）。
- `embeddingModelId` — 返回配置的嵌入模型名（不配置时抛 `LLMConfigError`）。

### `task-router.ts` / `provider-factory.ts`

```ts
resolveTask(task, overrides?) → ResolvedTaskRoute

getLanguageModel(route: ResolvedTaskRoute) → LanguageModel

getEmbeddingModel(route: ResolvedTaskRoute) → LanguageModel  // ⑧ 向量模型工厂

getImageModel(route: ResolvedTaskRoute) → ImageModel  // 生图模型工厂（openai / google Imagen / xai / openai-compatible）
```

`ResolvedTaskRoute` 同时包含 AI SDK 的 调用配置（`maxTokens` / `temperature` / `topP` / ...，进入 AI SDK 时映射为其实际字段）和应用级字段（`timeoutMs` / `logLabel` / `contextWindow` / `fullRerankLimit`）。

`contextWindow`（可选，2026-09-28）：模型输入上下文窗口 token 数，**仅用于预算推算、不进 SDK 调用**——AI SDK 的 `LanguageModelV2` 只暴露 `provider` / `modelId` / `supportedUrls`，`@ai-sdk/*` 与 gateway 类型都没有窗口字段，三方 OpenAI-compatible 代理的 `/v1/models` 也不可靠，故由配置声明，未填时调用方按 32k 计。`fullRerankLimit`（可选）只由 `reading-path:order` 消费。`LLMRouteConfigSchema` 不是 `.strict()`，**新增路由字段必须三处同步**：zod schema、`resolveTask` 的显式拷贝、手维护的 `llm-config.schema.json`（`taskRoute` 为 `additionalProperties: false`），漏一处就会被静默剥离或被编辑器标红。
`getEmbeddingModel` 路由 embedding task 到相应 provider 的向量模型（openai / openai-compatible / ollama；其余 provider 直接抛错）。
`getImageModel` 按 profile 分派 `generateImage` 路径的图片模型：openai / openai-compatible → `.image()` / `.imageModel()`（`/images/generations`，带请求侧 fetch 补丁 `stripImageResponseFormat`——`@ai-sdk/openai` 只对内置清单里的 gpt-image 型号省略 `response_format`，清单外的新型号（gpt-image-2.5）SDK 仍会补 `response_format: "b64_json"`，而 gpt-image 系列端点会以 Unknown parameter 拒绝；dall-e 需要该字段，原样透传）；google → Imagen `.image()`；xai → grok image；其余 provider 抛错并列出 `IMAGE_MODEL_PROVIDERS` 四家。Gemini image 系列没有独立图片端点，**不经此函数**——由 `agents/tools/builtin/image-generate.ts::resolveImageBackend` 按 google + 非 `imagen-` 前缀判定后走 `getLanguageModel` + generateText。

### 本机 CLI 的文本任务

[纯 CLI 示例](../../../llm-config.cli.example.json) 使用 `codex-cli` 和 `claude-code`。CLI profile 接受 `provider`，Codex 另可指定 `"auth": "weftwise"`，模型名填 `default` 则由客户端选。集成设在两个进程共用的 `getLanguageModel`。工厂按 profile 缓存，调用时传入当前模型和 timeoutMs，不缓存会话。

- `cli-process.ts` 固定可执行文件，不经 shell。私有临时目录、stdin、环境变量白名单。Codex 用保存的登录和只读沙盒，跳过 config.toml 以隔离 MCP 和钩子。Claude Code 使用用户级设置和安全模式，不用会跳过订阅凭据的 bare 模式。登录失败或子进程异常时不自动换源。
- `cli-events.ts` 按 JSONL 解析。Codex 选取终态前最后一条 agent_message，拒绝显式进度消息作为最后答复，成功终态后不再接受新回复，Claude Code 可转发 text_delta，最终结果去重。工具请求必须等成功终态和零退出码。单次标准输出上限 16 MiB，失败不回显原始输出；信号或超时结束进程，在 POSIX 上终止进程组。
- `cli-model.ts` 实现 LanguageModelV2。结构模式将 schema 随请求传入，最终由 streamObject 校验。工具模式传当前 activeTools 对应的函数、参数模式和消息历史。模型用 WEFTWISE_CALL 提交单个工具，或用 WEFTWISE_TEXT 返回 Markdown。适配器只产生 SDK 事件，仍由 SDK 校验参数和执行原来的 ToolSet。客户端自身不直接读写 vault。
- 采集的整页和逐节 Writer 显式传 `writerBody`。仅在未要求调用工具且没有结构化输出时，完整进程成功后接收无标记正文。混合协议、疑似工具参数、越权和空回复均拒收，未改动其他调用的协议。
- CLI 调用忽略 API 采样设置、HTTP headers、providerOptions 和输出 token 硬限制。向量、图片和视觉输入单独配置。工具步骤各自带历史，每次启动都可能计入客户端内置上下文。CLI 的用量按步骤记录，模型名带客户端前缀。
- `cli-run.ts` 在单次业务调用内累计用量。每个 CLI 终态各记一行，校验失败、重试或工具协议失败也保留已报告用量。未返回终态时无法确认消耗。结构化校验失败在恢复和重试判定后统一脱敏。
- 离线验证用 `npm test -- src/server/llm/__tests__/cli-provider.test.ts`，PATH 只含临时测试程序。真实验收入口见 [README](../../../README.md#复用个人电脑上的-codex-和-claude-code)，会计入真实用量。

### `config-schema.ts`

用 zod 定义的：
- `LLMTaskSchema`（内置 `query|lint|merge|split|curate|fix|embedding` 枚举 + 开放 `<pipeline>:<stage>` 形式）、`LLMProviderKindSchema`（10 种 provider）。
- 每种 provider 的 discriminated union（`AnthropicProfileSchema` / ... / `OpenAICompatibleProfileSchema`）。
- `LLMRouteOverride`（可在单次调用处覆盖路由）。
- `tasks` key space 支持 `embedding` 内置任务与 `<pipeline>:<stage>` 阶段任务（⑧ 向量）。

### `prompts/`

每个任务一个文件，每个文件导出：

- `*_SYSTEM_PROMPT` 常量；
- `build*UserPrompt(...)` 函数；
- `*Schema`（Zod）—— LLM 必须严格吐出该结构。

| 文件 | 用途 |
|------|------|
| `ingest-prompt.ts` | **多阶段**：plan → page body → index body。对应 `IngestPlanSchema / PageBodySchema / IndexBodySchema` |
| `query-prompt.ts` | 回答用户问题 + 引用；`buildQueryUserPrompt` 加可选 history transcript。`buildQueryAgenticSystemPrompt({ mode })` 按 `read/propose/image-insert` 真实 ToolSet 生成工具说明，并约束 current/cross read 引用与跨 Subject 只读。另含统一意图 `QueryIntentSchema/QUERY_INTENT_SYSTEM_PROMPT/buildQueryIntentUserPrompt`：一次分类 read/propose、直接 Re-enrich、选区配图与 reset phase；以及 `buildAgenticUserContent` 和独立 coverage 判定。 |
| `lint-prompt.ts` | 扫描整库/单页的 lint finding；语义结果必须返回 targetSlug 与可逐页核验的原文 evidence。 |
| `merge-prompt.ts` | 融合两页正文与摘要（由 `page-ops.ts` 内部调用，不再是独立 job）。`MergeResultSchema` |
| `split-prompt.ts` | 拆一页成多页（由 `page-ops.ts` 内部调用，不再是独立 job）。`SplitResultSchema` (pages.min(2)，恰一 isPrimary) |
| `curate-prompt.ts` | 🆕 agentic tool-loop 策展 prompt：`CURATE_AGENTIC_SYSTEM_PROMPT`（保守策展系统提示，工具使用规范）+ `buildCurateAgenticUserPrompt(pages, ctx, opts)` builder（`opts.orphans` 可注入 Health 派来的孤页工单）；退休旧 triage/confirm 三套 schema（`CurateTriageSchema`/`CurateMergeConfirmSchema`/`CurateSplitConfirmSchema`）|
| `fix-prompt.ts` | 🆕 agentic tool-loop 修复 prompt：`FIX_AGENTIC_SYSTEM_PROMPT` + `buildFixAgenticUserPrompt(reportLines, roster, ctx, writableSlugs?)`（逐页 `FixPageSchema` 三件套已退休） |

### `client.ts` / `errors.ts`

- 低层 wrapper；
- `LLMConfigError`（配置错误）；
- 主要消费者是 `task-router` 和 `provider-factory`。

## 账号与模型设置

- `model-auth.ts` 固定调用客户端状态命令，仅投影认证类别。官方 Codex App Server 通过 stdio 提供账号检查、登录和取消，登录完成必须匹配 loginId 并通过 account/read。等待五分钟超时。握手中可取消，授权完成后以复核结果为准。取消请求共享同一子进程的关闭结果，POSIX 上启动独立进程组，关闭后才允许下一次登录。若后代持续占用管道，1 秒后强制终止并结束会话。状态与注销也使用独立进程组，超时或输出超过上限时整组清理。只有专用目录可通过此接口注销。本机 Claude Code 与 Codex 账号仍在终端管理。
- `cli-process.ts` 在专用身份下使用项目的 `data/codex-home/` 和 file 存储。目录权限为 0700，拒绝重定向到终端登录目录或与 vault 重叠。登录、状态、注销与推理必须使用同一存储。凭据不进入路由和 SQLite。
- `model-settings.ts` 从文件投影默认、文本和只读任务。保存以 SHA-256 修订号检测冲突，以空的 `llm-config.json.mutex.db` 上的 SQLite 即时事务协调写入。使用随机临时文件，复查版本后同目录 rename。保存时核对默认路由和所有受影响的任务。带自定义请求头的任务暂时切到 CLI 时，以 `headersProfile` 和 `headersFingerprint` 记录原服务及该服务配置和请求头的指纹，恢复时检查一致性。当前使用 API 时一律按当前服务判断归属。进程结束后释放锁。五分钟内的旧版 `.lock` 报占锁，旧文件原样保留。修改原始 JSON 并校验，保留额外字段。阻止把现有私有头迁往其他 API，允许恢复目标自身的头。
- `route-options.ts` 让设置页与运行中的任务共用路由规则。向量任务要求显式 model。默认值变化需固定 `ingest:image` 原先继承的模型，未启用的向量和图片核查仍保持关闭。
- 进程按文件元数据判断缓存版本，语言模型工厂只在 profile 对象仍相同时复用。改变路由不重启进程，不中断已有调用。

## 配置文件（`llm-config.json`）

示例结构（参考 `llm-config.example.json`）：

```jsonc
{
  "providers": {
    "primary": { "provider": "anthropic", "apiKeyEnv": "ANTHROPIC_API_KEY" },
    "cheap":   { "provider": "openai",    "apiKeyEnv": "OPENAI_API_KEY" },
    "local":   { "provider": "ollama",    "baseURL": "http://localhost:11434" }
  },
  "defaults": { "profile": "primary", "model": "claude-3-5-sonnet-20241022", "maxTokens": 8192 },
  "tasks": {
    "ingest:planner": { "temperature": 0.2 },
    "query":  { "profile": "cheap", "model": "gpt-4o-mini" },
    "lint":   { "profile": "local", "model": "llama3.1" },
    "embedding": { "profile": "cheap", "model": "text-embedding-3-small" }
  }
}
```

- `llm-config.json` 入 `.gitignore`（含 API key 引用时避免泄漏）。
- 必须提供 `defaults.profile` + `defaults.model`，否则 `resolveTask` 抛 `LLMConfigError`。
- ⑧ `tasks.embedding` 可选（不配置则向量检索 no-op，query 回落纯 FTS）；仅 openai / openai-compatible / ollama 支持（需配置 `textEmbeddingModel`）。
- `tasks["ingest:image"]` 四家可直接替换的片段（profile 名对应 `llm-config.example.json`；保存后下次解析生效）：

```jsonc
// OpenAI gpt-image（示例默认；中转变体如 gpt-image-2.5-flare 同样可用）
"ingest:image": { "profile": "openai-image-default", "model": "gpt-image-2.5",
  "providerOptions": { "openai": { "quality": "medium", "outputFormat": "png" } } }
// Google Imagen 4（走 image 接口，aspectRatio 原样透传）
"ingest:image": { "profile": "google-default", "model": "imagen-4.0-fast-generate-001" }
// Google Gemini image（走 generateText + IMAGE 模态，需要 maxTokens）
"ingest:image": { "profile": "google-default", "model": "gemini-3.1-flash-image", "maxTokens": 4096,
  "providerOptions": { "google": { "imageConfig": { "imageSize": "1K" } } } }
// xAI grok image（不支持 size / aspectRatio）
"ingest:image": { "profile": "xai-default", "model": "grok-2-image" }
// 任意兼容 /images/generations 的中转（providerOptions namespace 用 profile 的 name）
"ingest:image": { "profile": "custom-compatible", "model": "flux-pro" }
```

## `PromptContext` & wikiLanguage 注入

`prompts/prompt-context.ts` 导出：
- `interface PromptContext { language: string; subject?: SubjectContextLite }`
- `renderExpositionDirective`、`renderBriefExpansionDirective` 与 `renderAugmentationDirective` 要求模型自行核对推理和辅助内容。忠实档沿用原始材料的知识边界。
- `renderLanguageDirective(language)` — 渲染 `=== OUTPUT LANGUAGE ===` 块

5 个 user prompt builder（plan / pageBody / index / query / lint）签名末参数都是 `ctx: PromptContext`，并在返回字符串顶部插入 `renderLanguageDirective(ctx.language)`。指令明确禁止翻译 slug、`[[wikilink]]` 目标、frontmatter 键、code block —— 否则会破坏 wiki 图。

服务层从 `db/repos/settings-repo::getWikiLanguage()` 读取语言（**不在** `llm-config.json` 里 —— 它是个用户运行时设置，不是 LLM 路由配置）。

## 扩展指南

- **新增 provider**：
  1. 在 `config-schema.ts::LLMProviderKindSchema` 增加字面量；
  2. 增加对应的 `XxxProfileSchema` 并入 discriminated union；
  3. 在 `provider-factory.ts::getLanguageModel` 添加 `case 'xxx'` 分支。
- **新增任务类型**：
  1. 扩展 `LLMTaskSchema`（开放字符串：内置枚举 + `<pipeline>:<stage>` 正则）；
  2. 新建 `prompts/<task>-prompt.ts`；
  3. 在 `llm-config.json::tasks` 给出默认配置；
  4. Service 层调 `generateStructuredOutput('<task>', ...)`。
- **为 ingest 某阶段指定专属模型**：在 `llm-config.json::tasks` 添加 `"ingest:<stage>": { "model": "...", "temperature": 0.1 }`（如 `"ingest:planner"`）。task key 由 `agent-loop::skillTaskKey` 从 skill id 派生（`ingest-planner` → `ingest:planner`），`config.tasks` 为 `z.record`（开放 key），无需改 schema。
- **临时换模型**：调用点传 `overrides: { profile, model, temperature }`，优先级最高。

**Phase 1 新增**：

- `LLMTaskSchema` 接受 `<pipeline>:<stage>` 形式的 key（如 `ingest:planner`），不限于内置枚举值。
- `LLMConfigFile.tasks` 为 `z.record`（开放字典），`llm-config.json` 可直接写任意 `"ingest:xxx"` 节。
- `provider-registry.ts` 新增导出 `resolveModel(route: ResolvedTaskRoute): LanguageModel`，供 `agent-loop.ts` 直接获取模型实例（不经过 `generateStructuredOutput` 包装）。

## 测试与质量

建议优先覆盖：

- `resolveTask`：三层合并顺序、`undefined` 不应 clobber 默认值。
- `config-loader`：`llm-config.json` 缺字段时的错误文案。

## 常见问题 (FAQ)

- **切换供应商会不会出格式问题？**
  结构化任务通过 `streamObject` 聚合后经 Zod 校验；带 tools + schema 的 agent 使用 `finish` 捕获结构化对象。Writer 正文文本交 `assembleWriterPage` 组装与往返校验，Query/解释卡片使用文本流。schema 失败只在配置的有限次数内重试，最终错误交调用方；Worker 再按 `isRetryableError` 分类。
- **如何本地调试？**
  把 `llm-config.json::defaults.profile` 切到 `"ollama"`，模型换本地可跑的（如 `llama3.1`）。`timeoutMs` 可调到 30 分钟以应对本地推理慢。

## 相关文件清单

```
src/server/llm/
├── client.ts                  # 低层 wrapper
├── cli-run.ts                 # 单次调用的取消、预算、用量累计与校验错误脱敏
├── cli-model.ts               # CLI 的 LanguageModelV2 、正文接收和应用工具协议
├── cli-process.ts             # 启动、环境、取消和输出限制
├── json-value.ts              # 共用的首个配平 JSON 片段定位
├── cli-events.ts              # 两种 CLI 的终态、流和用量解析
├── model-auth.ts              # 登录会话和客户端状态
├── model-settings.ts          # 脱敏路由与原子写回
├── route-options.ts           # 文本任务配置与向量启用判断
├── config-loader.ts           # 按文件版本缓存 llm-config.json，日志与运行时共用任务解析
├── config-schema.ts           # Zod schema（providers / tasks / overrides）
├── errors.ts                  # LLMConfigError
├── generation-error.ts        # 结构化输出错误的稳定摘要与可选脱敏
├── provider-factory.ts        # ResolvedTaskRoute → LanguageModel + getEmbeddingModel（⑧）+ getImageModel（生图：openai / google Imagen / xai / openai-compatible）
├── provider-registry.ts       # generateStructuredOutput / streamTextResponse + generateEmbeddings/isEmbeddingConfigured/embeddingModelId（⑧）
├── task-router.ts             # defaults ← task ← overrides 合并
└── prompts/
    ├── prompt-context.ts      # 语言、讲解深度、简报与增益指令
    ├── ingest-prompt.ts       # 多阶段 plan / page-body / index
    ├── query-prompt.ts        # 用户问答 + 引用
    ├── lint-prompt.ts         # 全库扫查
    ├── merge-prompt.ts        # 融合两页（由 page-ops 调用）
    ├── split-prompt.ts        # 拆分一页（由 page-ops 调用）
    ├── curate-prompt.ts       # agentic tool-loop 策展 prompt（CURATE_AGENTIC_SYSTEM_PROMPT + builder；triage/confirm 已退休）
    └── fix-prompt.ts          # agentic tool-loop 修复 prompt（FIX_AGENTIC_SYSTEM_PROMPT + buildFixAgenticUserPrompt；FixPageSchema 已退休）
```

## 变更记录 (Changelog)

| 日期 | 变更 |
|------|------|
| 2026-12-16 | 选区解释可使用主题背景，换情境练习借用同一文本路由，结果不写正文。 |
| 2026-12-15 | 讲解、简报与增益指令明确只抽查部分内容，要求写作时核对关键推论。 |
| 2026-12-15 | CLI 写作允许无标记纯文本，其他工具协议保持严格。 |
| 2026-12-12 | 计算请求头归属指纹时递归统一对象键顺序，保留数组顺序。 |
| 2026-12-12 | 复核实际生效的请求头、服务配置和临时归属。状态和注销复用进程组清理。 |
| 2026-12-12 | 按全部依赖路由检查请求头归属，支持从 CLI 恢复原服务。授权结束时清理进程组。修正路由日志和扩展任务 schema。 |
| 2026-12-12 | 修正私有头隔离、只读路由保护、授权取消和保存互斥。详见同日设置规格。 |
| 2026-12-12 | 增加独立 Codex 身份与可编辑模型路由。见 [规格](../../../docs/specs/2026-12-12-model-settings-oauth.md)。 |
| 2026-12-12 | Codex 每个进程只接受一轮。允许省略 turn.started，拒绝重复开始或消息之后才开始的事件。 |
| 2026-12-12 | 两个本机 CLI Provider 接入全部文本任务，沿用现有工具执行和结构校验。CLI 逐步记账。流式消费者通过 `checkedTextStream` 验证结束状态。见 [规格](../../../docs/specs/2026-12-12-local-cli-providers.md)。 |
| 2026-12-01 | 图位与核查：`generateStructuredOutput` 的 `options` 新增 `images`（非空时改用 `messages` 形态，文字在前图片在后；缺省时请求逐字段不变），导出 `buildStructuredUserMessages`；新增路由 `ingest:image-check` 与 `isImageCheckConfigured()`（只认 `tasks` 里显式配置，不继承 defaults——旧版 deepseek provider 会静默丢图、模型照抄规格回答「相符」）；新增 `prompts/figure-check-prompt.ts`（T0b 实测定稿的合并判据，示意图与插画共用；`figureCheckVerdict` 的通过条件比模型自报的 `pass` 更严）。spec 见 `docs/specs/2026-12-01-figure-slots.md` |
| 2026-12-01 | **`@ai-sdk/deepseek` 1.0.45 → 1.0.71**（v5 线最新；`ai` 与其余 provider 未动，deepseek 自带嵌套的 `@ai-sdk/provider` 2.0.5 / `provider-utils` 3.0.48）。动机：1.0.45 的 `convertToDeepSeekChatMessages` 对 user 消息只拼文本 part，图片 part 被丢弃且只记 warning，请求照常成功——调用方无从察觉（图片输入自 1.0.51 起以 `image_url` data URL 发出，不按模型 ID 设限）。随版本变化、与本项目相关的三处行为：① V4 判定从 `modelId.includes('deepseek-v4')` 改为「不是 `deepseek-chat` / `deepseek-reasoner` / `v1–v3`」，配置里用的别名 `deepseek-flash` 由此被当作 V4：工具循环后续轮的 assistant 消息会带上一轮的 `reasoning_content`（旧版对该 ID 丢弃）；② 思考开启（V4 默认）时不再发送 `temperature` / `topP`，改发 unsupported-setting warning；`frequencyPenalty` / `presencePenalty` 一律省略；③ `reasoningEffort` 的 `medium` → `high`、`xhigh` → `max` 映射并告警，`low` / `high` / `max` 原样。结构化输出路径不变（`supportsStructuredOutputs` 默认关，仍是 `json_object` + system 里附 schema）。**配置无需改动**：`llm-config.json` / `llm-config.example.json` 只用到 `deepseek.reasoningEffort: "low"`，JSON schema 的 deepseek providerOptions 是开放字典。新增 `__tests__/deepseek-request-shape.test.ts`（真实 provider model + 捕获式 fetch）锁「图片以 `image_url` 发出」与「`reasoningEffort: low` 原样落到 `reasoning_effort`」，前者在 1.0.45 上为红。真实调用验证（经生产路由，`deepseek-flash`）：文本、`generateObject`、`streamObject`、两步与三步工具循环、图片输入、`reading-path:order` 路由均通过且无 warning；共享依赖 `eventsource-parser` 3.1.0 → 3.1.1 后 openai / google 流式冒烟通过 |
| 2026-09-28 | 学习路线：新增 `prompts/reading-path-prompt.ts`（`PathSummarySchema` / `FullOrderSchema` / `PlacementSchema` 三组 system + builder，整体重排要求「只在必要时移动旧页」、三组均禁止编号）与开放路由 `reading-path:summary` / `reading-path:order`（`llm-config.example.json` 与 JSON schema 已列出）；路由配置新增应用级可选字段 `contextWindow` / `fullRerankLimit`（zod、`resolveTask`、JSON schema 三处同步，不进 SDK 调用参数）。spec 见 `docs/specs/2026-09-28-reading-path.md` |
| 2026-09-22 | **多供应商生图**：`getImageModel` 从只认 openai 扩到 openai / google（Imagen）/ xai / openai-compatible 四家（`IMAGE_MODEL_PROVIDERS`），openai-compatible 同样挂 `stripImageResponseFormat` fetch 补丁；`image-generate.ts` 新增 `resolveImageBackend(route)`（google + 非 `imagen-` 前缀 → 恢复 generateText+IMAGE 老路径，其余四家 → `generateImage`，不支持的 provider fail-fast 列出四家）与 `imageSizing(provider, aspectRatio)`（openai / openai-compatible 三档 size、Imagen 透传 aspectRatio、xai 不传）；usage 改为从 providerMetadata 任一 namespace 的 `images[0]` 取（只有 openai 给 token 数）。工具契约与三个调用方零改动。配置示例见上文「配置文件」段；切换 = 改 profile + model 并重启。spec/plan 见 `docs/{specs,plans}/2026-09-22-multi-provider-image-generation.md` |
| 2026-09-22 | `ingest:image` 从 Google（`generateText` + `responseModalities: ['IMAGE']`）切到 **OpenAI gpt-image-2.5**：新增 `provider-factory.ts::getImageModel(route)`（仅 openai profile，`createOpenAI(...).image(model)`），`image-generate.ts` 改走 `experimental_generateImage`；`aspectRatio` 映射为 gpt-image 三档 `size`（横 1536x1024 / 竖 1024x1536 / 方 1024x1024），token 用量从 `providerMetadata.openai.images[0]` 取（`generateImage` 无 `result.usage`）；请求侧 fetch 剥 `response_format`（SDK 清单外型号会被补上、gpt-image 端点拒收）。配置：独立 profile `openai-image` 读 `OPENAI_API_IMAGE_KEY`（与文本 `OPENAI_API_KEY` 分离），`llm-config.example.json` / `.env.example` / schema 描述同步。`withProviderDefaults` 的 openai `store:false` 不涉及生图路径（Images API 无 store）。已知语义微变（评审 Minor）：mediaType 由 `ai` 按字节魔数推断、识别不出回退 `image/png`（旧 Google 路径用 provider 声明的 MIME），GIF 等可识别格式仍被白名单拒绝；配置 `outputFormat: png` 下现实风险低 |
| 2026-09-16 | 三条 tool-loop 系统提示词补齐早已暴露却从未介绍的证据工具：`query-prompt` 的 `QUERY_READ_TOOL_PROMPT` 新增 `wiki_inspect` 与 `source_search` / `source_read`（来源正文只作背景、不作引用），`wiki_list` 改为「分页、`nextCursor` 非 null 必须续翻」（此前写「list every page」，页数过百即假话），propose 段删掉弃用别名 `wiki_reenrich`；`fix-prompt` Tools 段新增来源两工具，**contradiction 条目改为先 `source_search`（按 `pageSlug`）/ `source_read` 查原始资料再裁决**，原文也定不了才跳过，并补一句「只读工具抛错同样停止该动作」；`curate-prompt` 新增 `wiki_inspect`（merge / split / delete 前看出入链）。三个测试文件各加断言。spec 见 `docs/specs/2026-09-16-tool-prompt-alignment.md` |
| 2026-09-16 | 写正文的 prompt 补 `$$` 围栏独占行要求与具体反例：`merge` / `split` / `fix` / `curate` / `explain-card` 五条 TS prompt 与 `examples/skills/` 五个 skill 各加一句「Display fences must sit alone on their own line … never `$$\begin{aligned}` or `\end{aligned}$$` on one line」；`prompts/__tests__/math-delimiter-rule.test.ts` 的 `assertRule` 增加两条断言（独占行措辞 + `$$\begin{aligned}` 反例）把它钉住。上一轮的「on their own lines」已被模型视而不见过一次。spec 见 `docs/specs/2026-09-16-math-fence-reflow-and-lint.md` |
| 2026-09-15 | 六条会写回 vault 正文的 prompt 补上数学定界符禁令（只用 `$…$` / `$$…$$`，点名禁 `\(…\)` / `\[…\]`）：`merge-prompt` / `split-prompt` / `fix-prompt` 三条 TS prompt，以及 `examples/skills/` 的 `ingest-writer{,-outline,-section}` / `ingest-enricher` / `reenrich-supplement` 五个 skill（版本各 +1，`BUILTIN_UPGRADE_HASHES` 登记改动前哈希以升级用户 vault 里的副本）。2026-09-03 的归一 spec 有一条「P1 prompt 加固」，但只写进了 `explain-card-prompt.ts`，真正写正文的这六条全被漏掉——linear-algebra 那批页面因此整页公式渲染失败。新增 `prompts/__tests__/math-delimiter-rule.test.ts` 作看门测试。**prompt 是第二道防线不是第一道**：同一批采集里 prompt 一字不差却一轮产出 `$`、一轮产出 `\(`，确定性归一在落库侧（见 `server/CLAUDE.md` 同日条目）。spec 见 `docs/specs/2026-09-15-math-delimiter-write-side-normalization.md` |
| 2026-09-12 | `stream-aggregate.ts::sanitizeHead` 由内部函数改为导出（遮蔽内联凭证 `Bearer`/`sk-`/JWT + 截断 300 字）。动机：`fix-semantic-postcondition` 要把复检的真实失败原因落进 job 事件与 result，凭证遮蔽的正则只能有一份——各写一份必然漏。spec 见 `docs/specs/2026-09-11-crossref-postcondition-determinism.md` |
| 2026-09-11 | **providerOptions 默认收敛为 `withProviderDefaults(route, { structured })`**，取代只认 anthropic 的 `withAnthropicStructuredOutputDefault`，7 个调用点（`generateStructuredOutput` / `streamTextResponse` / `streamTextWithTools` / `generateTextWithTools` + `agent-loop` 的 streamObject 与两条 streamText）全部经它。此前三种处置并存，其中 agent-loop 的两条 streamText **完全没传** providerOptions，故障无法在配置层绕过。新增 **openai `store: false` 无条件注入**：Responses API 的 store 默认 true 时，SDK 在工具循环第二轮不内联 `function_call` 而是发 `{ type:'item_reference', id }`（`@ai-sdk/openai` dist:2374，reasoning 同理 dist:2436），依赖服务端存住上一轮条目；第三方 Responses 代理（Codex 反代）在 HTTP 路径上不落库，解析不出与 `function_call_output` 配对的 call_id，整单 400（`function_call_output requires item_reference ids matching each call_id on HTTP requests`），`ingest:planner` 每次必挂。不含 `openai-compatible`（走 Chat Completions，无状态且 namespace 不同）。**`structured` 的判据是「SDK 层是否带 `responseFormat: json`」，不是「业务上是否产出结构化结果」**——`runCombinedAttempt` 靠合成 finish 工具产结构化结果但对 SDK 是纯文本调用，取 `false`；判错会让 anthropic 的 `structuredOutputMode: 'auto'` 漏到纯文本路径，而它连带的 `betas.add("structured-outputs-2025-11-13")`（`@ai-sdk/anthropic` dist:2534）**不受 responseFormat 约束**，实测 claude-sonnet-5 下会凭空多出 `anthropic-beta` 请求头，给现在正常的 query/curate/fix/explain:card 加一个中转未必认的 header。请求形状由捕获式 fetch 配**真实** provider model 锁定（根因在 SDK 内部的 prompt→input 转换里，mock 掉 SDK 等于把要锁的东西一起 mock 掉）。spec/plan 见 `docs/{specs,plans}/2026-09-11-provider-defaults-openai-stateless-tools.md` |
| 2026-09-10 | **收窄 error part 上抛契约**：`drainFullStream` 对非 Error 载荷调 `normalizeStreamErrorPayload` 包成 Error（原载荷挂 `cause`，message = 字段探测主文案 + 遮蔽截断后的序列化片段），Error 实例仍原样上抛。SDK 对 `part.error` 不做类型保证（openai/anthropic 给裸对象、openai-compatible 给裸字符串），裸载荷会同时打瞎 `summarizeGenerationError`（返 `{}`）、`lint-service` 的 `String(error)`（`[object Object]`）与 `worker::isRetryableError`（`!(error instanceof Error)` 判死 → 瞬时网关故障零重试，实测 lint job 三连失败 `attempt_count` 全是 1）。序列化片段必须进 `message`：`isRetryableError` 的关键字匹配只看 `message` 与 `string｜Error` 型 cause，而状态码常只在 `code`/`type`/`statusCode`（anthropic 干脆不给状态码，只有 `type`）。同时新增 `annotateLlmError`：`provider-registry` 两个函数与 `agent-loop` 的外层 catch 就地给 `err.message` 打 `[Task][Model]` 前缀（幂等、不包装——`NoObjectGeneratedError.isInstance` 等身份判定依赖它）。spec/plan 见 `docs/{specs,plans}/2026-09-10-stream-error-normalization.md` |
| 2026-09-02 | 非流式调用点全部改流式：新增 `stream-aggregate.ts`（`collectStreamText`/`collectStreamObject`，消费 fullStream、error part 必 rethrow、abort part 派生 AbortError、`NoObjectGeneratedError` 携 text 原样上抛）；`generateStructuredOutput`→`streamObject`、`generateTextWithTools`→`streamText`，对外契约与错误语义不变。根因：taluna 等中转网关对非流式长响应 ~100s 切断返回 524（enrich 确定性失败），流式下持续收字节不触发。实测 taluna anthropic 路由 286.9s 长生成通过。spec/plan 见 `docs/{specs,plans}/2026-09-02-streaming-llm-calls.md` |
| 2026-09-01 | P3 reshape 退役：删除 `prompts/reshape-prompt.ts` 与 `reshape:page` 路由、`provider-registry` 的 `isReshapeConfigured()`。见 `docs/plans/2026-09-01-reshape-retirement-p3.md` |
| 2026-09-01 | P2：新增 `prompts/explain-card-prompt.ts`（选区定向深挖 system/user builder + `parseImageDirective` 例图标记行确定性剥离）；开放路由 key `explain:card`（`llm-config.example.json` 已示例）；`streamTextResponse` 获得首个生产消费者（`POST /api/explain-cards` 纯流式无工具） |
| 2026-09-01 | P1：`renderExpositionDirective` 从八项成分 checklist 改为**难点定向**——档位只调节非难点基线深度与难点展开上限，讲解预算按 writer 输入的 `difficulties`（planner v4 先验）分配（checklist 会让模型均匀薄涂，见 spec 根因 1）；`off` 纯忠实档不变。新增开放路由 key `eval:rubric`（可理解性评估脚本用，缺省继承 defaults）。spec 见 `docs/specs/2026-09-01-difficulty-anchored-comprehensibility.md` |
| 2026-07-30 | `buildFixAgenticUserPrompt` 第四参新增可选 `writableSlugs: string[]`：非空时在 Page roster 之后追加 **Writable pages** 一节（`edits to any other page WILL be refused`），事前告知 scoped Fix 的写白名单；空/缺省时输出逐字节不变（无 remediation context 的全量 Fix 不收窄写侧）。此前 system prompt 对 contradiction 写着 *"You MAY update BOTH pages"*、白名单却只给一页，模型只能靠连撞两次墙才发现边界。注入量由 worklist 决定（逐条 1–3 个 slug），不随 vault 规模增长 |
| 2026-07-29 | `CURATE_AGENTIC_SYSTEM_PROMPT` 增加 `wiki_patch` 说明（只在页面确实需要说一句它现在没说的话时用，禁止借它重构/精简/改写既有散文）；`renderOrphanAssignment` 从「无锚点就不要写」改为**两条有优先级的路**：① 有现成锚点走 `wiki_link_ensure`；② 无锚点才 `wiki_patch` 在最相关页补**一句**含 `[[target]]` 的话，并列出补句纪律（一句、一条新链接、不建 Related/不加标题、不改写周边、宁可换候选也不牵强）。同时说明 scope 内已含语义检索出的候选源页、须先 `wiki_read` 再定落点 |
| 2026-07-28 | `buildCurateAgenticUserPrompt` 第三参新增可选 `orphans: CurateOrphanAssignment[]`：非空时在 `## Pages` 之前插入 assignment 段（逐条列出孤页 + description + suggestedFix，**不注入 finding ID**）并给出「无自然锚点则不写、只报告原因」的出路；空/缺省时输出逐字节不变。`CURATE_AGENTIC_SYSTEM_PROMPT` 一字未改 —— 保守纪律是宪法，任务语境走 user prompt |
| 2026-07-17 | Query Agentic prompt 改由单一 `read/propose/image-insert` mode 构造；配图 prompt 只描述 `wiki_image_insert`，不再伴随通用 `wiki_preview_change` 工具 schema |
| 2026-07-17 | Query 意图 schema 从选区二分类扩展为统一结构化契约，覆盖 read/propose、直接 Re-enrich、选区配图、重置请求/确认/取消/不明确；输入显式携带 selection/current-page/reset phase 可信上下文 |
| 2026-07-17 | Ask AI canonical 选区可提议一张解释配图；批准后的 `image-insert` worker 继续复用 `ingest:image`，不新增 task schema/示例配置，Query 模型本身无真实生图权限 |
| 2026-07-16 | `ingest:image` 增加运行时路由预检：必须显式解析到 Google 图片模型，禁止缺配置时继承默认文本模型 |
| 2026-07-16 | enrich 新增 `image.generate` 图片工具；独立 `ingest:image` 路由示例指向 `gemini-3.1-flash-image-preview`，通过 image response 返回位图 |
| 2026-07-15 | `generateStructuredOutput` 增加调用点级 schema 定向重试（最多 2 次、共享总超时），抽出 `generation-error.ts` 统一错误路径摘要；Lint 开启 1 次重试并仅向 job event 写入脱敏后的 `finishReason/detail` |
| 2026-07-15 | `lint-prompt.ts` 移除“宁可假阳性”指令，改为精确优先；schema 强制返回 targetSlug 与逐页原文 evidence，供服务层真实性过滤 |
| 2026-07-14 | 页面身份迁移 Phase 3D：Query prompt 增加 `wiki_move` 的 canonical slug、仅改路径与独立批准纪律；继续复用 `query` task，`llm-config.example.json` 不变 |
| 2026-07-14 | 跨 Subject 只读 Phase 3A：`QUERY_AGENTIC_SYSTEM_PROMPT` 新增 subject list → cross search → cross read 策略与 `[[subject:slug]]` 引用纪律；继续复用 `query` task，不修改 LLM 配置 schema 或示例配置 |
| 2026-04-22 | 初始化 |
| 2026-04-26 | wikiLanguage：新增 `PromptContext` + `renderLanguageDirective`；5 个 user prompt builder 接入 `ctx: PromptContext`；文件清单补 `prompts/prompt-context.ts` |
| 2026-04-27 | LLMTaskSchema 接受 `skill:<id>` key；`config.tasks` 改为 `z.record`（开放字典）；`provider-registry` 导出 `resolveModel` 供 agent-loop 使用 |
| 2026-06-22 | 新增内置 task `merge`（`BUILTIN_LLM_TASKS` 加 'merge'）+ `prompts/merge-prompt.ts`（`MERGE_SYSTEM_PROMPT` / `buildMergeUserPrompt` / `MergeResultSchema`），供合并两页融合正文（④b）|
| 2026-06-22 | 新增内置 task `split` + `prompts/split-prompt.ts`（`SPLIT_SYSTEM_PROMPT` / `buildSplitUserPrompt` / `SplitResultSchema`，`pages.min(2)`、恰一 `isPrimary`），供拆分一页（④c）|
| 2026-06-22 | `query-prompt.ts` buildQueryUserPrompt 加可选 history 参（多轮记忆注入 transcript 段）；供 ⑦ 对话持久化 + 多轮记忆 |
| 2026-06-22 | 新增内置 task `embedding` + `provider-factory.getEmbeddingModel(route)` + `provider-registry.generateEmbeddings/isEmbeddingConfigured/embeddingModelId`（⑧ 向量语义检索）；llm-config `tasks.embedding` 仅 openai-compatible 支持；未配置时向量检索 no-op 回落纯 FTS |
| 2026-06-23 | 新增内置 task `curate`（`BUILTIN_LLM_TASKS` 加 'curate'）+ `prompts/curate-prompt.ts`（`CurateTriageSchema` / `CurateMergeConfirmSchema` / `CurateSplitConfirmSchema` + 对应 system prompt + builder）；`merge`/`split` task 保留（由 `page-ops.ts` 内部调用，不再对应独立 job 类型）|
| 2026-06-30 | `curate-prompt.ts` 重写为 agentic tool-loop 版本：新增 `CURATE_AGENTIC_SYSTEM_PROMPT`（保守策展系统提示，工具使用规范 + 保守原则）+ `buildCurateAgenticUserPrompt(pages, ctx, opts)`；退休旧 triage/confirm 三套 schema+builder（`CurateTriageSchema`/`CurateMergeConfirmSchema`/`CurateSplitConfirmSchema`）|
| 2026-06-24 | 新增内置 task `fix`（`LLMTaskSchema` 加 `'fix'`）+ `prompts/fix-prompt.ts`（`FixPageSchema`：`proceed`/`reason`/`body`/`summary?` + `buildFixPageUserPrompt(page, findings, roster, ctx)`）；供 `fix-service` 逐页修复 lint findings |
| 2026-06-25 | `provider-registry` 新增 `streamTextWithTools` / `generateTextWithTools`（工具循环版 stream/generate，底层 AI SDK `streamText`/`generateText` with tools+maxSteps）；`query-prompt.ts` 新增 `QUERY_AGENTIC_SYSTEM_PROMPT` + `buildAgenticUserContent`（agentic 工具循环问答用），供 `query-service` agentic 重构使用 |
| 2026-06-26 | 路由命名空间统一：skill 阶段 task key `skill:ingest-xxx` → `ingest:xxx`（`agent-loop::skillTaskKey` 把 id 首个连字符换冒号派生）；移除已无用的内置 `ingest` task（生产零引用，仅旧测试用过）；`LLMTaskSchema` 正则 `^skill:…` → 通用 `^[a-z0-9][a-z0-9-]*:[a-z0-9][a-z0-9-]*$`；`llm-config.example.json` 同步改 `ingest:*`；顺修文档：skill frontmatter 模型覆盖字段实为 `model:`（非 `llm_override:`），router mode 值为 `task-router-only`（非 `config-only`）|
| 2026-06-26 | `prompt-context.ts` 新增 `renderExpositionDirective(level)`（writer 讲解深度指令，`off`=纯忠实）；`renderAugmentationDirective` guidance 收窄为四类脚手架（intuition/example 下沉 writer 正文）。配合 ingest writer v6 / enricher v3 / verifier v2 |
| 2026-06-27 | Cognitive Lens：新增 `prompts/reshape-prompt.ts` 与画像/语言注入；`provider-registry` 加 `isReshapeConfigured()`；`reshape:page` 走开放 `<pipeline>:<stage>` 路由 |
| 2026-07-17 | Reshape Prompt 改为自由个性化阅读版本：允许按画像重组、删改、扩缩原文，明确禁止退化为只追加说明；整页任务可调用 `image_generate` 并在 Markdown 中嵌入返回图片 URL |
| 2026-07-17 | Query 新增选区意图结构化分类 schema/prompt，复用 `query` task 输出 `image-insert/other`；Agentic system prompt 最终按 `read/propose/image-insert` mode 动态构造，模型不再看到未实际下发的 mutation 工具 |
| 2026-06-30 | `fix-prompt.ts` 重写为 agentic tool-loop 版本：新增 `FIX_AGENTIC_SYSTEM_PROMPT` + `buildFixAgenticUserPrompt`；退休 `FixPageSchema`/`FIX_SYSTEM_PROMPT`/`buildFixPageUserPrompt`（Spec 3 fix→tool-loop）|
| 2026-07-07 | Ask AI 内联引用 + 确定性解析：`QUERY_AGENTIC_SYSTEM_PROMPT` 新增 CITE INLINE 纪律（要求模型答案正文内联标注 `[[slug]]` 作依据，引用改由 `query-service.ts::extractCitationsFromAnswer` 流后确定性解析，不再需要模型二次结构化输出）；新增 `CoverageSchema`/`COVERAGE_SYSTEM_PROMPT`/`buildCoverageUserPrompt`（独立 coverage 判定小调用，只喂问题+答案，供 `assessCoverageInBackground` 异步 fire-and-forget 调用）；退役 `generateQueryCitations`/`QueryCitationsSchema`/`QueryCitationsResult` 与 `[unverified]` 前缀机制 |
| 2026-07-09 | `generateTextWithTools` 新增可选 `onToolCall?: (info: { tool, args }) => void`（经 `onStepFinish` 每次工具调用同步触发）；供 `fix-service`/`curate-service` emit 可读任务日志事件（任务日志可读性改进）|
| 2026-07-10 | `provider-registry.ts` 新增内部 `recordCallUsage` helper（薄封装 `usage-repo.recordUsage`，二次 try/catch 兜底、绝不影响调用返回），接入五个入口成功路径：`generateStructuredOutput`/`generateTextWithTools`/`streamTextResponse`/`streamTextWithTools`/`generateEmbeddings`（`inputTokens`/`outputTokens: 0`）；`agent-loop.ts` 同步接入 ingest 各阶段（plan/write/enrich/verify/index 等）调用成功路径记账，供 `GET /api/usage` 聚合展示 |

---

_生成时间：2026-04-22 00:25:29_
