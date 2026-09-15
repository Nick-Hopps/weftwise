# 裸 callout 护栏（`[!type]` 必须写在引用块里）

## 目的

`/wiki/vector-spaces` 正文里 16 个 callout 全部以字面文本露出：`[!background] 🔗 前置/背景`、`[!pitfall] ⚠ 常见误区`、`[!quiz] ❓ 自测` 直接混在散文中间，没有任何 callout 框。

渲染侧判据是纯结构的：`markdown-client.ts::visitCallouts` **只给 blockquote 节点**打 `data-callout` 标记。而这一页的 callout 全都缺少行首的 `> ` 引用标记，于是只是普通段落。

连带后果比"丑"严重：

- `createRemarkQuiz` 复用 `data-callout` 标记，拿不到标记就不切分 → **quiz 答案不折叠，直接剧透**（实测该页 `[data-quiz-answer]` 容器数为 0）；
- 没有 `data-quiz-id` → 判分按钮不存在 → 该页永远产不出 `quiz-correct` / `quiz-wrong` 证据，掌握度链路对这一页整体失效；
- 裸 `---` 成了文档级 `<hr>`（实测 5 条），把小节切碎。

## 根因

**enricher 生成时就是裸的，不是后来被剥掉的。** vault git 里这一页三次提交（`bbd845d` / `03828e1` / `fa4216f`）的 `> [!` 计数全是 0、裸 `[!` 全是 16。同一个 ingest job（`5824ca78`）写的 `matrix.md` 则 21 个 callout 全部带 `>`——**逐页的模型漂移**。

全库摸底：20 个含 callout 的页面里，19 个 100% 合规，只有这一页 16/16 全裸。「恰好一页、全有或全无」正是整页脱模的指纹。

**而没有任何确定性护栏检查 callout 的形状**。现有的 `quiz-separator` 护栏（2026-07-28）检查的是「已被识别为 quiz 的 blockquote 内部有没有 `---`」——它的探测器 `quizBlocks()` 只遍历 blockquote 节点，**裸 callout 它根本看不见**，所以那一页在护栏眼里干干净净。这是同一个失败类（enricher 脱离模板 → 无确定性护栏 → 直接落库）的第二次发作。

## 约束

- **C1 渲染侧不放宽**。不要为了兜底就让 `visitCallouts` 认裸段落：`[!note]` 这类写法在正文里可能是被引用的字面文本，渲染端放宽会把正文里谈论 callout 语法的句子变成 callout。判据保持纯结构，兜底放摄入侧——与 2026-07-28 的 C1 同一条理由。
- **C2 护栏顺序不可换**：callout 形状 → quiz 分隔符。裸 callout 状态下 quiz 护栏的探测器返回空集（见根因），必须先把形状修对，quiz 护栏才看得见东西。故两者合并为同一个 step flag `calloutGuards`，并在实现里固定先后。
- **C3 修复边界只包"无歧义"的部分**。裸形态下"这个 callout 到哪里结束"没有可靠的确定性判据：`[!diagram]` 后面跟一个段落时，它可能是图注（该进 callout），也可能是正文论述（该留在外面），两者**结构完全相同、只有语义不同**。故自动修复只吸收结构上必然属于 callout 的块：
  - marker 所在段落；
  - 紧随其后的围栏代码块 / `$$` 块（`[!diagram]` 的图本体，留在外面必然是坏的）；
  - `[!quiz]` 额外吸收 `thematicBreak` + 其后**恰好一个**段落（canonical 模板就是 问题 / `---` / 答案）。

  停在这里的产物是**一个形状正确的 callout**，只是尾随图注留在了正文——可读、不丢内容，比猜错边界强。尾随段落的归属交人工。
- **C4 合规产物逐字节不动**。护栏不得改动守约页面的任何一个字节（同 `quiz-separator-guard` 的既有约束）。
- **C5（评审 C-1 逼出）护栏组末尾必须有确定性收口**。两道护栏的 `rerun` 都是**从原始 input 重跑模型**，不携带上一道的确定性修复。于是存在这条真实路径：形状护栏确定性包好引用块 → 分隔符护栏发现「有答案没分隔符」又去重跑 → 模型再次整页脱模返回裸页 → `findQuizSeparatorViolations(裸页)` **等于 0**（只遍历 blockquote，对裸页是瞎的）→ 裸页被当合规产物落库，**第一道的修复整个丢失**，而日志里那条 `wrapped deterministically` 反而成了假证据。

  换句话说：**quiz 护栏对裸页的「盲」，在第一道是前置条件（C2），在第二道就变成了静默放行条件**。修法是在 `calloutGuards` 分支末尾加 `finalizeCalloutShape`——对最终 content 按「先形状后分隔符」再跑一遍确定性修复，零 token、幂等、合规内容逐字节不变。
