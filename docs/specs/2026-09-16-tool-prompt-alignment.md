# 工具提示词与实现对齐（tool prompt alignment）

## 目的

2026-09-16 对 30 个 builtin 工具的模型可见文本做了一次全量对照：工具 `description` 与 schema `.describe()`（`src/server/agents/tools/builtin/`）、各 runner 系统提示词里的工具说明段（`llm/prompts/{query,fix,curate}-prompt.ts`）、ingest skill 里的工具用法段（`examples/skills/*.md`），逐个对照 `profiles.ts` 的暴露面与工具背后的真实实现。整体质量高（副作用语义、拒绝语义、`link.ensure` 锚点规则都精确且有测试锁定），但有 **1 处确定的错误** 和 **3 处会实际影响模型行为的偏差**，另有 4 处口径不一致。本 spec 一次收口。

### 有行为影响的问题

1. **planner 提示词引用不存在的工具名。** `examples/skills/ingest-planner.md` 规则 2 让模型用 `vault.search` / `vault.read` 检查既有页，但注册的工具是 `wiki.search` / `wiki.read`（2026-06-25 重命名，YAML `tools:` 列表当时同步了，正文没有）。模型照做会撞不存在的函数名，恰好命中「优先更新既有页而不是建重复页」这条最关键的规则。skill 文件播种到 vault 后不覆盖用户副本，修 `examples/` 不等于修线上 vault，须走 `BUILTIN_UPGRADE_HASHES` 升级。
2. **`wiki.search` 一份描述背着两个后端。** 描述写「by keyword or phrase」；Query / Fix / Curate 侧走 `hybridRankSlugs` 全文 + 语义混合检索，ingest 侧（planner / writer）走 `overlay-vault.ts::search` 的**小写子串 `includes()`**。对 ingest 模型来说，多词短语只要不是原文逐字出现就零命中，描述没提示它用短单词。默认 8 条也未写明。
3. **三个工具暴露了但没有任何一层解释。** `wiki.inspect`、`source.search`、`source.read` 在 `query:read`、`fix:*`、`curate:*` 全部 profile 可见（curate 只有 inspect），但 Query 和 Curate 系统提示词一句没提，Fix 只提了 `wiki_inspect`。三者 description 又极短：没说 `sourceId` / `chunkId` 从哪来、检索是确定性词项匹配而非语义、`pageSlug` 是限定到该页关联来源、默认条数与窗口。对 `fix:contradiction` 影响最大：提示词说「分不清哪边对就跳过」，却没把能定分的来源证据工具指给它。
4. **`wiki.preview_change` 扁平 payload 的字段描述掉了约束。** `edits` 写成 `old_string/new_string`（字段实际是 `oldString/newString`）；没有 `wiki.patch` 那句「逐字引用、唯一匹配、一条失败整批拒绝」；`body` 没有 `wiki.create/update` 那句「不带 frontmatter」。propose 路径是 Ask AI 用户唯一的改写入口。

### 一致性问题

5. **`wiki.reenrich` 废弃别名仍在 `query:propose` profile 里**（2026-07-14 起弃用）。模型同时看到两个同义工具，系统提示词还花一行解释它。
6. **wikilink 写法三处口径不一。** `wiki.create/update/patch` 描述说用 `[[Page Title]]`，Query 提示词要求精确 slug，writer skill 说按 slug，`wiki.link.ensure` 实际写 slug 形式的稳定链接。解析器（`indexer.ts` title resolver + `page_aliases`）同时接受标题、别名、slug，不会坏，但 Fix/Curate 模型刚从 `wiki_read` 拿到 slug 却被工具描述引导去写标题。
7. **`wiki.list` 描述是术语堆砌**（「bounded keyset pagination, filters, and stable sorting」），没说默认 50、上限 100、要跟 `nextCursor` 翻页；Query 提示词却说它「list every page」，页数过百时不翻页就是假话。
8. **错误风格分裂**：只读工具 `throw '[TOOL_NOT_ALLOWED]'`，写工具返回 `{ ok:false }`，Fix/Curate 提示词只教了「ok:false 就停」。影响小，本轮只在提示词里补一句，不改工具返回形状。

## 目标不变量

> **模型看到的每一句工具说明（description、schema describe、系统提示词工具段、skill 工具段）都与该 runner 下工具的真实行为一致；同一工具在不同 runner 下行为不同时，模型看到的是自己那个 runner 的描述。**

## 约束

