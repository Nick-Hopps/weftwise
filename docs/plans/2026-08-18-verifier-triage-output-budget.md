# 实现计划：Verifier triage 输出预算与核查降级

日期：2026-08-18
设计稿：`docs/specs/2026-08-18-verifier-triage-output-budget.md`

每个任务独立可测试/可评审，完成一个提交一次。

---

## T1 提高 triage 输出预算

**落点**：`llm-config.example.json`（已跟踪）+ 本地 `llm-config.json`（未跟踪，需手改）
+ `src/server/llm/__tests__/config-example.test.ts`（加断言）

**改动**：`tasks['ingest:verifier-triage'].maxTokens`：`8192` → `32768`。

取 32768 的依据：实测该 skill 的 reasoning 用量 2.2k ~ 13.5k（`cel-shading.md` 一页就要 13469），
32768 留出约 2.4x 余量；且与同 pipeline 的 `ingest:verifier` / `ingest:verifier-apply`（65536）
量级一致，不引入新的“特例小预算”。不取 65536 是因为 triage 的产出是一份短 claim 列表，
预算只需覆盖思考量，不需要覆盖长正文。

**测试**：在 `config-example.test.ts` 新增一条，锁住「结构化输出的 triage 预算不得回落到
reasoning 模型吃不下的量级」：

```ts
it('ingest:verifier-triage 的输出预算能容纳 reasoning 模型的思考量', () => {
  // maxOutputTokens 对 reasoning 模型是 reasoning + 内容的合计上限。
  // 实测 deepseek-v4-flash 在该 skill 上思考量 2.2k~13.5k，8192 会被思考吃光、
  // 可见内容 0 token → generateObject 抛 NoObjectGeneratedError（见 2026-08-18 spec）。
  expect(example.tasks['ingest:verifier-triage'].maxTokens).toBeGreaterThanOrEqual(32768);
});
```

刻意只锁 triage 一条、不写成遍历全 task 的通用规则：哪些 task 跑 reasoning 模型是用户配置
决定的，测试无从判断，写成通用规则会变成误报源。

**验证**：`npx vitest run src/server/llm/__tests__/config-example.test.ts`。

---

## T2 triage 失败的三级降级

**落点**：`src/server/agents/runtime/verify-page.ts`
+ `src/server/agents/runtime/__tests__/verify-page.test.ts`

**先写失败测试**（铁律 1），三条：

1. `triage 抛错 → 降级自检 skill`：第一次 `runAgentLoop` reject，第二次 resolve；
   断言调用 2 次、第二次 `skill.id === 'ingest-verifier'`、`emit` 收到 `ingest:warn`。
2. `triage + 自检都抛错 → passthrough`：两次都 reject；断言不再有第三次调用、返回
   `output.content` **逐字等于**入参 `content`、`output.action` 按 `existingPages` 判定、
   `emit` 收到两次 `ingest:warn`。
3. `AgentCancelled 穿透`：triage reject `new AgentCancelled()`；断言 `runPageVerification`
   原样 reject（不降级、不 passthrough）。

**实现**：在 `runPageVerification` 里把 triage 调用包一层：

```
try { triage } catch (err) {
  if (err instanceof AgentCancelled) throw err;   // 取消不是失败
  emit ingest:warn（triage 失败，转自检）
  try { return await 自检 skill } catch (err2) {
    if (err2 instanceof AgentCancelled) throw err2;
    emit ingest:warn（自检也失败，原样通过）
    return passthrough
  }
}
```

约束落地要点：

- 降级只包 **triage 这一次调用**，不把 `apply` 阶段一并纳入 try —— apply 失败仍应上抛，
  它已经拿到证据、是真正的写页产出环节，静默 passthrough 会丢掉核查结果。
- passthrough 复用既有 `passthroughEntry(page)`，保证与「triage 返回空」路径同一份逐字语义。
- 降级返回的 `AgentRunResult` 需要一个合成的 `runId` / 零 token 计数（triage 抛错时拿不到
  usage，见 spec「刻意不做」）。用 `randomUUID()` 而非假 id，保持事件可追踪。
- `AgentCancelled` 从 `./errors` 导入（`agent-loop.ts` 也是从那里 re-export 的，避免绕回
  agent-loop 造成循环依赖）。

**验证**：`npx vitest run src/server/agents/runtime/__tests__/verify-page.test.ts`。

---

## T3 合并后真实验收

在合并结果上：

1. 全量 `npx vitest run`；
2. 真实采集一次（worker + 一个真实 URL 源），确认 verifier 阶段跑通、job `completed`；
3. 把真实命令 / 输出 / 退出码回填到 spec 或本 plan 末尾。
