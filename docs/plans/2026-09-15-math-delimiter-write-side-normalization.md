# 实施计划：数学定界符写入侧归一

Spec：[2026-09-15-math-delimiter-write-side-normalization.md](../specs/2026-09-15-math-delimiter-write-side-normalization.md)

每个任务「先写失败测试 → 实现 → 跑绿」，独立可评审。

## T1 归一函数抽离（纯重构，零行为改动）

- 新建 `src/lib/math-delimiters.ts`，原样迁入 `normalizeMathDelimiters` 及其文档注释。
- `src/lib/markdown-client.ts` 改为 `import { normalizeMathDelimiters } from './math-delimiters'` 并 re-export。
- 验证：既有 `src/lib/__tests__/markdown-client-math-delimiters.test.ts` 保持全绿（它 import 自 `../markdown-client`，re-export 让它成为抽离正确性的现成回归网）。
- 新增：断言 `math-delimiters.ts` 不引入 React / 组件依赖（server 可安全 import）。

## T2 Saga 漏斗归一

失败测试（`src/server/wiki/__tests__/`）：
- `createChangeset` 对 `wiki/<subject>/<slug>.md` 的 create / update entry 归一 content。
- 对 `action: 'delete'` 的 entry 不动（delete 无 content）。
- 对非 `wiki/**.md`（资产 / raw / sidecar）路径的 entry 逐字节不动。
- 归一后 `validateChangeset` 看到的是归一后的内容（同一对象）。
- 公式体内 `\text{第 \(m\) 行}` 不被改写（C5）。

实现：`createChangeset` 内映射 entries；抽一个 `normalizeWikiMarkdownEntries(entries)` 纯函数便于单测与复用。

## T3 ZIP 导入归一

失败测试（`src/server/subjects/__tests__/`）：导入一个正文含 `\[…\]` 的 ZIP，落盘后的 `wiki/<subject>/*.md` 不含 `\[`；`raw/**` 与 `assets/**` 逐字节不动。

实现：`subject-archive.ts` 写盘前对 `wiki/**/*.md` entry 的 buffer 归一。

## T4 revert diff 预览一致性

失败测试：构造一个「历史版本含 `\(`」的 revert 计划，断言 `plan.diff` 里出现的是归一后的 `$`，与 `plan.changeset.entries` 一致。

实现：`planHistoryRevert` 的 `buildUnifiedDiff` 改读 `changeset.entries`。

## T5 prompt 加固

- `examples/skills/ingest-writer.md` / `-outline.md` / `-section.md` / `ingest-enricher.md` 补定界符强制条款，`version` +1。
- `builtin-manifest.ts::BUILTIN_UPGRADE_HASHES` 追加各文件**改动前**的 sha256（即用户 vault 里现存副本的哈希），保证自动升级生效。
- `llm/prompts/{fix,curate,merge,split}-prompt.ts` 各补一句。
- 测试：既有 `skill-contracts.test.ts` / `examples-roundtrip.test.ts` 保持绿；新增断言四个 writer/enricher skill 的 systemPrompt 含定界符条款（防后续改 prompt 时丢失）。

## T6 存量修复脚本

- `scripts/repair-math-delimiters.ts`，安全模型完全复刻 `repair-quiz-separator.ts`。
- `package.json` 加 `vault:repair-math-delimiters`。
- 测试（`scripts/__tests__/`）：纯函数层——给定页面内容，判定是否需修复、修复结果幂等。

## T7 存量执行与真实验证

1. `npm run vault:repair-math-delimiters`（dry-run）核对报告 = 5 页。
2. `-- --apply` 落盘。
3. 浏览器实测 `/wiki/matrix`：`.katex` 节点数 > 0、无 `katex-error`、选区高亮仍可用。
4. vault 侧人工 review diff 后提交。

## T8 文档同步

- `src/lib/CLAUDE.md`：变更记录追加一行（归一函数抽离 + 写入侧接管）。
- `src/server/wiki/CLAUDE.md`：`createChangeset` 新增归一职责。
- `src/server/CLAUDE.md` / `src/server/agents/CLAUDE.md`：按实际改动面补。
- `AGENTS.md` 的「关键架构决策」表：加一行「数学定界符归一落点」。
- `CHANGELOG.md`：用户可感知（存量公式恢复渲染）。
- `docs/specs/2026-09-03-math-delimiter-normalization.md`：回填一行指向本 spec（C1 的后半句已落实）。
- 回填本 spec 的「评审处置」「实现偏差与验证记录」。
