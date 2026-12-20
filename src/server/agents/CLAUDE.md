[根目录](../../../CLAUDE.md) > [src](../../) > [server](../) > **agents**

# `src/server/agents/` — Multi-agent Runtime

## 模块职责

为长任务提供**多 agent 流水线执行环境**。核心动机：ingest 任务的四阶段内容工作流（规划 → 生成 → 增益 → 核查）在单次 LLM 调用中难以保证质量与可控性，需要独立 agent 角色分工、互相交接上下文、并受统一预算约束。

> **2026-06-21 重构**：原第五阶段 tool-using `ingest-reviewer`（`generateText` + `commit_changeset` 工具循环）在 packyapi 的 openai-compatible 转译下工具死循环（反复读 index/log 却不消费、永不 commit → 撞 maxSteps），已删除。索引/日志生成下沉为**无 tools 的 `ingest-indexer` 结构化输出**，**commit 上移回 service 层**（`ingest-service.ts::finalizeIngest` → `commitPending`）。此段为历史演进记录，当前提交边界见下文。
>
> **2026-07-06（T2.1）重构**：`ingest-indexer` skill 本身也已移除——index/log 改为 `wiki/meta-pages.ts` 纯函数确定性渲染（不再有任何 LLM 调用）。动机：原方案每次 ingest 都要把**全 subject 页清单**塞进 indexer 的 prompt，页数上几百后单调膨胀直至超上下文窗口，且每次都要重复付一遍 token；目录/日志本质是可从数据库+本次运行信息确定性派生的数据。当前实现见 `wiki/meta-pages.ts` 与下文 finalize。

当前 `runPipeline` 服务于 Ingest 和 re-enrich；Query、Fix、Curate 等 runner 共用 builtin registry/Profile/compile policy，LLM 编排入口仍在各自 service。

---

## 流水线总览

```
ingest-service.ts
        │
        ▼ runPipeline({ steps, resolveSkill, ctx, initialInput })
  orchestrator.ts
        │
        ├── [大文件路径] map: skill 'ingest-chunk-summarizer' × N chunks
        │     └── 逐块定位性摘要，全文从 ctx.chunkStore 注入，summary 写回 chunkRefs
        │
        ├── step 1: skill 'ingest-planner'  (sequence)
        │     └── tools: wiki.read, wiki.search
        │
        ├── step 2: fanout skill 'ingest-writer' × N pages  (fanout)
        │     └── tools: wiki.read, wiki.search
        │       正文经 assembleWriterPage 组装 entry，再暂存 ctx.pending
        │       忠实层散文：只产出与原文忠实对应的 markdown 正文，不含 callout
        │       checkpointAs: 'writer-page'；deep create 额外按 outline/section 续传
        │
        ├── step 3: fanout skill 'ingest-enricher' × N pages  (fanout)
        │     └── 组合输出（streamText + image.generate + finish，流后聚合）
        │       读取 step 2 的页面内容（injectPriorPageAs），叠加 [!type] callout 增益层
        │       callout 类型：intuition / example / quiz / background / diagram / pitfall
        │       ctx.pending 按 path upsert（last-write-wins，覆盖 writer 产出）
        │       checkpointAs: 'enricher-page'
        │
        ├── step 4: verify (kind:'verify') × N pages  ——P3 联网核查（⑨）
        │     └── runtime/verify-page.ts::runPageVerification（streamObject + Zod 校验，无 tools）
        │       读取 step 3 的页面内容（injectPriorPageAs:'content'），逐页两段式：
        │         ① triage skill 'ingest-verifier-triage' → { doubtfulClaims:[{excerpt,query,reason}] }
        │         ② 编排层 Tavily 搜索（query 去重 + 档位上限 normal 3 / deep 6 + Promise.allSettled）
        │         ③ apply skill 'ingest-verifier-apply' → 证据驱动改 callout + citedSources
        │       降级：未配置/零证据/**triage 抛错** → 'ingest-verifier'(v5) 自检，只返回 edits。
        │         自检**也抛错** → 原样通过 + emit `ingest:warn`（三处经同一个
        │         `selfCheckOrPassthrough` 收口）；triage 空 → 直接 passthrough。
        │         `AgentCancelled` / `BudgetExceededError` 穿透全部降级（控制流异常）
        │       provenance：citedSources 累积进 ctx.citedSources；URL 追加进页 frontmatter sources
        │       ctx.pending 按 path upsert（last-write-wins，覆盖 enricher 产出）
        │       checkpointAs: 'verifier-page'
        │       搜索后端配置在全局设置 app_settings（settings-repo::getWebSearchConfig）
        │
        ▼  runPipeline 返回（不在 agent 内提交）
  ────────────────────────────────────────────────────
  ingest-service.ts :: finalizeIngest（service 层收口）
        │
        ├── wiki/meta-pages.ts：确定性渲染（T2.1，不再走 LLM）
        │     └── renderIndexPage(pages, opts) / renderLogPage(entries, opts)
        │         输入: 全 subject 页清单(existing ∪ plan, 排除 meta，tags 优先取
        │               ctx.pending 内本次实际写入内容的 frontmatter) + 现有 log 解析出的历史条目
        │         输出: { indexMd, logMd }（不进页正文、无 LLM 调用、无工具循环）
        │
        └── commitPending(ctx, [index.md, log.md])
                    commit = ctx.pending ∪ [index, log]（按 path 去重）
                              │
                              ▼
                    wiki-transaction Saga
                    (validate → fs → SQLite → git)
```

**写入边界**：流水线内的 agent（Planner / Writer / Enricher / Verifier）**无任意写盘工具**；Planner/Verifier 等产出结构化对象，Writer 输出正文文本，Enricher 可生成暂存图片。orchestrator 组装并校验页面后暂存进 `ctx.pending`。真正的 commit 由 **service 层**（`finalizeIngest` → `runtime/commit-pending.ts::commitPending`）在流水线结束后执行，符合"写操作经 services → wiki-transaction"的 Saga 契约。builtin registry 不再注册任何通用 commit 或动态 dispatch 工具。

本机 CLI 的 Agent 仍使用同一套 ToolSet 和权限。每个步骤独立启动客户端，收到合格的 finish 就结束组合循环。Worker 每两秒检查任务取消并向 CLI 传递中止信号。启动每步前、交给 SDK 执行工具前和收尾时再次检查。CLI 逐次报告用量并扣预算，fanout 子任务先抵扣自己的预留。关联步骤的总用量和缓存命中包含重试。

正文 Writer 在 CLI 下仅信任采集开始时的全主题空库标记。首次写入没有本主题页面可查时省去 wiki.read 和 wiki.search，保持其他工具和权限处理不变。API、增量写作和未知状态沿用原工具。组合输出仍要求 finish。

**执行路径分支**（`compile.ts` + `agent-loop.ts`）：
- **有 tools + 有 outputSchema → 组合路径**：`compileToolSet` 额外合成 `finish` 工具（`FINISH_TOOL_NAME`）；agent-loop 末步触发 `finish` 时由 `synthesizeFinishTool(schema, capture)` 捕获结构化输出，`prepareStep` 在最后一步强制结束循环。Planner 和 Enricher 走此路径，底层 `streamText` 聚合后捕获结构化结果。
- **无 tools + 有 outputSchema → `streamObject` 聚合路径**：verifier 等纯结构化输出 skill 走此路径，`generateStructuredResult` 直接调用，无工具循环；失败后先 `recoverStructuredOutput` 恢复，救不回且为 `NoObjectGeneratedError`（非截断）再带 zod issue 反馈重试 1 次（失败 token 计入预算、步数不额外计，见 `docs/specs/2026-09-08-agent-loop-schema-retries.md`）；enricher 现为有 `image.generate` 工具的组合路径。（`indexer` 已于 T2.1 移除，不再是 skill——index/log 改由 service 层纯函数确定性渲染）
- **无 outputSchema → 文本路径**：Writer 通过 `streamText` 聚合正文，可调用只读工具；`assembleWriterPage` 确定性组装 frontmatter/path 并做 parse 往返校验。deep create 使用 `sectioned-writer.ts` 先大纲后逐节，update 与非 deep 页保持单发。
- **`createBuiltinToolRegistry()` 进程无关**：ingest worker 与 query runner 各自构造包含 29 个 builtin 的 registry（无参、无全局单例）；`ToolContext` 差异由 `compileToolSet` 调用方注入，不在 registry 工厂层。
- **`ToolProfile + ToolExecutionPolicy` 是运行时授权边界**：所有 runner 先解析 profile，再把必传 policy 交给 `compileToolSet`；编译器过滤 profile 外工具、拒绝未允许 sideEffect、校验 subject，Fix/Curate 写工具还必须有匹配 job type 的 capability；存在 `allowedPageSlugs` 时包装 read/search/inspect/source-page-filter/list 与写上下文，`wiki.link.ensure` 只按 source page 判写 scope，跨主题 target 仅作存在性验证。审计回调记录 profile/sideEffect/subject/目标页，但会递归遮盖 body/content/markdown/text/excerpt/diff/patch 及 metadata 值。Query mode 为 `read/propose/image-insert`：read 使用 `query:read` policy；propose 使用 `query:propose` policy 并获得页面/History/workflow PendingAction 提案能力；image-insert 复用 `query:propose` policy，但实际 ToolDef 只在只读面上增加 `wiki.image.insert`，不携带通用提案工具。三者均不含任何 enqueue/destructive 直接执行工具；`fix:links` 只用 `wiki.link.ensure`，`fix:contradiction` 才额外开放 patch/update；Curate 两种 profile 均可在 allowedSet 内使用 link/metadata 窄写；Ingest 的 planner/writer 为只读 profile，enricher profile 只开放 `image.generate`，图片暂存后由 service 随页面提交。

