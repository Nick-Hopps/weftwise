# LaTeX 定界符归一化（`\[ \]` / `\( \)` → `$$` / `$`）

## 目的

LLM 生成的解释卡片与 Chat 回答常用 LaTeX 原生定界符 `\[…\]` / `\(…\)` 写公式，而渲染管线 remark-math 只认 `$$…$$` / `$…$`，公式会以原文露出。

## 约束

- **C1 不与 `selectionBlocks` 同用**：归一改变字符串长度，透传到 DOM 的块级 offset 会与服务端切片的原始正文错位，阅读页选区整页失效。故 `renderMarkdown` 只在 `math && !selectionBlocks` 时归一；阅读页正文若将来出现 `\[`，应在 ingest 落库侧处理，而非渲染端。
- **C2 单趟扫描**：替换产物不得再被二次扫描（`\[ a \(b\) c \]` 否则变 `$$ a $b$ c $$`）；避免正则回溯的二次方开销（40 KB 未闭合堆叠从 376 ms 降至 < 100 ms 断言）。
- **C3 行内保持行内**：`\[…\]` 仅在独占成行时输出块级 `$$` 段；嵌在行内输出行内 `$$…$$`，否则撕裂列表 / 引用 / 表格 / 标题。
- **C4 保护区原样拷贝**：围栏 / 行内代码、已有 `$…$` / `$$…$$`、`\\` 转义对（`\\[1em]` 是换行加间距）。
- **C5 流式友好**：未闭合定界符起其后内容原样保留。
- **P1 prompt 加固**：`explain-card-prompt.ts` 明令只用 `$` 定界符。归一是兜底，不是替代。

## 评审处置（commit 范围独立评审）

| 级别 | 意见 | 处置 |
|---|---|---|
| Critical | 归一化破坏 `selectionBlocks` offset | 采纳 → C1，加回归测试断言 offset 与原文一致 |
| Important | 单行 `\[…\]` 强拆段落撕裂容器块 | 采纳 → C3 |
| Important | display 替换后被 inline 二次扫描产生 KaTeX 报错 | 采纳 → C2 |
| Important | Markdown 转义 `\[链接\](url)` 被误判为公式 | 记录不处理：固有二义性，prompt 已禁 `\[`；启发式判定收益低于误判风险 |
| Important | 公式体内合法 `\(` 使行内匹配提前收口（`\( f\(x\) \)`） | 记录不处理：数学模式内 `\(` 本身非法 KaTeX，属 LLM 错误输出，不替其编造语义 |
| Minor | 未闭合 `\[` 堆叠二次方回溯 | 采纳 → C2 单趟扫描 |
| Minor | `$5 和 \(x\) 共 $10` 货币符号被当已有公式保护 | 记录：与 remark-math 自身行为一致 |
| Minor | 未闭合行内反引号后的 `\(x\)` 仍会被改写 | 记录：CommonMark 把未闭合反引号当字面，最终渲染为公式，可接受 |

## 后续（2026-09-15 回填）

C1 的后半句「阅读页正文若将来出现 `\[`，应在 ingest 落库侧处理」**当时没有落实**，于是它真的发生了：
linear-algebra 的 5 个页面共 1393 处公式整页渲染失败。P1 的 prompt 加固也只写进了 `explain-card-prompt.ts`，
真正写正文的 writer / enricher / fix / merge / split / supplement 六条全被漏掉。

现已补齐：归一接进 Saga `createChangeset` 与 Subject ZIP 导入，六条 prompt 补禁令，存量走一次性 repair 脚本。
**本 spec 的渲染端门控与全部约束一字未改**，C1 继续有效。
见 `docs/specs/2026-09-15-math-delimiter-write-side-normalization.md`。

另：评审里「公式体内合法 `\(` 记录不处理」那条，2026-09-15 实测确认是**对的**——KaTeX 对 `\text{第 \(m\) 行}`
与 `\text{第 $m$ 行}` 产出完全相同的 MathML/HTML，所以那不是 LLM 错误输出，而是合法写法，保护区必须保留。

## 成功标准

- `src/lib/__tests__/markdown-client-math-delimiters.test.ts` 全绿（纯函数 9 例 + 渲染 7 例）。
- 既有 `markdown-client.test.ts` 的 selectionBlocks offset 用例不变。