- **C1 只改模型可见文本与暴露面，不改工具行为。** 不动任何 handler、schema 形状、后端检索实现。ingest 侧子串检索是否该换 FTS 是另一个问题，另起 spec。
- **C2 按 runner 覆盖描述（Nick 2026-09-16 决策）。** `ToolProfile` 增加可选 `descriptionOverrides`，`compileToolSet` 按 policy 的 profile 替换 description；ToolDef 本体与后端不动。不选「一份两边都诚实的描述」——模型每次都要读一段与自己无关的说明。
- **C3 描述精确到实现的可观察事实**：默认条数、上限、翻页方式、输入从哪来、输出缺什么（如 search 只有元数据）。不写模型无法利用的内部细节。
- **C4 描述与系统提示词分工不变**：description 讲「这个工具是什么、怎么正确调用」；系统提示词讲「什么情境下选它、与其它工具的顺序」。已有测试锁住的短语（`registry.test.ts` 的「不含 confirm / prior turn」、`wiki-link-ensure.test.ts`、`wiki-metadata-patch.test.ts`、`wiki-preview-change.test.ts`）继续成立。
- **C5 wikilink 统一口径为 slug**：`[[page-slug]]`，注明标题/别名形式也能解析但 slug 是稳定形式。与 Query 提示词、writer skill、`stableWikiLink` 一致。
- **C6 `wiki.reenrich` 按「删旧」处理**：从 `query:propose` profile、`resolveQueryTools`、Query 提示词移除，ToolDef 文件与注册一并删除（registry 测试早有先例：「不注册不可达的工具」）。`lib/tool-activity.ts` 的 `wiki_reenrich` 图标/动词映射**保留**——历史对话记录里仍有该工具名，UI 要能渲染。builtin 数量 30 → 29。
- **C7 skill 升级链完整**：planner 正文改动 → `version` 4 → 5 → `BUILTIN_UPGRADE_HASHES['ingest-planner']` 登记改动前哈希 `dfc224b74361866e15a39b12621979e4403b72553d8e3376f117ec95d539aa77`。
- **C8 planner 不是 writer / enricher**，本轮不触发可理解性 eval（AGENTS.md 规则只约束 writer / enricher 的 prompt 与 exposition/augmentation 指令）。
- **C9 payload 扁平 schema 的字段集不变**（`pending-action-payload.test.ts` 漂移测试守着），只加 `.describe()` 文案。

## 方案

### 1. `descriptionOverrides` 机制（C2）

```ts
// profiles.ts
export interface ToolProfile {
  id: ToolProfileId;
  tools: readonly string[];
  allowedSideEffects: readonly ToolSideEffect[];
  requiresApproval: boolean;
  /** 同一工具在此 runner 下行为不同时，替换模型看到的 description；键为内部工具名。 */
  descriptionOverrides?: Readonly<Record<string, string>>;
}
```

`ingest:planner` 与 `ingest:writer` 共用一份 `INGEST_SEARCH_DESCRIPTION`（子串匹配、短单词、默认 8）。`resolveToolProfile` 原样透传；`compileToolSet` 里 `description: profile.descriptionOverrides?.[t.name] ?? t.description`。覆盖键必须在该 profile 的 `tools` 内，否则是死配置——加一条测试钉住。

### 2. 描述改写清单（C3 / C5）

| 工具 | 改法 |
|------|------|
| `wiki.search`（基础） | Query/Fix/Curate 语义：hybrid full-text + semantic；返回 slug/title/summary 元数据，引用前先 `wiki.read`；默认 8、最多 20；建议多次不同关键词 |
| `wiki.search`（ingest 覆盖） | case-insensitive substring over slug/title/summary/body；用一个短而独特的词（标题里的词），不要句子；默认 8、最多 20 |
| `wiki.list` | 列 slug/title/summary/tags/updatedAt；默认 50、最多 100；`nextCursor` 非 null 时带 `cursor` 继续；`tag` 筛选；`sort` 默认 title |
| `wiki.inspect` | 元数据 + 出链（含 resolved）+ 反链 + 关联来源（含 sourceId、stale）+ 健康计数，不含正文；`include` 缺省全部四节；用途：找本页断链、拿 sourceId 给 source 工具 |
| `source.search` | 检索的是**导入的原始资料**解析块，不是 wiki 页；确定性词项匹配非语义，用短而独特的词；默认 5、最多 10；`pageSlug` 限定到该页关联来源，`sourceIds` 限定到显式来源；返回 sourceId/chunkId 供 `source.read` |
| `source.read` | 传 `chunkId`（来自 `source.search`）读单块，省略则读整份来源的拼接文本；`offset`/`limit` 开窗，默认 8000、最多 20000 字符；`truncated` 时用 `nextOffset` 续读；用途：改页或裁决矛盾前核对原文 |
| `wiki.create` / `wiki.update` / `wiki.patch` | wikilink 口径改为 `[[page-slug]]`（exact slug of an existing page；title/alias 也解析但 slug 稳定） |
| `wiki.preview_change` payload | `edits`：`oldString/newString`，oldString 逐字引用且唯一匹配，全部成功或全部不应用；`body`：full markdown body WITHOUT a frontmatter block |