**暂存提交**：每个内容阶段（writer → enricher → verifier）的页面均由 orchestrator 暂存进 `ctx.pending`；同一 path 的 upsert 采用 **last-write-wins**（后一阶段覆盖前一阶段产出）。`commitPending` 提交 `pending ∪ [index.md, log.md]`（按 path 去重、supplied 覆盖）。`index.md` / `log.md`（meta 页）由 `wiki/meta-pages.ts` 纯函数渲染，所有内容页随 `pending` 自动提交——T2.1 起索引/日志根本不再有 LLM 调用（此前是无 tools 结构化输出，不接触页正文；现在连该调用也去掉了），从根本上杜绝巨量提示词随页数增长与工具循环风险。

**跨阶段注入**：fanout step 可携带 `injectPriorPageAs`，orchestrator 将上一阶段对应 path 的 `content` 注入到当前阶段的输入，实现 writer → enricher → verifier 逐层内容传递。

---

### 教学提示

`ingest-enricher` v17 在有明确依据时使用 `[!background] 先修` 或 `[!background] 应用`（英文 Prerequisites 或 Applications），正文首行先写一个目标 wikilink。一般关联保留普通标题。

主题描述是可选的起点提示，简报明确的目标优先。大纲用 `runningExample` 约定对象、单位与跨节结果。整页与逐节写作在正文交代关键初值与推理，减少跨页跳转。仍沿用 600 字符的节间衔接和原检查点。图位写一行 `fallback`，增益核对练习前提与答案，自检避免把读者说明改成绘图指令。内置升级只匹配旧原版摘要。

### 改稿依据和核查范围

增益、补讲和核查保留原始页头。核查只能增加本页检索到的网址，用返回的标题和摘录登记来源。查询返回材料不保证材料支持结论。新增正文外链没有对应依据或正文为空时，保留本步输入并提示。已有本地图片、公式和代码不参与外链比较。

核查按页发出结果事件，区分 `not-selected` 没有选出断言、`self` 模型自检，内置模板只允许修正新增推导中页内条件足够且结果唯一的算术错误，保留原话及来源陈述、`searched` 使用检索结果和 `unverified` 未采纳。查询去重后记录次数与命中数，引用按本次采用的网址计数，取消或超预算仍向上报告。

## 入口与启动

`ingest-service.ts` 调用：

```ts
import { runPipeline } from '@/server/agents/runtime/orchestrator';

await runPipeline({ steps, resolveSkill, ctx, initialInput });
```

agent-loop 的实例化发生在 `orchestrator.ts` 内部，每个 skill step 独享一个 loop 实例，共享同一个 `BudgetTracker`。

Worker 启动时（`worker-entry.ts`）由 `buildSkillRegistry()` 将 `examples/skills/` 下的内置 Markdown skill（YAML frontmatter + prompt 正文） 播种到 `vault/.llm-wiki/skills/`。缺失文件直接复制；已存在文件默认不覆盖，只有完整 SHA-256 命中 manifest 中历史原版白名单时才原子升级，用户改版始终保留。

---

## 子模块说明

### `types.ts`

所有 agent 内部类型定义（`AgentStep` / `SkillDef` / `ToolCall` / `BudgetSnapshot` / `CitedSource`<⑨> 等）+ `AgentContext.citedSources?: Map<string, CitedSource>`（⑨ 核查累积桶，仅 ingest 注入）。不依赖 `contracts.ts`（单向依赖，agents 消费 contracts，不反向注入）。

### `runtime/`

| 文件 | 职责 |
|------|------|
| `agent-loop.ts` | 单个 agent 的 tool-call 驱动循环；调用 `llm/provider-registry::resolveModel(route)` 获取模型，循环执行直到 stop 或 budget 超限；CLI 组合任务捕获 finish 后停止，失败和重试按每步终态结算 |
| `orchestrator.ts` | 多源任务按 sourceId 将原文件名与块正文一起传给写作、增益和自检。按 step 顺序驱动多个 agent-loop；管理 context 传递（上一 step 的输出作为下一 step 的 user prompt 前缀）；捕获 emit 事件写 SSE；支持 sequence（carryThrough/omitFromInput）/fanout/map/verify/supplement 五种 step；map 用于大文件逐块摘要，verify 用于逐页核查，supplement 用于 re-enrich；chunkStore 块路由（relevantChunks 按 planner sourceRefs 注入）；step 支持 `checkpointAs`（'plan'/'writer-page'/'enricher-page'/'verifier-page'/'chunk-summary'），命中检查点跳过 LLM（也跳过 T1.5 预扣），每页完成即落盘；fanout step 可携带 `injectPriorPageAs`，自动将上一阶段对应 path 的 content 注入当前阶段输入；亦可携带 `injectExistingPageForUpdate`（仅 writer step 启用），当本页 slug 命中 `existingPages`（=更新已有页）时经 `ctx.overlay.readPage` 注入现有正文 `existingPageContent`，供 writer 增量并入而非覆盖（⑤）；命中该注入时 writer 产物额外经 `merge-update-fidelity.ts::reconcileMergeUpdateFidelity` 校验（T1.4，违规→重写一次→仍违规→保守拼接回落）；`ctx.pending` 按 path upsert（last-write-wins，后阶段覆盖前阶段）；T1.5 起 fanout/verify/supplement 分支的每一项在派发前先 `ctx.budget.reserve(perItemEstimate)` 预扣、`finally` 里 `settle` 释放（成功/失败都会释放），防止并发 fanout 在任何一页记账前就全体击穿 `assertWithin` 闸门；单项预扣量优先取 `ctx.estimateFanoutReserve?.(itemCount)`（ingest 与 re-enrich 均注入，复用 `ingest-prep.ts::estimatePerPageTokens`），仅未注入的其他调用方回退 `maxTokensPerJob / itemCount` 均分估算 |
| `assemble-writer-page.ts` | Writer 文本 → 确定性 frontmatter/path → parse 往返校验；空正文拒绝，update 保留既有 frontmatter 基线 |
| `sectioned-writer.ts` | deep create 大纲含单字符串导语与贯穿示例 → 逐节顺序生成 → 拼装；复用 `derivePageDepthTier`，节级 checkpoint 支持续传 |
| `budget.ts` | `createBudgetTracker`（job 级 token）+ `createRunStepTracker`（单实例 step）；超限抛 `BudgetExceededError`；`withReservation` 在子上下文绑定预留，`chargeTokens(n, reservation)` 可将本项预留逐次转为实耗。T1.5 起 tracker 额外提供 `reserve(estimated)`/`settle(handle, actual)` 预扣 API，维持不变式 `tokensUsed + reserved <= maxTokensPerJob`（`assertWithin` 判定时一并计入 reserved）；额度不足时 `reserve()` 排队等待其他预留 `settle` 释放，若排队后即便所有在飞预留都结算完仍不够则拒绝并抛 `BudgetExceededError`；`settle` 只释放预留、不重复记账（真实消费仍由 `chargeTokens` 单一入口计入，避免双计） |
| `overlay-vault.ts` | 读写隔离层：agent 读操作走 vault 快照，写操作累积为内存 diff，commit 时才一次性落地 |
| `checkpoint.ts` | `loadCheckpoint(jobId, attempt?)` → `IngestCheckpoint`；内存索引 + 落盘双写（checkpoints-repo）；挂于 `AgentContext.checkpoint?`，缺省时 orchestrator 行为不变。kinds：chunk-summary/plan/writer-page/writer-outline/writer-section/enricher-page/verifier-page/`supplement-page`（re-enrich 专用，`getSupplementPage/putSupplementPage`）+ `cited-sources`（⑨ 续传补源：整张 `CitedSource[]` 单 blob，`getCitedSources/putCitedSources`，`verify-page` record 后 persist、`ingest-service` pipeline 前 rehydrate） |
| `revision-sources.ts` | 核对增益、补讲与核查改稿的外链依据，保留输入页头 |
| `verify-page.ts` | `selfCheckedEntry` 在同一份正文定位所有 before → after，未找到、多处或重叠则不应用并标未核查。页头、文件名和动作由服务端保留。兼容本地整篇技能。无资料时自检学习辅助内容与页内可复算的新增算式。`runPageVerification({ resolveSkill, ctx, input }): Promise<AgentRunResult>`（⑨）——逐页两段式联网核查：triage→编排层 `webSearch`→apply / 降级到 `ingest-verifier`(v5) 自检 / triage 空时 passthrough。**降级链（2026-08-18）**：未配 web 搜索 / 零证据 / **triage 自身抛错** 三处都经 `selfCheckOrPassthrough` 转自检，自检也抛错则原样通过（有返回时保留实际用量，无返回才记 `passthrough-unverified`）+ emit `ingest:warn`——核查是可降级步骤，而 orchestrator 的 fanout 是 fail-fast，让它裸奔会让一次核查失败废掉已产出的整本写页成果（真实事故：triage 的 `maxTokens` 8192 被 reasoning 吃光 → `NoObjectGeneratedError`，见 `docs/specs/2026-08-18-verifier-triage-output-budget.md`）。两个例外：**`AgentCancelled` / `BudgetExceededError` 穿透所有降级**（控制流异常，否则被中止或预算击穿的 job 会带着未核查页报 completed）；**`page.content` 缺失时抛原异常不 passthrough**（`ctx.pending` 按 path last-write-wins，空 content 会静默覆盖 enricher 整页）。**apply 阶段刻意不在降级范围内**——它已拿到证据，静默 passthrough 会丢掉已付费的核查结果；apply 的 citedSources URL 经 `parseFrontmatter/serializeFrontmatter` 确定性追加进页 frontmatter `sources`，并累积进 `ctx.citedSources`（按 url 去重、合并 citedBy、fallbackContent 取匹配 snippet）。全程无 tools |
| `quiz-separator-guard.ts` 🆕 | `reconcileQuizSeparator({ first, rerun, emit, slug })`——enricher 产物的 quiz 答案分隔符护栏，与 `merge-update-fidelity.ts` 同构的「重写一次 → 回落」：违规（判定见 `wiki/quiz-separator.ts`）→ 把 `quizSeparatorViolations` 拼回输入重写一次 → 仍违规 → **确定性修复**（`repairQuizSeparator`，零 token）+ emit `ingest:warn`。**合规产物原样返回**（连 `AgentRunResult` 对象本体都不换），护栏不得改动守约产物的任何字节。回落选确定性修复而非保留原样：修复固化进 vault 后可 git diff 审阅、可回滚，比让答案继续剧透强 |
| `asset-image-guard.ts` | `restoreAssetImages({ result, baseline, emit, slug })`——enricher 与核查步骤产物的图片行守卫：以步骤输入正文为基准，确定性还原被改坏或删掉的 `/api/assets/` 图片行（判定与还原在 `wiki/asset-image-lines.ts`），有改动发 `ingest:warn`；不重跑模型，合规产物原样返回同一对象 |
| `supplement-page.ts` | `runPageSupplement({ skill, ctx, input }): Promise<AgentRunResult>`——re-enrich 专用，难点探针（读者背景 + 难点表）驱动正文缺口补全：调 skill（`reenrich-supplement`）产候选 → `supplement-guard.ts::checkSupplementFidelity` 4 项确定性护栏校验 → 不过则把 `violations[]` 拼回输入重写一次 → 仍不过则回落原文 passthrough（emit `reenrich:supplement-fallback`，不阻断后续阶段）。共用 fanout 骨架（`orchestrator.ts` 的 `kind:'supplement'` 分支），仅「每项计算」不同 |

