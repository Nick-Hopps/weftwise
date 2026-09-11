# Plan：Lint verification 模式退役

Spec：`docs/specs/2026-09-11-lint-verification-retirement.md`
分支：`chore/lint-verification-retirement`（worktree 隔离，基线 `b8273de1`）

删除顺序：先消费者（API/前端）后被消费者（service/契约），每个任务后 `npx tsc --noEmit` + 相关测试绿，可独立评审。

## T1 API 层收口

- `src/app/api/lint/route.ts`：删 `readVerification()`、verification 校验与 409 映射、all-subjects 禁止分支、响应 `mode`，以及 `lint-verification` / `LintVerificationRequest` import；更新顶部注释为单一 discovery 口径。
- `src/app/api/lint/__tests__/route.test.ts`：删 `vi.mock('@/server/services/lint-verification')` 与四个 verification 用例，去掉 `mode` 断言；补一条断言钉住「body 带 verification 字段时按普通 discovery 入队，params 不含 verification」——这是本次选定的口径（不特判），需要有测试锁住。
- 验证：`npx vitest run src/app/api/lint`。

## T2 前端与契约

- `src/hooks/use-job-stream.ts`：白名单删 `lint:verification:done`。
- `src/lib/contracts.ts`：删 `LintVerificationRequest`。
- 验证：`npx tsc --noEmit`（此时 lint-service 仍引用该类型则会报错，顺序上留给 T3 一起绿；若报错仅来自 T3 目标文件即视为预期）。

## T3 Service 层删除

- `src/server/services/lint-service.ts`：删 `LintParams.verification`、`resolveLintVerificationContext` 调用与 `Lint verification requires one subject` 分支、循环内 verification 分支与 `lint:verification:done` emit、返回值 `mode` / `baselineLintJobId` / `remediationJobId` 及相关 import；更新文件头注释。
- 删 `src/server/services/lint-verification.ts` 与 `src/server/services/__tests__/lint-verification.test.ts`、`src/server/services/__tests__/lint-service-verification.test.ts`。
- 验证：`npx tsc --noEmit` + `npx vitest run src/server/services/__tests__` 中 lint / remediation 相关文件。

## T4 文档同步（按 AGENTS.md 文档同步纪律）

- `src/app/CLAUDE.md`：`/api/lint` 行改写（只剩 discovery / allSubjects，返回 `jobId`）；变更记录追加 2026-09-11 行。
- `src/server/services/CLAUDE.md`：第 118 行段落改为单一口径；修正第 216 行「完成后 UI 自动入队 verification lint」的陈旧描述；模块树删 `lint-verification.ts`；变更记录追加行。
- `src/components/CLAUDE.md`：变更记录追加行（正文已正确）。
- `CHANGELOG.md`：追加一行说明 `/api/lint` 契约变化与死路径清理。
- 复核：`grep -rn "LintVerification\|baselineLintJobId\|lint:verification" src/` 只剩 spec 成功标准 #1 列出的预期命中（Research 的 `verificationLintJobId` 属不同命名，确认不误删）。

## T5 全量验证

- `npx tsc --noEmit`、`npm run lint`、`npx vitest run` 全量，记录完整命令 + 输出 + 退出码。
- 起 `npm run dev:all`（或按最小代价：仅确认 route 单测覆盖入队形状）手动跑一次 Health Run check 确认入队与 findings 展示正常；若本轮不实跑，须在 spec 中明示未实跑并说明替代证据。

## T6 评审与合并

- 干净上下文子代理评审（只给 spec + `git diff b8273de1..HEAD`，不给会话历史）；Critical / Important 修复后再合并，Minor 记录回 spec。
- `--no-ff` merge 回 main，合并结果上重跑完整验证。worktree 清理与分支删除先问 Nick。