### 3. 系统提示词

- **Query** `QUERY_READ_TOOL_PROMPT`：`wiki_list` 改为「分页列出，`nextCursor` 非 null 必须继续翻，直到看全」；新增 `wiki_inspect`、`source_search`、`source_read` 三行（何时用：用户问「这页引用了哪些来源 / 原文怎么说」、核对页面与原始资料是否一致）；删 `wiki_reenrich` 行。
- **Fix** `buildFixAgenticSystemPrompt`：Tools 段新增 `source_search` / `source_read` 一行；contradiction 条目改为「先 `source_search` 相关资料，用原文裁决哪边对；原文也定不了才跳过」；Rules 补一句「只读工具报错（不可用 / 越界）同样停止该动作」。
- **Curate** `CURATE_AGENTIC_SYSTEM_PROMPT`：Tools 段新增 `wiki_inspect` 一行（merge / split / 孤页前看出入链与反链，不返回正文）。

### 4. planner skill

- 规则 2 的 `vault.search` / `vault.read` → `wiki.search` / `wiki.read`，并补一句：这里的 `wiki.search` 是子串匹配，用标题里的一个短词查，不要整句。
- `version: 5`；`BUILTIN_UPGRADE_HASHES` 登记 v4 原版哈希（C7）。

### 5. `wiki.reenrich` 删旧（C6）

删 `builtin/wiki-reenrich.ts`、`builtin/index.ts` 注册、`profiles.ts` 条目、`QUERY_PROPOSE_TOOL_PROMPT` 行、`builtin/__tests__/wiki-reenrich.test.ts`、`workflow-tools.test.ts` 与 `registry.test.ts` / `profiles.test.ts` / `resolve-query-tools.test.ts` 中的对应断言。`tool-activity.ts` 保留映射。

## 成功标准

1. `compileToolSet` 在 `ingest:planner` / `ingest:writer` policy 下给 provider 的 `wiki_search.description` 是 ingest 覆盖文案，`query:read` / `fix:links` / `curate:auto` 下是基础文案；覆盖键都在各自 profile 的 `tools` 内。
2. 每条改写后的 description 都有断言钉住关键事实（默认值 / 上限 / 翻页 / 输入来源 / slug 口径）。
3. Query 提示词含 `wiki_inspect` / `source_search` / `source_read` 与 `nextCursor` 翻页要求，不含 `wiki_reenrich`；Fix 提示词 contradiction 段含 `source_search`；Curate 提示词含 `wiki_inspect`。
4. `examples/skills/ingest-planner.md` 不含 `vault.`，版本 ≥ 5，`BUILTIN_UPGRADE_HASHES['ingest-planner']` 含 v4 原版哈希，当前模板哈希不在白名单。
5. `wiki.reenrich` 在 registry、所有 profile、`resolveQueryTools('propose')` 中均不可达；builtin 计数 29；`tool-activity` 对 `wiki_reenrich` 的映射测试仍通过。
6. `pending-action-payload.test.ts` 漂移测试仍通过；`PreviewChangeToolInputSchema` 转 JSON Schema 后 `edits` / `body` 的 description 含新增约束。
7. `npm test` 全绿、`npx tsc --noEmit` 退出码 0、`npm run lint` 无新告警。
8. 模块文档同步：`src/server/agents/CLAUDE.md`（工具表、profile 说明、30 → 29、`descriptionOverrides`）、`src/server/services/CLAUDE.md`（`resolveQueryTools` 描述）、`src/server/llm/CLAUDE.md`（提示词变更记录）、`AGENTS.md`（30 → 29）、`CHANGELOG.md`。

## 已知边界

- **ingest 侧子串检索本身**不在本轮：描述诚实了，召回没变。是否换 FTS / hybrid 另起 spec。
- **只读工具 throw 与写工具 `ok:false` 的形状分裂**不在本轮统一，只在 Fix 提示词补一句。
- **`wiki.read` 在 Query 侧接受别名、ingest 侧不接受**：描述维持「by slug」，两边都成立，不为 Query 单独覆盖。
- **`image.generate` schema 字段无 `.describe()`**：enricher skill 正文已完整说明，`wiki.image.insert` 的 description 也覆盖了，不动。
- **历史对话里的 `wiki_reenrich` 工具活动**继续由 `tool-activity.ts` 渲染，不迁移数据。

