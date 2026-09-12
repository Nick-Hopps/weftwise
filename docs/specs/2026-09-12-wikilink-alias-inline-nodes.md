# Spec：别名内含行内结构的 wikilink 不再断裂

日期：2026-09-12
状态：渲染层实现完成、走查通过、评审已全部处置；vault 内容修复（T6）待合并后执行

## 触发

Nick：「正文中出现 `[[linear-equation-systems|它的核心问题看似简单——如何求解形如 Ax=b 的线性方程组——但由此发展出的向量、矩阵、行列式、特征值等工具]]` 这样的内容是什么情况，健康检查没有问题」

现场：`data/vault/wiki/linear-algebra/linear-algebra-overview.md:15`，阅读页把整个 `[[…]]` token 连同 `|`
字面渲染出来，中间的 `$A\mathbf{x}=\mathbf{b}$` 却正常排成了 KaTeX。

## 根因

`src/lib/markdown-client.ts` 的插件顺序是刻意的（:520-525 的注释）：remark-math 先跑、wikilink 扫描后跑，
好让公式内部的 `[[` 碰不到链接扫描器。但 wikilink 扫描器 `splitTextForWikiLinks()`（:127）
**只在单个 text 节点内做正则匹配**。

于是别名里一旦出现任何会被 mdast 切成独立节点的行内结构（`$…$`、`**粗体**`、`` `代码` ``、
`\(…\)`——后者被 `normalizeMathDelimiters` 归一成 `$…$`），`[[` 与 `]]` 就落进了两个不同的 text 节点，
正则再也匹配不上，token 原样输出。

本轮复现（临时测试，跑完已删）：

```
math=true : <p>…。[[linear-equation-systems|它的核心问题…形如 <span class="katex">…</span> 的…工具]]，…</p>   ← 断裂
math=false: <p>…。<a href="/wiki/linear-equation-systems">它的核心问题…$A\mathbf{x}=\mathbf{b}$…</a>，…</p>   ← 成链
```

阅读页 `components/wiki/page-renderer.tsx:86` 正是 `math: true`，故这页必然漏。

**健康检查为何不报**：lint 走服务端 `extractWikiLinks()`，在 raw markdown 上跑正则，别名里没有方括号，
它能完整解析出 `target=linear-equation-systems`，目标页存在 → 不是 broken-link。9 类 finding
（`lib/contracts.ts:636`）没有一类检查别名形态或渲染可行性。链接图层面这条完全健康——不报是对的，
这是渲染缺陷，不是数据缺陷。

**内容从哪来**：vault 提交 `224da38`（2026-09-03），job `f8fea9fc` 类型 `ingest`——创建该页时 writer
直接写出的整段 prose 锚点，不是事后 `wiki.link.ensure` 包的。（`narrow-write.ts:216-219` 在
`displayText` 不传时锚点默认就是整个 `oldString`，对长度与跨句没有约束，同样敞口，本次范围外。）

## 影响面

全 vault 扫描「别名内含行内标记的 wikilink」：**1 个文件 1 处**，即上述 overview 页。

## 决策

- **修复范围**（Nick 选）：**渲染层兜底 + 就地修这页正文**。写入层约束（writer prompt /
  `buildLinkEnsureEdit`）与新增 lint finding 类型**本次不做**，记为后续。
  理由：渲染层治本，存量与未来内容都不用回改；写入层另加约束属于另一棵决策树，不混进来。
- **别名呈现**（Nick 选）：**保留行内渲染**。`[[ ]]` 之间的行内节点（text / inlineMath / strong /
  inlineCode 等）原样搬进链接的 children，链接文本里的公式照常排成 KaTeX，与 Obsidian 行为一致。
  不采用「别名降级为纯文本」——那样链接里会裸露 LaTeX 源码。

## 设计

`visitMdast()` 从「逐 text 节点切分」改为「在同一 parent 的 children 序列上跨节点扫描」：

1. 在 text 节点中找 `[[`；从该位置起，**只在后续兄弟 text 节点中**找 `]]`。
2. `[[` 与 `]]` 之间的全部节点收进新 wikiLink 节点的 `children`。
3. **target 段（`|` 之前）必须完整落在起始 text 节点内**。若 target 本身被切碎
   （如 `[[**page**|x]]`），视为非法，不成链、原样保留——避免为畸形写法造语义。
