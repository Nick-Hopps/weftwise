# Verifier triage 输出预算耗尽与核查步骤降级

日期：2026-08-18
状态：设计定稿（盘问结论已沉淀进「目的 / 约束 / 成功标准」三节）

---

## 一、问题现状

采集（ingest）稳定卡在 verifier 阶段：planner / writer / enricher 全部跑完，最后一步核查抛
`AI_NoObjectGeneratedError: No object generated: the model did not return a response.`，
整个 job `failed`。近期 8 次 `agent:error` 事件**全部**来自 `ingest-verifier-triage`，其中 5 次
`finishReason: "length"`。

### 复现与定位

失败 job `4ffcd813-4d44-43eb-920d-7c217db72825` 的 `result_json`：

```
AI_NoObjectGeneratedError: No object generated: the model did not return a response.
  at generateStructuredResult (src/server/agents/runtime/agent-loop.ts:202)
  at runPageVerification (src/server/agents/runtime/verify-page.ts:41)   ← ① triage
usage: { inputTokens: 20972, outputTokens: 8192, totalTokens: 29164, reasoningTokens: 8192 }
finishReason: "length"
```

`outputTokens 8192 === reasoningTokens 8192` —— 输出预算被 reasoning **100% 吃光**，可见内容 0 token。

本轮用同一 route（`resolveTask('ingest:verifier-triage')`）、同一 skill（
`data/vault/.llm-wiki/skills/ingest-verifier-triage.md`，与 `examples/skills/` 逐字一致）、
真实页面直连复现：

| 页面 | maxOutputTokens | 结果 | usage |
|---|---|---|---|
| `cel-shading.md` | 8192（现配置） | FAIL `length`，`err.text === undefined` | out 8192 / reasoning 8192 |
| `gooch-shading.md` | 8192（现配置） | FAIL `length`，`err.text === undefined` | out 8192 / reasoning 8192 |
| `cel-shading.md` | 32768 | **OK**，产出 3 条 `doubtfulClaims` | out 13715 / **reasoning 13469** |
| `t3-character-development-pipeline.md` | 8192 | OK（思考量小的页面碰巧过关） | out 2485 / reasoning 2193 |

### 根因

`llm-config.json`（及已跟踪的 `llm-config.example.json`）把 `ingest:verifier-triage.maxTokens`
配成 **8192**。`maxOutputTokens` 对 reasoning 模型是「reasoning + 可见内容」的**合计**上限，
而 `deepseek-v4-flash` 在这个 skill 上的实测思考量是 2.2k ~ 13.5k：预算被思考吃光后一个内容
token 都吐不出来，AI SDK 拿到空响应即抛 `NoObjectGeneratedError`。

表现是「贴着天花板抖动」——页面越长越必挂，而不是偶发。旁证：同 profile 的 `ingest:verifier`
（pro）给了 65536，`ingest:verifier-apply` 给了 65536，唯独 triage 是 8192。

### 放大原因：核查失败会杀掉整个采集

`verify-page.ts` 为三种情形写了降级（未配 web 搜索 / triage 返回空 / 零证据），但
**triage 自身抛异常没有任何兜底**：

1. `agent-loop.ts:216` 的 `recoverStructuredOutput` 只认 `err.text`，本例 `text === undefined`
   → `return null` → 原样上抛；
2. `provider-registry.ts::generateStructuredOutput` 上的 `schemaRetries` 只服务通用 LLM 路径，
   **不覆盖 agent 路径**；
3. orchestrator 的 fanout 是刻意的 fail-fast，任一页抛错即中止整个 job。

于是一次可降级的「核查」失败，废掉了已经全部产出的写页成果——写页 checkpoint 虽保住了，但
job 判定为 `failed`，用户看到的是采集失败。

---

## 二、目的

1. 让 `ingest:verifier-triage` 的输出预算足以容纳 reasoning 模型的实际思考量，消除根因。
2. 让「核查」在任何失败下都不再杀掉整个采集——核查是可降级步骤，写页成果必须能入库。

## 三、约束

- **只动 triage 的路由预算**，不改 `defaults.maxTokens`，不给 task-router 加「reasoning 模型
  最小预算」之类的通用保护——那会影响全部 task 的行为，超出本次范围。
- **不改 `agent-loop.ts` 的结构化输出公共路径**（盘问决策）。`finishReason === 'length'` 的提额
  重试是 planner / writer / enricher / reenrich / reshape 全部 skill 的公共通道，为一个已定位的
  配置问题改公共通道属于扩大风险面。
- **不改 orchestrator 的 fanout fail-fast 语义**。降级只发生在 `verify-page.ts` 内部：核查这一步
  在业务上可降级，「写页失败」不可降级，两者不能混为一谈。
- `llm-config.json` 不被 git 跟踪，**必须同步改 `llm-config.example.json`**，否则新环境照抄同一个坑。
- 降级路径不得偷偷改写页面内容：passthrough 必须逐字返回上一阶段的 `content`。

## 四、成功标准

