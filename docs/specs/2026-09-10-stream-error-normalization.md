# Spec：流式 error part 的非 Error 载荷归一化

- 日期：2026-09-10
- 触发：lint job `7a773087`（及 `52b8e574`、`05bdd61b`）连续三次以 `Semantic lint failed for 1 subject(s): linear-algebra: [object Object]` 失败，`data_json` 为空，无从判断故障来源
- 关联：`docs/specs/2026-09-02-streaming-llm-calls.md`（流式聚合层，本次修订其错误上抛契约）、`docs/specs/2026-09-08-agent-loop-schema-retries.md`（`summarizeGenerationError` 的另一消费方）

---

## 一、现状与根因

### 直接原因（本轮实测）

`lint` 任务当时路由到 `openai` profile 的 `http://103.85.25.158:8080/v1`（OpenAI 兼容网关）。该网关在 2026-09-10 08:55 之后退化为「接连接、不返字节」：

| 探测 | 结果 |
|---|---|
| `GET /v1/models`（无 key） | `connect=0.0018s`、`http=401`、`total=0.16s` —— 进程活着 |
| `POST /v1/chat/completions`（带 key，`stream:true`） | curl `-m 45` 超时，**0 字节** |

三次 job 均在约 57s 失败，而 `defaults.timeoutMs` 是 1200000ms —— 不是本地超时，是网关自行带错误载荷关流。

三次的错误形态不同，恰好拼出了完整因果：

| 时间 | 错误 | `data_json` |
|---|---|---|
| 09:33 | `No object generated: could not parse the response.` | `{"finishReason":"unknown","detail":"JSON parsing failed: Text: .\nError message: Unexpected end of JSON input"}` |
| 09:38 / 09:42 | `[object Object]` | `{}` |

第一次网关吐了一个 `.` 就断，走 `NoObjectGeneratedError` 分支，于是留下了唯一一条可读信息；后两次一个字节都没吐，走 `{type:'error'}` part 分支，信息全丢。

### 架构缺口（与该网关无关）

`stream-aggregate.ts::drainFullStream` 把 error part 的 `part.error` **原样上抛**。SDK 对这个字段不做任何类型保证，实测三个 provider 三种形态（2026-09-10 查 `node_modules` 源码，行号可复核）：

| provider | 载荷来源 | 实际类型 |
|---|---|---|
| `@ai-sdk/openai:919` | `value.error` | 裸对象 `{message, type?, param?, code?}` |
| `@ai-sdk/openai-compatible:526` | `value.error.message` | **裸字符串** |
| `@ai-sdk/anthropic:3516` | `value.error` | 裸对象 `{type, message}` |
| 三者的 `!chunk.success` 分支 | `chunk.error` | `TypeValidationError` / `JSONParseError`（Error 实例） |

两个要害：**SDK 自身已把外层 `{error:{…}}` 拆开**，故 `message` 在载荷顶层而非 `payload.error.message`；而 openai-compatible 那条压根不是对象，是字符串。

三个下游同时对这些载荷失明：

| 位置 | 行为 | 后果 |
|---|---|---|
| `generation-error.ts::summarizeGenerationError` | 只读 `finishReason`/`text`/`cause`/`message`，裸对象一个都没有 | 诊断事件 `data_json` 为 `{}` |
| `lint-service.ts:172` | `error instanceof Error ? … : String(error)` | UI 显示 `[object Object]` |
| **`worker.ts:114`** | `if (!(error instanceof Error)) return false` | **瞬时网关故障被判「不可重试」** |

第三条是最贵的：三个 job 的 `attempt_count` 全是 1，`MAX_RETRIES = 2` 一次都没用上。同样的 524 / 超时若包在 Error 里，`isRetryableError` 的 `'524'` / `'timeout'` 关键字本来命中。

消费面是**所有 LLM 调用**，不止 lint：`provider-registry.ts:143`（全部结构化输出）、`:342`（工具文本），`agent-loop.ts:222` / `:305` / `:409`。

## 二、目的

让流式 error part 携带的任意载荷都能被现有错误链正确消费——诊断信息落库可读、重试判定不误判——从而使一次纯外部故障能够自证，而不是表现为 `[object Object]` 加零重试。

**非目的**：修复该网关，或改变任何任务的模型路由（已另行把 `lint` 切至 `anthropic` / `claude-sonnet-5`，属运行时配置、不入库）。

## 三、决策（Nick 拍板，2026-09-10）

