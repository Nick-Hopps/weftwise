# Spec：全部非流式 LLM 调用点改为流式后聚合

日期：2026-09-02　状态：已获批（盘问结论）

## 背景与根因

enrich 阶段报 `Failed after 3 attempts. Last error: bad response status code 524`。

- 524 = 网关侧「等不到上游完整响应」超时（Cloudflare 定义的非标准码，taluna 的 one-api 网关链路透传），时限约 100s，**与客户端 `timeoutMs: 1200000` 无关**。
- enricher（`ingest:enricher` → claude-sonnet-5 @ code.taluna.ai，maxTokens 65536）走 agent-loop 组合路径的**非流式** `generateText`，整页生成远超网关时限 → 确定性 524。
- AI SDK 默认 `maxRetries: 2`（共 3 次尝试）把 524 视为可重试 → 三次全撞墙后抛出上述错误；`jobs/worker.ts::isRetryableError` 的 job 级重试同样救不了（非瞬时抖动）。
- 流式请求下网关持续收到字节，不触发该超时——这是对任何中转商都免疫的根治方案。

## 目的

所有可能长时间生成的 LLM 调用不再受中间网关的「完整响应超时」限制；对调用方的返回值契约、错误语义、遥测记账保持不变。

## 决策（盘问结论）

1. **改流式**（否决：切官方直连——计费不同且问题对其他中转场景仍潜伏；两者都做——不必要）。
2. **范围 = 全部非流式调用点**（lint/curate 同样走 taluna 长输出，不改迟早撞 524）：
   - `agents/runtime/agent-loop.ts`：`generateTextResult`（文本路径，writer v7）、`runCombinedAttempt`（组合路径，planner/enricher）、`generateStructuredResult`（`generateObject` 路径，verifier 系）。
   - `llm/provider-registry.ts`：`generateStructuredOutput`、`generateTextWithTools`。
   - 已是流式的 `streamTextResponse` / `streamTextWithTools` / `generateEmbeddings` 不动。
3. **直接替换**，不做并存开关：对外返回契约不变，只换底层 SDK 调用；逐调用点独立 commit，可单点 revert。

## 约束

- **返回值契约逐字段不变**：`GenerationResult`（output/inputTokens/outputTokens/cacheHitTokens）、`generateStructuredOutput` 返回 `T`、`generateTextWithTools` 返回 `{ text }`。
- **错误语义等价**：
  - `streamText` 的错误不能被静默吞掉（SDK 流式路径错误经 error part 传递），聚合处必须 rethrow，使上层 catch（`summarizeGenerationError`、schema 恢复、finish 重试、worker `isRetryableError`）行为不变。
    > **2026-09-10 修订**：本条「原样 rethrow」已收窄为「**Error 实例原样上抛，非 Error 载荷归一化成 Error 后上抛**」。此处「使上层 catch 行为不变」的前提是载荷为 Error，而 SDK 对 `part.error` 不做类型保证——裸对象/裸字符串会让上述三个 catch 同时失效。见 `docs/specs/2026-09-10-stream-error-normalization.md`。
  - `generateObject → streamObject` 后，`NoObjectGeneratedError` 仍须携带 `text`/`usage`（`recoverStructuredOutput` 与 `schemaRetries` 依赖它）。
- **工具循环特性保留**：`stopWhen: stepCountIs`、`prepareStep`（末步收窄 finish）、`experimental_repairToolCall`——`streamText` 均需等价接入。
- **timeoutMs 语义不变**：仍作为整次调用的总超时 abort（流式下网关不再抢先切断，20 分钟客户端上限继续兜底）。
- **usage/记账不变**：`recordUsage`、`cacheHitTokens`（providerMetadata）流式下取等价物（`totalUsage`/onFinish）。
- 取消（`shouldCancel` 轮询 abort、`AgentCancelled`）行为不变。

## 成功标准

1. 现有全量测试通过（agent-loop / provider-registry / 各 service 回归）。
2. 每个改造点有等价性单测：mock 流式 SDK，断言输出聚合、usage、错误 rethrow 与改造前契约一致；错误路径断言 `NoObjectGeneratedError.text` 可被恢复逻辑消费。
3. 真实验证：对 taluna anthropic 路由跑一次会超 100s 的长生成（或完整 enrich），不再出现 524。

## 验证留底（成功标准 3）

```
npx tsx --env-file=.env.local scripts/.tmp-verify-524.ts   # 一次性脚本，验证后已删
# generateTextWithTools('ingest:enricher', ...) → taluna claude-sonnet-5，要求 ≥8000 词长文
OK in 286.9s, output chars=66141    # exit 0；改造前 ~100s 必撞 524
```

## 评审处置（2026-09-02，干净上下文子代理，commit 范围 main..HEAD）

- **Critical #1（已修复）**：streamText 的 abort（timeout/取消）不产生 error part，而是 emit `{type:'abort'}` part 后正常 close，已完成 step 时 text/usage promise 会 resolve 半截结果——原 `drainFullStream` 会把 timeout 吞成截断的"成功"。修复：对 abort part 显式派生 AbortError 抛出（`stream-aggregate.ts`），并把 cancel 测试替身改为真实的 abort-part 语义 + 新增聚合层 abort 用例。
- **Important #2（已修复）**：随 #1 修正测试替身。
- **Important #3（已处置）**：真实验证输出留底至上方小节。
- **Minor #4（已修复）**：stream-stubs.helper 注释按真实 SDK promise 语义改写。
- **Minor #5（记录不改）**：各流式调用点未传 `onError`，SDK 默认对每次流错误额外 console.error 一遍，与既有日志重复；纯噪音无吞错风险，留待后续。
- **Minor #6（已修复）**：plan 中 collectStreamText 返回字段描述与实现对齐（不含 steps/toolCalls）。

## Minor / 已知风险

- `streamText` 各 promise 字段的 reject 行为随 SDK 版本有差异，聚合 helper 以消费 `fullStream` 并显式 rethrow error part 为准（plan 中先写失败测试锁定）。
- 诊断脚本 `scripts/check-llm-availability.ts` 的 `generateObject` 探测对 deepseek-v4-pro 因 `maxOutputTokens: 200` 偏小而误报（reasoning 吃预算），与本 spec 无关，不在本次范围。
