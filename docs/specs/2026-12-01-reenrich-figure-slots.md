# 存量页的图位：re-enrich 时把字符画换成图位并补图

日期：2026-12-01 · 状态：已批（2026-12-01） · 前置：`4904a584`（图位与核查过的位图，见 `docs/specs/2026-12-01-figure-slots.md`）

## 目的

让有图位功能之前写成的页面，在 re-enrich 一次之后，和新采集的页面一样：需要「看见」的地方有核查过的图，没有用字符画模拟空间结构。

触发：第一步只覆盖新采集。`/wiki/guitar-fretboard-and-octaves` 这类存量页里的 19 个文字块仍在，吉他主题 11 页共 135 个，其余主题合计 29 个（不全是模拟空间结构）。

## 现状

- **填图与核查已覆盖 re-enrich**：re-enrich 的 enricher 步骤已打开 `resolveFigureSlots`，正文里只要出现图位就会被填好或退化成文字说明；enricher 的生图工具也走同一核查。第一步验收已在 re-enrich 上实测出图。
- **缺的是谁来写图位**：re-enrich 的流程是「`reenrich-supplement` 补正文 → enricher → verify」，没有 writer。补正文 skill（v3）只许插入讲解或最小改写单句，明令「结果必须是原文的严格超集、正文只增不减」，不许新增 `[!type]` callout；它不知道图位，也不能动字符画。
- **代码护栏不是障碍**：补正文的确定性护栏是 `FIDELITY_PROFILES.supplement`——正文长度不低于原文 95%、wikilink 只增不丢、标题不减、frontmatter 不变。把字符画换成「表格 + 图位」通常不缩水；真正的限制在 skill 文本。护栏不过时补正文会重写一次，仍不过则回落原文（不阻断后续阶段）。

## 决策（盘问结论）

1. **入口**：复用现有 re-enrich，逐页触发（页面或对话里发起）。不加批量入口，不加 Health 检查项。
2. **信息多到一张图装不下时拆开处理**：文字块里成表的数据改写成 Markdown 表格或列表留在正文，图位只画理解所需的关键几个点。信息一条不丢。
3. **允许新增图位**：没有字符画、但读者确实需要「看见」的地方，也可以新增图位。判据、写法、密度规则、每页 10 张上限都与 writer 一致。
4. **验收**：克隆环境里 re-enrich 两页、逐块人工复核（见「成功标准」）。

## 设计

改动只在 `reenrich-supplement` skill（v3 → v4），流水线代码不动。

### skill 新增的权限

在「What you may do」里加两条，其余规则不变：

1. **替换模拟空间结构的文字块**：代码块或字符画在用等宽排版模拟空间结构（字母对齐成列表示指板、`|`/`-` 拼成的网格、文字画的箭头）时，可以整块换掉。换成：
   - 一个图位，只画理解所需的关键点（遵守密度规则）；
   - 加上表格或列表（块里成表的数据放这里）；
   - 必要时一两句衔接文字。
   **硬性条件：被换掉的块里的每一条事实，都必须出现在替换后的图位规格、表格、列表或正文里。**
2. **新增图位**：在读者需要看见空间结构、位置关系或外观、而文字讲不清的地方新增图位。

图位格式、写法、密度规则、地理形状禁令、FAITHFUL MODE 不留图位，整段沿用 writer 的「Figure slots」一节（文字逐字一致，便于以后两处一起维护）。

### skill 里需要同步改的旧规则

- 「What you must NOT do」：「Do NOT add `[!type]` callouts」保留；补一句「a figure slot is not a callout and is allowed」。
- Rules 2「strict superset … body should GROW」：改为「every original heading, fact and wikilink still present — facts from a replaced block may move into the slot specification, a table or a list」。不删除「不许删事实」的总原则。
- 只有模拟空间结构的文字块可以被替换。表格、列表、真实代码、序列（如和弦进行「C – G – Am – F」）都不在替换范围内。

### 不改的部分

- 护栏阈值（`FIDELITY_PROFILES.supplement`）不变。若实测中「表格 + 图位」让正文短于 95% 而被回落，再单独评估。
- 填图、核查、每页 10 张与任务 30 次的上限、检查点、提交前兜底，全部沿用第一步。
- 版本门不抬；v3 原版哈希登记进 `BUILTIN_UPGRADE_HASHES`。

## 约束

- 改写后不得丢任何事实；代码无法核对这一点，靠 skill 规则与人工验收。
- 不在替换范围内的内容一个字不动。
- 补正文阶段仍不新增 `[!type]` callout，study-aid callout 由 enricher 负责。

## 成功标准

**自动检查**：`npx vitest run` / `tsc --noEmit` / `next lint` 全过；skill 看门测试锁住两条新权限、事实保留的硬性条件、替换范围与图位规则；v3 哈希在白名单。

**真实验收**（克隆环境，不写真实 vault），re-enrich 两页：`music-theory-guitar/guitar-fretboard-and-octaves`（19 个文字块）与 `music-theory-guitar/chord-degrees-and-progressions`（34 个文字块，和弦进行类序列为主，用来检查误改）。逐块人工复核：

1. 模拟空间结构的文字块都已处理：换成图位，或改成表格 / 列表。
2. 被换掉的块里的每一条事实，re-enrich 后仍能在页面上找到（正文、表格或退化后的图示文字说明）；逐块对照原文。
3. 页面上放行的图里，人工复核错图为 0。
4. 不属于空间结构的内容（和弦进行等序列、表格、列表）没有被误改。

第 2 或第 4 项不达标就回去改 skill 规则，不算完成。

## 不做

- 批量 re-enrich、Health 检查项。
- 确定性的「事实是否保留」校验。
- 提高出图率（第一步已知局限）。
- 修改补正文护栏阈值（除非验收中被它挡住）。

## 风险

- **改写可能丢事实**：补正文是模型整页输出，拆开处理时可能漏掉块里的一两项。只能靠规则和验收第 2 项发现。
- **护栏回落**：若「表格 + 图位」比原字符画短 5% 以上，整页回落原文，等于什么都没做。验收时留意 `reenrich:supplement-fallback` 事件。
- **出图率**：吉他类密集指板图每页约一张，其余退化成文字说明；新增图位越多，退化的文字说明越多。
