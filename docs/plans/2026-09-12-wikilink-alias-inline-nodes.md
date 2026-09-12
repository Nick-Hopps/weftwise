# Plan：别名内含行内结构的 wikilink 不再断裂

Spec：[docs/specs/2026-09-12-wikilink-alias-inline-nodes.md](../specs/2026-09-12-wikilink-alias-inline-nodes.md)
日期：2026-09-12

## 实施约束（先查清的事实）

- `data/` 在主 repo 被 `.gitignore` 忽略（`.gitignore:52`），**worktree 里没有 data/**。
  故任务 T5（改 vault 正文）只能在**主工作区**做。
- `VAULT_PATH` / `DATABASE_PATH` 可由环境变量指定（`server/config/env.ts:5-7`），
  worktree 里跑 dev 走查时指向主工作区的 data 即可读到真实那一页。
  ⚠️ 走查前确认没有第二个 dev/worker 实例在跑，避免并发写同一 vault。
- **走查必须排在 vault 内容修复之前**——内容一改，触发场景就没了，渲染层的实机证据也就取不到。
- `indexTouchedPages()`（`wiki/indexer.ts:100`）同步 pages / FTS / aliases / links，**不管 embedding**。
  本次正文语义不变，embedding 略过期可接受。
- 既有惯例（`scripts/repair-quiz-separator.ts` 头注释）：vault 修复脚本持 `acquireVaultLock()`、
  **不做任何 git 操作**，提交时机留给使用者。本次沿用。

## 任务

### T1 — characterization test：锁住当前行为（基线，应全绿）

`src/lib/__tests__/markdown-client-wikilink-inline.test.ts`（新建）

1. **quiz hash 基线**：题面含 wikilink 的 `[!quiz]` callout，钉死其 `data-quiz-id` 的**具体字面值**。
   这是 T3 最容易打破的不变量（`collectPlainText` 靠 `'children' in node` 判 parent，
   wikiLink 节点现在没有 children → 链接文本不进 hash）。
2. `$[[a]]$`：公式内部的 `[[` 不成链。
3. 无别名 `[[page]]`、纯文本别名 `[[page|别名]]` 的现有渲染。

独立可评审：本任务不碰生产代码，提交后 `npx vitest run` 必须全绿。

### T2 — 复现测试：红

同一测试文件追加（铁律 1：先有失败测试）：

1. `[[slug|前 $A\mathbf{x}=\mathbf{b}$ 后]]` 在 `math:true` 下应成链，HTML 不含 `[[`，
   且链接内含 `katex` span。
2. `[[slug|前 **粗** 后]]`、`` [[slug|前 `代码` 后]] `` 同理（strong / inlineCode 也切节点）。
3. 边界：未闭合 `[[`、跨段落的 `[[` … `]]`、target 段被切碎的 `[[**page**|x]]` —— 均**不成链**、原样保留。

跑出红，记录输出。与 T3 合成一个提交（单独提交一个失败测试会让中间提交不绿）。

### T3 — 实现：跨兄弟节点扫描 + 真 children

`src/lib/markdown-client.ts`

1. `visitMdast()` 改为在同一 parent 的 children 序列上扫描：text 节点中找 `[[`，
   **只在后续兄弟 text 节点中**找 `]]`，中间节点收进新 wikiLink 节点的 `children`。
2. target 段（`|` 之前）必须完整落在起始 text 节点内，否则不成链、原样保留。
3. 无 `|` 时退化为现有单节点路径，零行为变化。
4. `WikiLinkNode` 去掉 `data.hChildren`，改带真 `children`；`hName` / hProperties 不变。
5. **`collectPlainText()` 显式跳过 wikiLink 节点的 children**，并写明理由：
   保住存量 `data-quiz-id`，否则用户做过的题的 `page_evidence` 全部失配。

验收：T1 全绿（尤其 quiz hash 字面值不变）+ T2 转绿 + `npx vitest run` 全量绿。

### T4 — 实机走查（渲染层）

worktree 内 `VAULT_PATH=<主工作区>/data/vault DATABASE_PATH=<主工作区>/data/wiki.db npm run dev`，
打开 `linear-algebra-overview`（此时 vault 那页**仍是坏内容**），确认：
整段成链、`Ax=b` 排成 KaTeX、无 `[[` / `]]` 字面、链接可点、hover peek 正常。截图留底。

### T5 — 评审与合并

干净上下文子代理，只给 spec + commit 范围 diff，不给会话历史。
Critical / Important 修完才合并；Minor 记回 spec。
合并用 `--no-ff`，合并后在合并结果上重跑 `npx vitest run`。

### T6 — vault 内容修复（主工作区，合并之后）

把 `wiki/linear-algebra/linear-algebra-overview.md:15` 的整段锚点收到概念名上：

```
改前：…分支。[[linear-equation-systems|它的核心问题看似简单——如何求解形如 $A\mathbf{x}=\mathbf{b}$ 的线性方程组——但由此发展出的向量、矩阵、行列式、特征值等工具]]，构成了…
改后：…分支。它的核心问题看似简单——如何求解形如 $A\mathbf{x}=\mathbf{b}$ 的[[linear-equation-systems|线性方程组]]——但由此发展出的向量、矩阵、行列式、特征值等工具，构成了…
```

一次性脚本（scratchpad，不入库）：持 `acquireVaultLock()` → 读 → 精确替换（断言匹配唯一）
→ 写 → `indexTouchedPages(subjectId, ['linear-algebra-overview'])`。**不做 git 操作**，
vault 的提交交给 Nick。落盘后再走查一次该页。

## 不做

writer prompt / `buildLinkEnsureEdit` 的别名形态与长度约束、新增「别名畸形」lint finding——见 spec 范围外。
