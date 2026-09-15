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
- **C2 归一函数单一真实源**：沿用 `normalizeMathDelimiters` 的既有语义（单趟扫描、保护区原样拷贝、行内保持行内、未闭合原样保留），抽到独立模块（抽离本身零行为改动；唯一的行为修正见 C8）。`markdown-client.ts` 是 `'use client'` 且 import `@/components/wiki/*`，worker（Node 进程）直接 import 会拉进整棵 React 组件树，故必须抽离而非跨层 import。
- **C3 归一点必须在 validate 之前**：`validateChangeset` / diff 预览 / `applyChangeset` 三者看到的必须是同一份最终内容，否则「校验过的」「预览的」「写下去的」三者分叉。
- **C4 无豁免**：revert 与手工编辑保存都归一。
  - revert 豁免 = 给「把 `\(` 放回 vault」开后门；代价是恢复结果非字节级等同历史版本，但**渲染等价**，且 diff 预览会如实展示。
  - 手工编辑豁免无意义：编辑器预览（`renderMarkdown` 不带 `selectionBlocks`）本来就归一显示，保存后源码跟上才叫所见即所得。
- **C5 公式体内的 `\(` 不动**：`\text{第 \(m\) 行}` 是 KaTeX 合法写法。已实测：KaTeX 对 `\text{第 \(m\) 行}` 与 `\text{第 $m$ 行}` 产出完全相同的 MathML/HTML。既有的「`$…$` / `$$…$$` 保护区原样拷贝」正好覆盖这一点，2026-09-03 评审里「公式体内合法 `\(` 记录不处理」这条判断经实测成立，**不得**为了消灭残留而放宽保护区。
- **C6 归一作用于整个文件字符串（含 frontmatter）**：不做 body-only 切分——那需要反序列化 YAML 再写回，会改动 frontmatter 的格式与键序（`assembleWriterPage` 刻意避免的事）。frontmatter 里出现 `\(` 极罕见，且归一无害（`summary` 里的 `$x$` 不参与渲染）。
- **C7 不扩识别范围**：`\begin{equation}` 等其它 LaTeX 环境仍不处理，沿用 2026-09-03 已定语义。
- **C8（评审逼出）display 的排版必须逐行「剥容器前缀 → 重铺容器前缀」**。原实现是 `body = slice(…).trim()` 加顶格输出，同时踩两个坑，**两个坑都真实发生过**：

  1. **列表缩进被吃掉**（评审 C1）。判据 `isBlankTo(lineStart(i), i)` 把「行首到 `\[` 之间只有空白」算作独占成行，却一律顶格输出。缩进非空即意味着它在列表项 / 有序步骤里，顶格会把容器撕开——实测 mdast 变成 `listItem > [paragraph, math(空)]` 加两个顶层游离节点：公式退回字面文本、列表被撕开、紧随其后的正文被未闭合的 math 节点吞掉、**从页面上消失**。

  2. **blockquote 前缀被当成公式内容**（评审二轮 Critical，**这一条我实际写进过 vault**）。`> ` 让 `isBlankTo` 为 false，于是落到行内分支，内部行的 `> ` 被原样拼进 `$$…$$`：`> $$> x = 1\n>$$`。remark-math 的 flow math 把开栏 `$$` 之后同行的文字当 **meta 丢弃**，`>$$` 随即闭合 → **空 math 节点，公式内容整段消失**。enricher 的 `[!diagram]` / `[!quiz]` callout 正是这个形态。

  这是 2026-09-03 的 C3（「否则撕裂列表 / 引用 / 表格 / 标题」）在实现上只兑现了一半：当时唯一的容器用例 `- 项目 \[ x=1 \] 后` 是**行内**形态，走 else 分支，块级分支从未被测过。此前该函数只作用于解释卡片 / Chat 的瞬时渲染，产物落进 vault 并 commit 之后，性质从渲染 bug 变成**持久化内容损坏**。

  **修法**：display 分支改由 `layoutDisplay(raw, prefix, closesLineEnd)` 统一处理。
  - 容器前缀判据 `/^[ \t]*(?:>[ \t]*)*$/`——空白、`> `、`> ` + 缩进都算容器；行首有正文的不算（那是真·行内）。
  - 逐行剥掉 `\[` 那行的前缀（空行容忍 `>` 比 `> ` 少一个空格），再在输出的 `$$` / 各内容行 / 闭合 `$$` 上统一铺回去。
  - **任何一行的前缀对不上就整对拒绝归一**、原样保留、计入新的 `skipped`。混合缩进下怎么铺都是猜，而猜错的代价是吞掉公式内容；保持字面至少只是「丑」，且与今天一致。
  - 顶格时 prefix 为空串，输出逐字节不变。
  - 连带的行为统一：`> \[ x=1 \]` 从行内 `> $$x=1$$` 改为块级 `> $$\n> x=1\n> $$`。两者都正确渲染，但单行走行内、多行走块级正是这个 bug 类的来源，不再分叉。

  **`skipped` 必须可见**：repair 脚本把拒绝项计入报告并单独警告，那些位置仍然是坏的。静默拒绝与静默改坏是同一类错误。

