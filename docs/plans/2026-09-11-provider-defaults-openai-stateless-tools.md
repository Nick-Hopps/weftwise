# Plan：providerOptions 默认收敛 + openai 工具循环改无状态

- 对应 spec：`docs/specs/2026-09-11-provider-defaults-openai-stateless-tools.md`
- 分支：`fix/provider-defaults-stateless-tools`（基线 `66339101`）

> 基线取本地 `main` 的 HEAD 而非 `origin/main`：后者落后 14 个提交，其中 `d9c38139` 才引入本次要改的 `withAnthropicStructuredOutputDefault`，从 origin 切会得到一个没有改造对象的工作区。

---

## 任务排序的理由

修复本身（T2）只需要给两个 `streamText` 补 `providerOptions`，但**今天没有任何位置能产出要注入的值**——`withAnthropicStructuredOutputDefault` 只认 anthropic。所以顺序是「先有单一真实源（T1），再用它修故障（T2），再扩到其余调用点（T3）」。

T1 刻意设计成**行为不变的重构**（anthropic 零变化），这样它与 T2 的失败测试互不干扰：T2 的红灯必须来自「1、2 号没传 providerOptions」这一个原因，而不是混着 T1 的语义改动。

T4 单独成任务而非并入 T1，是因为它锁的是**扩面之后**（T3）的边界——anthropic 纯文本路径不带 beta header 这条防线，只有在 3/4/7 号也切过去之后才有意义。

---

## T1：`withProviderDefaults` 单一真实源（行为不变）

**先写失败测试**（`src/server/llm/__tests__/provider-registry.test.ts` 或就近新建），对应 spec 成功标准第 1 条：

1. openai provider + `structured: true` → 注入 `store: false`
2. openai provider + `structured: false` → 同样注入 `store: false`（无条件）
3. anthropic + `structured: true` → 注入 `structuredOutputMode: 'auto'`
4. anthropic + `structured: false` → **不注入**（本次新语义，红灯来源）
5. 显式配置了 `store` / `structuredOutputMode` → 原值保留不被覆盖
6. `openai-compatible` / deepseek / google → 原样返回，不注入任何东西

**再实现**（`src/server/llm/provider-registry.ts`）：新增 `withProviderDefaults(route, { structured })`，删除 `withAnthropicStructuredOutputDefault`。判据 `route.provider.provider === 'openai'` / `=== 'anthropic'`，显式配置优先沿用现有写法。

**切 5、6 号调用点**：`provider-registry.ts:157`、`agent-loop.ts:230` 改为 `withProviderDefaults(route, { structured: true })`；`agent-loop.ts:10` 的 import 改名；两个测试 mock（`agent-loop.test.ts:69`、`agent-loop-usage.test.ts:42`）改名。

**注意**：这一步开始，`lint`（openai + gpt-5.6-terra + 结构化）会带上 `store: false` 与 `include:["reasoning.encrypted_content"]`。这是真实行为变化，但对单轮请求无 `item_reference` 风险，且真实代理已验证该组合返 200（spec 第一节表格第 3 行）。T6 要顺带确认 lint 仍正常。

**验证**：`npm test -- provider-registry agent-loop`。

**独立可评审**：是（重构 + 新单测，anthropic 行为零变化）。

---

## T2：修复核心——1、2 号补 `providerOptions`

**先写失败测试**（新建，捕获式 fetch + 真实 `OpenAIResponsesLanguageModel`），对应 spec 成功标准第 2 条：

用 `createOpenAI({ fetch: captureFetch })` 构造真实模型，`streamText` 传一段含历史 tool-call（`providerOptions: { openai: { itemId } }`）+ tool-result 的 messages，捕获请求 body 后断言：

- `body.input` 含 `type: 'function_call'`
- `body.input` **不含** `type: 'item_reference'`
- `body.store === false`

**这条用例在注入被去掉时必须失败**——锁的是根因（body 形状），不是中间变量（`store` 传没传）。本轮离线探针已验证这一层能同时复现故障与验证修复，且栈与生产失败栈一致（`stream-text.ts:1178` → `openai-responses-language-model.ts:734`）。