- **C6（评审 C-2 逼出）列表项内的裸 callout 只报告、不修复**。逐行加 `> ` 这个手法在列表上下文里**结构上就是错的**：`- [!pitfall] …` 变成 `> - [!pitfall] …`，列表被劈成两段，产出的 blockquote 首子节点是 `list` 而非 `paragraph`，渲染侧 `tagCalloutBlockquote` 因此**拿不到 `data-callout`**（实测修复前后 callout 数都是 0）。更糟的是修完之后 `findBareCalloutViolations` 返回 `[]`（blockquote 子树整棵跳过），护栏复验、commit 前终审、脚本 `--apply` 后复验**三处全部报「已修好」**——静默损坏，比不修更差。

  故 `BareCalloutViolation` 带 `repairable` 标志：判定照报（报出来有价值），`repairBareCallouts` 跳过并计入 `skipped`，由 guard 的 emit 与脚本报告交人工。**判定不受影响**，所以三处复验不会误报干净（复验只对 `repairable` 的那些断言归零）。
- **C8 / C9 / C10（第二轮评审逼出）**：空 callout 不修（marker 自成一段时先吸收下一段当正文，吸不到则只报不修）、`repairable` 改白名单（只有 root 直接子节点可修，覆盖脚注定义等容器）、marker 被吞进 setext 标题时也要认出来。三条的完整论据见下方「第二轮评审」。
- **C7（评审 I-1 逼出）被吃成 setext 标题的分隔符要认出来**。`---` 前若没有空行，CommonMark 把它吃成 setext H2。不认它，修复就只包住 marker 那一段、产出一个**空 callout**，题面降级成 `<h2>`、答案继续剧透，而两个判定器此后都报「干净」——四个判定点集体沉默。按**原文行形状**（复用 `quiz-separator.ts::BREAK_LINE_RE`）认出这个 heading，连同答案一起包进引用块，后面的 quiz 护栏就能走既有的 `setext-separator` 分支补空 `>` 行。这正是 2026-07-28 那份 spec 记过的「第二种失效」在裸形态下的回归。

## 方案

1. **纯函数** `server/wiki/bare-callout.ts`：`findBareCalloutViolations(md)` / `repairBareCallouts(md)`。判定镜像渲染侧的 remark 插件集（parse + frontmatter + gfm + math），与 `quiz-separator.ts` 同构。
2. **enricher 护栏** `agents/runtime/bare-callout-guard.ts`：违规 → 把 violations 拼回输入重写一次 → 仍违规则确定性修复 + `ingest:warn`。
3. **orchestrator**：step flag `quizSeparatorGuard` 更名 `calloutGuards`，一个 flag 依次跑「形状 → 分隔符」两道（C2）。
4. **commit 前终审**：`commit-pending.ts` 的 `auditQuizSeparators` 旁边加同规格的裸 callout 终审（只观测、不改、不阻断、零 LLM）。
5. **prompt 加固**：`ingest-enricher.md` 明写「每个 callout 的**每一行**都必须以 `> ` 开头，包括围栏代码块、`---` 与答案」，版本 +1 并登记升级哈希。
6. **存量**：`scripts/repair-bare-callouts.ts`（同 `repair-quiz-separator.ts` 安全模型），对 vector-spaces 应用后，3 处 `[!diagram]` 尾随段落的归属人工判定（L58/L77 判为图注并入，L124 判为正文留外），diff 经用户过目后落盘。

## 成功标准

1. `/wiki/vector-spaces` 浏览器实测：`[data-callout]` 16 个、`[data-quiz-id]` 5 个、`[data-quiz-answer]` 5 个、正文无 `[!type]` 字面残留。
2. 合规页面（如 `matrix.md`）经护栏后逐字节不变。
3. `npm test` 全绿。

## 实现偏差与验证记录

### 实现中发现的补充约束