- **C9 验收判据必须看公式内容，不能看节点计数**。第一轮 `--apply` 之后我查了三项：`.katex` 节点数（337）、`.katex-error` 数（0）、正文 LaTeX 字面残留（0），**三项全部「通过」**——而 `matrix-rank.md` 的两处 callout 公式内容已经一个字符都不剩。空 math 节点照样产生一个 `.katex` 节点、不报错、不留字面。判据改为比对 KaTeX 的 `annotation encoding="application/x-tex"` **内容集合**，并断言空公式数为 0；测试里以 `renderAsStored()`（先归一再按阅读页配置渲染）复刻真实链路。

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

这 5 页在 DB 里没有 `page_highlights`、没有 `explain_cards`、没有 quiz 类 `page_evidence`（`--apply` 前后各查一次确认），故改写正文不会打掉存量标记。

**派生物失配机制（评审逼出的完整版）**——挂在正文**渲染结果**上的东西有三类，不是两类：

| 派生物 | 失配机制 | 后果 |
|---|---|---|
| `page_highlights.anchor_json` | 块锚点先比 `(offset, 块原文相等)`，失败回落「块原文全文唯一出现」（`lib/block-anchor-resolve.ts`）。归一改了块原文，两级都落空 | 降级为「未锚定」，高亮从页面消失 |
| `explain_cards.anchor_json` | 同上（同一个 `PersistedMarkdownBlockAnchor`）。**初版 spec 漏了这张表** | 解释卡片脱锚 |
| quiz 类 `page_evidence` | `data-quiz-id = fnv1a(collectPlainText(题面))`，而 `collectPlainText` 只收 `text`/`inlineCode`/`code`。`\(x\)` 被 Markdown 当转义、以 `(x)` 计入哈希；归一成 `$x$` 后是 `inlineMath` 节点，**不计入** | id 改变，按旧 id 归档的「答对过」失配。**只影响题面含公式的 quiz**——实测含公式 `67365321`→`a83a320a`，不含公式哈希逐字节不变 |

三者都是 DB 主存、`db:rebuild` 不可重建，失配不可逆。因此 repair 脚本的 dry-run 报告**逐页列出这三类的行数**并在有命中时显式警告，把取舍交给按下 `--apply` 的人——spec 里的一次性人工点查不能替代脚本自己的检查（真实验证：对一个有 1 条高亮 + 9 条 quiz 证据的页面注入 `\(`，报告打出「高亮 1 / quiz 证据 9」）。

## 已知边界

- **经 Saga 的写入会连带归一「无辜页」**。`page-operation-plan.ts::planTagBatch`、`appendTitleRelinkEntries`、`page-ops.ts` 的 backlink repoint、`/api/pages/[...slug]` 的 `rewriteBacklinkText` 都会把**用户没打算编辑的页**的完整正文放进同一个 changeset。若 vault 里还有存量 `\(` 页（repair 未跑，或从别处又进来一批），一次标签重命名就会连带重写它们，上表三类派生物在用户无感的操作里失效。这是 C4「无豁免」的必然推论，不是实现偏差——但 spec 初版只论证了「这 5 页当下为空」，对将来不成立，故记在这里。
- **中文句号写进公式内**（`$$ ... 。$$`）会触发 KaTeX 的 `unicodeTextInMathMode` warning。这是 LLM 的存量内容问题、全库都有（对照组 `determinant` 从来用 `$`、本次未改动，同样 24 条同类 warning），与本次归一无关——归一不会把定界符外的字符吸进公式（实测双向）。以前整页不渲染所以看不见。

