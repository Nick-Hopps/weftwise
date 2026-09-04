# Plan：阅读页选中文本高亮（四色）

- 日期：2026-09-04
- 对应 spec：`docs/specs/2026-09-04-text-highlight.md`（决策 D1–D10，约束 C1–C5）
- 分支：`feat/text-highlight`（worktree 隔离）
- 纪律：每任务测试先行；任务最小可独立测试、可独立评审

## 复用接缝（摸排结论）

| 需要的能力 | 现成落点 |
|---|---|
| 选区捕获 | `hooks/use-text-selection.ts`（`SelectionInfo{text,section,blockStart,blockEnd}`）+ `lib/selection-text.ts` 纯函数 |
| 块级锚点 | `server/wiki/markdown-block-anchor.ts::createMarkdownBlockAnchor`（完整顶层块 + prefix/suffix）；`topLevelBlocks` 已有 |
| 前端块定位 | `lib/explain-card-anchor.ts::resolveCardBlockStart`（三级宽松镜像，只定位不改写） |
| DOM 块 offset | `lib/markdown-client.ts::createRemarkSelectionBlocks` 打的 `data-md-block-start/end` |
| 表 + repo + 级联模式 | `explain_cards`：schema.ts:316、client.ts::migrateExplainCards、`repos/explain-cards-repo.ts`、级联 4 处（indexer.ts:117、page-identity-migration.ts:70、subjects-repo.ts:399、api/reset:116/260） |
| 浮层 | `components/wiki/selection-ask-button.tsx`（fixed 定位 + flip 逻辑已有） |
| 层组件接线 | `components/wiki/explain-cards-layer.tsx` + `wiki-reading-view.tsx` 两个 return 分支 |
| 数据 hook | `hooks/use-explain-cards.ts`（react-query key 形状 `['explain-cards', subjectId, pageSlug]`） |
| i18n | `lib/i18n/messages/{en,zh-CN}.ts` 扁平 key + `assertCatalogIntegrity` 守卫 |

## 任务列表

### T1 契约 + 表 + repo

- `contracts.ts`：`HighlightColorSchema`、`PersistedTextRangeAnchorSchema`（extend 块锚点 + `occurrence`）、`PageHighlight`、`HighlightCreateInput`。
- `db/schema.ts` 声明 `pageHighlights`；`db/client.ts::migrateHighlights()` 建表 + 索引，接入 `ensureTables` 调用序列。
- `db/repos/highlights-repo.ts`：`create / listForPage / setColor / remove / deleteByPage / movePage`，anchor 经 zod 双向 parse。

**测试**（先行）：`src/server/db/__tests__/highlights-repo.test.ts` 真实 SQLite —— CRUD、按页列出顺序、setColor、subject 级联删除、`deleteByPage`、`movePage`、anchor 往返（含 occurrence）。

### T2 级联挂点

- `wiki/indexer.ts` 删页分支加 `highlightsRepo.deleteByPage`（紧邻 explain_cards 那行）。
- `wiki/page-identity-migration.ts` 加 `UPDATE page_highlights SET page_slug`（须在 `indexTouchedPages` 之前，同 explain_cards）。
- `db/repos/subjects-repo.ts::deleteWithContents` 显式 `DELETE FROM page_highlights WHERE subject_id = ?`。
- `app/api/reset/route.ts` 单 subject 与全局两处。

**测试**：扩现有 move / 删页 / 删 subject 测试断言高亮行随之迁移或清零（就近加进已有 spec 文件，不新建重复夹具）。

### T3 API 路由

- `app/api/highlights/route.ts`：GET（auth + subject required，`pageSlug` 必填）、POST（auth + csrf + subject，zod body，读 canonical 页拒 meta 页，`createMarkdownBlockAnchor` + **单块校验**，越界/跨块 → 400）。
- `app/api/highlights/[id]/route.ts`：PATCH `{ color }`、DELETE。
- 单块校验纯函数放 `server/wiki/markdown-block-anchor.ts::isSingleBlockRange(body, start, end)`（与 `isCompleteBlockRange` 同处，避免语义在路由里复刻）。

**测试**：路由级 —— 跨块选区 400、非完整块 400、meta 页 400、缺 pageSlug 400、happy path 201 且落库、PATCH 非法 color 400、DELETE 幂等。

### T4 选区块内坐标纯函数

