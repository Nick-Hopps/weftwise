# Plan：流式 error part 的非 Error 载荷归一化

- 对应 spec：`docs/specs/2026-09-10-stream-error-normalization.md`
- 分支：`fix/stream-error-normalization`（基线 `adfbd8c6`）

---

## 任务排序的理由

spec 的成功标准里，「真实复现」依赖那个 OpenAI 兼容网关仍处于「接连接、不返字节」的故障态——这是稀缺资源，恢复后同一路径难以复现。但复现要看到的东西（`part.error` 的真实结构）恰恰是现在的代码丢弃掉的。

解法是把**取证**和**端到端验证**拆成两件事：T1 用一次性脚本直接消费 `fullStream` 打印原始载荷，不依赖任何生产改动，因此可以立刻抢在网关恢复前做完；T4 的端到端验证再回来验完整链路。这样既不违反铁律 1（T2 仍是先写失败测试再写生产代码），也不赌网关的存活时间。

---

## T1：取证——捕获网关 error part 的真实载荷

**动机**：spec 决策 2 的字段探测名单（`error.message` / `message` / `error`）目前是推测。真实字段名决定实现，也决定 T2 的测试夹具是否有意义。

**做法**：`scripts/`（或 scratchpad，不入库）写一次性 tsx 脚本，用 `openai` profile + `gpt-5.6-terra` 发一个最小 `streamObject` 请求，`for await` 消费 `fullStream`，对每个 part 打印 `type` 以及 `part.error` 的 `typeof` / 构造函数名 / `Object.keys` / `JSON.stringify` 全文。

**注意**：本轮我直接发 curl 被 auto mode 分类器拦了（带 API key 打裸 IP）。脚本大概率同样会被拦——真被拦时脚本我写好，由你用 `! npx tsx scripts/probe-stream-error.ts` 跑，输出贴回来。

**产出**：真实载荷形态记入 spec 第一节（补一张表）。**若字段名与推测不符，先回头改 spec 决策 2 再进 T2。**

**独立可评审**：是（纯脚本 + spec 增补，无生产代码）。

---

## T2：归一化核心

**先写失败测试**（`src/server/llm/__tests__/stream-aggregate.test.ts`），对应 spec 成功标准前五条：

1. 裸对象 error part → 抛出物是 `Error`，`message` 含主文案与序列化片段，`cause` 是原载荷
2. 状态码只在 `code` / `statusCode` → `message` 含该状态码，且 `isRetryableError` 对其返回 `true`（跨模块断言，锁住决策 2 的那条约束）
3. 敏感字段名 → message 中值为 `***`，`cause` 中保持原值
4. 超长载荷 → 序列化片段截断至 500 字符
5. `Error` 实例 error part → 仍 `toBe` 原对象（现有 `:144` 断言，收窄后不变）

**再实现**（`src/server/llm/stream-aggregate.ts`）：`drainFullStream` 内对非 `Error` 的 `part.error` 调用新的归一化函数。函数放同文件还是 `generation-error.ts`，实现时按依赖方向定——`isRetryableError` 的断言要跨模块，别造成循环引用。

序列化要用 safe stringify：循环引用会让 `JSON.stringify` 抛错，在错误处理路径上抛二次错误是最坏的形态。

**验证**：`npm test -- stream-aggregate`，随后全量 `npm test`。

**独立可评审**：是。

---

## T3：契约文档同步

spec 决策 1 明确修订了 `2026-09-02-streaming-llm-calls.md` 定下的「error part 必 rethrow」。三处要改：

- `stream-aggregate.ts` 顶部块注释：改为「Error 原样上抛，非 Error 归一化后上抛」，并写明**为什么**（`worker.ts:114` 与 `summarizeGenerationError` 都以 Error 为前提）
- `src/server/llm/CLAUDE.md` 的变更表加一行（2026-09-10）
- `docs/specs/2026-09-02-streaming-llm-calls.md` 加一行指路到本 spec，避免读到旧契约的人被误导

**独立可评审**：是（纯文档）。

---

## T4：端到端真实复现

1. `llm-config.json` 的 `tasks.lint` 临时指回 `openai` / `gpt-5.6-terra`
2. 重启 worker（`config-loader.ts:14` 进程内缓存）
3. 对 `linear-algebra` 触发一次 lint
4. 查 `job_events`：`lint:semantic:error` 的 message 含网关真实错误文本、`data_json` 非空；查 `jobs.attempt_count` 达到 3
5. **切回 `anthropic` / `claude-sonnet-5` 并再次重启 worker**，跑一次 lint 确认体检恢复正常

**前置**：网关仍处故障态。若已恢复，此任务降级为「记录未能复现」写进 spec，不阻塞合并——T2 的单测已覆盖契约，只是少了真实载荷的佐证。

**独立可评审**：是（无代码改动，产出是验证记录）。

---

## T5：收口

- `CHANGELOG.md` 记一条
- 派干净上下文子代理，只给本 spec + `adfbd8c6..HEAD` 的 diff 做独立评审
- Critical / Important 修完再合；Minor 记进 spec 第六节
- 合并用 `--no-ff`，合并后在合并结果上重跑全量 `npm test`

---

## 提交边界

| 提交 | 内容 |
|---|---|
| 1 | `docs: 流式 error part 归一化的 spec 与 plan`（含 T1 取证结论） |
| 2 | `fix: 流式 error part 的非 Error 载荷归一化后上抛`（T2，测试与实现同提交） |
| 3 | `docs: 同步流式聚合层错误上抛契约与 CHANGELOG`（T3 + T5 的 CHANGELOG） |

T4 无代码产出，其验证记录并入提交 3。