1. **归一化落在源头 `drainFullStream` 内。** `Error` 实例照旧原样上抛；非 `Error` 的 `part.error` 就地包成 `Error`，原载荷挂 `cause`。一处修，三个下游连同 `agent-loop` 全部受益。
   - 明确修订 `2026-09-02-streaming-llm-calls.md` 定下的「error part 必 rethrow」契约，语义收窄为「**Error 原样上抛，非 Error 归一化后上抛**」。模块文档与 `stream-aggregate.test.ts` 的对应断言同步更新。
   - 不选「各消费方各自防御」：同一逻辑三处实现且 agent-loop 仍会漏，正是 AGENTS.md 中 `resolveWikiLinkTarget` 那条「避免多份实现语义漂移」要避免的形状。
2. **`message` = 字段探测 + 全量序列化兜底。** 无论探测是否命中，都把序列化后的载荷拼在 message 尾部。

   探测顺序按上表的实测形态定（2026-09-10 修订，原推测顺序 `payload.error.message` → `payload.message` → `payload.error` 与任何 provider 路径都对不上，因 SDK 已自行拆掉外层）：

   1. `typeof payload === 'string'` → 载荷本身即主文案（openai-compatible）
   2. `payload.message`（openai、anthropic）
   3. `payload.error.message` → `payload.error`（字符串）—— 留作未拆外层的 provider 的兼容位
   - 约束来源：`worker.ts:126` 的重试判定是 `` `${error.message} ${causeText}`.toLowerCase() `` 关键字匹配，而 `causeText` 只认 `string | Error` 两种 cause——**裸对象挂在 `cause` 上关键字搜索看不见**。状态码常只出现在 `code` / `type` / `statusCode` 字段里，故兜底序列化是重试判定能生效的前提，不是锦上添花。
3. **序列化做遮蔽与截断。** 按字段名遮蔽 `authorization` / `api_key` / `apiKey` / `token` / `key`（值替换为 `***`，只匹配字段名不做全文正则，避免误伤正文），随后截断至 500 字符。`cause` 上仍挂完整原载荷供进程内调试——`cause` 不落库，故遮蔽只影响可读性、不损诊断能力。
   - 理由：该 message 会写入 `job_events.message` / `data_json`、worker 日志与 Health UI 并长期留存；网关错误体是否回显请求头不受我们控制。
4. **错误一律带上任务与模型**（Nick 追加，2026-09-10）。`[Task: <task>][Model: <logLabel>]` 前缀此前只进 `console.log` 的 `prefix`，从不随错误上抛——事件与 UI 里看到「连接断了」却不知道是哪个任务、打的哪个模型，多供应商下这是排障的第一个问题。
   - 落点：`annotateLlmError(err, route)`，**就地改写 `err.message` 并返回同一对象**，不包装。包装会破坏 `NoObjectGeneratedError.isInstance` / `AgentCancelled` 等按身份判定的分支（`provider-registry:168`、`agent-loop:255`、`worker:157` 都依赖）。
   - 幂等：重复标注不叠加前缀——错误会穿过多层 catch。
   - 调用点三处，覆盖全部 LLM 路径：`provider-registry` 两个函数的外层 catch（所有走路由的调用）、`agent-loop:104` 的外层 catch（agent 路径自行 streamObject/streamText，不经 provider-registry）。
5. **`worker.ts:114` 不动，列为非目标。** 铁律 2——没有定位到第二个抛裸对象的来源就不写修复；「无法识别的错误 → 不重试」作为保守默认本身站得住。真出现第二例时它会以可见失败暴露，届时按根因修。

## 四、范围外

- `worker.ts::isRetryableError` 的 `!(error instanceof Error)` 短路（见决策 4）。
- 关键字重试清单的增删：归一化后既有关键字即可命中，无证据支持扩表。
- `provider-registry.ts:168` 的 `schemaRetries` 门控（只认 `NoObjectGeneratedError`）：网关错误本就不该走 schema 重试，交任务级重试处理，不动。
- 那个 OpenAI 兼容网关的可用性与是否长期保留。

## 五、成功标准

