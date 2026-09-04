# Spec：阅读页选中文本高亮（四色）

- 日期：2026-09-04
- 状态：盘问已结束（9 题，Nick 逐题拍板），待批准后出 plan
- 参考：MarginNote 选区工具栏（色点内联于浮层）

## 一、目的

阅读页选中一段正文后，一步为其涂上橙 / 黄 / 蓝 / 绿四色之一的持久高亮；再次进入页面仍可见；点击已高亮文本可改色或删除。高亮是**用户标记**，不参与 LLM 输入、不影响掌握度 / 难度派生。

## 二、已定决策（盘问结论）

| # | 议题 | 决策 |
|---|------|------|
| D1 | 数据落点 | 新表 `page_highlights`，锚点存 `anchor_json`，与正文分离；模式照抄 `explain_cards`（运行时 bootstrap 迁移、repo、级联）。**不**改写 vault 正文 |
| D2 | 选区粒度 | 首版只允许**单个顶层块内**的选区；跨块选区色点禁用并 tooltip 说明。锚点 = 现有块锚点 + 块内区间 |
| D3 | 块内坐标系 | 用**渲染后纯文本**坐标：`quote`（选中的渲染文本）+ `occurrence`（该 quote 在块渲染文本中的第几次出现，0 起）。不反算 Markdown 源码 offset |
| D4 | 上色技术 | CSS Custom Highlight API（`CSS.highlights` + `::highlight()`），四色四个 highlight 名。不支持的浏览器高亮不可见但不报错 |
| D5 | 改色 / 删除 | 点击高亮文本（折叠选区）→ `caretPositionFromPoint` 命中已注册 Range → 浮层编辑态：四色点（当前色标记）+ 删除；删除不二次确认 |
| D6 | 浮层布局 | 色点内联在现有 `SelectionAskButton` 左侧（橙、黄、蓝、绿），分隔线后仍是 Ask AI、深入解释；点色点立即创建、清空选区、收起浮层 |
| D7 | 生命周期 | 仅 SQLite；`(subject_id, page_slug)` 作用域；接入 `wiki.move`、删页、删 subject、`/api/reset` 级联；**不**写 `page_evidence` |
| D8 | 配色 | 新增独立 `--color-highlight-{orange,yellow,blue,green}` 变量（浅色实底、暗色低透明度），Tailwind 暴露 `highlight.*`；不复用 warning / success / info 状态色 |
| D9 | 锚点失配 | 静默不渲染但保留记录，不做页尾「未锚定」区；正文恢复时自动重新命中 |
| D10 | 展示范围 | 只在阅读页渲染（沿用 `interactive` 显式授予规则，由 `WikiReadingView` 接线）；编辑器预览 / chat / source viewer 不显示；高亮数量不设上限 |

## 三、数据模型

### 3.1 契约（`src/lib/contracts.ts`）

```ts
export const HighlightColorSchema = z.enum(['orange', 'yellow', 'blue', 'green']);
export type HighlightColor = z.infer<typeof HighlightColorSchema>;

/** 高亮锚点：块级沿用 PersistedMarkdownBlockAnchor，块内用渲染文本坐标。 */
export const PersistedTextRangeAnchorSchema = PersistedMarkdownBlockAnchorSchema.extend({
  occurrence: z.number().int().nonnegative(),
});

export interface PageHighlight {
  id: string;
  pageSlug: string;
  color: HighlightColor;
  anchor: PersistedTextRangeAnchor; // anchor.quote 即高亮文本
  createdAt: string;
  updatedAt: string;
}

/** 前端创建输入：SelectionAnchorInput + occurrence + color。 */
export interface HighlightCreateInput extends SelectionAnchorInput {
  occurrence: number;
  color: HighlightColor;
}
```

约束：`blockStart/blockEnd` 必须恰为**一个**顶层块的边界（服务端 `createMarkdownBlockAnchor` 已校验完整块；本功能再要求 startIndex === endIndex）。`quote` 是渲染文本原样子串（只 trim 首尾空白，不折叠内部空白），上限 4000 字。

### 3.2 表 `page_highlights`

```
id TEXT PK
subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE
page_slug TEXT NOT NULL
anchor_json TEXT NOT NULL      -- PersistedTextRangeAnchor
color TEXT NOT NULL            -- orange|yellow|blue|green
created_at TEXT NOT NULL
updated_at TEXT NOT NULL
INDEX (subject_id, page_slug)
```