4. 无别名（无 `|`）时整个 inner 必然落在单个 text 节点内，退化为现有行为，零变化。
5. wikiLink 节点去掉写死的 `data.hChildren`，改带真 `children`；`data.hName='a'` 与 hProperties 不变。
   `mdast-util-to-hast` 的 unknown handler 对无 `value` 的节点走 `state.all(node)` 递归转换 children，
   再由 `applyData` 用 hName 改标签、合并 hProperties（已核 `node_modules/mdast-util-to-hast/lib/state.js:407`）；
   rehype-react 的 `a` 映射本就把 `props.children` 透传给 `WikiLink`，组件签名已接受 `children`。

## 不变量（实现必须守住，逐条配回归测试）

| 不变量 | 为什么 |
|--------|--------|
| **quiz 的 `data-quiz-id` 不得变** | `collectPlainText()` 靠 `'children' in node` 判 parent；wikiLink 节点**现在没有 children**，故题面里的链接文本**不计入** hash。改带 children 后若不显式排除，存量 quiz id 会集体漂移，用户做过的题的 `page_evidence` 全部失效 |
| 公式**内部**的 `[[` 仍不成链 | 只扫 text 节点、不扫 math 节点的 value，天然满足；但要有测试钉住 |
| 不跨块级边界 | 扫描限定在同一 parent 的 children 序列内，`[[` 与 `]]` 分处两段时不成链 |
| 未闭合 `[[` 原样保留 | 不吞后文 |
| 顶层块 offset 不变 | `remarkSelectionBlocks` 只透传顶层块 position，本改动只动内联子节点；块级高亮锚点不受影响 |
| `wikiLink` 节点类型不外泄 | 已核：该类型只在 `markdown-client.ts` 内部使用，无外部消费方 |

已知且接受的代价：这页那段的**渲染文本**会从 `[[x|长句]]` 变成 `长句`，块内高亮用渲染文本坐标
（`quote` + `occurrence`），若该段已有高亮会漂一次。全库仅此 1 处，可忽略。

## 范围外

- writer prompt / `buildLinkEnsureEdit` 的别名形态与长度约束
- 新增「别名畸形」lint finding 类型
- `eigenvalues-and-eigenvectors.md` 等页使用 `\(…\)` 定界符的既有形态

## 成功标准

1. 含行内公式别名的 wikilink 在 `math: true` 下成链，链接文本内公式渲染为 KaTeX，页面无 `[[` / `]]` 字面。
2. 上表全部不变量有测试钉住，`npx vitest run` 全绿。
3. `linear-algebra-overview.md:15` 的整段锚点缩成短锚点，语义不变。
4. 阅读页实机走查该页，链接可点、peek 正常、公式排版正常。

## 实现偏差（相对设计的两处补充）

1. **不成链的 token 改为原样保留**。旧实现里 `target` 解析为空（`[[|别名]]`）时，正则已消费掉整个
   token 却不产出任何节点——那段字从正文里凭空消失。新实现对所有不成链的情形（未闭合、跨块、
   target 被切碎、target 为空）一律吐回原文。用户写错了要看得见，静默吞字最难排查。已加测试钉住。
2. `linkifySiblings` 里 `const value: string` 的显式标注不可省：`rest` 在循环中被赋成
   `buildWikiLink(value, …)` 的结果，推断链绕回 `value` 自身，TS 会判 TS7022。

## 验证记录（2026-09-12 本轮实跑）

| 项 | 命令 | 结果 |
|----|------|------|
| 全量单测 | `npx vitest run` | 370 files / 3428 tests passed；评审处置后重跑 **3449 passed** |
| 类型 | `npx tsc --noEmit` | exit 0，无输出 |
| Lint | `npm run lint` | 无 Error；`markdown-client.ts` 无告警（其余告警为既有） |
| 实机走查 | 数据副本 + `next dev -p 3100`，开 `linear-algebra-overview` | 正文零 `[[` / `]]`；那条链接 `href=/wiki/linear-equation-systems`、`hasKatex: true`（公式在链接**内部**）；截图见会话 |

走查刻意在 vault 内容修复**之前**做：内容一改触发场景就没了，渲染层的实机证据也就取不到。
主工作区当时已有 dev 占用 3000 端口，故复制一份 vault + DB 到 scratchpad 起独立实例，零干扰。

## 评审处置（干净上下文子代理，只给 spec 与 commit 范围 diff）

