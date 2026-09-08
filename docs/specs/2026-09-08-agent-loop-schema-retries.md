# Spec：agent-loop 结构化输出路径补 schemaRetries

- 日期：2026-09-08
- 触发：ingest job `ca2ccc92` 在 sectioned writer 的大纲阶段（`ingest:writer-outline`）以 `No object generated: could not parse the response.` 整单失败
- 关联：`docs/specs/2026-09-02-streaming-llm-calls.md`（流式聚合层）、`src/server/llm/provider-registry.ts::generateStructuredOutput`（已有 schemaRetries 循环）

---

## 一、现状与根因

### 直接原因（本轮实测）

模型（claude-sonnet-5，经 code.taluna.ai 代理）返回的不是结构化对象，而是被 ```` ```json ```` 围栏包住、字串内含未转义 ASCII 双引号（`把空间"拉伸"或"压缩"`）的文本。SDK 解析失败抛 `NoObjectGeneratedError`，`recoverStructuredOutput` 只能修「JSON 合法但容器被字串化」的形态，对语法错误无能为力，于是整个 ingest 失败。

对代理的探测结论（2026-09-08，curl 直发）：

| 模式 | 2026-07-07 | 2026-09-02 | 2026-09-08 |
|---|---|---|---|
| `output_format`（当前 `auto` 实际走的） | 可用 | 可用且 strict 校验生效（`48bb3d74`） | **静默丢弃**，返回散文 |
| `jsonTool` | 整单拒绝（`e3363400` 注释） | 未测 | 可用，但嵌套数组被字串化且内部引号未转义 |

代理两种模式各坏过一次，依赖其行为都是赌。

### 架构缺口（与代理无关，原生 Anthropic 下同样存在）

`agent-loop.ts::generateStructuredResult` 一次调用失败后只走 `recoverStructuredOutput`，**没有带错误反馈的重试**。而 `provider-registry.ts::generateStructuredOutput` 已有 `schemaRetries` 循环 + `schemaRetrySystemPrompt`，两条结构化路径行为不对称。

原生 Anthropic 下这条缝依然会被踩到：zod 比 JSON Schema 严的部分（`OutlineSchema` 的 `sections.min(3).max(8)`、标题唯一 `refine`）不受端上语法约束保护，模型返回 2 个 section 或重复标题时同样抛 `NoObjectGeneratedError`。

## 二、目的

让 agent-loop 结构化路径在解析/校验失败且恢复不了时，带着错误信息重试一次，而不是让一个小请求的偶发失败拖垮整个 ingest。

## 三、决策（Nick 拍板，2026-09-08）

1. **重试次数固定 1，所有结构化 skill 统一**，不加配置面。与 `lint-semantic` 的 `schemaRetries: 1` 一致。
2. **先恢复后重试；截断不重试。** 顺序：`recoverStructuredOutput` 能救就不花钱重试；救不回且是 `NoObjectGeneratedError` 才重试；`finishReason === 'length'` 直接抛出（预算不足重试必然再截）。网络类错误不在此层处理，仍交给 worker 的任务级重试。
3. **失败尝试的 token 计入预算与 Usage，步数不额外计。** 失败尝试的 in/out token 在失败当场 `chargeTokens` + `recordUsage`（不攒到最终结果，见评审 I-1）；随后过 `ctx.cancelled()` 与 `budget.assertWithin()` 闸门，闸门因此能看见这笔钱；步数仍算 1 步。
4. 错误反馈方式：复用并导出 provider-registry 的 `schemaRetrySystemPrompt`，把 zod issue / 解析错误追加到 system message。
5. 可观测性：重试前 emit `agent:step`（kind `structured-output-retry`，带 `detail` 与 attempt）。

## 四、范围外

- `generateCombinedResult`（带 tools 的结构化路径）已有自己的 3 次循环，不动。
- 切 `structuredOutputMode` 到 `jsonTool` 是纯代理适配，另议。
- `recoverStructuredOutput` 增强（剥围栏、修裸引号）不做：围栏形态已有测试覆盖能救，裸引号修复不可靠。

## 五、成功标准

- 单测：首次 `NoObjectGeneratedError`（不可恢复）→ 第二次 streamObject 被调用，system message 含 retry 段与错误 detail，返回第二次结果，`chargeTokens` 为两次之和，emit 了 `structured-output-retry`。
- 单测：两次都失败 → 抛出第二次的错误，streamObject 恰好调用 2 次。
- 单测：`finishReason: 'length'` → 不重试，streamObject 调用 1 次。
- 单测：可恢复的失败（既有两条用例）→ 不重试，streamObject 调用 1 次。
- 单测：非 `NoObjectGeneratedError`（普通 Error）→ 不重试。
- 全量 `npm test` 通过。

## 六、评审处置与验证（2026-09-08）

干净上下文子代理基于 `main..HEAD` diff + 本 spec 独立评审，结论「可合并」。逐条对照代码后处置：

| 级别 | 发现 | 处置 |
|---|---|---|
| Important I-1 | 失败 token 只在最终成功分支并入结果；重试后仍失败 / 被闸门挡住时不记账，且 `assertWithin` 看不到刚花的钱 | **采纳**：改为失败当场 `chargeFailedAttempt`（budget + Usage），闸门排在其后；补两条断言（调用序列 `[150, 30]`、最终失败仍记 150） |
| Minor M-1 | 测试对 `schemaRetrySystemPrompt` 用 mock，检出的是「调了并放在 messages[0]」，非真实文案 | 记录，不改：文案由 provider-registry 侧测试负责 |
| Minor M-2 | 依赖 `messages[0]` 为 system 的隐含约定 | 记录 + JSDoc 注明；当前唯一调用方 `buildMessages` 保证 |
| Minor M-3 | 最终失败的 `agent:error` 不带 attempts | 记录，不改：可按 runId 与 `structured-output-retry` 事件对齐 |
| Minor M-4 | CHANGELOG 与 spec 回填 | 已补 |

验证（worktree 本轮实跑）：
- `npx vitest run src/server/agents/runtime/__tests__/agent-loop.test.ts` → 30 passed
- `npx vitest run` → 363 files / 3286 tests passed
- `npx tsc --noEmit` → exit 0

## 七、遗留（另议）

- 代理适配：`code.taluna.ai` 现已丢弃 `output_format`，anthropic 路由是否切 `jsonTool`（嵌套容器会被字串化）需单独决策。
- 原生 Anthropic 下 zod 数量类约束不受端上保护，本次重试即为其防线；`auto` 依赖 SDK 模型 id 白名单，建议启动期打印实际结构化模式。