- `lib/selection-text.ts` 增 `rangeStartOffsetInBlock(blockEl, range)`（TreeWalker 累加文本节点长度）与 `computeTextOccurrence(blockText, startOffset, quote)`（返回序号或 null）。
- `use-text-selection.ts` 的 `SelectionInfo` 增 `singleBlock` / `rangeText` / `occurrence`；跨块或校验不过时后两者为 null，**不影响**既有 Ask AI / 深入解释路径（它们仍只读 text/section/blockStart/blockEnd）。

**测试**：纯函数单测（重复 quote 取正确序号、起点校验失败返回 null、含 inline 元素的块）；`use-text-selection` 已有测试保持绿。

### T5 上色层

- `lib/explain-card-anchor.ts` 的 `resolveCardBlockStart` 抽为通用 `resolveBlockStart`（行为不变，旧名保留 re-export 或就地改所有调用点，二选一在实现时定，不留双份逻辑）。
- `lib/highlight-range.ts`：`findQuoteRange(blockEl, quote, occurrence)` → `Range | null`（TreeWalker，跨文本节点拼接）。
- `components/wiki/highlights-layer.tsx`：解析 → 注册 `CSS.highlights`（`wh-orange|yellow|blue|green`）→ 维护 `Map<id, Range>`；容器 click 命中判定（`caretPositionFromPoint`，Safari 回退 `caretRangeFromPoint`）→ 打开编辑态；失配跳过（D9）；无 Custom Highlight API 时整层 no-op；卸载清理四个 highlight 名。

**测试**：`findQuoteRange` 纯函数 jsdom 单测（jsdom 无 `CSS.highlights`，正好验 no-op 分支不抛）。

### T6 浮层色点 + 编辑态

- `selection-ask-button.tsx` 增 `onHighlight`，渲染四色点在最左侧，分隔线后接 Ask AI / 深入解释；`singleBlock && occurrence !== null` 才可点，否则 disabled + `highlight.singleBlockOnly` tooltip；点击后 `removeAllRanges()`。
- `components/wiki/highlight-edit-popover.tsx`：四色点（当前色打勾）+ 删除按钮，fixed 定位复用同一 flip 常量。
- i18n key 7 个（4 色 + delete + singleBlockOnly + edit aria），en / zh-CN 同步。

**测试**：组件级 `.test.tsx`（jsdom + `local-storage-shim` 先导）—— 跨块时色点 disabled、点击回调载荷正确、编辑态渲染当前色选中态；i18n 目录完整性测试自动覆盖新 key。

### T7 样式 + hook + 接线

- `globals.css`：`:root` 四个 `--color-highlight-*`，`.dark` 覆盖，`::highlight(wh-*)` 四条规则。
- `tailwind.config.ts`：`highlight: { orange, yellow, blue, green }`。
- `hooks/use-highlights.ts`：react-query `['highlights', subjectId, pageSlug]` + create / recolor / remove 乐观更新（含失败回滚）。
- `wiki-reading-view.tsx` 两个分支挂 `HighlightsLayer` 并给浮层传 `onHighlight`。

**验证**：`npm run lint` + 全量 vitest + `npm run dev:all` 实机走 S1–S4（截图留证）。

### T8 文档

- `AGENTS.md`「关键架构决策」加一行高亮的落点与代价（DB 主存、不进 LLM 输入、不过 Saga、rebuild 不恢复）。
- `src/components/CLAUDE.md` / `src/server/db/CLAUDE.md` 就近补一句指路。

## 评审与合并

- T1–T7 完成后派干净上下文子代理，仅给 spec + commit 范围 diff 独立评审；Critical / Important 修完才合。
- `--no-ff` 合回 main，merge message `merge: 合并 feat/text-highlight：阅读页选中文本四色高亮`；合并后在合并结果上重跑 lint + 全量测试。worktree 与分支清理前问 Nick。

## 风险

- R1 Custom Highlight API 在目标浏览器缺失 → 高亮不可见。缓解：no-op 不报错，spec 已接受；若实测不可接受，退路是 T5 换包 span 方案（改动局限在上色层）。
- R2 `quote` 用渲染文本，公式 / 代码块内选区的 `textContent` 可能与视觉不符 → 定位失败。缓解：失败即不渲染（D9），不产生错位上色。
- R3 乐观更新与 SSE 无关，但与 `router.refresh()`（并入卡片路径）并发时可能短暂重渲 → 上色层 effect 依赖 body 已覆盖重建。