### `skills/`

| 文件 | 职责 |
|------|------|
| `builtin-manifest.ts` | 当前内置 skill 文件清单 + 可升级/retired 历史 SHA-256；worker 启动时只自动升级精确匹配的旧原版，retired 原版删除、用户改版归档，loader 对 retired ID 永久 tombstone |
| `schema.ts` | `SkillFrontmatterSchema`（zod，`.strict()`）：定义 skill YAML frontmatter 合法结构（id / name / description / version / tools / canDispatch / model? / outputSchema? / budget?；system prompt 是 markdown 正文，非 frontmatter 字段）|
| `loader.ts` | `loadSkillsFromDir(dir)` — 解析 vault skill，并在读取前跳过 retired ID |
| `registry.ts` | `buildSkillRegistry` 按 manifest 播种；`upgradeBuiltinSkillFiles` 原子升级 hash 匹配的历史原版，`retireBuiltinSkillFiles` 对 retired 文件执行 hash 删除或改版归档；内存 registry 供 agent-loop 查 skill |

### `tools/`

| 文件 | 职责 |
|------|------|
| `registry.ts` | `ToolRegistry` — 工具集合容器；每个 step 初始化一个 registry，按 skill 配置决定挂载哪些工具；`createBuiltinToolRegistry()` 工厂函数进程无关地构造内置工具集（ingest worker / query runner 各自调用，无共享单例） |
| `evidence-reader.ts` | subject-scoped 确定性证据读取层：页面关系/来源/健康、source chunk 检索与窗口读取、keyset page list；可 import repos/source store，不依赖 AI SDK |
| `evidence-results.ts` | 纯契约 helper：scope 外与不存在页共用的空 `WikiInspection`，不加载 DB |
| `tool-context.ts` | `ToolContext` 接口定义（当前 Subject 证据 + Query 专用跨 Subject/History/workflow 状态只读 + 可选页面/move/History/workflow preview 与 `onPendingAction` + metadata/link 窄写等 worker 能力）；不再暴露原始 `AgentContext` 逃生舱。Query propose 只注入预览服务，Fix/Curate 实际写能力仍按 profile 与 Guard 限制 |
| `profiles.ts` | 九个 `ToolProfile` + `resolveToolProfile/createToolExecutionPolicy/profileForIngestSkill`；集中声明 runner 工具 allowlist、允许 sideEffect、审批标记与可选 page scope/job capability。Query 两个 profile 独占跨 Subject 只读工具且永无真实写工具；Fix links/contradiction 和 Curate auto/manual 使用精确不同的写面。可选 `descriptionOverrides`（键为内部工具名，必须在本 profile 的 `tools` 内）让同一工具在不同 runner 下给模型不同的 description——目前只有 `ingest:planner` / `ingest:writer` 覆盖 `wiki.search`（ingest 侧是子串匹配，不是混合检索） |
| `compile.ts` | `compileToolSet(toolDefs, ctx, { policy, ... })` — policy 必传；过滤工具、校验 sideEffect/subject/job capability、包装 page scope，并把脱敏后的 profile/sideEffect/subject/pageSlugs 送入审计回调。`synthesizeFinishTool` 仍仅作为 provider 收尾适配器 |
| `builtin/wiki-read.ts` | `wiki.read` — 通过 `ToolContext.readPage` 读取 wiki 页面内容（取代旧 `vault-read.ts`） |
| `builtin/wiki-search.ts` | `wiki.search` — 通过 `ToolContext.search` 检索（取代旧 `vault-search.ts`）。后端随 runner 不同：Query/Fix/Curate 注入 `hybridRankSlugs` 混合检索，ingest 注入 `overlay-vault::search` 子串匹配；默认 description 按前者写，ingest profile 用 `descriptionOverrides` 换成子串匹配文案 |
| `builtin/wiki-list.ts` | `wiki.list` — title/updated keyset cursor 分页，默认 50、最大 100，支持 tag 筛选 |
| `builtin/wiki-inspect.ts` | `wiki.inspect` — 页面元数据、出链/反链、关联来源与轻量健康摘要；不返回正文 |
| `builtin/source-search.ts` | `source.search` — 当前 subject 解析后 chunks 的确定性检索，excerpt 单条/总量受限 |
| `builtin/source-read.ts` | `source.read` — 按 chunk 或逻辑文本 offset/limit 读取解析后来源窗口，不读取原始二进制 |
| `builtin/subject-list.ts` | `subject.list` — Query 专用，列出 Subject 稳定 slug 与非 meta pageCount，不切换 active Subject |
| `builtin/wiki-search-cross-subject.ts` | `wiki.search_cross_subject` — Query 显式指定 1–5 个其他 Subject 的只读混合检索，结果总带 subjectSlug |
| `builtin/wiki-read-cross-subject.ts` | `wiki.read_cross_subject` — Query 按 subjectSlug + slug 读取其他 Subject 的已提交非 meta 正文，供跨主题引用核查 |
| `builtin/history-list.ts` | `history.list` — Query 读取 active Subject 的 operation 时间线，支持 slug 过滤与有界 limit |
| `builtin/history-diff.ts` | `history.diff` — Query 读取 active Subject 指定 operation 的已提交 diff |
| `builtin/history-revert.ts` | `history.revert` — 只创建 History 回滚 PendingAction（`sideEffect:'propose'`，仅 `query:propose`），不直接执行 Saga |
| `builtin/workflow-status.ts` | `workflow.status` — active Subject job 脱敏状态，只返回类型/状态/时间/取消标记，不返回 params/result |
| `builtin/workflow-reenrich-start.ts` | `workflow.reenrich.start` — 只创建 re-enrich PendingAction，不直接入队 |
| `builtin/workflow-research-start.ts` | `workflow.research.start` — 只创建 Research discovery PendingAction，候选导入仍需二次批准 |
| `builtin/workflow-cancel.ts` | `workflow.cancel` — 只创建 active Subject 非终态 job 的取消 PendingAction，不直接终止任务 |
| `builtin/wiki-update.ts` | `wiki.update` — 通过 `ToolContext.updatePage` 更新页面标题/正文，改标题联动 relink（`sideEffect:'update'`，仅 `fix:contradiction` profile） |
| `builtin/wiki-patch.ts` | `wiki.patch` — 通过 `ToolContext.patchPage` 做 old_string/new_string 精确替换（`sideEffect:'update'`，`fix:contradiction` 与两个 Curate profile） |
| `builtin/wiki-metadata-patch.ts` | `wiki.metadata.patch` — 只改 title/summary/tags/aliases，正文逐字保留（`sideEffect:'update'`，仅 Curate profile） |
| `builtin/wiki-link-ensure.ts` | `wiki.link.ensure` — 对 source 页维护唯一一个 link/unlink/retarget，target 只验证不写入（`sideEffect:'update'`，Fix/Curate profile） |
| `builtin/web-search.ts` | `web.search` — 只读联网检索，通过 `ToolContext.webSearch` 包装 `search/web-search.ts::webSearch`（`sideEffect:'none'`，仅 query runner 在 `isWebSearchConfigured()` 为真时解析注入）（T3.2）。query 侧的包装会把返回结果留痕进 `AccessedPages.webResults`，供流末「答案 URL ∩ 本轮搜索结果」求交产出网页来源；工具自身契约不变 |
| `builtin/image-generate.ts` | `image.generate` — enrich 专用真实图片工具；页面 slug 由 enricher 运行时可信注入，模型只提供视觉需求；通过显式 `ingest:image` 路由返回 PNG/JPEG/WebP（`resolveImageBackend`：openai / google Imagen / xai / openai-compatible 走 `generateImage`，Gemini image 走 generateText+IMAGE；其它 provider fail-fast），`imageSizing` 按供应商翻译 aspectRatio，并把 UUID 命名 asset 与页面一起提交 |
| `builtin/wiki-image-insert.ts` | `wiki.image.insert` — Query canonical 选区专用 propose 工具；模型只给 prompt/alt/比例/风格，page slug 与块锚点由运行时注入；不持有 `image.generate` 或页面写权限 |
| `builtin/wiki-preview-change.ts` | `wiki.preview_change` — 生成 create/update/patch/delete/reenrich/metadata-patch/link-ensure 审批预览（`sideEffect:'propose'`，仅 `query:propose`）；返回 actionId，不执行 Saga 或入队。**模型可见 schema 用 `PreviewChangeToolInputSchema`（扁平 object，零 anyOf），不是判别联合 `PreviewChangeInputSchema`** —— 后者的 JSON Schema 根节点没有 `type:"object"`，provider 直接拒绝注册；operation↔payload 的真实配对由 `normalizePreviewInput` 判定 |
| `builtin/wiki-move.ts` | `wiki.move` — 生成当前 Subject 页面 canonical slug/path 迁移审批预览（`sideEffect:'propose'`，仅 `query:propose`）；不直接移动文件或写数据库 |