1. `ingest:verifier-triage.maxTokens` ≥ 32768，且 `llm-config.example.json` 与之一致，有测试锁住；
   **未跟踪的实跑 `llm-config.json` 同步改**——测试锁的是 example，全绿不代表环境正确。
2. triage 抛错时按 **自检 → passthrough** 三级降级（盘问决策）：
   - triage 抛错 → 跑既有自检 skill `ingest-verifier`；
   - 自检也抛错 → 原样通过（passthrough）+ `ingest:warn`；
   - 两级都发 `ingest:warn`，让「这页没被核查」在 job 事件与 UI 里可见，而不是静默通过。
   - **三处「转自检」（未配 web 搜索 / 零证据 / triage 抛错）经同一个 `selfCheckOrPassthrough`
     收口**：自检 skill 与 triage 同样会撞输出预算天花板，任一处让它裸奔，目的 2 就不成立。
3. **控制流异常穿透所有降级**：`AgentCancelled`（取消不是失败）与 `BudgetExceededError`
   （job 级预算击穿必须中断全程，判据同 `orchestrator.ts` 的 chunk-summarizer 降级）。
   兜成 passthrough 会让被中止 / 已击穿预算的 job 带着一堆未核查页报 `completed`。
4. `page.content` 缺失时**抛原异常而非 passthrough**：`ctx.pending` 按 path last-write-wins，
   空 content 会在吞掉原始异常的同时静默覆盖 enricher 已产出的整页。
5. **apply 阶段不在降级范围内**，且有测试锁住——它已拿到证据，静默 passthrough 会丢掉已付费的核查结果。
6. 单测覆盖：triage 抛错 → 自检；triage + 自检都抛错 → passthrough 且内容逐字未变；零证据 → 自检
   抛错 → passthrough；未配置 → 自检抛错 → passthrough；`AgentCancelled` / `BudgetExceededError`
   两层都原样上抛；apply 抛错原样上抛；`content` 缺失抛原异常。
7. 真实采集在 verifier 阶段跑通（本地真实验收，非 mock）。**验收证据必须证明走的是 triage 正路**：
   事件流中没有 `Verifier triage failed …`，并附 triage 的 `usage`（out / reasoning）——
   降级机制天然会把「triage 仍然挂」渲染成 job `completed`，只看状态就是误报成功。

## 五、本次刻意不做

- **agent-loop 的 length 提额重试**（见约束）。已知遗留：其它 skill 若撞输出天花板仍会整 job 失败。
- **token 漏账**：`runAgentLoop` 抛错时已消耗的 token（本例 8192 out）既不进 `ctx.budget` 也不进
  `recordUsage`。`NoObjectGeneratedError` 其实带 `usage`，可以补记，但这是既有行为，与本次根因无关。
- **给全部 reasoning 模型任务体检**：`defaults.maxTokens` 同样是 8192，未配 `maxTokens` 的 task
  会继承它，理论上有同类风险。本次只修实际出错的 triage。

---

## 六、评审处置

合并前派干净上下文子代理基于 `7fd3017a..HEAD` 独立评审（只给 spec + diff）。逐条对照代码库验证后：

| 档位 | 意见 | 处置 |
|---|---|---|
| Critical | 实跑的未跟踪 `llm-config.json` 仍是 8192，且降级链会把「triage 仍然挂」渲染成 job `completed`，第一次验收就正对着这个误报 | **采纳**。写进成功标准 1 与 7：改实跑配置 + 验收证据必须证明走 triage 正路 |
| Important | `BudgetExceededError` 被降级吞掉，job 级预算失去中止语义 | **采纳**。前提已核实：`orchestrator.ts` 的 chunk-summarizer 降级就是这个判据，`budget.ts` 只 import types 不成环。抽 `isControlFlowError` 统一判定 + 2 条单测 |
| Important | 测试挡不住「apply 被顺手包进 try」的回归 | **采纳**。补「apply 抛错原样上抛」单测（行为原本就对，只是没被锁住） |
| Important | 目的 2 只做到 triage 一条路径，「未配置」与「零证据」两处自检仍裸奔 | **采纳**。抽 `selfCheckOrPassthrough` 收口三处，顺带消除重复 |
| Important | 模块文档 `src/server/agents/CLAUDE.md` 的降级矩阵过期 | **采纳**。更新两处矩阵 |
| Minor | 合成 result 的 `runId: randomUUID()` 无消费方，注释「保持事件可追踪」不成立 | **采纳**。改字面量 `'passthrough-unverified'`（同 `orchestrator.ts` 的 `'cached-page'` 先例），顺带去掉 `node:crypto` 导入 |
| Minor | 错误路径上 `page.content` 缺失会静默提交空页 | **采纳**。加守卫，写进成功标准 4 |
| Minor | 同类风险点已扫过（`task-router.ts::DEFAULT_MAX_TOKENS`、`llm/CLAUDE.md` 示例均已在第五节排除） | 记录，无需改动 |
| FYI | `npx tsc --noEmit` 红在 `src/server/services/__tests__/reenrich-service.test.ts:140`（TS2345） | **既有问题，非本次引入**。已在基线 `7fd3017a` 上 `git stash` 后复跑确认同样报错，本次不修（不在 diff 内） |
