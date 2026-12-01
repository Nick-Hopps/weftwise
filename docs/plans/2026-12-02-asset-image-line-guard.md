# 图片行守卫：实施计划

spec：`docs/specs/2026-12-02-asset-image-line-guard.md`　分支：`fix/figure-image-line-guard`

每个任务先写失败测试，独立提交。

## T1　纯函数

- 测试 `src/server/wiki/__tests__/asset-image-lines.test.ts`：spec「成功标准」第一条列的各情形。
- 实现 `src/server/wiki/asset-image-lines.ts`：`findAssetImageBlocks`、`restoreAssetImageLines`。
- 验证：`npx vitest run src/server/wiki/__tests__/asset-image-lines.test.ts`。
- 提交：`feat: 图片行还原的纯函数（改坏换回、删除插回）`。

## T2　运行时守卫与接入

- 测试：
  - `src/server/agents/runtime/__tests__/asset-image-guard.test.ts`：合规原样返回同一对象；改坏时返回新 content 并发 `ingest:warn`；无 content 原样返回。
  - `orchestrator` 现有测试文件里加两例：enricher 步骤、核查步骤的产物改坏图片行 → 结果已还原。
  - 两个 service 的流水线声明测试（如已有）断言四处都打开 `protectAssetImages`；没有就在 orchestrator 测试里覆盖开关关闭时不处理。
- 实现：`runtime/asset-image-guard.ts`；`PipelineStep` 的 `fanout` 与 `verify` 加 `protectAssetImages`；`orchestrator.ts` 在步骤产物落检查点前调用；`ingest-service.ts`、`reenrich-service.ts` 四处声明打开。
- 验证：`npx vitest run src/server/agents src/server/services`、`npx tsc --noEmit -p .`。
- 提交：`fix: enricher 与核查步骤之后还原被改坏或删掉的图片行`。

## T3　真实数据复现

用验收留下的坏页面跑一次纯函数（scratchpad 脚本，不提交），结果记进 spec。

## T4　文档与全量验证

- `src/server/agents/CLAUDE.md` 变更记录、`CHANGELOG.md` 各一行。
- `npx tsc --noEmit -p .`、`npx vitest run`、改动文件 lint。
- 提交：`docs: 图片行守卫的模块文档与 CHANGELOG`。

## T5　收口

问 Nick 是否评审；获准后 `--no-ff` 合入并在合并结果上重跑验证；再问是否删 worktree 与分支。