---

## 对外接口

```ts
// orchestrator.ts
export async function runPipeline(
  jobId: string,
  subject: Subject,
  sources: ParsedSource[],
  ctx: PromptContext,
): Promise<PipelineResult>

// skills/loader.ts
export async function loadSkill(id: string): Promise<SkillDef>
export async function seedSkillFiles(): Promise<void>

// runtime/budget.ts
export function createBudgetTracker(budget: AgentBudget): BudgetTracker   // job 级 token
export function createRunStepTracker(maxSteps: number): RunStepTracker    // 单实例 step
```

---

## Agent 设置（`app_settings`）

4 个 agent runtime 配置 key，由 `settings-repo.ts` 读写，**每次 `runPipeline` 调用时实时读取**（无需重启 worker）：

| Key | 默认值 | 说明 |
|-----|--------|------|
| `agentMaxSteps` | `25` | **单个 agent 实例**内的最大 tool-call 轮次（2026-06 起从 job 级改为实例级；job 级总量防线由 token 预算承担） |
| `agentMaxTokensPerJob` | `1200000` | 单个 job 的 token 总预算（in + out）；P2 三轮内容阶段后默认预算由 500k 提升至 1.2M |
| `agentMaxParallelSubAgents` | `3` | fanout writer step 的最大并发数 |
| `agentTaskRouterMode` | `'frontmatter-override'` | skill LLM 选择策略（`frontmatter-override` = skill YAML 的 `model:` 块优先；`task-router-only` = 仅用 `llm-config.json`）|

---

## Skill 文件格式

Skill YAML 存放于 `vault/.llm-wiki/skills/<id>.yaml`（可被用户直接编辑）：

```yaml
id: ingest-planner
system_prompt: |
  You are a wiki planner ...
tools:
  - wiki.read
  - wiki.search
model:                 # 可选；frontmatter 模型覆盖，对应 llm-config.json::tasks."ingest:planner"
  temperature: 0.1
```

内置 skill 模板来自 `examples/skills/`，worker 启动时播种到 vault，**不覆盖用户已有文件**。

---

## 扩展指南

- **新增 builtin tool**：在 `tools/builtin/` 新建文件，实现 `ToolDef` interface，在 `tools/registry.ts` 注册为内置工具；按需在 skill YAML 的 `tools:` 列表中声明。
- **新增 skill**：在 `examples/skills/` 添加 YAML 文件（会随 worker 启动播种到 vault）；需要自定义 LLM 时在 `llm-config.json::tasks` 添加 `"<pipeline>:<stage>": { ... }` 节（如 `"ingest:planner"`）。
- **新增 pipeline**：在 `orchestrator.ts` 添加新的 step 序列；目前 `runPipeline` 的 step 顺序硬编码在 orchestrator，未来可抽为配置（Phase 2 考虑）。
- **接入新任务类型（如 query / lint）**：在对应 service 文件末尾调用 `runPipeline` 替换直接 LLM 调用；需要创建对应 skill YAML 文件。

---

## 测试与质量

```
src/server/agents/runtime/__tests__/
src/server/agents/skills/__tests__/
src/server/agents/tools/builtin/__tests__/
```

关键覆盖点：

- `BudgetTracker`：step 超限抛 `BudgetExceededError`；token 累加准确。
- `OverlayVault`：读取命中内存 diff；commit 时 diff 正确合并到真实 vault。
- `runtime/commit-pending.ts::commitPending`：合并 `pending ∪ supplied` 调用 Saga；重复提交 / 空集报错；它是 service-level 内部函数，不进入模型工具注册表。
- Orchestrator step 顺序：planner 输出传入 writer context；writer 扁平 entry 累积进 `ctx.pending`。
- Tool registry/Profile/compile：29 个 builtin 精确注册；Query 当前/跨 Subject/History 只读、通用提案与独立选区配图 ToolSet、Fix/Curate 窄写面、job capability、allowedSet 与审计脱敏均有回归；**propose 与配图两个 ToolSet 的 provider JSON Schema 根节点均锁定为 object**（此前只锁了配图 mode，而它恰好把 `wiki.preview_change` 过滤掉了，propose 的坏根节点因此裸奔到线上），`dispatch.skill` / `commit_changeset` 明确不可达。
- 窄写 ToolDef：metadata/link schema、成功/缺能力失败、source-only scope、工具活动脱敏与 Query preview operation 均有覆盖。

---

## 常见问题 (FAQ)

- **谁负责 commit？为什么不在 agent 内？**
  流水线 agent 无任意写盘工具；结构化输出与 Writer 正文文本经编排层校验、组装后往 `ctx.pending` 暂存。commit 由 service 层 `finalizeIngest` 在流水线结束后统一执行（`commitPending`）。这样写操作回归 services → wiki-transaction 的 Saga 契约，也避免了原 reviewer 用工具循环 commit 在 openai-compatible 供应商上的死循环/巨量参数问题。

- **budget 超限后 job 会怎样？**
  `BudgetExceededError` 被 orchestrator 捕获，触发 `rollbackChangeset`（如已有部分写入）并以 `status='failed'` 结束 job，`error_json` 中记录 budget snapshot。该错误标记为不可重试（避免无限消耗 token）。

- **Skill YAML 改了需要重启 worker 吗？**
  不需要。`loadSkill(id)` 在每次 `runPipeline` 调用时重新读文件（无进程级缓存，文件修改即时生效）。

- **如何在 llm-config.json 中为特定 skill 指定模型？**
  在 `tasks` 节中添加 `"ingest:planner": { "model": "...", "temperature": 0.1 }`（key 由 `agent-loop::skillTaskKey` 从 skill id `ingest-planner` 派生）。`resolveTask` 与 skill YAML 的 `model:` 块合并（config < frontmatter-override 顺序）。

---

## 相关文件清单

```
src/server/agents/
├── types.ts                        # 内部类型定义
├── runtime/
│   ├── agent-loop.ts               # 单 agent 循环及 CLI 正文工具选择
│   ├── orchestrator.ts             # 发出逐块摘要数量、规划就绪、逐页开始、保存和核查复用事件。 多 step 流水线驱动（含 checkpointAs 逐页续传）
│   ├── budget.ts                   # BudgetTracker
│   ├── overlay-vault.ts            # 读写隔离层
│   ├── checkpoint.ts               # IngestCheckpoint 句柄（内存索引 + 落盘双写）
│   ├── revision-sources.ts         # 改稿依据与页头
│   ├── verify-page.ts              # runPageVerification（⑨ 联网核查）
│   ├── supplement-page.ts          # 🆕 runPageSupplement（re-enrich 专用，难点探针驱动正文补全 + 护栏 + 重写一次 + 回落原文）
│   ├── supplement-guard.ts         # 🆕 checkSupplementFidelity 纯函数（4 项确定性护栏：不缩水/不臆造wikilink/标题不减/frontmatter不变）
│   ├── quiz-separator-guard.ts     # 🆕 reconcileQuizSeparator（enricher quiz 分隔符：重写一次 + 确定性修复）
│   ├── asset-image-guard.ts        # restoreAssetImages（enricher/核查步骤产物的图片行确定性还原）
│   ├── commit-pending.ts           # service-level 暂存提交入口（非模型工具）
│   └── __tests__/
├── skills/
│   ├── builtin-manifest.ts         # 当前内置清单 + 可升级/retired 历史 hash
│   ├── schema.ts                   # SkillSchema (zod)
│   ├── loader.ts                   # loadSkill + seedSkillFiles
│   ├── registry.ts                 # SkillRegistry
│   └── __tests__/
└── tools/
    ├── registry.ts                 # ToolRegistry + createBuiltinToolRegistry()
    ├── tool-context.ts             # ToolContext 接口（不暴露 AgentContext）
    ├── evidence-reader.ts          # subject-scoped 页面/来源证据读取 + page keyset 分页
    ├── evidence-results.ts         # 纯空结果契约 helper
    ├── profiles.ts                 # runner allowlist + ToolExecutionPolicy
    ├── compile.ts                  # policy 强制编译 / synthesizeFinishTool
    └── builtin/
        ├── wiki-read.ts            # wiki.read（取代旧 vault-read.ts）
        ├── wiki-search.ts          # wiki.search（取代旧 vault-search.ts）
        ├── wiki-list.ts            # wiki.list
        ├── wiki-inspect.ts         # wiki.inspect
        ├── source-search.ts        # source.search
        ├── source-read.ts          # source.read
        ├── subject-list.ts         # subject.list（Query-only）
        ├── wiki-search-cross-subject.ts # 跨 Subject 显式只读检索
        ├── wiki-read-cross-subject.ts   # 跨 Subject 正文读取
        ├── history-list.ts         # history.list（Query-only）
        ├── history-diff.ts         # history.diff（Query-only）
        ├── history-revert.ts       # history.revert（仅提案，独立批准）
        ├── workflow-status.ts      # workflow.status（active Subject 脱敏状态）
        ├── workflow-reenrich-start.ts # re-enrich 启动提案
        ├── workflow-research-start.ts # Research 启动提案
        ├── workflow-cancel.ts      # job 取消提案
        ├── wiki-preview-change.ts  # wiki.preview_change（仅 query:propose，零直接写入）
        ├── wiki-move.ts            # wiki.move（页面身份迁移 PendingAction）
        ├── wiki-update.ts          # wiki.update（sideEffect:'update'，仅 fix:contradiction）
        ├── wiki-patch.ts           # wiki.patch（sideEffect:'update'，仅 fix:contradiction）
        ├── wiki-metadata-patch.ts  # wiki.metadata.patch（仅 Curate，正文不可写）
        ├── wiki-link-ensure.ts     # wiki.link.ensure（Fix/Curate，单链接确定性维护）
        ├── wiki-delete.ts          # wiki.delete（sideEffect:'destructive'，仅 curate:manual）
        ├── wiki-create.ts          # wiki.create（sideEffect:'create'，仅 curate:manual）
        ├── wiki-merge.ts           # 🆕 wiki.merge（写动作工具，sideEffect:'merge'，仅 curate runner）
        ├── wiki-split.ts           # 🆕 wiki.split（写动作工具，sideEffect:'split'，仅 curate runner）
        └── __tests__/
```