**再实现**（`src/server/agents/runtime/agent-loop.ts`）：`runCombinedAttempt`（`:412` 的 streamText）与 `generateTextResult`（`:307` 的 streamText）各补 `providerOptions: withProviderDefaults(route, { structured: false })`。

注意 1 号的 `structured` 取 `false`：它靠合成 finish 工具产出结构化结果，但对 SDK 而言是纯文本调用（无 `responseFormat: json`）——按业务语义判会误成 `true`，把 sonnet 的 beta header 带进去。这是 spec 决策 2 专门写的判据。

**验证**：`npm test -- agent-loop`。

**独立可评审**：是（本次故障到此为止已修复）。

---

## T3：其余调用点切到单一真实源

`provider-registry.ts` 的 3、4、7 号（`streamTextWithTools:313`、`generateTextWithTools:366`、`streamTextResponse:253`）由 `route.providerOptions` 原样透传改为 `withProviderDefaults(route, { structured: false })`。

至此 7 个调用点全部经由同一函数，spec 第一节那张「三种处置」的表消灭。

**验证**：`npm test -- provider-registry`，随后全量 `npm test`。

**独立可评审**：是。

---

## T4：anthropic 零回归防线

**测试**（捕获式 fetch + 真实 `AnthropicMessagesLanguageModel`），对应 spec 成功标准第 3 条：

`claude-sonnet-5` 经 3 或 4 号调用点（纯文本 + 工具循环）发起请求，断言请求 header **不含** `structured-outputs` beta。

**为什么必须有**：`@ai-sdk/anthropic dist:2534` 的 `betas.add` 不受 `responseFormat` 约束，实测 sonnet-5 + `auto` 会凭空多出 `anthropic-beta: structured-outputs-2025-11-13`。这条用例是决策 2 的执行防线——将来有人图省事把 `structured` 参数删掉，它必须红。

同时补一条反向用例：`structured: true` 的 5/6 号路径下该 header **仍在**（证明不是把功能删没了）。

**独立可评审**：是（纯测试）。

---

## T5：文档同步

- `src/server/llm/CLAUDE.md` 变更表加一行（2026-09-11）：providerOptions 默认统一经 `withProviderDefaults`，并写明 `structured` 的判据是「SDK 层是否带 responseFormat json」——这是最容易被下一个人误用的地方。
- `CHANGELOG.md` 加条目。
- `AGENTS.md` 的「LLM 输出」条目若提到 providerOptions 流向，一并对齐（实现时确认，没提到就不动）。

**独立可评审**：是（纯文档）。

---

## T6：端到端真实验证

对应 spec 成功标准最后一条。需要 worker 在跑。

1. 拿失败的 source `906e4e19`（subject `linear-algebra`）重新入队一次 ingest。
2. 确认 `job_events` 跑过 `agent:step ... called wiki.read` 之后**不再**出现那条 400 的 `agent:error`，planner 出 plan。
3. 确认 `llm_usage` 出现 `ingest:planner` + `gpt-6-astra` 的记账行（今天是 0 条——正因为它从没跑完过第二轮）。
4. 顺带确认 lint（openai 结构化，T1 的行为变化面）仍正常。

**注意**：本轮我直接读 `.env.local` 被 auto mode 分类器拦过。若入队/触发需要我带 key 直连，同样可能被拦——真被拦时我把命令写好，由你用 `!` 前缀跑，输出贴回来。

**独立可评审**：否（验证任务，不产出代码）。

---

## 提交边界

| # | 内容 | 标题 |
|---|---|---|
| C1 | 本 spec + 本 plan | `docs: providerOptions 默认收敛与 openai 无状态工具循环的 spec 与 plan` |
| C2 | T1 + T2 | `fix: providerOptions 默认收敛为 withProviderDefaults，openai 工具循环改无状态` |
| C3 | T3 + T4 | `fix: 其余调用点切入单一真实源，补 anthropic 纯文本零回归防线` |
| C4 | T5 | `docs: 同步 providerOptions 默认注入契约与 CHANGELOG` |

合并前派干净上下文子代理基于 `main..HEAD` diff + spec 独立评审；Critical / Important 修完才合，Minor 记回 spec。合并用 `--no-ff`，合并后在合并结果上重跑全量 `npm test`。
