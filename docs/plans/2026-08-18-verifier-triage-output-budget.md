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

### 结论：verifier 阶段已在真实 worker 下跑通

**① 全量测试（合并结果 `f12ee5e2` 上）**

```
$ npx vitest run
 Test Files  337 passed (337)
      Tests  3056 passed (3056)
```

**② 实跑配置**：`llm-config.json`（未跟踪）的 `ingest:verifier-triage.maxTokens` 已同步改为 32768。

**③ 环境坑（先踩后填）**：第一次验收连挂两次，事件流里 triage 照旧报
`No object generated`，且**没有**新加的降级 warn。原因是 `ps` 查出**两个 worker 在抢任务**——
13:06 由 `npm run dev:all` 起的旧进程（PID 8139）持有改动前的代码与缓存的 8192 配置，我 15:39
起的新 worker（PID 48964）只是第二个消费者。**worker 是长驻进程，改配置或改 runtime 代码后必须重启
`dev:all`，否则验收跑的是旧代码**——而这次「降级 warn 缺席」正是判定「跑的不是新代码」的指纹。
重启后（PID 33239，16:25:07）只剩一个 worker，验收才有意义。

**④ 真实验收（re-enrich `cel-shading`，job `e955651e`）**

选 re-enrich 而不是 ingest：它走的是**同一个** `kind:'verify'` step → 同一个
`runPageVerification`，但跳过 planner/writer，第三方代理的暴露面小一半。选 `cel-shading` 是因为
它正是此前 triage 稳定挂掉的页面之一。

```
2026-08-18T08:46:58.527Z agent:run-started    | Ingest Verifier Triage started: cel-shading
2026-08-18T08:48:54.798Z agent:run-completed  | Ingest Verifier Triage completed  {tokensUsed:24744}
2026-08-18T08:48:54.798Z agent:step           | Ingest Verifier Triage produced final output {in:10112, out:14632}
2026-08-18T08:48:57.280Z agent:run-started    | Ingest Verifier Apply started: cel-shading
2026-08-18T08:52:32.964Z agent:run-completed  | Ingest Verifier Apply completed   {tokensUsed:15027}
2026-08-18T08:52:32.971Z ingest:verify        | Verified cel-shading {flagged:2, searched:2, corrected:2}
2026-08-18T08:52:33.164Z ingest:committing    | Committed 1 pages
2026-08-18T08:52:33.169Z job:completed        | Job completed successfully
```

job `completed`，vault commit `c108e5a7`（`cel-shading.md` +35 −9）。核查实际改对了东西：把
「《小美人鱼》是最后一部**主要依赖**手绘赛璐珞的长片」修正为「最后一部**使用**传统手绘赛璐珞片
制作的长片」，并补上该片已有少数镜头用三维线框建模再转描上赛璐珞的过渡事实。

**满足成功标准 7 的两条判据**：

- `out:14632` **> 旧上限 8192** —— 正是被卡死的量级，32768 下正常完成；
- 事件流中**没有** `Verifier triage failed … falling back to self-check` —— 走的是 triage 正路，
  不是降级兜底。（这正是评审 Critical 指出的误报检测手段：只看 job `completed` 无法区分两者。）

### ⑤ 完整 ingest 全链路：原始故障 job 12 天来首次跑完

重试原始故障 job `4ffcd813`。**第一次（attempt 12）撞第三方代理限流**，在 planner 阶段 20 秒内失败
（`您已达到请求频率限制` —— 紧接 re-enrich 之后跑，把 `code.taluna.ai` 的额度打满了）；等 10 分钟
后重试（attempt 13）**全链路跑通**：

```
2026-08-18T09:04:45.386Z ingest:start        | Ingest started for subject game-development
2026-08-18T09:06:06.709Z agent:run-completed | Ingest Planner completed
2026-08-18T09:08:48.811Z agent:run-completed | Ingest Writer completed: tessellation-shaders-terrain
2026-08-18T09:11:30.089Z agent:run-completed | Ingest Enricher completed: tessellation-shaders-terrain
2026-08-18T09:11:30.139Z agent:run-started   | Ingest Verifier Triage started: tessellation-shaders-terrain
2026-08-18T09:12:45.818Z agent:run-completed | Ingest Verifier Triage completed
2026-08-18T09:12:45.818Z agent:step          | Ingest Verifier Triage produced final output {in:20964, out:10177}
2026-08-18T09:12:46.091Z ingest:committing   | Committed 3 pages
2026-08-18T09:12:46.092Z job:completed       | Job completed successfully
```

`{"status":"completed","attempt":13}`，vault commit `69cf216f`，
`pagesCreated:["tessellation-shaders-terrain"]`、`pagesUpdated:["index","log"]`。

**判据同上且再次成立**：`out:10177` **> 旧上限 8192**（旧配置下这一步必挂，此前 7 次就是这么挂的），
事件流中**没有**降级 warn。triage 完成后直接 `committing`、没有 apply/`ingest:verify` 事件，是
「triage 判定无存疑断言 → 直接 passthrough」这条**既有正常路径**（该分支刻意不发事件），不是降级。

至此两条真实链路都跑通：re-enrich 覆盖「triage 有产出 → 搜索 → apply → 改对内容」，
完整 ingest 覆盖「planner → writer → enricher → triage → commit」。上游阶段（planner
`claude-opus-4-8`、writer/enricher `claude-sonnet-5`）经 `code.taluna.ai` 的 502 / TLS 断连 / 限流
是这套环境的既有噪声，与本次改动无关——重试即可。

**旁证（该 job 的完整重试史，11 次）**：**7 次精确挂在 `Ingest Verifier Triage`**
（08-12 ×3、08-13 ×2、08-17 ×2、08-18 ×1），全部是 `No object generated`；其余 4 次挂在
planner/writer 的 502 / TLS 断连 / 限流。「稳定挂在 triage」与「上游偶发网络故障」是两类互不相干的
失败，本次只修前者。
