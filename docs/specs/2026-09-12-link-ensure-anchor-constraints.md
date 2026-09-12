# Spec：link.ensure 的锚点约束收口

日期：2026-09-12
状态：实现完成，评审已全部处置，已合并（`467fc4e7`）

## 触发

Nick：「把 link.ensure 的锚点约束也收了」

承接 [`2026-09-12-wikilink-alias-inline-nodes.md`](./2026-09-12-wikilink-alias-inline-nodes.md)
的遗留：那次修好了「别名带公式的 wikilink 渲染断裂」，但写入侧仍能再写出整段 prose 当锚点的链接。

## 现状

`buildLinkEnsureEdit`（`server/wiki/narrow-write.ts`）的 `link` 模式在
`displayText` 不传时，锚点**默认就是整个 `oldString`**（:217-219）。已有的约束是：

- 锚点非空、在 `oldString` 内唯一命中（:220-226）
- 锚点必须被某个 **text 节点**完整包含（`isVisibleText`），且不与
  `FORBIDDEN_LINK_ANCHOR_NODES`（`code` / `html` / `inlineCode` / `link` / `image` /
  `linkReference` / `imageReference`）**重叠**（:231-238）
- 不与 CommonMark 字符转义重叠（:239-243）

已核实的两点，影响本次范围：

1. 禁区判据是**重叠**而非包含，所以「锚点里裹着一整条 markdown 链接或图片」**现在已经被拒**
   （上游那次评审在渲染侧发现的嵌套 `<a>`，写入侧本就进不来）。
2. 缺的是三类：**长度无上限**、**可以跨句**、**裸方括号 / `|` 放行**。

## 决策

- **质量判据**（Nick 选）：**长度上限 + 不得跨句**，两条都要。单靠「不跨句」抓不住触发本次
  排查的那个锚点——它 60 多字却一个句末标点都没有（全是破折号和顿号）；单靠长度则放过
  「他走了。我留下」这种短而跨句的写法。上限取 **40 字符**，足够放下最长的中英文概念名。
- **违规处置**（Nick 选）：**硬拒绝并抛错**，与既有约束（`oldString` 多处命中、锚点不在可见
  prose 里）同一种处置。错误信息写清该怎么做，模型会重试并显式传 `displayText`。
  不做自动收窄——截断会切出半截词，且「选哪个词当锚点」是语义判断，该由模型做。

## 设计

新增导出常量 `MAX_LINK_ANCHOR_LENGTH = 40`，与既有 `MAX_METADATA_*` 同一处、同一风格。

在 `link` 分支已有的「非空 / 唯一命中」之后、位置类检查之前，对**最终锚点**（trim 后，
无论来自 `displayText` 还是整个 `oldString`）加三条：

| 判据 | 拒绝理由 |
|------|----------|
| 长度 > 40 字符 | 锚点是概念名不是句子 |
| 含句末标点或换行 | 同上；跨句锚点必然把整句变成链接文本。中文 `。！？；` 出现即算，英文 `!?;` 后跟空白或位于末尾才算，**英文句点 `.` 不参与判定**（理由见「实现记录 0」） |
| 含 `[` / `]` / `\|` | **正确性**，非口味：方括号会让这条链接在渲染侧与提取侧双双不成立（提取侧正则 `[^\[\]]+?` 拒绝 token 内任何方括号，渲染侧已对齐）；`\|` 进 token 会让别名语义模糊，在表格行里还会多切出两列 |

只作用于 `mode: 'link'`。`unlink` / `retarget` 不动——那两个模式的 `displayText` 必须与
**既有**链接的显示文本逐字相等（:292-293），存量长锚点要能照常解链或改指，
在那里加约束等于把修不好的页面锁死。

错误信息要能指导重试，例如：
`link anchor must be a concept name, not a sentence: 63 chars exceeds the 40-char limit — pass displayText with the shortest phrase that names the target`

## 任务

改动集中在一个纯函数 + 其测试，故不另立 plan：

