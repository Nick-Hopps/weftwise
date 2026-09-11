# Spec：providerOptions 默认收敛 + openai 工具循环改无状态

- 日期：2026-09-11
- 触发：ingest job `96481777`（subject `linear-algebra`，research 修复触发）在 `ingest:planner` 阶段以 HTTP 400 整单失败
- 关联：`src/server/llm/provider-registry.ts::withAnthropicStructuredOutputDefault`（本次被取代）、`src/server/llm/provider-factory.ts::createAnthropicCompatRepairFetch`（同类代理适配先例）

---

## 一、现状与根因

### 直接原因（本轮实测）

planner 一步内并行发了 4 次 `wiki.read`，**回填工具结果的第二轮请求**被网关拒绝：

```
[Task: ingest:planner][Model: openai:gpt-6-astra] function_call_output requires
item_reference ids matching each call_id on HTTP requests; continuation via
previous_response_id is only supported on Responses WebSocket v2
```

`@ai-sdk/openai` 走 Responses API，`store` 默认为 `true`（`dist/index.mjs:3426`）。该默认下转换器**不内联** `function_call`，而是换成对服务端存储条目的引用：

```js
// dist/index.mjs:2374 —— tool-call 分支（reasoning 同理 :2436）
if (store && id != null) { input.push({ type: "item_reference", id }); break; }
```

于是第二轮 payload 是 `item_reference × N + function_call_output × N`。而 `openai` profile 指向的第三方代理（一个 Codex 反代，响应里带 Codex 系统提示）在 HTTP 路径上不落库 item，解析不出 `call_id` 的配对项 → 400。

**离线探针**（捕获式 fetch，栈与生产失败栈一致：`stream-text.ts:1178` → `openai-responses-language-model.ts:734`）：

| | `store` | `include` | `input` 形状 |
|---|---|---|---|
| 现状（不传 providerOptions） | `undefined` | `undefined` | `user` + **`item_reference`** + `function_call_output` |
| 注入 `store:false` | `false` | `["reasoning.encrypted_content"]` | `user` + **`function_call`** + `function_call_output` |

**真实代理复现**（`/v1/responses`，gpt-6-astra，真实 item id）：

| 变体 | 结果 |
|---|---|
| 第二轮用 `item_reference`（SDK 默认形状，stream） | **HTTP 400，报错字串与 job 逐字一致** |
| 第二轮内联 `function_call`（`store:false` 形状，stream） | HTTP 200 |
| `store:false` + `include:["reasoning.encrypted_content"]` | HTTP 200 |

### 为什么以前没踩到

不是 taluna 渠道扛住了，是**从来没触发过**。`llm_usage` 里 gpt 模型只跑过一个任务：

```
task  model          n   first                last
----  -------------  --  -------------------  -------------------
lint  gpt-5.6-terra  41  2026-07-20 08:54:50  2026-09-10 12:44:36
```

`lint` 走 `generateStructuredOutput` → `streamObject`，无工具（`tools/profiles.ts` 里没有 lint 的 tool profile）。无工具 = 单轮请求 = 永不发第二轮 = 永不出现 `item_reference`。`gpt-6-astra` 在 `llm_usage` 里 0 条记录——09-11 是它首次真跑，第一轮工具调用后即挂。

Anthropic Messages API 侧结构性免疫：`@ai-sdk/anthropic` 永远内联 `tool_use`（`dist:1805`）/ `tool_result`（`dist:1672`），全 dist 里 `item_reference` 与 `previous_response_id` 出现次数均为 **0**。

### 架构缺口

`providerOptions` 在 7 个调用点上有**三种**不同处置，anthropic 的默认只覆盖了其中 2 个：

| # | 调用点 | 当前处置 | SDK 层结构化 | 工具循环 |
|---|---|---|---|---|
| 1 | `agent-loop.ts:412` `runCombinedAttempt`→streamText | **完全没传** | 否 | ✅ planner 走这条 |
| 2 | `agent-loop.ts:307` `generateTextResult`→streamText | **完全没传** | 否 | ✅ |
| 3 | `provider-registry.ts:313` `streamTextWithTools` | 原样透传 | 否 | ✅ query |
| 4 | `provider-registry.ts:366` `generateTextWithTools` | 原样透传 | 否 | ✅ curate / fix |
| 5 | `provider-registry.ts:157` `generateStructuredOutput` | `withAnthropic…` | **是** | ❌ |
| 6 | `agent-loop.ts:230` `generateStructuredResult`→streamObject | `withAnthropic…` | **是** | ❌ |
| 7 | `provider-registry.ts:253` `streamTextResponse` | 原样透传 | 否 | ❌ explain:card |

1、2 号连 `providerOptions` 都没传，今天**没有任何位置**能注入 provider 级默认——这是本次故障无法在配置层绕过的原因。

## 二、目的

把「providerOptions 默认该怎么传」收敛成单一真实源，并让 openai provider 的工具循环改用无状态形状，使 ingest 在第三方 Responses 代理下能跑完多轮工具调用。

## 三、决策（Nick 拍板，2026-09-11）

1. **收敛成单一真实源**：新增 `withProviderDefaults(route, { structured })` 取代 `withAnthropicStructuredOutputDefault`，内部按 provider 分派；上表 7 个调用点全部改用它。两个测试文件的 mock（`agent-loop.test.ts:69`、`agent-loop-usage.test.ts:42`）跟着改名。

