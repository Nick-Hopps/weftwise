# 数学定界符写入侧归一（落库不再留 `\(…\)` / `\[…\]`）

## 目的

`/wiki/matrix` 等 5 个 linear-algebra 页面的公式在阅读页 **全部** 以字面文本露出（`(m\times n)`、`begin{bmatrix}`…），页面 DOM 里 `.katex` 节点数为 0。

直接原因：这些页面在 vault 里用的是 LaTeX 原生定界符 `\(…\)` / `\[…\]`，而渲染管线的 `remark-math` 只认 `$…$` / `$$…$$`。

`markdown-client.ts::normalizeMathDelimiters` 本可归一，但门控是 `math && !selectionBlocks`，而阅读页正文恰好传 `selectionBlocks: true`（`docs/specs/2026-09-03-math-delimiter-normalization.md` 的约束 **C1**：归一改变字符串长度会让选区 offset 错位）。所以解释卡片、Chat 里的 `\(` 能渲染，唯独阅读页正文不能。

**根因**：那份 spec 的 C1 自己写明「阅读页正文若将来出现 `\[`，应在 ingest 落库侧处理，而非渲染端」，但落库侧一行都没做：

1. **prompt 只加固了一条路径**。2026-09-03 的 P1 只写进了 `llm/prompts/explain-card-prompt.ts`（解释卡片）。真正写正文的 `ingest-writer{,-outline,-section}` / `ingest-enricher` skill 与 fix / curate / merge / split prompt 全部没有定界符约束。
2. **写入侧零归一零校验**。`assembleWriterPage` 到 Saga `createChangeset` 全链路无任何处理，`normalizeMathDelimiters` 全仓唯一调用点就是 `renderMarkdown`。

同一批 ingest 里 18:33 那轮产出 `$`、21:52 那轮产出 `\(`，prompt 完全相同——纯模型抖动。**光补 prompt 不构成加固，必须有确定性归一。**

## 目标不变量

> **vault 里的 wiki markdown 正文不含渲染管线认不出的数学定界符。**

写入侧保证；渲染侧维持现状（C1 不动）。

## 约束

- **C1（沿用）渲染侧不改**：阅读页正文仍然 `selectionBlocks: true` 且不归一。选区 offset 的正确性优先级高于兜底渲染，原 spec 的判断继续有效。
- **C2 归一函数单一真实源**：沿用 `normalizeMathDelimiters` 的既有语义（单趟扫描、保护区原样拷贝、行内保持行内、未闭合原样保留），**零行为改动**地抽到独立模块。`markdown-client.ts` 是 `'use client'` 且 import `@/components/wiki/*`，worker（Node 进程）直接 import 会拉进整棵 React 组件树，故必须抽离而非跨层 import。
- **C3 归一点必须在 validate 之前**：`validateChangeset` / diff 预览 / `applyChangeset` 三者看到的必须是同一份最终内容，否则「校验过的」「预览的」「写下去的」三者分叉。
- **C4 无豁免**：revert 与手工编辑保存都归一。
  - revert 豁免 = 给「把 `\(` 放回 vault」开后门；代价是恢复结果非字节级等同历史版本，但**渲染等价**，且 diff 预览会如实展示。
  - 手工编辑豁免无意义：编辑器预览（`renderMarkdown` 不带 `selectionBlocks`）本来就归一显示，保存后源码跟上才叫所见即所得。
- **C5 公式体内的 `\(` 不动**：`\text{第 \(m\) 行}` 是 KaTeX 合法写法。已实测：KaTeX 对 `\text{第 \(m\) 行}` 与 `\text{第 $m$ 行}` 产出完全相同的 MathML/HTML。既有的「`$…$` / `$$…$$` 保护区原样拷贝」正好覆盖这一点，2026-09-03 评审里「公式体内合法 `\(` 记录不处理」这条判断经实测成立，**不得**为了消灭残留而放宽保护区。
- **C6 归一作用于整个文件字符串（含 frontmatter）**：不做 body-only 切分——那需要反序列化 YAML 再写回，会改动 frontmatter 的格式与键序（`assembleWriterPage` 刻意避免的事）。frontmatter 里出现 `\(` 极罕见，且归一无害（`summary` 里的 `$x$` 不参与渲染）。
- **C7 不扩识别范围**：`\begin{equation}` 等其它 LaTeX 环境仍不处理，沿用 2026-09-03 已定语义。

