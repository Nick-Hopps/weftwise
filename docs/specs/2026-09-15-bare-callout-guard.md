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

- `npm test`：376 文件 / 3546 用例全绿；`npx tsc --noEmit` 退出码 0；`next lint` 无新增警告。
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

评审报告在 I-2 之后被截断，后半段（剩余 Important 与全部 Minor）未取回，本轮只处置了已收到的四条。