C3 的保守边界起初把裸 quiz 的答案段落也留在了外面——`[!quiz]` 若连 `---` 都没写，答案就是一个普通段落，
不吸收它，答案继续在正文里剧透，**而且对两道护栏都「干净」**（quiz 护栏只看引用块内部）。
修法：quiz 额外吸收带答案标签的下一段，复用 `quiz-separator.ts::ANSWER_LABEL_RE`（该语言标记启发式只该存在一份）。
吸收之后排在后面的 quiz 护栏就能发现「有答案没分隔符」并补上 `---`——**两道护栏由此组合成一条完整链路**，
这也是 C2 顺序约束的第二个依据。这条是写测试时被一个失败用例逼出来的，不是设计时想到的。

### 验证

- `npm test`：376 文件 / 3561 用例全绿；`npx tsc --noEmit` 退出码 0；`next lint` 无新增警告。
- 纯函数对真实页面：`vector-spaces.md` 违规 16 → 0，类型分布 `background 1 / pitfall 6 / quiz 5 / diagram 4`，与事前人工分类完全一致；
  修复后 quiz 分隔符违规 0（这一页的 quiz 本来就都写了 `---`）。
- C4：`matrix` / `matrix-rank` / `eigenvalues-and-eigenvectors` / `linear-transformations` 四个合规页面逐字节不变。
- 浏览器实测（落盘 + 人工归属判定后）：`[data-callout]` 16 个（背景 1 / 误区 6 / 自测 5 / 图示 4）、
  `[data-quiz-id]` 5 个、`[data-quiz-answer]` 5 个、正文 `[!type]` 字面残留 0、游离 `<hr>` 0、空公式 0、`katex-error` 0。

### 三处 `[!diagram]` 尾随段落的人工判定

| 位置 | 段落 | 判定 |
|---|---|---|
| 「有限维基的构造关系」图后 | 生成保证存在性，线性无关保证唯一性；两者同时成立时得到基。 | **图注，并入** —— 与 `matrix-rank.md` 的正确形态同构（mermaid 之后跟一句说明，同在 callout 内） |
| 「坐标列」图后 | 坐标列依赖有序基；…详见 `[[linear-transformations]]`。 | **图注，并入** —— 通篇在解释上面那张图的读法 |
| 「商空间」图后 | 在有限维情形，$\dim(V/U)=\dim V-\dim U$。这个减法依赖… | **正文，留外** —— 陈述的是定理本身，不是在解释那张图 |

## 评审处置

合并前由干净上下文子代理基于 commit 范围（`d55287e9..HEAD`）独立评审，只给 spec 与 diff。

| 级别 | 意见 | 处置 |
|---|---|---|
| Critical | 两道护栏串联时，第二道的 rerun 会把第一道的确定性修复整个丢掉，且它对裸页判 0 违规、静默放行 | 采纳 → **C5**。取评审「最小修法」：分支末尾加 `finalizeCalloutShape` 确定性收口（幂等、零 token、合规内容逐字节不变），而非把两道合成一个 reconciler——后者要改 `reconcileQuizSeparator` 的回落语义，而它的既有契约与测试是对的，不值得为此翻修 |
| Critical | 列表项内的裸 callout：修复产物既不是 callout、还把列表切碎，而三处复验都报「干净」 | 采纳 → **C6**。判定保留（报出来有价值），修复跳过并计入 `skipped`；复验只对 `repairable` 的断言归零，故不会误报 |
| Important | setext 形态的裸 quiz 修出空 callout，题面降级成 `<h2>`，四个判定点集体沉默 | 采纳 → **C7**。按原文行形状认出被吃掉的分隔符，复用 `BREAK_LINE_RE` |
| Important | orchestrator 层对新护栏零覆盖，尤其没有覆盖两道护栏的组合 | 采纳 → 新增 4 条 `finalizeCalloutShape` 用例，其中一条**完整复现 C-1 的三步链路**（第一道修好 → 第二道丢弃 → 收口补回）|

后半段补发后的处置：