1. 先补失败测试（`__tests__/narrow-write-link.test.ts`，既有 33 个 it 的同一文件）：
   超长锚点、跨句锚点、含方括号、含 `|`、以及**边界值 40 与 41**；
   同时补「显式 `displayText` 同样受约束」和「`unlink`/`retarget` 不受影响」两条。
2. 实现常量与三条检查，跑绿。
3. 同步 `src/server/wiki/CLAUDE.md`（模块索引 + 变更记录）与 CHANGELOG。
4. 干净上下文子代理评审 → 合并。

## 已知边界（评审实测，记录不修）

跨句判据能被三类构造绕过，都是排版错误或对抗性输入、不是模型的自然输出，且 40 字上限兜着：

```
PASS | 英文句号后无空白      | "He left.I stayed" / "他走了.我留下"
PASS | 全角句点 U+FF0E      | "他走了．我留下"
PASS | 句号后跟零宽空格      | "他走了.​我留下"
```

**逗号/顿号连缀的长句在 40 字内会通过**，这是预期内而非漏网：判据只管「跨句」，不管
「一句话里塞太多」，那种形态唯一的防线就是长度。触发本次排查的那条真实锚点正是这种形态
（全是破折号和顿号）——「两条判据都要」的理由在这里第二次成立。

长度按 UTF-16 码元计，21 个 emoji 算 42 字符会被拒（视觉只有 21 字），偏保守，可接受。
`displayText` 未传时 `anchor` 未 trim，方向与担心的相反：前后空格让长度判定**更严**
（`' ' + 'x'×40 + ' '` 报 42 chars），且这类锚点本来也会被 `assertCompleteStableWikiLink` 拦下，
40 没有被架空。`&nbsp;` 走另一条路——命中 sourceEscapes 检查报「CommonMark character reference」。

两条维护提醒：

- `assertCompleteStableWikiLink` 现在**只剩「首尾空格」这一条测试**在守，删掉它就彻底失去覆盖。
- 变异测试 M4（把跨句判据退回初版 `/[。！？；.!?;\n\r]/`）会立刻红 4 条，证明这次判据改版
  有测试守住，不是无覆盖的即兴修补。

## 范围外（且必须说明白，否则「收口」会给人已全覆盖的错觉）

**本次触发排查的那条长锚点不是 link.ensure 写的，是 writer 写的**（vault 提交 `224da38`，
ingest job `f8fea9fc`，创建页面时一次性产出）。writer / enricher 的正文由
`assembleWriterPage` 组装，不经过 `buildLinkEnsureEdit`，因此本次收口**拦不住同样的写法再次出现**。
要覆盖那条路径得约束 writer 的 prompt 纪律或加产出后校验，属于另一棵决策树。

同样不在本次范围：新增「别名畸形」lint finding、存量内容回改。

## 实现记录

除 spec 预定的三条检查外，实现时另有三处：

0. **句末判据收敛了两版，最终把英文句点整个排除**。
   - 初版 `/[。！？；.!?;\n\r]/`：`Node.js`、`3.14`、`ASP.NET Core` 全被判成跨句。
   - 二版 `/[。！？；]|[.!?;](?=\s|$)|[\n\r]/`（点后跟空白才算）：救回了上面三个，
     但评审实跑发现**「缩写点 + 空格」整类专名仍被误杀**——`St. Petersburg paradox`
     （概率论标准词条）、`Ph.D. 学位`、`U.S. 宪法`、`No. 1 principle`、`et al. 引用`、
     `vs. 对照组`。错误信息还把原因说成「跨句」，模型没有任何线索知道真凶是那个点号，
     而提示「换一个更短的短语」对这类锚点是**无解的**：整个概念名就是最短的命名短语。
   - 终版 `/[。！？；]|[!?;](?=\s|$)|[\n\r]/`：**英文句点不参与判定**。「句末的点」与
     「缩写的点」在无上下文的片段里无法可靠区分，两害相权，放过 `He left. I stayed`
     这种短跨句写法（短、罕见、仍然可读），不误杀一整类词条名；长句由 40 字上限兜底。
     这个代价用一条名为「已知代价」的测试正面钉住，不是遗漏。