评审方自行做了两项验证，值得记下：把实现换回改动前版本跑新测试（`5 failed | 9 passed`，
证明 `8b692b46` 确系改动前的真实 quiz hash）、以及删掉 `collectPlainText` 的
`wikiLink` 保护做变异测试（两条 quiz 测试同时转红，证明不是永真断言）。

| 档 | 结论 | 处置 |
|----|------|------|
| Critical | 无 | — |
| Important 1 | 别名含 markdown 链接时被整个搬进 children，渲染出**嵌套 `<a>`**（hydration mismatch），且提取侧一条都不认 | **采纳并修复**。实跑复现：`见 [[page\|参见 [论文](url) 的推导]]` → `<a href=/wiki/page>…<a href=url>论文</a>…</a>`，`extractWikiLinks` 返回 `[]`。属本次引入的回归（改动前这里是无害的字面文本） |
| Important 2 | 扫描器只挡 `[[`，而提取侧正则拒绝 token 内**任何**方括号，渲染侧因此凭空造出链接图里不存在的目标 | **采纳并修复**。实跑复现：`[[a]b]]` → 一条指向 `/wiki/ab` 的可点链接、提取侧 `[]`；目标不存在也永远不会被 broken-link 发现。我另补出评审未列的同源用例：`[[matrix\|向量 [a,b] 的范数]]` 同样成链而提取侧不认 |
| Minor 3 | 「未闭合 `[[` 不吞后文」这条不变量实际不成立——会一路吞到本块内任意后续 `]]`，把一条合法的 `[[b]]` 吃掉 | **采纳并修复**。实跑复现：`见 [[a\|含 $x$ 未闭合 然后 [[b]] 收尾` → 渲染给出 `/wiki/a`，提取侧给的是 `b`。由 Important 2 的方括号判据一并治掉 |
| Minor 4 | `targetPart` 的守卫没有被任何测试覆盖——`[[**matrix**\|矩阵]]` 在 `pipeIdx === -1` 就返回了，根本走不到那一行 | **采纳并补测**。核实属实：删掉该行测试依然全绿。补 `见 [[a[b\|含 $x$ 的别名]] 收尾`，它能真正走到跨节点分支的 target 检查 |
| Minor 5 | 多条链接 / 相邻链接 / 成链后 `rest` 承接没有测试（评审实跑确认行为正确，但没钉住） | **采纳并补测**。补 4 条：同行两条、紧挨两条、跨节点链接后紧跟一条（覆盖 `endIndex` 跳转 + `rest` 承接）、`[[a\|b\|c]]` 的别名归属（与提取侧 `splitOnFirst` 对齐） |
| Minor 6 | `linkifySiblings` 的非 text 分支没有重置 `rest`，目前不可达但依赖 `buildWikiLink` 的返回值约定 | **技术性异议，只加注释不加代码**。评审自己也判定不可达（`endIndex` 只会指向 text 节点），而补一句 `rest = null` 在约定真被破坏时是**静默丢字**，比让尾巴串进下一个 text 节点更难排查——丢了的字没人看得见，串了的字一眼能发现。改为把不变量、保证者、以及「宁可串字不可丢字」的取舍写进注释 |
| Minor 7 | quiz hash 对比测试可能空对空（`quizId` 匹配不到返回 `null`，两边都 null 也算过） | **采纳并修复**。加 `expect(idWithout).not.toBeNull()` 先证明对照组真渲染出了 quiz |
| Minor 8 | 成功标准 3（缩短那页锚点）不在这批提交里 | **非遗漏，按 plan 的 T6 执行**：`data/` 在 worktree 里不存在，且走查必须先于内容修复。合并后在主工作区做 |

修法收敛成**一条判据**而不是逐条打补丁：token 内不得出现裸方括号，别名节点按类型递归判定
（`link` / `linkReference` / `image` / `imageReference` / `footnoteReference` 一律拒绝；
**行内代码放行**——提取侧先 mask 掉 `` `…` `` 再匹配，那里的方括号它看不见，拒绝反而制造反向漂移）。

同时新增一条**单向**不变量测试「渲染侧成的链必须是提取侧的子集」。刻意不要求双向相等：
`[[**matrix**|矩阵]]` 这类 target 被切碎的写法提取侧认而渲染侧不认，那是改动前就有的偏差，
且方向安全（页面照显原文，不会捏造目标）。本次不扩大范围去动它。

变异验证（本轮实跑）：移除 `isSafeAliasNode` 守卫 → 4 条测试转红，确认新守卫钉得住。