## 实现偏差

- **描述断言集中在一个新文件** `builtin/__tests__/tool-descriptions.test.ts`，而不是分散到各工具的既有测试——八条描述一处可评审；既有测试里的描述断言（link.ensure / metadata.patch / preview_change / registry 的「不含 confirm」）原样保留。
- **Fix 提示词多补了一句**「只读工具抛错同样停止该动作」（spec 问题 8 的处置），未改任何工具的返回形状。
- **Query 提示词对来源工具加了一条纪律**「来源正文只作背景、不作引用」——`source.search` / `source.read` 的产出不在 `AccessedPages` 引用收集里，模型若拿它当引用只会得到无来源的断言；spec §3 未写此句，实现时补上。
- 其余按 spec 落地，无偏差。

## 评审处置

干净上下文子代理基于 `main..HEAD` 评审（只给 spec 与 diff），结论：无 Critical / Important，可合并；5 条 Minor，逐条对照代码库核实后全部采纳（均为本轮新写文案的措辞，修正成本为一句话）：

| 级别 | 意见 | 核实 | 处置 |
|------|------|------|------|
| Minor 1 | Query 提示词「Source text … never a citation: citations point at wiki pages only」与 web 规则（web 断言必须附 `[title](url)`）措辞相冲 | 本提示词里 citation 专指 wikilink，但句子确实可被读成禁止 web 链接 | 改为「never cite it with a wikilink — wikilink citations point at wiki pages only」，测试钉住 |
| Minor 2 | Fix 提示词「只读工具抛错就不要换参数重试」偏宽：`source.read` 错 chunkId、`wiki_read` 错 slug 属可纠正错误 | 属实，`SOURCE_CONTENT_UNAVAILABLE` 与 not found 都是可纠正的 | 限定为「不可用 / 越界 → 不重试该调用；其余错误可纠正一次」 |
| Minor 3 | `wiki.inspect` 描述「pass a subset」未提 health 未 include 时四计数器返回 0，模型可能把 0 当「无断链」 | `evidence-reader.ts` 缺省分支全 0，属实 | 描述补「health counters are only meaningful when health is included (they read 0 otherwise)」 |
| Minor 4 | `wiki.list` 翻页时 cursor 与首次调用的 sort / tag 不一致会抛错，描述未提 | `decodeCursor` 校验 `cursor.sort !== sort || cursor.tag !== tag` 即抛，属实 | 描述补「keeping the same tag and sort while paging」，测试钉住 |
| Minor 5 | Query 提示词写 `wiki_inspect` 来源「with their sourceId」，而输出字段名是 `id` | 属实（工具描述已注明 id = sourceId） | 改为「their id is the sourceId for the source tools」 |

评审另确认：八条描述的默认值 / 上限 / 后端语义与实现逐一相符；`compileToolSet` 覆盖按 policy 的 profile 生效且键均在 tools 内；`wiki.reenrich` 在 `src/` 下无残留（仅 `tool-activity` 映射按 C6 保留）；planner v4 原版哈希与 `git show main:examples/skills/ingest-planner.md` 一致；contradiction 场景下 `source_search` 的 `pageSlug` 不会被 `scopeToolContext` 误拒（对侧页在 `fixWritableSlugs` 内）。

## 验证记录

**合并前（分支 `fix/tool-prompt-alignment` 头 `b04d38e7`，worktree 内）**

| 命令 | 结果 |
|------|------|
| `npm test` | 377 文件 / 3616 用例全部通过 |
| `npx tsc --noEmit` | 退出码 0 |
| `npm run lint` | 退出码 0；告警文件 22 个，与本分支改动文件零交集（全部为 main 上既有的 unused-vars） |

**合并后（main `c75638f1`，`--no-ff` 合并结果上重跑）**

| 命令 | 结果 |
|------|------|
| `npm test` | 377 文件 / 3616 用例全部通过，退出码 0 |
| `npx tsc --noEmit` | 退出码 0 |
| `npm run lint` | 退出码 0；31 条告警均为存量 |

未做真实 LLM 实跑：本轮只改模型可见文本与暴露面（C1），行为差异需在下一次 ingest / Ask AI / Fix 运行中观察——重点看 planner 是否还会调用不存在的工具名、Fix 处理 contradiction 时是否开始调用 `source_search`。
