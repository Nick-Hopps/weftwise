# 实施计划：工具提示词与实现对齐

Spec：[2026-09-16-tool-prompt-alignment.md](../specs/2026-09-16-tool-prompt-alignment.md)

每个任务「先写失败测试 → 实现 → 跑绿」，独立可评审、独立可提交。T1 是机制（并存加新，无 profile 使用时输出逐字节不变），T2 起才有模型可见变化。

## T1 `descriptionOverrides` 机制

失败测试（`tools/__tests__/compile.test.ts`、`tools/__tests__/profiles.test.ts`）：

- 构造一个带 `descriptionOverrides: { 'wiki.read': 'override' }` 的 policy 编译 `wiki.read` → provider tool 的 `description === 'override'`；无覆盖的工具保持 ToolDef 原文。
- 所有内置 profile 的 `descriptionOverrides` 键都在该 profile 的 `tools` 内（死配置守门）。
- `ingest:planner` / `ingest:writer` 的 `wiki.search` 覆盖文案含 `substring` 与 `short`；`query:read` / `fix:links` / `curate:auto` 无 `wiki.search` 覆盖。

实现：`profiles.ts` 加字段与 `INGEST_SEARCH_DESCRIPTION`；`compile.ts` 取 `profile.descriptionOverrides?.[t.name] ?? t.description`。

## T2 描述改写（8 个工具 + preview_change payload）

失败测试（各工具 `builtin/__tests__/*.test.ts`，无则新建 `tool-descriptions.test.ts`）按 spec §2 表逐条断言关键事实：

- `wiki.search`：`/hybrid/i`、`/read/`、`8`、`20`。
- `wiki.list`：`50`、`100`、`nextCursor`、`cursor`。
- `wiki.inspect`：`sourceId`、`/without.*body/i`、`/all four|defaults to all/i`。
- `source.search`：`/raw source|ingested/i`、`/not semantic|term match/i`、`5`、`10`、`pageSlug`。
- `source.read`：`chunkId`、`nextOffset`、`8000`、`20000`。
- `wiki.create` / `wiki.update` / `wiki.patch`：含 `[[page-slug]]`，不含 `[[Page Title]]`。
- `PreviewChangeToolInputSchema` → `zodToJsonSchema`：`payload.properties.edits.description` 含 `oldString`、`/verbatim/`、`/all|none/i`；`payload.properties.body.description` 含 `/frontmatter/i`。

实现：改各 ToolDef `description` 与 `pending-action-payload.ts` 的 `.describe()`。既有锁定测试（`registry.test.ts` 不含 confirm、`wiki-preview-change.test.ts` 含 metadata-patch / link-ensure / does not modify）必须仍绿。

## T3 系统提示词

失败测试（`prompts/__tests__/{query,fix,curate}-prompt.test.ts`）：

- Query read 模式：含 `wiki_inspect`、`source_search`、`source_read`、`nextCursor`；propose 模式不含 `wiki_reenrich`。
- Fix（`buildFixAgenticSystemPrompt(true)` 与 `(false)`）：含 `source_search`、`source_read`；contradiction 段落里出现 `source_search`（`/contradiction[\s\S]*source_search/`）。
- Curate：含 `wiki_inspect`；仍不含 `wiki_list`。

实现：按 spec §3 改三条 prompt。

## T4 planner skill

失败测试：

- `skills/__tests__/skill-contracts.test.ts` 新增 planner describe：不含 `vault.`、含 `wiki.search`、版本 ≥ 5、含 `/substring|short/i`。
- `builtin-manifest.test.ts`：`BUILTIN_UPGRADE_HASHES['ingest-planner']` 含 `dfc224b7…`；「当前模板哈希不在白名单」既有断言仍绿。

实现：改 `examples/skills/ingest-planner.md` 规则 2，`version: 5`；manifest 登记哈希并加注释。

## T5 `wiki.reenrich` 删旧

先改测试：`registry.test.ts`（29、无 `wiki.reenrich`）、`profiles.test.ts` 与 `resolve-query-tools.test.ts`（propose 列表去掉）、删 `wiki-reenrich.test.ts`、`workflow-tools.test.ts` 去掉别名用例；`tool-activity.test.ts` 原样保留并确认仍绿。

实现：删 `builtin/wiki-reenrich.ts`、`index.ts` 注册、`profiles.ts` 条目、`QUERY_PROPOSE_TOOL_PROMPT` 行。

## T6 文档同步

`src/server/agents/CLAUDE.md`（工具表删 `wiki-reenrich` 行、`descriptionOverrides` 说明、30 → 29、变更记录）、`src/server/services/CLAUDE.md`（`resolveQueryTools` 段去掉 alias）、`src/server/llm/CLAUDE.md`（变更记录）、`AGENTS.md`（30 → 29）、`CHANGELOG.md` 一行；spec「实现偏差」回填。

## 收口

- 全量 `npm test`、`npx tsc --noEmit`、`npm run lint`。
- 派干净上下文子代理基于 commit 范围评审（只给 spec 与 diff）；Critical / Important 修完再合，Minor 记 spec「评审处置」。
- `--no-ff` 合入 main，合并结果上重跑全量验证，结果回填 spec「验证记录」。