## 方案

### 1. 归一函数抽离（零行为改动）

- 新建 `src/lib/math-delimiters.ts`，原样迁入 `normalizeMathDelimiters`。
- `src/lib/markdown-client.ts` 改为 import + re-export，既有 import 路径与既有测试全部不动。

### 2. 落库侧归一点

| 落点 | 覆盖 |
|---|---|
| `server/wiki/wiki-transaction.ts::createChangeset` | 13 个写入调用点的唯一漏斗：ingest / fix / curate / image-insert / commit-pending / narrow-write / page-ops / page-operation-plan / history-revert / 手工编辑保存 |
| `server/subjects/subject-archive.ts` 导入落盘前 | ZIP 导入是**绕过 Saga** 的唯一正文写入路径（`subject-archive.ts:171` 裸 `writeFileSync`） |

- 判据：`action !== 'delete'` 且 path 形如 `wiki/**/*.md`。资产、raw、sidecar 一律不碰。
- 发生替换时 `console.warn` 一行，让「模型又吐了 `\(`」在 job 日志里可观测——prompt 加固的效果才有反馈。

### 3. 顺带修好的一致性缺陷

`planHistoryRevert` 的 diff 预览用的是归一前的 `entries` 数组，而写入用的是 `changeset.entries`。加了归一后两者会分叉，改成预览也读 `changeset.entries`。

### 4. prompt 加固（第二道防线，非替代）

- `examples/skills/ingest-writer.md` / `ingest-writer-outline.md` / `ingest-writer-section.md` / `ingest-enricher.md`：补 `$…$` / `$$…$$` 强制条款，`version` +1。
- `agents/skills/builtin-manifest.ts::BUILTIN_UPGRADE_HASHES` 追加当前 examples 副本的 sha256——否则用户 vault 里 `.llm-wiki/skills/` 的旧副本不会自动升级，改了 `examples/` 等于没改。
- `llm/prompts/{fix,curate,merge,split}-prompt.ts`：这几条同样会写回正文，各补一句。

### 5. 存量修复

`scripts/repair-math-delimiters.ts` + `npm run vault:repair-math-delimiters`，完全复刻 `repair-quiz-separator.ts` 的安全模型：默认 dry-run、`--apply` 才写、全程 `acquireVaultLock()`（vault 是跨进程并发写仓库）、落盘后按 subject `indexTouchedPages`、**不做任何 git 操作**（提交时机留给使用者）。

存量影响面（写 spec 时实测）：

| 页面 | `\(` 处数 | 归一后 KaTeX 节点 | `katex-error` |
|---|---|---|---|
| eigenvalues-and-eigenvectors | 118 | 0 → 402 | 0 |
| matrix | 104 | 0 → 336 | 0 |
| linear-transformations | 97 | 0 → 362 | 0 |
| matrix-rank | 57 | 0 → 237 | 0 |
| vector-spaces | 19 | 0 → 56 | 0 |

这 5 页在 DB 里没有 `page_highlights`、没有 quiz 类 `page_evidence`，改写正文不会打掉存量标记（高亮的块内坐标建立在渲染文本上，quiz 的 `data-quiz-id` 由题面纯文本派生——两者都会被公式渲染改变，故必须先确认为空才动手）。

## 成功标准

1. `/wiki/matrix` 浏览器实测：`.katex` 节点数 > 0，公式正常渲染。
2. 任何经 `createChangeset` 的 wiki md 写入，落盘内容不含数学定界符 `\(` / `\[`（公式体内的除外）。
3. ZIP 导入同上。
4. 存量 5 页修复且 `content_hash` / FTS 同步。
5. `npm test` 全绿。

## 评审处置

（待合并前由干净上下文子代理基于 commit 范围评审后回填）

## 实现偏差与验证记录

（待回填）
