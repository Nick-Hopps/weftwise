# Spec：Lint verification 模式退役

日期：2026-09-11
状态：已定稿（Nick 已确认删除，并定下两处行为口径）

## 背景

Health 的 lint 一度有两种模式：

- `discovery`：手动 Run check，确定性扫描 + 开放式语义发现（LLM）。
- `verification`：Fix/Curate 完成后的自动闭环，由 `lint-verification.ts` 校验 `baselineLintJobId + remediationJobId` 的 subject / 终态 / `RemediationContext` 关联，只重跑确定性检查，语义侧仅保留基线中尚未被确认 `fixed` 的 finding，不调语义模型。

引入动机（`464dd527`，2026-07-15 上午）是真问题：零写入的 Curate 之后若做开放式复检，同一 vault 的语义 findings 会随模型漂移越查越多。

**当天晚上（`169cffd7`）这个问题被更彻底地解掉**：fix/curate 任务内的 `verifyJobPostconditions` 已产出逐 finding 的 `perFindingOutcomes`，`remediation-status.ts` 在 `GET /api/lint/latest` 读快照时直接投影——baseline 之后验证为 `fixed` 的 finding 就地隐藏并重算 severity，`failed`/`skipped`/`residual` 保留可重试。于是修后**连轻量 lint job 都不必跑**，前端的 baseline 透传与 verification rerun 队列被一并删除，`/api/lint` 的 verification 入口以「旧客户端兼容」为由留了下来。

## 现状与评价结论

**verification 是零调用方的死路径**（2026-09-11 复核）：

- 前端 `health-view.tsx:438` 只发 `{ subjectId }` 或 `{ allSubjects: true }`；`runLint()` 的自动触发点只剩 re-ingest 完成（:566）与删除来源（:1638），Fix/Curate 完成后不入队 lint。
- 全仓搜 `baselineLintJobId`，生产消费方为零，仅存于 `/api/lint` 路由、`lint-verification.ts`、`lint-service.ts` 的分支与三份测试中。
- 后端也无其它 lint 入队点（`queue.enqueue('lint', ...)` 只在 `/api/lint` 路由内）。

**「旧客户端兼容」这个存活理由不成立**：weftwise 是单用户本地部署，Web 与 API 同一次发布，不存在可独立升级的旧客户端。

**保留的代价是真的**：有测试保护的死路径会让人误以为修后闭环仍走 lint（`src/server/services/CLAUDE.md:216` 已经据此写错），并在改 finding identity、`RemediationContext` 或 lint 编排时持续付回归与维护税。

## 决策记录

- **整体删除**（Nick 确认）：verification 模式全链路移除；修后判定继续由 postcondition 投影负责。
- **不为废弃字段做特判**（Nick 确认）：`/api/lint` 连校验一起删干净，route 里不再出现 `verification` 字样；未知字段自然被忽略，不返回 400、不留兼容注释。
- **`mode` 字段一并删除**（Nick 确认）：`/api/lint` 响应与 lint job result 都不再带 `mode`。只剩一种模式时它是噪声，且会暗示还存在第二种模式——正是这次要清的误导。历史 job 的 `resultJson` 里残留的 `mode` 无消费方，`lint-latest` 只读 `findings`，不受影响。

## 移除清单

**API 层**
- `src/app/api/lint/route.ts`：`readVerification()`、verification 分支（含 all-subjects 禁止分支与 `LintVerificationError` → 409 映射）、响应中的 `mode`、相关 import 与注释。
- `src/app/api/lint/__tests__/route.test.ts`：verification 相关用例与 `vi.mock('@/server/services/lint-verification')`；保留 discovery / all-subjects 用例并去掉 `mode` 断言。

**Service 层**
- `src/server/services/lint-verification.ts`（整文件）+ `src/server/services/__tests__/lint-verification.test.ts`（整文件）。
- `src/server/services/lint-service.ts`：`LintParams.verification`、`resolveLintVerificationContext` 调用与 `Lint verification requires one subject` 分支、循环内 verification 分支与 `lint:verification:done` 事件、返回值里的 `mode` / `baselineLintJobId` / `remediationJobId`。
- `src/server/services/__tests__/lint-service-verification.test.ts`（整文件）。

**契约与前端**
- `src/lib/contracts.ts`：`LintVerificationRequest`。
- `src/hooks/use-job-stream.ts:204`：事件白名单中的 `lint:verification:done`。

**文档**
- `src/app/CLAUDE.md`：`/api/lint` 行去掉 verification 与 `mode`；追加变更记录行。
- `src/server/services/CLAUDE.md`：第 118 行段落改为「修后不创建 lint job」的单一口径；**第 216 行的陈旧描述（「完成后 UI 自动入队 verification lint」）本就与 2026-07-15 晚的代码不符，一并修正**；模块树去掉 `lint-verification.ts`；追加变更记录行。
- `src/components/CLAUDE.md`：health 段落无需改（已是正确口径），仅追加变更记录行。
- `CHANGELOG.md`：追加一行（`/api/lint` 的请求/响应形状变化属于对外契约变更）。

## 保留清单（防误伤）

- `src/server/services/remediation-context.ts`、`lint-latest.ts`：被 fix / curate / research / remediation-status / 多个路由广泛复用。
- `remediation-status.ts` 的 postcondition 投影：这是修后判定的现行机制，本次不动。
- `runLint()` 在 re-ingest 完成与删除来源后的自动 discovery：与 verification 无关，保持现状。
- Research 的 `verification_lint_job_id` / `verificationStatus`（`research-provenance-repo.ts` 等）：Research 溯源自己的终态字段，与 lint verification 模式同名不同物。

## 成功标准

1. `grep -rn "LintVerification\|baselineLintJobId\|lint:verification" src/` 零命中。
2. `npx tsc --noEmit` 通过；`npm run lint` 通过。
3. 全量 `npx vitest run` 绿，且 lint 相关测试（`route.test.ts` / lint-service 系列 / remediation-status / health 组件）无用例净损失以外的失败。
4. 手动 Run check 仍能正常入队并返回 `{ jobId, subjectId, subjectSlug }`；Fix/Curate 完成后 Health 列表仍按 postcondition 投影收敛（行为不变）。
5. 四处文档与代码一致，无「修后自动 verification lint」的残留描述。

## 代价与回退

- **代价**：`use-job-stream` 白名单去掉 `lint:verification:done` 后，历史 verification lint job（若本地库里有）的详情页不再展示该事件行。历史 job 的 findings 仍可正常读取，仅事件展示退化，可接受。
- **回退路径**：若将来 postcondition 判定被证明不可靠、需要回到「修后复扫」，完整实现可从 `git show 464dd527` 取回（含前端接线与三份测试）。