---

## 变更记录 (Changelog)

| 日期 | 变更 |
|------|------|
| 2026-12-20 | 采集检查点按尝试号写入、单条删除及清理。重领前保存的记录可复用，旧句柄后续写入中止。持锁读取 HEAD 后复核采集执行权。 |
| 2026-12-20 | 实际命中核查检查点时发 ingest:reused，不复制旧稿或重新调用模型。 |
| 2026-12-20 | 采集在缓存命中与新生成时提供规划和摘要进度。填图完成并保存检查点后刷新预览，不向事件附加图片或原文。 |
| 2026-12-16 | 内置自检 v5 只返回改动。按原文唯一定位，整组失败保留上一稿，旧整篇技能仍可用。 |
| 2026-12-16 | 多来源采集为各页选中的分块附上来源 ID 及文件名，避免不同资料的同号分块混淆。 |
| 2026-12-16 | 增益模型可在现有背景块明确先修与应用，沿用原版摘要升级规则。 |
| 2026-12-16 | 无外部资料时，内置自检只额外允许修正页内可唯一复算的算术错值。来源原话保留。 |
| 2026-12-15 | 七份教学模板限原版升级。大纲约定复算条件，正文交代关键依据，自检保留可独立阅读的图示说明。 |
| 2026-12-15 | 记录核查覆盖范围和引用依据，保留既有来源与页头。 |
| 2026-12-15 | 区分全库空与单页无召回，CLI 整页及分节写作可省去本主题查库。 |
| 2026-12-12 | 启动 Agent、结构化或组合重试、CLI 下一步时统一检查额度。组合 API 未提交有效 finish 时，先结算该尝试已报告的用量。可用量为未预留额度加本页剩余预留，实耗达上限或只剩其他页预留时不再启动。fanout 统一绑定本页预留，API、大纲、逐节和配图共享同一额度。 |
| 2026-12-12 | CLI 逐步抵扣本页预算预留，修复取消竞态，结构化校验失败不再向诊断事件发送模型原文。 |
| 2026-12-12 | CLI 文本路由接入。组合路径成功提交后停止，三条生成路径支持取消本机进程，多步调用计入完整预算。 |
| 2026-12-02 | **示意图包装语改为按实物的样子画**：`checked-figure.ts::DIAGRAM_WRAPPER` 首尾两句由「clean, flat, technical diagram … White background, dark lines」改为「showing the object the way it really looks … natural colours and simple, flat shading」，第二句去掉「decoration」（只禁多画元素和标签），另两句不动；白底保留（入库裁留白依赖它）。没有实物的图（坐标图、乐谱）仍是线稿。`ILLUSTRATION_WRAPPER`、核查、重画次数、skill 均未改。实测（第二轮原文字 16/24 对 real 18/24，第三轮最终文字 21/24，后两轮含重画与入库缩小；第三轮未重跑原文字，非同批对照）与已知不解决见 `docs/specs/2026-12-02-figure-realistic-wrapper.md` |
| 2026-12-02 | **示意图入库时缩小**：`toStoredImage` 对 `diagram` 改用 `wiki/figure-trim.ts::fitDiagramForStorage`，裁留白后把长边缩到 640；`illustration` 仍原样。阅读页按像素的一半显示资产图（`lib/markdown-client.ts`）。见 `docs/specs/2026-12-02-figure-trim-whitespace.md` 第二轮 |
| 2026-12-02 | **位图入库前裁留白**：`checked-figure.ts::toStoredImage` 转 WebP 之前先经 `wiki/figure-trim.ts::cropFigureWhitespace` 裁掉四周留白（不缩放；核查仍看裁之前的整张图；只对 `diagram` 风格做，`illustration` 原样入库，`toStoredImage` 因此多了 `style` 参数）。图位与 `image.generate` 两个调用方都受益；`generateImageAsset`（卡片例图、选区配图）不变。存量走 `npm run vault:repair-figure-whitespace`。见 `docs/specs/2026-12-02-figure-trim-whitespace.md` |
| 2026-12-02 | **图片行守卫**：新增 `runtime/asset-image-guard.ts::restoreAssetImages` 与纯函数 `wiki/asset-image-lines.ts`（`findAssetImageBlocks` / `restoreAssetImageLines`）。`fanout` 与 `verify` 步骤新开关 `protectAssetImages`：以该步骤的输入正文（`input[injectPriorPageAs]`）为基准，把产物里指向 `/api/assets/` 的图片行被改成非图片语法的换回原行，被删掉的图块插回（标题行还在 → 插到其下；否则原前一行之后 → 所在小节末尾 → 文末），有改动发 `ingest:warn`（带 `repaired` / `reinserted` 的 url）。确定性、不重跑模型；合规产物原样返回同一对象；排在 callout 护栏之后、落检查点之前。ingest 与 re-enrich 的 enricher、核查步骤四处都打开。触发：克隆环境验收里 enricher（gemini-4-neon）把 5 张放行图的 `> ![图注](url)` 写成 `> [url]`，页面不显示。不覆盖：补正文步骤改坏存量图、图片被挪位置、alt 被改。见 `docs/specs/2026-12-02-asset-image-line-guard.md` |
| 2026-12-02 | **图位规格写法规则**：`ingest-writer` v12、`ingest-writer-section` v6、`reenrich-supplement` v5 的「Figure slots」一节新增八条通用写法规则（按领域里的实物画法起底并用数字写清部件，不单用序数名指一条线；全图一种定位约定，刻度标签随同一约定；一条线或一个格用标签和从边数起的序号各指一遍；一处一标；引号只给必须出现的文字；写有什么并只数一种标记，不写否定项和「只显示…」；不写粗细、居中这类无关属性；跨度要短），并注明成熟的文本记法（六线谱、棋谱、化学式、目录树）不是字符画、保留代码块不换图位；`ingest-enricher` v15 的 `image.generate` 说明同步精简版。规则不得带单一领域的专用对象（看门测试）。`ingest-writer-section` 的图位一节开头有意不同，看门测试只比「Writing the specification」到节末。四个旧版哈希已登记，`MIN_SKILL_VERSIONS` 未抬。两处 `ingest:figure` 事件（`runtime/figure-slot-resolver.ts`、`tools/tool-context.ts`）的 data 新增 `items`（规格原文），供事后复盘。核查提问、生图包装语、重画次数未改。见 `docs/specs/2026-12-02-figure-spec-rules.md` |
| 2026-12-01 | **存量页的图位**：`reenrich-supplement` 升 v4，补正文阶段必须把每一个模拟空间结构的文字块整块换成「图位 + 表格或列表」（验收首轮只写「可以」时模型 19 块只换 1 块）（硬性条件：块里每条事实都要出现在替换后的内容里；表格、列表、真实代码、和弦进行这类序列不在替换范围），也可在需要「看见」的地方新增图位；图位一节与 `ingest-writer` 逐字一致（看门测试比较两段文本）。流水线代码不变：re-enrich 的 enricher 步骤本就打开了 `resolveFigureSlots`。补正文护栏阈值不变，v3 原版哈希已登记，版本门不抬。spec/plan 见 `docs/{specs,plans}/2026-12-01-reenrich-figure-slots.md` |
| 2026-12-01 | **图位与核查过的位图**：新增公共能力 `tools/builtin/checked-figure.ts::generateCheckedFigure`（生成 → `ingest:image-check` 逐项核查 → 不合格带问题重画，最多 3 张；通过的图经 sharp 转 WebP；失败返回结果不抛错；任务级 `FigureAttemptBudget` 30 次，挂在 `AgentContext.figureBudget`，`runPipeline` 开始时补上）。两个调用方都在 ingest 与 re-enrich 共用的 enricher 步骤里：① fanout 新开关 `resolveFigureSlots` → `runtime/figure-slot-resolver.ts` 在跑 skill 前把正文里的 `figure` 图位换成带图的 `[!diagram]` 或文字说明（每页 ≤10 张含已有位图、同页并行 3、每个图位的 `ingest:figure` 事件带 caption/style/why，结果落新检查点 `figure-page`，按上游正文摘要判定是否仍有效）；② `image.generate` 入参改为 `FigureToolInputSchema`（图注 + 逐项规格 + style + aspectRatio），内部走同一能力，失败返回 `{ type: 'failed' }`，每页至多 10 次且页面位图总数不超 10。`commit-pending` 新增提交前兜底：残留图位退化成文字说明并告警。skill：`ingest-writer` v10 / `ingest-writer-section` v4 逐处留图位，`ingest-enricher` v13 按新工具契约改写；旧版哈希均已登记，版本门不抬。`image-generate.ts` 拆出字节级 `generateImageBytes`，`generateImageAsset` 行为不变（卡片例图、选区配图不受影响）。spec/plan 见 `docs/{specs,plans}/2026-12-01-figure-slots.md` |
| 2026-09-22 | `image.generate` 支持多供应商：`resolveImageBackend` 按 route 分派 `generateImage`（openai / google Imagen / xai / openai-compatible）或 Gemini generateText+IMAGE 老路径，`imageSizing` 按供应商翻译 aspectRatio；切换只改 `llm-config.json`。详见 `llm/CLAUDE.md` 同日条目与 `docs/specs/2026-09-22-multi-provider-image-generation.md` |
| 2026-09-22 | `image.generate` 后端从 Google Gemini image 切到 OpenAI gpt-image-2.5（`experimental_generateImage` + `llm/provider-factory::getImageModel`）；工具契约（输入 schema / 输出 asset 形状 / ToolContext 注入）不变，`aspectRatio` 在工具内映射为 gpt-image 的三档 size。详见 `llm/CLAUDE.md` 同日条目 |
| 2026-09-16 | 工具提示词与实现对齐：`ToolProfile` 新增可选 `descriptionOverrides`，`compileToolSet` 按 policy 的 profile 替换模型看到的 description（`ingest:planner` / `ingest:writer` 的 `wiki.search` 换成「子串匹配、用短词」文案；ToolDef 与后端不动）。八个 builtin 的 description 改写到与实现一致：`wiki.search` 混合检索 / 只返元数据 / 默认 8 最多 20，`wiki.list` 默认 50 最多 100 且 `nextCursor` 非 null 必须续翻，`wiki.inspect` 与 `source.search` / `source.read` 讲清输入从哪来（sourceId / chunkId）、确定性词项匹配、默认与上限，`wiki.create` / `wiki.update` / `wiki.patch` 的 wikilink 口径统一为 `[[page-slug]]`；`wiki.preview_change` 扁平 payload 的 `edits` / `body` 补上与 `wiki.patch` / `wiki.update` 相同的约束。**删除** 2026-07-14 起弃用的 `wiki.reenrich` 别名（registry / `query:propose` / 提示词），builtin 30 → 29；`lib/tool-activity.ts` 的 UI 映射保留以渲染历史对话。`ingest-planner` 升 **v5**：规则 2 的 `vault.search` / `vault.read` 是 2026-06-25 重命名前的旧名，模型照做会撞不存在的函数，改回 `wiki.*` 并注明子串匹配；`BUILTIN_UPGRADE_HASHES` 追加 v4 原版哈希。新增 `builtin/__tests__/tool-descriptions.test.ts` 钉住各描述的关键事实。spec 见 `docs/specs/2026-09-16-tool-prompt-alignment.md` |
| 2026-09-16 | 五个写正文的 skill 补 `$$` 围栏独占行的具体反例（「Never put `$$\begin{aligned}` or `\end{aligned}$$` on one line」）并各升一版：`ingest-writer` 8→9、`ingest-writer-outline` 3→4、`ingest-writer-section` 2→3、`ingest-enricher` 11→12（callout 内每行 `> ` 前缀的形态一并给出）、`reenrich-supplement` 2→3；`BUILTIN_UPGRADE_HASHES` 各追加改动前原版 SHA-256，`builtin-manifest.test.ts` 钉住这五条。动机：上一轮条款已写「on their own lines」，模型照旧产出 `$$\begin{aligned}` 让后半篇消失——抽象要求不如具体反例。`MIN_SKILL_VERSIONS` 同样不抬（正确性由落库侧归一与 Health 兜底）。spec 见 `docs/specs/2026-09-16-math-fence-reflow-and-lint.md` |
| 2026-09-15 | callout 形状护栏：新增 `runtime/bare-callout-guard.ts::reconcileBareCallouts`（同 quiz 护栏的「重写一次 → 回落确定性修复 + warn」）；`commit-pending.ts` 加同规格终审。orchestrator 的 step flag `quizSeparatorGuard` **更名 `calloutGuards`**，一个 flag 依次跑「形状 → 分隔符」——**顺序不可换**：裸 callout 状态下 quiz 护栏的探测器只遍历 blockquote，什么都发现不了（`vector-spaces.md` 整页脱模时它一声不吭），形状修对之后缺分隔符才暴露得出来。`ingest-enricher` 升 **v11**：明写「callout 的**每一行**都要 `> `，含空行（写裸 `>`）、```mermaid 围栏及其内容、`$$` 块、`---` 与答案」，`BUILTIN_UPGRADE_HASHES` 追加 v10 原版哈希。两个 service 的 `MIN_SKILL_VERSIONS` 不抬（同上一轮理由：正确性由确定性护栏保证，抬门只挡住改过 skill 的用户）。spec 见 `docs/specs/2026-09-15-bare-callout-guard.md` |
| 2026-09-15 | 五个写正文的 skill 补数学定界符禁令（只用 `$…$` / `$$…$$`，点名禁 `\(…\)` / `\[…\]`）并各升一版：`ingest-writer` 7→8、`ingest-writer-outline` 2→3、`ingest-writer-section` 1→2、`ingest-enricher` 9→10、`reenrich-supplement` 1→2；`BUILTIN_UPGRADE_HASHES` 各追加改动前原版 SHA-256（**漏这一条等于没改**——用户 vault 里 `.llm-wiki/skills/` 的副本才是运行时真正加载的，改 `examples/` 不会自动生效）。**两个 service 的 `MIN_SKILL_VERSIONS` 刻意不抬**：版本门是 `>=`，抬上去只会把改过 skill 的用户挡在门外，而这次的正确性保证来自落库侧的确定性归一（`wiki-transaction::createChangeset`），prompt 只是第二道防线，不值得为它牺牲可用性。`skill-contracts.test.ts` 的版本断言随之从 `toBe(n)` 放宽为 `>= n`——describe 标题里的版本号说的是**这组契约是哪一版引入的**，相等断言会把每次无关的 prompt 改动都变成红灯，逼人改数字而不是读契约。spec 见 `docs/specs/2026-09-15-math-delimiter-write-side-normalization.md` |
| 2026-09-08 | `generateStructuredResult` 补 schema 重试：恢复优先 → `NoObjectGeneratedError` 且 `finishReason≠length` 才重试 1 次（`schemaRetrySystemPrompt` 注入 zod issue/解析错误），失败尝试 token 累加进 `GenerationResult`、重试前过取消与预算闸门、事件 `structured-output-retry`。触发：ingest 大纲阶段一次解析失败即整单失败（代理丢弃 `output_format` 致返回围栏文本，见 spec 探测表）。spec/plan 见 `docs/{specs,plans}/2026-09-08-agent-loop-schema-retries.md` |
| 2026-09-02 | agent-loop 三条生成路径（文本/组合/结构化）底层改流式（`streamText`/`streamObject` + `llm/stream-aggregate.ts` 聚合），`GenerationResult` 契约、finish 捕获/重试、结构化恢复、记账均不变；根治长生成撞中转网关 100s 超时（524）。spec/plan 见 `docs/{specs,plans}/2026-09-02-streaming-llm-calls.md` |
| 2026-09-02 | P4 writer 逐节深挖档：新增 `runtime/sectioned-writer.ts`（`isSectionedDeepDiveItem` create-only + 先验 `derivePageDepthTier` 判定；大纲 zod 校验 3–8 节 → 逐节顺序生成含前节结尾 600 字注入与空产出重试一次 → 确定性拼装）；fanout step 新 flag `sectionedDeepDive`（仅 ingest writer step 打开），sectioned 项预留 ×3（仅放大注入估算）；checkpoint 扩 `writer-outline`/`writer-section`（key `idx::slug`），页级 writer-page 落盘后清节级条目。事件 `ingest:outline`/`ingest:section`。plan 见 `docs/plans/2026-09-02-writer-sectioned-deep-p4.md` |
| 2026-09-01 | P3 reshape 退役：supplement 阶段的 `profileHint` 改由难点表驱动（读者背景 + `buildPageDifficulties`），`runPageSupplement` 机制不变。见 `docs/plans/2026-09-01-reshape-retirement-p3.md` |
| 2026-09-01 | 难点锚定重构 P1：**writer v7 改文本产出**——skill 去 outputSchema，走 agent-loop 既有「tools+无 schema→generateText」文本路径（消除长文 JSON 封套税），fanout 新增 step flag `assemblePageFromText`，entry 由新纯函数 `runtime/assemble-writer-page.ts::assembleWriterPage` 确定性组装（create 用 plan 的 title/summary/tags；update 以既有 frontmatter 为基、title 不动；剥模型误带围栏/frontmatter + parse 往返校验；空正文抛错），merge-update/quiz 护栏的 rerun 统一经同一组装（`runOnce` 闭包）。planner v4 outputSchema 增可选 `difficulties`（概念难点先验），经 fanout `...item` 展开直达 writer/enricher；enricher v9 按其锚定 callout/配图。`verify-page.ts` 搜索上限按档位缩放（normal 3 / deep 6，`derivePageDepthTier` 单一判定源）。版本门 planner 2→4 / writer 6→7 / enricher 8→9，manifest 白名单各追加原版 hash 并实跑升级验证。spec/plan 见 `docs/{specs,plans}/2026-09-01-difficulty-anchored-comprehensibility*.md` |
| 2026-07-31 | **propose 问答此前 100% 必错**：`wiki.preview_change` 的 `inputSchema` 是判别联合，provider JSON Schema 根节点只有 `anyOf`、没有 `type:"object"`，DeepSeek（OpenAI 兼容）在**注册工具**时就整请求拒绝（`Invalid schema for function 'wiki_preview_change': ... got 'type: null'`）——与模型行为无关，只要工具集里带它就必错。新增 `PreviewChangeToolInputSchema`（`operation` 枚举 + 全字段可选的 strict 扁平 payload，全链路零 `anyOf`）作模型可见 schema，判别联合退为**校验**用途（唯一校验点仍是 `normalizePreviewInput`，合法性没放宽；配错字段作为工具错误回给模型自纠）。**为什么线上裸奔到今天**：2026-07-17 只给 image-insert mode 加了「根节点为 object」回归，而该 mode 恰好把这个工具过滤掉了——现补 propose mode 同款断言 + 「工具 schema 字段集与判别联合不漂移」断言。用户侧表现是「首问必错、重试就好」的假象：重试那句被 `query-intent` 判成 `direct-reenrich`，走的是 `/api/query` 不跑工具循环的确定性短路。真实验收：按生产路径编译 propose ToolSet 打真实 DeepSeek，union 变体复现逐字相同的错误、当前 schema 返回 `OK.` |
| 2026-07-29 | `curate:auto` 与 `curate:manual` 工具集追加 `wiki.patch`：孤页的源页可能压根没提过目标概念，`wiki.link.ensure` 要求的「已存在唯一锚点」不存在，补一句是补链唯一出路。写侧仍受 allowedSet + update cap + 忠实度护栏三重约束（护栏在 `services/curate-tools.ts::patchPage`，非 profile 层）|
| 2026-07-28 | quiz 答案分隔符护栏：新增 `runtime/quiz-separator-guard.ts::reconcileQuizSeparator`，`orchestrator.ts` 的 fanout 分支新增 **step flag** `quizSeparatorGuard`（ingest 与 re-enrich 的 enricher step 各自打开——两条流水线共用同一个 `skillId:'ingest-enricher'` step，用 flag 而非按 skillId 硬编码，与 `injectExistingPageForUpdate` 同一范式）。`commit-pending.ts` 增加 commit 前**零成本终审**：对最终内容跑同一判定，仍违规则 emit `ingest:warn`，不改内容、不阻断、不调 LLM——**这条日志是将来判断「是哪一阶段吃掉分隔符」的唯一凭据**（enricher 护栏之后仍报警就说明责任在 verify；verifier skill 要求 verbatim 复现，实测 30/30 分隔符都活着穿过了它，故没给它加重写面）。`ingest-enricher` 升 **v8**：明确 `---` 前后必须各留一个空 `>` 行（缺空行会被解析成 setext 标题，条文此前一个字都没提）+ 禁止自造 `问：/答：/Q:/A:` 标签前缀（实测受损块**全部**带这类自造标签，是脱离模板的病征）。三处版本门照旧同步：两个 service 的 `MIN_SKILL_VERSIONS` 7→8、`BUILTIN_UPGRADE_HASHES` 追加 v7 原版 SHA-256，并实跑 `upgradeBuiltinSkillFiles` 验证 v7 副本确实被替换成 v8。spec/plan 见 `docs/{specs,plans}/2026-07-28-quiz-answer-separator-guard.md` |
| 2026-07-26 | `ingest-enricher` 升 **v7**：`[!quiz]` callout 必须用一行 `---` 分隔问题与答案（结构化分隔符，语言无关，不得翻译或替换成「答案：」这类标记；答案 1–3 句且**不得引入正文没有的事实**）。三处同步：`ingest-service` / `reenrich-service` 版本门 6→7，`BUILTIN_UPGRADE_HASHES` 追加 v6 原版 SHA-256（**漏这一条，所有未改过 skill 的既有 vault 都会卡在 v6 撞版本门**）。新增 `builtin-manifest.test.ts` 断言 v6 hash 在白名单内、且当前模板 hash 不在（防自我替换循环） |
| 2026-07-17 | Query 选区配图采用独立 `image-insert` mode：复用 propose policy，但只编译只读工具与 `wiki.image.insert`；新增 ToolSet JSON Schema 根节点回归，避免无关 union schema 阻断 provider 工具注册 |
| 2026-07-17 | 新增 `wiki.image.insert` propose builtin 与 Query profile 授权；canonical page/selection 由 ToolContext 绑定，模型不能控制 slug/offset，且 Query 仍不可调用真实 `image.generate` |
| 2026-07-16 | 修复 re-enrich 生图可靠性：`image.generate` 移除模型提供的 ASCII `pageSlug`，改由运行时绑定 Unicode 页面身份；asset 使用 UUID 文件名；非 Google `ingest:image` 路由 fail-fast；enricher v6 对视觉主题无现有位图时明确生图，并允许未修改 v5 自动升级 |
| 2026-07-16 | 内置 skill 升级加入 SHA-256 白名单：worker 启动时仅自动替换精确匹配历史原版的 vault 副本，用户改版继续保留；`ingest-enricher` v4 原版可安全迁移到当前 v5 |
| 2026-07-16 | enrich 工具 Phase：新增 `image.generate`（PNG/JPEG/WebP）、asset changeset 与 `/api/assets` 读取接口；`ingest:enricher` 切换组合路径，独立 `ingest:image` 路由默认使用 Gemini 3.1 Flash Image |
| 2026-07-14 | 页面身份迁移 Phase 3D：registry 增加 `wiki.move`，只进入 `query:propose` 并生成 PendingAction；Query 仍无直接文件、数据库或 git 写权限 |
| 2026-07-14 | Workflow 控制 Phase 3C：registry 新增 `workflow.status/reenrich.start/research.start/cancel`；status 只读，start/cancel 只生成 PendingAction；`wiki.reenrich` 改为记录弃用日志的审批 alias；Query 仍无直接 enqueue/destructive 工具 |
| 2026-07-14 | History 工具 Phase 3B：registry 新增 `history.list/diff/revert`；list/diff 只进入 Query 只读面，revert 只进入 `query:propose` 并生成 PendingAction；History diff 在审计输出中脱敏，其他 runner 工具面不变 |
| 2026-07-14 | 跨 Subject 只读 Phase 3A：registry 新增 `subject.list`、`wiki.search_cross_subject`、`wiki.read_cross_subject`，只进入 Query profile；跨主题正文审计遮盖 body，Fix/Curate/Ingest 工具面不变 |
| 2026-07-13 | Wiki 窄写工具 Phase 2B：registry 新增 `wiki.metadata.patch` / `wiki.link.ensure`；Fix links 由通用 patch 收缩为 link ensure，contradiction 保留 patch/update；Curate auto/manual 增加 metadata/link 窄写与 update cap；Query 仍只持有 `wiki.preview_change`，真实窄写工具不进入 Query profile |
| 2026-07-11 | Wiki 审批闭环 Phase 1B：新增 `query:propose` profile 与 `wiki.preview_change`（sideEffect propose）；Query 按保守意图分类在 read/propose 间切换，两个 profile 均无 create/update/patch/delete/reenrich 实际写工具，批准由独立 API 消费服务端 actionId |
| 2026-07-10 | Wiki 证据工具 Phase 1A：builtin registry 新增 `wiki.inspect`、`source.search`、`source.read`；`evidence-reader` 统一 subject-scoped 页面/来源证据与 `wiki.list` keyset 分页；compile policy 在分页前注入 allowedSet、scope 外 inspect 返回空结果、source page filter 越界报错；审计递归脱敏 `content/excerpt` |
| 2026-07-10 | 工具治理 Phase 0：新增八个 ToolProfile 与必传 ToolExecutionPolicy；compileToolSet 开始过滤 allowlist、校验 sideEffect/subject、强制 page scope 并输出审计字段；Query 收缩为只读；删除不可达的通用提交和动态 dispatch ToolDef，commitPending 迁到 runtime 内部函数；新增 builtin skill manifest 与 hash tombstone，原版 retired 文件删除、用户改版归档 |
| 2026-04-27 | 初始化（Phase 1）：orchestrator + skill loader + tool registry + MCP client pool；ingest 切换为 planner→writer×N→reviewer 流水线 |
| 2026-06-20 | 断点续传：新增 `checkpoint.ts`（IngestCheckpoint 句柄）；`AgentContext.checkpoint?` 可选字段；`PipelineStep.checkpointAs` 逐页续传（命中检查点跳过 LLM，writer 完成即落盘）|
| 2026-06-20 | P2 双层增益：新增 enricher（`[!type]` callout 增益层）+ verifier（参数化自检，结构化输出无 tools）fanout 步骤；orchestrator pending last-write-wins upsert + 跨阶段 injectPriorPageAs 注入；checkpoint 扩展 enricher-page/verifier-page 类型；DEFAULT_AGENT_MAX_TOKENS_PER_JOB 500k→1.2M（CONTENT_STAGE_FACTOR=3）|
| 2026-06-21 | 删除 tool-using `ingest-reviewer`（packyapi openai-compatible 上工具死循环）：新增无 tools 的 `ingest-indexer`（结构化输出 `{indexMd, logMd}`）；commit 抽出 `commitPending` 并上移到 `ingest-service::finalizeIngest`（service 层收口，符合 Saga 契约）；流水线由 5 阶段收敛为 4 内容阶段 + service finalize；`commit_changeset` tool 降级为 `commitPending` 薄包装（已无 skill 引用）|
| 2026-06-22 | 增量合并：fanout step 加 `injectExistingPageForUpdate`，writer 更新已有页时 orchestrator 确定性注入现有正文 `existingPageContent`（`buildFanoutInput` 改 async），writer skill v5 并入新材料而非覆盖、planner skill v3 强化复用 slug（⑤）|
| 2026-06-22 | P3 联网核查（⑨）：verifier 阶段由 fanout 'ingest-verifier' 改为 `verify` step kind → 新 `runtime/verify-page.ts::runPageVerification` 逐页两段式（triage `ingest-verifier-triage` → 编排层 Tavily 搜索 → apply `ingest-verifier-apply`），全程 generateObject 无 tools（绕开 packyapi 工具死循环）；未配置/零证据降级既有 `ingest-verifier`(v2) 自检；新增 `CitedSource` 类型 + `AgentContext.citedSources`；`commit_changeset`/`commitPending` 接受第三参 webSources（network 引用源 links+extraStagePaths）|
| 2026-06-22 | ⑨ fast-follow（闭合终审 I-1）：`IngestCheckpoint` 加 `getCitedSources/putCitedSources`（checkpoint kind `'cited-sources'` 单 blob）；`verify-page` record 后同步 persist、`ingest-service` pipeline 前 rehydrate `ctx.citedSources`——崩溃续传命中 verifier-page 检查点跳过 verify 的页，其网页 source 仍被完整导入 |
| 2026-06-24 | 移除 MCP 功能（冗余死代码）：删除 `tools/mcp/`（config/transport/client-pool/tool-bridge）+ `mcp-config.json` + `@modelcontextprotocol/sdk` 依赖 + `agentMcpLifecycle` 设置（contracts/settings-repo/API/UI）。判定依据：agent-loop 仅解析 skill 显式声明的工具，而所有内置 skill 都不声明 `mcp.*`；且项目已主动放弃 tool-using agent（packyapi openai-compatible 工具死循环），MCP 工具永不可被调用。`ToolSource` union 去掉 `'mcp'` |
| 2026-06-25 | 工具体系收敛：新增 `tool-context.ts`（`ToolContext` 接口）+ `compile.ts`（`compileToolSet`/`synthesizeFinishTool`/`FINISH_TOOL_NAME`）；`vault-read/vault-search` 重命名为 `wiki-read/wiki-search`，新增 `wiki-list`；`ToolDef` 统一吃 `ToolContext`；`createBuiltinToolRegistry()` 工厂进程无关化；组合路径（有 tools+有 schema→`finish` 收尾）/纯结构化路径（无 tools+有 schema→`generateObject`）分支明确 |
| 2026-06-28 | 对话触发 Re-enrich：新增 `tools/builtin/wiki-reenrich.ts`（`wiki.reenrich` 写动作工具，`sideEffect:'enqueue'`，先确认后执行、fire-and-forget）；`tool-context.ts` 的 `ToolContext` 接口新增可选 `reenrich?(slug): Promise<{jobId:string}>` 能力（仅 query runner 注入，ingest agent 不可用）；`ToolDef.sideEffect` 联合类型扩展 `'enqueue'`；`builtin/` 文件清单补 `wiki-reenrich.ts` |
| 2026-06-30 | 对话创建/删除：新增 `tools/builtin/wiki-delete.ts`（`wiki.delete`，`sideEffect:'destructive'`，系统提示规定须后续轮确认、禁同轮执行）+ `tools/builtin/wiki-create.ts`（`wiki.create`，`sideEffect:'create'`）；`ToolContext` 新增 `deletePage?`/`createPage?` 写能力（仅 query runner 注入）；`ToolDef.sideEffect` 联合类型扩展 `'destructive'`/`'create'`；query runner 解析并注入两工具 + 系统提示加写动作确认纪律 |
| 2026-06-30 | Curate tool-loop：新增 `tools/builtin/wiki-merge.ts`（`wiki.merge`，`sideEffect:'merge'`）+ `tools/builtin/wiki-split.ts`（`wiki.split`，`sideEffect:'split'`）；`ToolContext` 新增 `mergePages?(targetSlug, sourceSlug)` / `splitPage?(slug, hint?)` 写能力（仅 curate runner 注入）；`ToolDef.sideEffect` 联合类型扩展 `'merge'`/`'split'`；curate runner 经 `buildCurateToolContext`（`services/curate-tools.ts`）注入七工具（read/search/list/merge/split/delete/create）并驱动 `generateTextWithTools('curate')` tool-loop |
| 2026-06-26 | 路由 key 统一：新增 `agent-loop::skillTaskKey(id)`（`ingest-planner`→`ingest:planner`），`resolveSkillModel` 改用之，task key 由 `skill:ingest-xxx` 改为 `ingest:xxx`（id/文件名不变）；配合移除内置 `ingest` task。文档修正：skill frontmatter 字段是 `model:`（非 `llm_override:`，schema `.strict()` 拒未知键）、router mode 值 `task-router-only`（非 `config-only`）|
| 2026-06-30 | Fix tool-loop：新增 `tools/builtin/wiki-update.ts`（`wiki.update`，`sideEffect:'update'`，委托 `executePageUpdate`）；`ToolContext` 新增 `updatePage?`（仅 fix runner 注入）；`ToolDef.sideEffect` 扩 `'update'`（Spec 3）|
| 2026-07-07 | T3.2：新增 `tools/builtin/web-search.ts`（`web.search`，`sideEffect:'none'`，只读，包装 `search/web-search.ts::webSearch`）；`ToolContext` 新增可选 `webSearch?(query)`（仅 query runner 在 `isWebSearchConfigured()` 为真时注入，未配置时工具不出现在解析结果中）|
| 2026-07-01 | 新增 `supplement` step kind + `runtime/supplement-page.ts::runPageSupplement`（re-enrich 专用，画像探针驱动正文缺口补全，共用 fanout 骨架、4 项确定性护栏 + 重写一次 + 回落原文）；`supplement-guard.ts` 护栏纯函数；checkpoint 加 `supplement-page` kind |
| 2026-07-06 | T1.5 token 预算预扣制：`BudgetTracker` 新增 `reserve(estimated)`/`settle(handle, actual)`，维持不变式 `tokensUsed+reserved<=maxTokensPerJob`（`assertWithin` 一并计入 reserved），修掉并发 fanout 击穿 `maxTokensPerJob` 的问题（原先所有并发实例都在任何一页记账前通过 assertWithin 闸门）；`orchestrator.ts` 的 fanout/verify/supplement 分支在派发每一项前 `reserve`、`finally` 里 `settle`（跳过检查点命中项）；单项预扣量取 `ctx.estimateFanoutReserve?.(itemCount)`（ingest 复用 `ingest-prep.ts::estimatePerPageTokens`，与 `reduceCostForResume` 共用 `FANOUT_SHARE` 常量），未注入时回退均分估算 |
| 2026-07-06 | T1.6 WriterConflict 与检查点顺序修复：`orchestrator.ts` fanout/verify/supplement 分支用请求级 `claimedPaths`（path→slug）表把同 path 冲突检测提前到 `checkpoint.put` 之前——写入前撞见已认领 path 时不写自己且撤销先认领者已落盘条目；resume 读缓存命中同 path 冲突时丢弃后到者缓存条目（`emit('ingest:warn', ...)`）重新生成而非原样复现冲突。`IngestCheckpoint` 新增 `deleteStagePage(kind, slug)`（`checkpoint.ts` 内存+DB 双删，`checkpoints-repo.deleteCheckpoint` 新增）；`WriterConflictError` 抛出时机/分类不变，只消灭死锁重试 |
| 2026-07-06 | T1.4 ingest merge-update 接入统一保真护栏：新增 `runtime/merge-update-fidelity.ts::reconcileMergeUpdateFidelity`，`orchestrator.ts` writer fanout 分支在 `injectExistingPageForUpdate` 命中且注入了 `existingPageContent` 时接入——writer 产物违规（相对现有正文丢链接/丢标题/塌缩超 15%，`wiki/rewrite-fidelity.ts` profile `merge-update`）→ 把 violations 拼进指令重写一次 → 仍违规 → 保守回落：保留现有正文 + 文末追加整段重写草稿（`---` 分隔，确定性拼接、零 token）+ emit `ingest:warn`；create 语义（无 existingPageContent）不受影响 |
| 2026-07-06 | T2.1 index/log 去 LLM 化：移除 `ingest-indexer` skill（`examples/skills/ingest-indexer.md` 已删）+ `MIN_SKILL_VERSIONS` 去掉该项；`finalizeIngest` 改调 `wiki/meta-pages.ts` 纯函数 `renderIndexPage`/`renderLogPage` 确定性渲染。原因：原方案每次 ingest 都要把全 subject 页清单塞进 indexer prompt，页数上几百后单调膨胀直至超上下文窗口，且目录/日志本质是数据库可确定性派生的数据。finalize 阶段现在零 LLM 调用 |
| 2026-07-06 | T2.2 fanout existingPages 检索式子集注入：`orchestrator.ts::buildFanoutInput` 不再把**全量** existingPages 塞进每一个 writer/enricher/verify fanout 调用（O(N·M) token，N=现有页数、M=本次 fanout 页数），改为经新纯函数 `selectRelevantExistingPagesForFanout` 每页裁剪为「检索 top-K（默认 `EXISTING_PAGES_FANOUT_TOP_K=20`）∪ 该页 title/summary/上一阶段草稿中出现的 wikilink 目标（`wikilinks.ts::extractWikiLinks` 单一真实源）∪ 自身条目（update 语义必在）」；检索经新增 `AgentContext.retrieveRelevantPages?` 依赖注入（ingest-service 注入 `search/hybrid-retrieval.ts::hybridRankSlugs`，FTS+向量 RRF，未配置嵌入自动回落纯 FTS），未注入/抛错/零命中时优雅降级为最小集合（自身+wikilink 目标），不使 fanout 失败。**不变**：planner（sequence 阶段）仍拿全量 existingPages（判定复用哪个已有 slug 需要全局视野）；本次 fanout 内的兄弟页信息本就经 `plan: carry.plan` 整体透传给每页，未重复放进 existingPages 子集，无需改动。**已知代价**：existingPages 自此按页裁剪、不再跨页恒定，此前"共享前缀在前"设计给 DeepSeek 前缀缓存带来的 existingPages 部分复用收益让位于 token 节省（`plan` 字段仍恒定，该部分前缀缓存收益不受影响）。skill 输入契约形状不变（仍是 slug/title/summary/tags 数组），未 bump 各 ingest skill 版本 |
| 2026-07-10 | 新增 `wiki.patch` 局部更新工具：`ToolContext.patchPage`（fix + query runner 均注入）→ `services/page-write.ts::patchPageInSubject` → `wiki/page-ops.ts::executePagePatch`（纯函数 `applyPatchEdits` 逐组 old_string/new_string 精确唯一替换，任一组失败整批不落盘，仿 Claude Code Edit 工具语义）委托 `executePageUpdate` 继承 Saga/坏链拒绝/单 commit；`sideEffect:'update'`；**不接忠实度护栏**（局部替换天然受限，风险面小于整页重写）；prompt 指导优先 `wiki.patch`、仅整页重写时才用 `wiki.update` |
| 2026-07-09 | `wiki.update` 支持改标题：`executePageUpdate` 新增 `title?` 参数，改标题时联动 `relink.ts::rewriteBacklinkText` 重写本 subject 内引用旧标题的文本（新增返回字段 `referencesUpdated`）；`ToolContext.updatePage` 注入范围从"仅 fix runner"扩展为"fix + query runner"——问答（Ask AI）首次获得 `wiki_update` 能力（经 `services/page-write.ts::updatePageInSubject` 包装：忠实度护栏复用 `FIDELITY_PROFILES.fix` + `enqueueEmbedIndex`）；`QUERY_AGENTIC_SYSTEM_PROMPT` 补 "Updating a page" 确认纪律（与 `wiki_delete` 一致，须后续轮确认）。spec 见 `docs/superpowers/specs/2026-07-09-wiki-update-title-query-tool-design.md` |

---

_生成时间：2026-04-27_
