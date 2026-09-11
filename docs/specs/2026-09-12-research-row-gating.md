# Spec：已进入研究的主题不再能重复触发

日期：2026-09-12
状态：实现完成，评审已全部处置

## 触发

Nick：「已经进入研究的主题按钮应该不可用，显示正在 ingest，现在按钮触发 ingest 后还可以继续点击。」

场景是 Health 页 finding 行的「研究主题」按钮。

## 根因

一次研究处置横跨三段 job，而行内门控只认与动作同名的 job type：

| 阶段 | job type | 是否带 `remediationContext` |
|------|----------|------------------------------|
| 检索 | `research` | 有（`/api/research` 写入） |
| 取文 | `research-import` coordinator | **原先没有** |
| 采集（不勾联网） | `ingest`（prompt source） | 有（`/api/ingest` 写入） |
| 采集（勾联网） | `ingest`（多源） | **原先没有** |

`remediation-ui.ts::JOB_TYPE_BY_ACTION` 把 `research` 唯一映射到 `type='research'`，于是后两段在途时
`coveredFindingIds` / `findFindingJob` 双双落空：按钮不禁用、行内 Stop 也拿不到 jobId。
`POST /api/research` 没有任何去重，重复点击等于凭空多出一个 run、一轮 web search 与一次重复采集。
取文窗口尤其久（逐篇联网抓取解析），是最容易踩中的那一段。

## 决策

- **呈现方式**（Nick 选）：研究在途时该按钮**原位切成 Stop**，与 fix / curate 在途时的现有惯例一致、可取消；
  不采用「灰掉 + 正在 ingest 文案」，那样与其它动作不一致且没法取消。
- **判据来源**：继续「由服务端在途 job 派生」，不在客户端记账。动作到 job type 由一对一改为一对多，
  `remediationContext.action` 仍是唯一判据（因此与 `re-ingest` 不串味）。
- **上下文继承**：后续 job（取文 coordinator ×3 个创建点、采集 ingest job）继承发起 research job 的
  `remediationContext`；topic 发起的 run 没有 context，不凭空捏造。

## 改动

- `src/components/health/remediation-ui.ts`：`JOB_TYPES_BY_ACTION`，`research → ['research', 'research-import', 'ingest']`。
- `src/server/db/repos/research-provenance-repo.ts`：`spreadRemediationContext` / `readJobRemediationContext`，
  在 approve / refetch / retry-import 三处 coordinator 与多源 ingest job 上继承。
- `src/server/services/research-import-service.ts`：`OPTIONAL_PARAM_KEYS` 放行 `remediationContext`
  ——coordinator 参数是**严格白名单**，不放行会让 findings 发起的取文当场抛 `unknown field`。
- `src/server/services/remediation-status.ts`：run 额外按 delivery 的 `ingestJobId` 建索引；
  `runId` 改为只要读到 run 就透出；research context 的 ingest job 在**没有 run** 时（＝提示词采集）改按
  `promptIngestOutcome` 结算写入结果，不再掉进只认 `candidates` 的 `researchOutcome`。
- `src/components/health/health-view.tsx`：`cancelHealthAction` 对**没有 SSE 观察头**的目标，在 active jobs
  落地后自清 cancelling。

## 评审处置（干净上下文子代理，基于 commit 范围与 diff）

| 档 | 结论 | 处置 |
|----|------|------|
| Critical 1 | 取文阶段（`research-import` coordinator）完全没被门控，同一条 finding 仍能重复进入研究 | **采纳并修复**。核实属实；同时发现评审建议若直接照做会踩严格白名单，故一并放行 `remediationContext` |
| Important 2 | 行内 Stop 后 `cancelling` 永不清，下一个在途 job 的 Stop 渲染成 loading+disabled | **采纳并修复**。核实属实，且为既有缺陷（逐条 research job 的 Stop 早就这样），本次让它更易触发 |
| Important 3 | 不勾联网那条路采集**成功**后，行内被判成 `failed`（`researchOutcome` 读 ingest 结果没有 `candidates`） | **采纳并修复**。核实属实，为既有缺陷。口径由 Nick 定：**采集写出了页（新建或更新）→ `fixed`**，与 `re-ingest` 同档证据标准（两者都没有独立验证）；零产出或结果损坏 → `failed` 且**留在列表**可重试，不当作已处理 |
| Minor 4 | 新 helper 插在 `enqueueResearchIngestAtomic` 的 JSDoc 与函数体之间 | **采纳并修复**（确为本次引入） |
| Minor 5 | `readResearchRuns` 只从 `type='research'` 的 job 收 runId，而 `listRecent` 取最近 200 条；research job 比它的 ingest job 更老，极忙的 subject 里可能先出窗，反查索引静默失效 | **记录不修**：概率低且属既有窗口语义；若日后出现「采集成功仍判失败」，先查这里 |
| Minor 6 | 采集 job 终态后左侧状态文案短暂停在 Queued（这类 job 没有观察头，快照靠 5 秒轮询） | **记录不修**：既有行为 |
| Minor 7 | 工具栏批量「研究 (N)」仍把被在途 job 覆盖的 finding 计入，可绕开逐条门控 | **记录不修**：既有行为，与本次同源，值得日后单独处理 |
| Minor 8 | 从行内 Stop 掉采集 job 的收敛结果 | 评审已核：无不可恢复中间态（job failed → reconcile → delivery failed → run failed 可重试）。副作用是取文阶段已落库的 source 行不回滚，下次体检会变成 orphan-source——与从任务面板取消完全一致，只是入口变多 |

评审另行核过且无需改动：`context.action` 作为唯一判据成立；新增 `remediationContext` 对
`ingest-service`（宽松解析）、`source-reingest` 去重（走 `$.sourceId` 表达式索引）、jobs 面板均无影响；
`recoverableFromActiveJob` 保持不动不会污染工具栏批量态与 SSE 观察头。

## 验证

本轮跑出：`npx vitest run` → 369 files / 3408 tests 全通过，退出码 0；`npx tsc --noEmit` → 0；`npm run lint` → 0。

复现测试（先失败后通过，均在基线 `d26bfe78` 上确认会失败）：

- `remediation-ui.test.ts`：research context 的 `ingest` / `research-import` job 归到 research，且不与 re-ingest 串味。
- `health-view-brief.test.tsx`：采集在途时行内渲染 Stop 而非可点的「研究主题」；行内 Stop 后下一个在途 job 的 Stop 仍可点。
- `research-import-service.test.ts`：coordinator 与多源 ingest job 继承 context 且 handler 仍接受该参数形状；
  topic 发起不捏造；research job 的 context 损坏时下游不带该字段。
- `remediation-status.test.ts`：多源 ingest job 成为最新 context job 时状态仍按 run 派生，不退化成 failed；
  提示词采集有产出 → fixed 并移除、零产出/损坏 → failed 留列表。

未做真实环境走查（需要真实 web search 与 LLM 采集）。