2. **区分结构化语义，anthropic 行为零变化**：`structured` 参数的判据是「**SDK 层是否带 `responseFormat: json`**」，不是「业务上是否产出结构化结果」。故 5、6 号为 `structured: true`，其余五个（含 1 号 `runCombinedAttempt`——它靠合成 finish 工具产出结构化结果，但对 SDK 而言是纯文本调用）为 `false`。
   - anthropic 的 `structuredOutputMode: 'auto'` **仅在 `structured: true` 时注入**，等价于今天的 5、6 号现状 → 零回归。
   - 依据：`@ai-sdk/anthropic dist:2534` 的 `betas.add("structured-outputs-2025-11-13")` **不受 `responseFormat` 约束**。实测无差别注入的后果：

     ```
     claude-opus-5   + auto → anthropic-beta: undefined
     claude-sonnet-5 + auto → anthropic-beta: "structured-outputs-2025-11-13"   ← 凭空新增
     ```

     即会给 query / curate / fix / explain:card 这些**现在正常**的纯文本路径，在 sonnet 系模型下加一个中转未必认的 beta header。不接受这个风险。

3. **openai 的 `store: false` 七个点无条件注入**，判据 `profile.provider === 'openai'`。
   - 不含 `openai-compatible`：它走 `p.chatModel(id)` → Chat Completions，无状态且无 `item_reference` 概念；其 providerOptions namespace 是自定义 `name` 而非 `'openai'`，传了也不会误达。
   - 照 anthropic 先例，**llm-config 显式配置的 `providerOptions` 优先于此默认**——逃生舱沿用现有机制，不新增配置旋钮。

4. **成功标准卡到端到端**：离线单测锁请求 body 形状，外加拿失败的 source `906e4e19` 真跑一次 ingest 到 planner 出 plan。

## 四、范围外

- 不改 `provider-factory.ts` 的 `p(id)`（Responses API）→ `p.chat(id)`。方案 2 已被否；保留 Responses 路径。
- 不动 llm-config.json 的任务路由（哪个任务挂哪个 provider 是运行时配置，不是本次代码变更的一部分）。
- 不给 `llm_usage` 加 cache 字段（见第六节）。
- 不处理 09-10 那批 anthropic 中转故障（`The channel is temporarily unavailable`），那是通道可用性问题，与本次根因无关。

## 五、成功标准

- 单测：`withProviderDefaults` 纯函数——openai provider 无论 `structured` 与否都注入 `store: false`；anthropic 仅 `structured: true` 时注入 `structuredOutputMode: 'auto'`；显式配置的同名字段优先不被覆盖；其余 provider 原样返回。
- 单测（捕获式 fetch，真实 `OpenAIResponsesLanguageModel`）：带历史 tool-call 的 streamText，请求 body 的 `input` 含 `function_call` 且**不含** `item_reference`，`store === false`。**同一用例在去掉注入时必须失败**（先写失败测试，锁住的是根因而非中间变量）。
- 单测（捕获式 fetch，真实 `AnthropicMessagesLanguageModel`）：claude-sonnet-5 的纯文本 + 工具循环调用，请求 header **不含** `structured-outputs` beta——锁死决策 2 的零回归边界。
- 单测：1、2 号调用点确实把 `withProviderDefaults(route, { structured: false })` 的结果传给了 streamText（今天它们完全没传，这是回归防线）。
- 全量 `npm test` 通过。
- 端到端：source `906e4e19` 的 ingest 跑到 planner 出 plan，`job_events` 里 `agent:error` 不再出现该 400；`llm_usage` 出现 `ingest:planner` + `gpt-6-astra` 的记账行（今天是 0 条）。

## 六、已知不确定性

- **`store: false` 对 prompt cache 的影响不可观测**：`llm_usage` 表没有 cache 字段，`readCacheHitTokens` 读出的值只进 budget 不落库。OpenAI 官方 Responses API 的 prompt caching 文档上与 `store` 无关，但经第三方代理的实际行为本轮无法确证。若后续发现 input token 异常上涨，此处是第一嫌疑。
- **`store: false` 会波及官方 endpoint**：若 openai profile 哪天指回官方，响应将不再留存于 OpenAI 后台（dashboard 不可见），reasoning 模型改走 `encrypted_content` 透传。两者均为官方支持的等价路径，且方向上更保守（数据不留存）；代价明示于此，不做额外开关。

- **影响面是 12 个任务而非只有工具循环那几个**（评审补充，2026-09-11）：`llm-config.json` 里走 openai profile 的有 lint / merge / split / curate / fix / ingest:planner / ingest:writer / ingest:enricher / ingest:verifier-apply / reenrich:supplement / ingest:writer-outline / ingest:writer-section 共 12 个，全部被无条件注入。而 `@ai-sdk/openai` 的 `isReasoningModel` 判据是「不以 gpt-3 / gpt-4 / chatgpt-4o / gpt-5-chat 开头」（dist:46），`gpt-5.6-terra` 与 `gpt-6-astra` 都判 true，于是 dist:3458 会给这些请求统统加上 `include: ["reasoning.encrypted_content"]`。本 spec 的代理实测只覆盖 gpt-6-astra 的 streamText 路径；**唯一有 41 次成功生产历史的 `lint`（gpt-5.6-terra + streamObject + `responseFormat: json`）既未实测也无测试覆盖**。

- **多轮 reasoning 上下文可能被静默丢弃**：`store: false` 时 SDK 会把没有 `encrypted_content` 的 reasoning part **直接过滤掉**并塞一条 warning（`@ai-sdk/openai` dist:2544）。若中转不回传 `encrypted_content`，多轮工具循环里模型自己的 reasoning 上下文会逐轮丢失——本轮对代理的探测显示它 round1 返回的 reasoning item 数为 0，故当前路径上无可丢；但换一个会回传 reasoning 的中转时，这是行为差异的第一嫌疑。
- 代理行为会随时间变：本 spec 的所有代理结论时效为 2026-09-11。