## 成功标准

1. `/wiki/matrix` 浏览器实测：`.katex` 节点数 > 0，公式正常渲染。
2. 任何经 `createChangeset` 的 wiki md 写入，落盘内容不含数学定界符 `\(` / `\[`（公式体内的除外）。
3. ZIP 导入同上。
4. 存量 5 页修复且 `content_hash` / FTS 同步。
5. `npm test` 全绿。

## 评审处置

合并前由干净上下文子代理基于 commit 范围（`35486b0b..HEAD`）独立评审，只给 spec 与 diff。

| 级别 | 意见 | 处置 |
|---|---|---|
| Critical | 缩进的独占行 `\[…\]` 归一后顶格，撕裂列表容器并吞掉后续正文 | 采纳 → C8（第一版修法：补缩进） |
| Critical（二轮） | blockquote 内多行 `\[…\]` 走行内分支，`> ` 前缀被拼进公式，**公式内容整段消失** | 采纳 → C8 改为统一的「剥前缀 → 重铺前缀 + 拒绝兜底」，取代第一版；**此条已实际写进 vault，见验证记录** |
| Important | `curate-prompt.ts` 漏改，看门测试也没覆盖它 | 采纳。但**不按建议的位置放**——评审建议加在 `renderOrphanAssignment`，那段只在有孤页时才注入；定界符是格式宪法，放进 `CURATE_AGENTIC_SYSTEM_PROMPT` 的 `wiki_patch` 条目，并补进看门测试 |
| Important | repair 脚本对派生物零检查，spec 的安全论证只是一次人工点查；且漏了 `explain_cards` | 采纳 → dry-run 报告逐页列出三类派生物行数并在命中时警告；spec 影响面补 `explain_cards` |
| Important | 归一会波及 changeset 里的「无辜连带页」，spec 只论证了当下 | 采纳为「已知边界」，不改实现（C4 无豁免的必然推论） |
| Important | 归一作用于 frontmatter 的风险，C6 的「无害」站不住 | 评审报告在此处被截断，未拿到完整论据。自查：`gray-matter` 往返与 `parseFrontmatter` 不受 `$`/`\(` 影响（YAML 里两者都非特殊字符），全量测试含 frontmatter 往返用例未回归。**保留 C6，但标注论据未经第三方完整复核** |
| — | 评审对「quiz 身份必变」的范围描述偏宽 | 技术性收窄：实测**只影响题面含公式的 quiz**（`67365321`→`a83a320a`），题面无公式的哈希逐字节不变。spec 按收窄后的结论记录 |

## 实现偏差与验证记录

### 一次真实的内容损坏（必须记下来）

第一轮 `--apply` 把 C8 第二种形态写进了 vault：`matrix-rank.md` 的 `[!diagram]` 与 `[!quiz]` 各一处，产出 `> $$> \ker(A)…\n>$$`，渲染后公式内容全空（实测 HTML 里 `ker` 一个字符都不剩）。

**为什么没被当场发现**：见 C9——当时的三项验收指标对「空 math 节点」全部失灵。

**处置**：从落盘前留存的原始副本恢复 5 个文件 → 修好 `layoutDisplay` → 重跑 `--apply` → 按 C9 的内容级判据重验。

### 验证

- `npm test`：374 文件 / 3516 用例全绿；`npx tsc --noEmit` 退出码 0；`next lint` 无新增警告。
- 修好的归一在 5 个真实原始文件上：`replacements` 336/402/362/237/56、`skipped` 全 0、**空公式 0**、`katex-error` 0。
- 浏览器实测见下方「成功标准」的逐条结论。

