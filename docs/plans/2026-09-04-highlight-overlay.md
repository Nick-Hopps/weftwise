# Plan：高亮上色改为几何覆盖层

- 对应 spec：`docs/specs/2026-09-04-highlight-overlay.md`
- 分支：`feat/highlight-overlay`（worktree 隔离，基线 main@0f688cb6）
- 纪律：每任务测试先行

## 任务

### T1 可见文本投影（纯函数）

- `lib/selection-text.ts`：新增 `visibleTextNodes(root)` 迭代器与 `isHiddenMathNode(node)`（祖先含 `.katex-mathml` 即隐藏）；`textOffsetInBlock` 与新增的 `visibleTextOf(block)` 都基于同一迭代器。
- `lib/highlight-range.ts::findQuoteRange`：搜索文本与 offset→节点换算都改用可见文本节点。
- `hooks/use-text-selection.ts`：`rangeText` 改为「选区在可见文本投影上的切片」（起点 offset + 终点 offset 由同一函数算，不再用 `range.toString()`）。

**测试**：`selection-text.test.ts` 加 KaTeX 结构假节点（`katex-mathml` + `katex-html` 双份）——投影只含可见份；`highlight-range.test.ts`（jsdom）加含 `.katex` 的块：quote 为可见文本时能命中、Range 覆盖整段公式的可见 span。

### T2 色带几何（纯函数）

- 新增 `lib/highlight-geometry.ts`：
  - `groupRectsIntoLines(rects)`：按垂直重叠聚类成行，每行取 `left/right` 的 min/max 与所有矩形中点均值。
  - `buildBands(lines, lineHeight, inset=1)`：每行一条 `{top,left,width,height}`，`height = lineHeight - 2*inset`，`top = midY - height/2`。
  - `toContainerCoords(rect, containerRect, scroll)`：视口坐标 → 容器坐标。
  - `hitBand(bands, x, y)`：点是否落在某条色带内。

**测试**：纯函数单测——同行多矩形合并、两行分离、公式矩形更高但色带等高、容器滚动偏移换算、命中/未命中。

### T3 覆盖层组件重写

- `components/wiki/highlights-layer.tsx`：删除 Custom Highlight 路径与 `caretPositionFromPoint`；effect 内创建 `<div data-highlight-overlay>`（absolute/inset-0/z-0/pointer-events-none）挂到容器，Range 仍按两级锚点构造，`paint()` = 对每条高亮 `getClientRects()` → T2 → 写入该层子 div（`data-highlight-id`、`data-color`）；命中改查 `bands`。
- 重算：`ResizeObserver(container)`、`document.fonts.ready`、`MutationObserver(container, {childList,subtree,characterData})` 经 rAF 合并、容器内 `img` 的 `load` 捕获监听；卸载全部断开并移除层。
- `wiki-reading-view.tsx`：给 `articleRef` 容器加 `relative`，正文包一层 `relative z-[1]`（两个 return 分支同改）。

**测试**：`highlights-layer.test.tsx` 改写——jsdom 无布局，`Range.prototype.getClientRects` 用 stub 返回预设矩形；断言：色带 div 数量与颜色、失配高亮不产生色带、点击色带内坐标弹编辑态、浮层内部点击不收起（保留）、MutationObserver 触发后重绘（stub 返回新矩形）。

### T4 样式清理

- `globals.css`：删 8 条 `::highlight(wh-*)`；新增 `[data-highlight-overlay] > div` 基础样式与四色（`background: rgb(var(--color-highlight-*))`，暗色用已有暗色变量值，不透明）。
- `tailwind.config.ts` 不变。

### T5 实机验证 + 文档

- 隔离数据副本上：公式混排整句高亮截图对照；多行；resize；Sources 分栏滚动；暗色。
- `AGENTS.md` 决策行、`src/components/CLAUDE.md` 条目与变更记录更新（上色技术由 Custom Highlight API 改为覆盖层）；上一轮 spec 的 D4 / M-10 标注已被本 spec 取代。

## 评审与合并

同上一轮：干净上下文子代理评审 → Important 修完 → `--no-ff` 合回 → 合并结果重跑全量。