- 单测：裸对象 error part（`{message, type, code}`，openai 形态）→ 抛出物是 `Error` 实例；`message` 同时含探测到的主文案与序列化片段；`cause` 是原载荷对象。
- 单测：**裸字符串** error part（openai-compatible 形态）→ 抛出物是 `Error`，`message` 含该字符串，`cause` 是原字符串。
- 单测：`{type, message}` 裸对象（anthropic 形态）→ `message` 同时含 `message` 文本与 `type`。anthropic 不给状态码，`type`（如 `overloaded_error`）是唯一可供关键字判定的信号——这是兜底序列化不可省的第二个理由，且它落在 lint 当前所走的路由上。
- 单测：载荷仅在 `code` / `statusCode` 携带状态码（无 `message` 字段）→ `message` 仍含该状态码，且 `isRetryableError` 返回 `true`。
- 单测：载荷含 `authorization` 等敏感字段名 → message 中其值为 `***`，`cause` 中保持原值。
- 单测：超长载荷 → message 中序列化片段被截断至 500 字符。
- 单测：`Error` 实例的 error part → 仍 `toBe` 原对象（`stream-aggregate.test.ts:144` 现有断言的收窄后形态，保持不变）。
- 单测：`summarizeGenerationError` 对归一化后的 Error 返回非空 `detail`。
- ~~真实复现（趁该网关仍处故障态）~~ **已失效，2026-09-10**：探针（`scripts/probe-stream-error.ts`）跑出时网关**已恢复**——25.6s 返回、`result.object` 正常 resolve 为 `{"ok":true}`，`fullStream` 6 个 part 无 error part。活体取证窗口错过。
  - 改用 **SDK 源码取证**（见第一节表格）。这比活体探测更强：活体只能撞见当时那一种载荷，源码给出的是三个 provider 的**全部**分支，字段名与类型有定义级依据而非样本推断。原推测顺序正是靠它才发现是错的。
  - 端到端验证降级为：T2 完成后跑一次正常 lint，确认归一化改动未破坏正常路径（无 error part 时行为不变）。
- 全量 `npm test` 通过。
- 单测（决策 4）：`annotateLlmError` 把 task/logLabel 写进 message；返回同一对象且 `NoObjectGeneratedError.isInstance` 仍为 true；重复调用不叠加前缀；非 Error 输入原样返回。

## 六、实现中的发现与 Minor

**Minor-1：`summarizeGenerationError` 的 `detail` 拿不到状态码。** 该函数优先读 `cause.message`，而归一化后 `cause` 是原载荷对象，其 `message` 只有主文案——状态码留在 `error.message` 的序列化片段里，进不了 `detail`。

- 影响面有限：用户可见的那行没丢信息。`lint-service:174` 的事件 message 用的是 `error.message`，`524` 在其中；丢的只有结构化字段 `data_json.detail`。
- 不修的理由（Nick 拍板）：`AISDKError.cause` 类型是 `unknown`，把 cause 偏好收窄为 `cause instanceof Error` 会波及四个消费方（`provider-registry` 的 schemaRetries 提示词、`agent-loop` ×2、`lint-service`），而没有任何失败样本支持这个改动——铁律 2 要拦的形状。
- 发现过程值得记一笔：这条是**加强断言后才暴露**的。最初写的三条测试里有两条在未修复的代码上就是绿的（裸对象自带 `.message`，断言恰好成立），补 `toBeInstanceOf(Error)` 才变红。假通过的测试比没有测试更坏。

## 七、评审处置（干净上下文子代理，基于 `adfbd8c6..HEAD` diff + 本 spec，2026-09-10）

子代理独立跑了变异检验：把两个实现文件回退到 `adfbd8c6` 后新增测试 13 条全红，确认无假通过残留。结论「需修改后合并」，逐条核对后全部采纳：

| 编号 | 问题 | 处置 |
|---|---|---|
| I-1 | `app/api/query/route.ts:369` 是**第二份 error part 实现**（`new Error(String(part.error))`），不经 `drainFullStream`——`[object Object]` 在用户最常看到的聊天路径上原样保留 | 已修：改调 `normalizeStreamErrorPayload`。**决策 1「一处修全覆盖」的主张就此证伪**——手写消费 `fullStream` 的地方不在聚合层管辖内 |
| I-2 | 遮蔽挡不住决策 3 自己声明的威胁模型：主文案 `head` 完全不过遮蔽，键名清单漏 `cookie`/`credentials`/`private_key` 等 | 已修：新增 `sanitizeHead` + 键名清单扩充。**补测试时又抓到更深一层**——键名不敏感而值内联凭证（`message: "… Bearer sk-… rejected"`）会整条漏进序列化片段，故遮蔽下沉到值级 |
| I-3 | 裸字符串载荷的 message 无长度上限，而裸字符串正是 openai-compatible 那条路 | 已修：`HEAD_LIMIT = 300` |
| Minor-1 | `annotateLlmError` 的前缀污染重试关键字：`gpt-4-turbo-0429` 的 `0429` 命中 `429`，让 401 这类永久错误被重试 3 次 | 已修（Nick 拍板）：`isRetryableError` 匹配前剥掉前缀。**这是本次改动新引入的耦合**，不是既有问题，故不按「Minor 记录了事」处理。注意它碰的是 `worker.ts:126` 的匹配逻辑，与决策 5 声明不动的 `:114` 那道 `instanceof` 短路是两回事 |
| Minor-2 | 冻结的错误对象会让标注抛 `TypeError`，顶替真实错误 | 已修：try/catch 静默降级 |
| Minor-3 | `token` 裸配误伤 `total_tokens`/`maxTokens`——遮掉了排障最需要的用量信息 | 已修：收紧为 `(access\|refresh\|auth\|id\|bearer)_token` 与 `^token$` |
| Minor-4 | `seen` 只增不减，非环的共享引用被误标 `[Circular]` | 已修：改用 replacer 的 `this` 追祖先链判环。**第一版修法是错的**——用 `queueMicrotask` 清 `seen`，而 `JSON.stringify` 同步执行，微任务不会在遍历期间跑 |
| Minor-5 | 标注时机不一致：console 那行没前缀、事件有 | 已修：先标注后打日志 |
| Minor-6 | `provider-registry:189` 的 `String(e.cause)` 对裸载荷又打出 `[object Object]` | 已修：走 JSON.stringify |
| Minor-7 | 探针脚本文件头写「不入库」却被提交 | 已修文案：Nick 决定保留复用，头注释改为说明保留理由 |
| Minor-8 | `annotateLlmError` 的两条守护性断言对空实现也绿 | 不改。属守护性断言，但**不计入「锁住行为」的证据** |
| Minor-9 | `probeMessage` 顺序与 spec 文字措辞有出入（行为等价） | 已对齐 spec 决策 2 的表述 |

