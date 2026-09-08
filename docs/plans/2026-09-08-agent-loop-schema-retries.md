# Plan：agent-loop 结构化输出路径补 schemaRetries

Spec：`docs/specs/2026-09-08-agent-loop-schema-retries.md`

## T1 导出 schemaRetrySystemPrompt
- `provider-registry.ts` 的 `schemaRetrySystemPrompt` 加 `export`；不改行为。
- 验证：既有 provider-registry 测试通过。

## T2 失败测试
- `agent-loop.test.ts`：'ai' mock 增加可实例化的 `NoObjectGeneratedError` 替身（`isInstance` 走 instanceof）；provider-registry mock 增加 `schemaRetrySystemPrompt`。
- 新增 describe「structured output schema retry」，覆盖 spec 五条成功标准（重试成功 / 两次失败 / 截断不重试 / 可恢复不重试 / 非 NoObjectGeneratedError 不重试）。
- 验证：新用例红。

## T3 实现
- `generateStructuredResult` 改为最多 2 次尝试的循环：
  - 每次尝试 catch → 先 `recoverStructuredOutput`，成功即返回（token 加上前次失败的）。
  - 不可恢复：非 `NoObjectGeneratedError.isInstance` / `finishReason === 'length'` / 已是最后一次 → 抛出。
  - 否则累加失败 usage，`ctx.cancelled()` → `AgentCancelled`，`ctx.budget.assertWithin()`，emit `structured-output-retry`，用 `schemaRetrySystemPrompt(skill.systemPrompt, summary.detail)` 替换 messages[0]，继续。
- 验证：T2 用例绿，agent-loop 全文件绿。

## T4 全量验证 + 文档
- `npm test`、`npx tsc --noEmit`。
- AGENTS.md 若有结构化输出恢复的描述，同步一句「agent-loop 结构化路径失败后先恢复、再带错误反馈重试 1 次」。