迁移：`db/client.ts` 新增 `migrateHighlights()`（`CREATE TABLE IF NOT EXISTS`），Drizzle schema 同步声明。

### 3.3 repo `db/repos/highlights-repo.ts`

`create / listForPage / setColor / remove / deleteByPage / movePage`；anchor zod 双向 parse（同 explain-cards-repo）。

### 3.4 级联挂点（与 explain_cards 同位）

- `wiki/indexer.ts` 删页分支 → `deleteByPage`
- `wiki/page-identity-migration.ts` → `UPDATE page_highlights SET page_slug`
- `db/repos/subjects-repo.ts::deleteWithContents` 显式 DELETE
- `app/api/reset/route.ts` 两处（单 subject / 全局）

## 四、API

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/highlights?pageSlug=` | 该页全部高亮 |
| POST | `/api/highlights` | body `{ pageSlug, selection: HighlightCreateInput }`；读 canonical 页（拒 meta 页）→ `createMarkdownBlockAnchor` → 单块校验 → 建记录 → 201 |
| PATCH | `/api/highlights/[id]` | `{ color }` |
| DELETE | `/api/highlights/[id]` | 204 |

写接口 `requireAuth + requireCsrf + resolveSubjectFromRequest({ required: true, body })`。服务端**不**做 occurrence 校验（渲染文本只有前端有）。

## 五、前端

### 5.1 选区信息扩展（`use-text-selection.ts` / `selection-text.ts`）

`SelectionInfo` 增加：

- `singleBlock: boolean`：首尾块相同
- `rangeText: string | null`：单块时 Range 在块元素渲染文本中的精确子串（trim 后），跨块为 null
- `occurrence: number | null`：`rangeText` 在块 `textContent` 中位于 Range 起点处的出现序号；若 `blockText.slice(start, start + rangeText.length) !== rangeText`（选区含非文本节点等）则 null

纯函数 `computeTextOccurrence(blockText, startOffset, quote)` 与 `rangeStartOffsetInBlock(blockEl, range)`（TreeWalker 累加文本节点长度）放 `selection-text.ts`，可在 jsdom 下测。

色点可用条件：`singleBlock && occurrence !== null`。

### 5.2 浮层（`selection-ask-button.tsx`）

- 新增 `onHighlight?: (input: HighlightCreateInput) => void`，有则渲染四色点。
- 点色点：调用 `onHighlight`，随后 `window.getSelection()?.removeAllRanges()`（selectionchange 会让 hook 归 null，浮层收起）。
- 编辑态：新增 `HighlightEditPopover`（或同组件加 `mode`）：输入 `{ highlight, position }`，输出 `onRecolor(color)` / `onDelete()`。

### 5.3 上色层 `highlights-layer.tsx`（新）

- 输入 `containerRef, body, highlights`。
- effect：扫 `[data-md-block-start]`，用 `resolveCardBlockStart`（改名 / 抽成通用 `resolveBlockStart`，行为不变）定位块元素；在块内 TreeWalker 找 `quote` 第 `occurrence` 次出现 → 构造 `Range`；按色分四个 `Highlight` 注册到 `CSS.highlights`（名 `wh-orange` 等）。失配跳过（D9）。
- 维护 `Map<highlightId, Range>` 供命中判定。
- 依赖变化（highlights / body / 重渲染）时先 clear 再重建；卸载时删除四个 highlight 名。
- `typeof CSS === 'undefined' || !('highlights' in CSS)` 时整层 no-op。

### 5.4 点击命中（D5）

容器 `click` 监听：选区折叠时 `document.caretPositionFromPoint(x, y)`（Safari 退 `caretRangeFromPoint`）→ 遍历 Map 找 `range.isPointInRange(node, offset)` 为 true 的高亮 → 打开编辑态浮层于点击点上方。点空白处关闭。

### 5.5 数据 hook `use-highlights.ts`

react-query key `['highlights', subjectId, pageSlug]`；`create / recolor / remove` 乐观更新（高亮应即点即见）。

### 5.6 接线

`wiki-reading-view.tsx` 两个 return 分支各挂 `HighlightsLayer` 并给 `SelectionAskButton` 传 `onHighlight`（与 `ExplainCardsLayer` 同位）。

### 5.7 样式

`globals.css`：

```
:root  --color-highlight-orange: 255 214 153;  --color-highlight-yellow: 255 240 150;
       --color-highlight-blue:   180 214 255;  --color-highlight-green:  190 235 190;
