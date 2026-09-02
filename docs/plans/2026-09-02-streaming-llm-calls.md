# Plan：非流式 LLM 调用点改流式（对应 spec 同名文件）

AI SDK 版本：`ai@^5.0.210`。开发在 worktree `chore/streaming-llm-calls` 进行；每任务一个独立 commit，可独立测试、独立评审、单点 revert。

## 任务拆分

### T1　聚合 helper + 行为锁定测试（新文件 `src/server/llm/stream-aggregate.ts`）

两个纯 helper，集中封装「流式后聚合」的 SDK 版本差异，5 个调用点共用：

- `collectStreamText(result: StreamTextResult): Promise<{ text, usage, totalUsage, providerMetadata }>`——消费 `fullStream`，遇 error part **显式 rethrow**、遇 abort part 派生 AbortError 抛出，结束后从 result 的 promise 字段取聚合值。
- `collectStreamObject(result: StreamObjectResult): Promise<{ object, usage, providerMetadata }>`——await `result.object`；确认其 reject 时抛出的 `NoObjectGeneratedError` 携带 `text`/`usage`（`recoverStructuredOutput` 依赖）。

**铁律 1**：先写失败测试——mock 流（含错误流、abort 流、正常流），断言 rethrow / 聚合值 / NoObjectGeneratedError.text 存在性，再实现。此任务锁定 SDK 流式错误语义，是后续所有任务的地基。

### T2　agent-loop 三路径切流式（`agents/runtime/agent-loop.ts`）

- `generateTextResult`：`generateText` → `streamText` + `collectStreamText`；保留 `stopWhen`/`experimental_repairToolCall`；`onToolCall` 事件时序如有变化以现有测试为准。
- `runCombinedAttempt`：同上，另保留 `prepareStep` 末步收窄与 finish 捕获（`synthesizeFinishTool` 的 execute 在流式工具循环中同样被驱动，需测试确认捕获时机）。
- `generateStructuredResult`：`generateObject` → `streamObject` + `collectStreamObject`；catch 分支的 `recoverStructuredOutput` 不改。

先为每条路径补「流式 mock 下契约不变」的失败测试，再切换。现有 `__tests__/agent-loop*` 全量须过。

### T3　provider-registry 两入口切流式（`llm/provider-registry.ts`）

- `generateStructuredOutput`：`generateObject` → `streamObject`；`schemaRetries` 循环、AbortController 合并、日志与 `recordCallUsage` 不变。
- `generateTextWithTools`：`generateText` → `streamText`；`shouldCancel` 轮询 abort、`onStepFinish`→`onToolCall` 回调、`AgentCancelled` 语义不变（流式下 onStepFinish 仍可用；不可用则由 collectStreamText 的 steps 驱动回调）。

现有 `__tests__/provider-registry-*`（toolcall/usage/cancel）全量须过。

### T4　真实验证 + 文档同步

- 跑全量 `npx vitest run`。
- 真实长生成验证：对 taluna anthropic 路由触发一次 >100s 的生成（最好直接跑一次完整 ingest/enrich），确认无 524；留验证输出。
- 同步 `src/server/llm/CLAUDE.md`、`src/server/agents/CLAUDE.md` 变更记录。

## 合并

`--no-ff` merge 到 main；合并前派干净上下文子代理按 commit 范围评审（只给 spec + diff）；合并后在合并结果上重跑全量验证。

## 风险与回退

- 每个调用点独立 commit，出问题单点 revert 即回到非流式。
- 最大不确定性在 T1（SDK 流式错误/finish 语义），故放最前并用测试钉死；T2/T3 只是机械替换 + 契约测试。