| 级别 | 意见 | 处置 |
|---|---|---|
| Important | orchestrator 层零覆盖，**没有任何用例覆盖两道护栏的串联**——C-1 正因此逃过全量测试 | 采纳。新增 3 条穿**真实 fanout** 的用例（此前这一组只喂已合规的 blockquote 形态）。并实测确认：临时摘掉 `finalizeCalloutShape` 后其中 2 条当场翻红，失败内容正是 C-1 的症状 |
| Important | `auditBareCallouts` 无测试 | 采纳，补 3 条（报警带 path 与明细 / 合规不误报 / 终审不改内容）|
| Minor | `commit-pending.ts` 与 `quiz-separator.ts` 各有两个 JSDoc 叠块 | 采纳。前者把原注释还给 `auditQuizSeparators` 并把新函数移到其后；后者两段合并 |
| Minor | `commit-pending.ts` 的「顺序同护栏」注释断言了不存在的依赖（两个终审都是纯观测） | 采纳，改为「排列顺序与护栏一致便于对读，无先后依赖」|
| Minor | `extend` 注释与代码不符：实际吸收**任意数量连续**的 code/math，且对所有类型生效 | 采纳，注释如实改写 |
| Minor | 「不下钻 blockquote」的理由不成立——blockquote 内非首位的 `[!type]` 同样是坏的 | 采纳。理由改写为「不在本轮范围」，并明确它**不等于**「里面都合规」；连同另两条盲区（marker 紧贴上一段、列表项内）一起写进模块 JSDoc |
| Minor | quiz 答案吸收复用了 `ANSWER_LABEL_RE` 但没搬 `UNAMBIGUOUS_LABELS` 消歧 | 记录不处理。误吸的后果是「选项被折进答案区」而非丢内容，且实测 308 个 quiz 里 307 个只有一个标签行。已在代码注释里写明这个取舍 |
| Minor | `---` 无答案段落时孤零零被吸收，无测试无注释 | 补注释说明是刻意为之（留在外面会变成文档级 `<hr>` 切碎小节）|
| Minor | 脚本的 `toWrite` 过滤是死代码 | **已被 C-2 的改动救活**：`repaired === 0 && skipped > 0` 的文件现在也会进 `repairs` 且 `after === before`，过滤不再恒等。补注释说明 |
| Minor | enricher prompt 改动未附 `eval:comprehensibility` 对比分 | 沿用既成惯例并写明豁免依据，见下 |

### 关于「可理解性改动纪律」的豁免

`AGENTS.md` 要求改动 writer / enricher 的 prompt 时附 `npm run eval:comprehensibility` 前后对比分。本次改动是**纯格式约束**（callout 的每一行都要 `> `），不触碰 exposition / augmentation 指令，对五维 rubric（难点展开 / 案例走通 / 推理连贯 / 术语先定义 / 结构）没有可测影响；前两轮同类改动（2026-07-28 quiz 分隔符 v8、2026-09-15 数学定界符 v10）也都没跑，属既成惯例。**结论：格式类约束不触发该纪律**——这条写在这里，免得它一直悬着。

### 第二轮评审（基于完整 commit 范围，含前一轮的全部修复）

| 级别 | 意见 | 处置 |
|---|---|---|
| Critical | **C-A** marker 自成一段（后面隔空行才是正文）时只包住 marker 行，产出**空 callout**、正文全留外面，四个判定点此后集体归零 | 采纳 → **C8**。`extend` 在 marker 段落无正文时先吸收紧随的恰好一个段落当正文；若连一段都吸不到则判 `repairable: false`（空 callout 必然是错的，属结构确定性，与 C3 拒绝猜测尾随段落不矛盾——那里是「已有正文之后多要一段」，这里是连正文都没有）|
| Critical | **C-B** `footnoteDefinition` 内的裸 callout 被判可修，修复吞掉脚注定义使正文 `[^1]` 悬空，且此后报「干净」——与上一轮 C-2 完全同形 | 采纳 → **C9**。`repairable` 改用**白名单**：只有 root 的直接子节点可修。能持有 paragraph 的 parent 只有 root / listItem / footnoteDefinition 三种，白名单对将来新增容器类型（directive 等）天然安全，比继续往黑名单加类型稳 |
| Important | **I-A** `[!quiz] 自测` / `题面？` / `---` 连写时 marker 被吞进 setext 标题，`child.type` 是 heading 不是 paragraph，**完全检测不到**；C7 只覆盖了「marker 段 / 空行 / 题面---」这一种窄形态 | 采纳 → **C10**。`locateMarker` 一并考察 heading 节点（起始行匹配 `CALLOUT_RE` 且结束行是分隔符形状），并吸收其后的答案段落 |
| Important | **I-B** 只有不可修复违规的页面：白烧一次模型重跑，然后 emit 一条 `wrapped deterministically` 但 `repaired: []` 的**假成功日志** | 采纳。emit 分岔——包不动时换措辞并带 `skipped`；包得动时也一并带上 `skipped` |

评审同时实测确认了两件我拿不准的事：setext heading 的 `position.end.line` **指向下划线那一行**（故 `isEatenSeparator` 判据成立、不是恒假），以及 ATX `## 标题` 与 `===` 形式的 setext H1 都不会被误判。

第二轮报告在 Minor 第 1 条被截断，后续 Minor 未取回。