.dark  同名变量改为更深的色值，::highlight 用 rgb(var(--x) / 0.35) 叠加
::highlight(wh-orange) { background-color: rgb(var(--color-highlight-orange)); }  ×4
```

`tailwind.config.ts` 增 `highlight: { orange, yellow, blue, green }` 供色点按钮用。具体色值以实现时对照 `docs/specs/2026-07-20-primary-color-semantics.md` 并在明暗两模式下目测可读为准。

### 5.8 i18n

`highlight.orange / yellow / blue / green`（色点 aria-label）、`highlight.delete`、`highlight.singleBlockOnly`（禁用 tooltip）。en / zh-CN 同步，受 `assertCatalogIntegrity` 守卫。

## 六、约束

- C1 高亮不进 LLM 输入、不写证据、不触发任何 job。
- C2 高亮写入不过 Saga、不产生 git commit。
- C3 `createRemarkSelectionBlocks` / `data-md-block-*` 契约不变；不新增 block id。
- C4 上色不得改动 React 管理的 DOM 节点（Custom Highlight API 之外不得包 span）。
- C5 `db:rebuild` 不恢复高亮，代价明示（与 explain_cards 一致）。

## 七、成功标准

- S1 e2e：单块选区 → 点色点 → 立即上色、浮层收起、刷新后仍在；跨块选区色点禁用。
- S2 点击高亮 → 编辑态 → 改色即时生效；删除即时消失并落库。
- S3 正文改写后：块 / quote 仍在则自动重新命中；否则不渲染且记录保留（DB 行数不变）。
- S4 页 move 后高亮跟随新 slug；删页 / 删 subject / reset 后无残留行。
- S5 单测：`computeTextOccurrence` / `rangeStartOffsetInBlock` / 块内定位纯函数、repo CRUD 与级联、API 单块校验 400、i18n 目录完整性；`npm run lint` 与全量 vitest 通过。

## 八、不做（本期）

- 跨块高亮、高亮备注、高亮列表 / 导出、vault sidecar 持久化、并入正文为 `==mark==`。

## 九、验证记录（2026-09-04）

自动化：`npm run lint` 无 error；`npx tsc --noEmit` 无错误；全量 vitest **350 文件 / 3137 用例通过**。

实机（`npm run dev`，隔离数据副本，Chromium）：

| 标准 | 结论 |
|---|---|
| S1 | 单块选区点色点即上色、浮层收起、落库 201；刷新后自动重新命中。跨块选区四色点全部禁用并提示「高亮需落在同一段落内」，Ask AI / 深入解释不受影响 |
| S2 | 点击高亮文本弹编辑态且当前色标记正确；改色（绿→橙）PATCH 落库并即时重绘；删除即时消失并 DELETE 落库；四色同页共存，明暗两模式下均可辨、文字清晰 |
| S3 | 改写锚点段落后该条静默不渲染、DB 仍 4 行、其余三条不受影响；恢复原文后自动重新命中 |
| S4 | 由真实 SQLite 测试锁定（`highlight-lifecycle` 删页 / 删 subject、`page-identity-migration` move），未再走 worker 复验 |

### 实现期偏差与缺陷记录

- **D-HL-1（缺陷，已修）**：编辑态浮层渲染在正文容器内，容器上的命中监听位于 React 根监听之下，先一步 `setHit(null)` 卸载浮层，色点与删除的 `onClick` 在真实浏览器里永不触发（实测 click 到达按钮但零请求）。修法：浮层带 `data-highlight-popover`，命中监听放行其内部点击。jsdom 复现不出该 flush 时序，故回归测试改锁**不变量**——「浮层内部的点击不得使浮层收起」。
- **D-HL-2（对齐）**：客户端 occurrence 按 **trim 后**的选区文本计算，与服务端 `createMarkdownBlockAnchor` 的 trim 对齐；否则选区带首尾空白时，存下的 quote 与算 occurrence 所用的串不是同一个。
- **D-HL-3（重构）**：`lib/explain-card-anchor.ts` → `lib/block-anchor-resolve.ts`，`resolveCardBlockStart` → `resolveBlockStart`，卡片与高亮共用一份定块逻辑（不留别名双份）。

## 十、评审处置（2026-09-04，干净上下文子代理，仅给 spec + commit 范围 diff）

评审结论：无 Critical，3 Important，10 Minor；并做了变异验证——删掉浮层放行守卫后，`highlights-layer.test.tsx` 那条不变量用例必红，确认不是空转测试。

### 已采纳并修复

| 编号 | 问题 | 处置 |
|---|---|---|
| I-1 | 超长选区（超 quote 上限）色点仍可点，POST 400 后高亮闪一下消失且无任何提示 | 上限提为共享常量 `HIGHLIGHT_QUOTE_MAX = 4000`（服务端 zod 与客户端门控同一个数，顺带修掉照抄来的 `4_001` off-by-one）；`canHighlight` 加长度判定，禁用提示新增 `highlight.tooLong`。**核验：当前 vault 最长顶层块 983 字，该路径暂不可达，属防御性修复** |
| I-2 | POST 把一切异常打成 400 并回传 `err.message`，既吞 500 又可能泄露 vault 绝对路径 / SQL 细节 | service 新增 `HighlightInputError`，输入类错误才映射 400；其余 `console.error` 后返回 500 + 通用消息 |
| I-3 | 乐观更新缺 `cancelQueries`（在飞的 GET 会覆盖乐观行）；回滚用整体快照（并发写会写回幽灵行、丢掉另一次的乐观行） | 写前 `cancelQueries`；回滚改为**定向逆操作**（按一次性临时 id 删除 / 颜色回原值 / 删除失败按 `createdAt` 插回原位） |
| M-1 | `isPointInsideRange` 的 `comparePoint` 判定是死代码，注释说反了 | 删死代码、改正注释。**端点排除不采纳**——`caretPositionFromPoint` 在首字左半 / 末字右半返回的正是端点偏移，排除会让这两处点不开编辑态，代价大于「行尾空白吸附误命中一次」的收益，理由写进注释 |
| M-2 | 客户端 `resolveBlockStart` 第一级只比 offset，不比 `markdown`；正文等长原地改写时会重锚到内容已变的块 | 第一级补 `markdown` 相等校验，与服务端 `resolveMarkdownBlockAnchor` 对齐（卡片与高亮共用此函数，行为一并收严：宁可降级未锚定/不渲染，不错位） |
| M-3 | `highlights` 未落地时每渲染新建 `[]`，上色层 effect 白跑 | 模块级稳定空数组 |
| M-4 | 乐观行 `anchor.markdown = ''` 不满足自身 schema | 保留占位（客户端从不 parse 缓存行），补注释写明「若将来要 parse 必须先补齐」 |
| M-5 | 单块校验让每次 POST 多解析一遍整篇 Markdown | 合并为 `createSingleBlockAnchor`，`createMarkdownBlockAnchor` 增可选 `precomputedBlocks`，一次请求只解析一遍 |
| M-7 | `[id]` 路由的 DELETE 用例发的是 PATCH 请求 | `req(body, method)` |
| M-8 | 缺「一条锚点失配不影响同页其它条」的层级用例；乐观更新/回滚零测试 | 补上色层用例（两条高亮、一条 quote 已不存在 → 只注册一条）与 `use-highlights.test.tsx` 5 条（创建成功替换乐观行 / 创建失败撤回 / 改色失败回原色 / 并发一失败一成功 / 删除失败插回）。**说明：I-3 的症状是瞬态闪烁，这一层只能锁最终态，瞬态未被单测覆盖** |
| M-9 | 创建态也渲染 `aria-pressed=false`（读屏误读为切换组）；禁用原因辅助技术拿不到 | 创建态不渲染 `aria-pressed`；禁用时每个按钮补 `aria-disabled` 与 `title` |

### 记录不改

- **M-6**：`PATCH/DELETE /api/highlights/[id]` 无 subject 归属校验，凭 id 可改任意 subject 的高亮。与 `explain-cards/[id]` 完全同构，单用户本地应用下不可利用；将来收紧应两处一起改，别只改新的。
- **M-10**：注册的是 live Range，仅以 `body` 作为「DOM 变了」的代理。mermaid 异步渲染、quiz 交互等导致块内重渲染时，已注册 Range 会塌缩、高亮静默消失。`ExplainCardsLayer` 有同样假设，不算本次退步；若实测出现，出路是 `MutationObserver` 或对这类块显式跳过。
- **M-8 的 e2e 缺口**：仓库无 e2e harness，「刷新后仍在」只能人工验（本轮已人工走通，见第九节）。