1. **工具描述同步**（`agents/tools/builtin/wiki-link-ensure.ts`）：约束写进 tool description 与
   `displayText` 的 `.describe()`。模型看不到这些限制的话，收口只是把一次成功换成一次失败重试。
2. **4 条既有测试改判到新错误信息**。含方括号的 `displayText` 此前由
   `assertCompleteStableWikiLink` 兜底（报「构不成完整 token」），现在被更早、更具体的字符检查
   拦下。**行为没有退化**——仍然拒绝，只是理由从晦涩变成「哪个字符、该怎么改」；这些测试的意图
   是「必须拒绝」而非「必须抛这句文案」。同时补一条用例证明旧防线**未成死代码**：
   `displayText` 不传时锚点是**未 trim** 的 `oldString`，` foo ` 构造出的
   `[[target| foo ]]` 解析回来别名被 trim 成 `foo`，仍由 `assertCompleteStableWikiLink` 拦下。

## 验证记录（2026-09-12 本轮实跑）

| 项 | 命令 | 结果 |
|----|------|------|
| 目标测试 | `npx vitest run src/server/wiki/__tests__/narrow-write-link.test.ts` | 先红 11 条，评审处置后 50 passed |
| 全量单测 | `npx vitest run` | 370 files / 3474 tests passed |
| 类型 | `npx tsc --noEmit` | exit 0，无输出 |
| Lint | `npm run lint` | 无 Error，本次文件无告警 |
| 变异测试 | 把 `ANCHOR_SENTENCE_BREAK_RE` 换成 `/(?!)/` | 6 条跨句用例转红；还原后 50 passed |

## 评审处置（干净上下文子代理，只给 spec 与 commit 范围 diff）

评审方做了三件本轮值得记下的验证：47 条真实感锚点的误伤探针、63 条锚点在**新旧实现上对跑**的
差分（确认没有「旧拒新接受」的方向）、以及 6 个变异体全部被杀。

| 档 | 结论 | 处置 |
|----|------|------|
| Critical | 无 | — |
| Important 1 | 「缩写点 + 空格」整类专名被判跨句：`St. Petersburg paradox` / `Ph.D. 学位` / `U.S. 宪法` / `No. 1 principle` / `et al. 引用` / `vs. 对照组` 等 11 条，旧实现全部接受、新实现全部拒绝 | **采纳并修复**。自己实跑复现 8 条后，按评审建议把英文句点整个排除出判据（见「实现记录 0」终版）。评审指出既有测试恰好只收了「缩写后无空格」那一种（`e.g.前置条件`），用例选法本身把问题遮住了——已换成 10 条含空格的专名正例 |
| Minor 1 | `\|` 的错误信息说「resolves nowhere」与实现不符：`parseLinkInner` 用 `splitOnFirst`，`[[target\|a\|b]]` 解析正常、alias 就是 `a\|b` | **采纳并修复**。两种危害拆开写：方括号让 token 不可解析，`\|` 是模糊 alias 边界 + 在表格行里多切单元格。评审顺带指出这条检查**修掉了一个真实缺陷**（旧实现会把 `a\|b` 写成 `[[target\|a\|b]]`），已补进 CHANGELOG |
| Minor 2 | 工具描述比实现更严，模型会白白避开 `Node.js` / `v1.2.3` 这类合法锚点 | **采纳并修复**。描述精确到字符级，并正面举例「A period is fine — Node.js 和 St. Petersburg paradox 都是合法锚点」 |
| Minor 3 | 三条新检查排在 sourceEscapes 之前，`&period;` 这类实体会报成「跨句」 | **采纳并修复**（评审判为「可不改，记录即可」，但英文句点排除后剩下的 `;` 恰好是 `&amp;` / `&nbsp;` 这类实体的结尾字符，误报概率反而升高，故改）。三条检查整体挪到位置类检查之后 |
| Minor 4 | 跨句用例的断言正则 `/sentence\|句\|concept name/i` 判别性不足——`concept name` 也出现在长度超限的错误里 | **采纳并修复**。收紧成 `/sentence boundary/i`；方括号那条的 `/\\\|/` 分支几乎匹配任何含竖线的文案，一并收紧成 `/must not contain/i` |
