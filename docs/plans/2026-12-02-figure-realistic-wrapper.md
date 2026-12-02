# 示意图包装语改为「按实物本来的样子画」— plan

spec：`docs/specs/2026-12-02-figure-realistic-wrapper.md`

## T1 改包装语

1. 先改 `tools/builtin/__tests__/checked-figure.test.ts` 的 `buildFigurePrompt` 用例：`diagram` 提示词要含新的首句、第二句、末句（整句断言），不含 `dark lines`、`flat, technical diagram` 与 `decoration`。跑一次确认变红。
2. 改 `checked-figure.ts::DIAGRAM_WRAPPER` 首尾两句，第二句去掉「decoration」（先加断言变红），注释写明白底为什么要留。
3. 同文件测试变绿。

## T2 文档

- `src/server/agents/CLAUDE.md` 变更记录加一条。
- `CHANGELOG.md` 加一条。

## T3 验证

- 全量 `npm test`、`npm run lint`、`npx tsc --noEmit`。
- 打印一份完整的生图提示词给 Nick 检查。

## 不做

- 不改 skill、不登记哈希。
- 不改核查提问、重画次数、入库处理。