CHANGELOG 中「所有 LLM 报错带上 `[Task][Model]`」的口径已按评审意见收窄：`streamTextResponse` / `generateEmbeddings` 无 catch，不在覆盖范围内。

## 八、第二轮复核处置（2026-09-10）

第二轮只复核修复本身。子代理确认循环引用重写正确（12 组构造实跑，含嵌套数组、`toJSON`、2000 层嵌套、经数组成环），并确认全仓库只有两处手写消费流。两条 Important 均属实：

| 编号 | 问题 | 处置 |
|---|---|---|
| I-A | **Minor-1 的剥前缀在本 spec 的原始触发路径上不生效**：正则锚定了行首，而 `lint-service:186` 会把标注后的 message 包进 `Semantic lint failed for N subject(s): <slug>: …`，前缀落到句中剥不掉；多次包装也只剥一次 | 已修：抽出 `stripLlmAnnotations`，去锚点改全局替换，并对 `causeText` 一并剥。**教训**：上一轮我的测试只覆盖了行首形态——那是照着实现写测试，而不是照着真实调用链写。lint 恰恰是唯一会二次包装的消费方，也正是这个 spec 的来源 |
| I-B | Minor-3 收紧 `token` 换来真实漏洞：`api_token` / `session_token` / `csrf_token` 全部泄露，另漏 `jwt` / `access_key` / `pwd`；而 I-1 的修复同时把这段文本经 SSE 推到了浏览器，威胁模型从「日志可读性」升级为「面向客户端的输出过滤」 | 已修：`token` 恢复裸配，用量豁免改为**复数 `tokens` 且值为数字**（用量一定是计数、凭证一定是字符串，按类型区分比枚举键名可靠）；补 `jwt`/`access_key`/`pwd`；`INLINE_CREDENTIAL_PATTERN` 加 `i` 标志与 `Basic`、JWT 三段式 |

Minor 处置：M-2 已补两条 query route 测试（**变异检验 2 条中仅 1 条真红**——凭证那条在旧代码上也绿，因为 `[object Object]` 本就把一切藏住了，它只作为 masking 的回归护栏，不算锁住 I-1）；M-3 已修（console 行改打未标注文案，`prefix` 本就承载 task/model）；M-1、M-4、M-5 记录如下，不改：

- **M-1**：`explain-cards/route.ts:96` 消费的是 `textStream`，而 ai@5 的 `textStream` **只 enqueue `text-delta`、直接丢弃 error part 且不 error 掉流**。故它拿不到 `part.error`，与归一化无关；副作用是网关吐 error part 时它静默走到 `fullText` 为空 → `throw new Error('empty explanation')`，真实故障 100% 丢失（比 `[object Object]` 更糟）。**既有缺陷，本 spec 范围外**，留底以免下一个人重查。
- **M-4**：本轮 8 条新测试变异检验为 7/8，「剥前缀不影响正文里的真实状态码」是防过度剥离的守护性断言，在修复前也绿。第七节开头「13 条全红」只适用于第一轮。
- **M-5**：若错误对象允许加属性但 `message` 不可写（sealed 或 message 是 getter），会出现 `ANNOTATED` 已置位而前缀没打上，后续标注被幂等门挡掉。静默降级正是意图，无害。
