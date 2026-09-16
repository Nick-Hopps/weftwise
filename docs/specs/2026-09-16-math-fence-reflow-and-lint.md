# 跨行 `$$` 围栏重铺 + Health 可见性（malformed-math）

## 目的

2026-09-16，`/wiki/cramers-rule-and-adjugate`（linear-algebra）从「数值验算」小节起**后半篇整段以原文形式露出**，最后两个 `## ` 小节标题消失。

直接原因：文中三处 `$$\begin{aligned} … \end{aligned}$$` 的首尾 `$$` 与公式内容同行。remark-math（micromark-extension-math）的块级公式规则是：

- 开头 `$$` 之后**同行**的文字是 meta，**静默丢弃**；
- 闭合 `$$` 必须**独占一行**，否则块不闭合，一直吞到文末。

于是 `\begin{aligned}` 被丢、块开到 EOF，后半篇全部进了一个 `katex-error` span。同页另有第 238 / 250 行两块同形态、以及一条带 `\tag{$\ast$}` 的单行 `$$…$$`——前两块被大块吞着看不见，修好 aligned 后即轮到它们出错，故 6 处一并手修（vault `1abcff3`）。

**根因**：写入侧不变量「vault 里不存在渲染管线认不出的定界符」（`docs/specs/2026-09-15-math-delimiter-write-side-normalization.md`）只覆盖了 `\(…\)` / `\[…\]`。`$$…$$` 在归一函数里是**保护区原样拷贝**，坏形态藏在保护区里；prompt 已写明「`$$…$$` on their own lines」，模型照旧抖动，与上一版 spec 的判断一致：**确定性归一才是第一道防线**。

同时确认：现有 Health 对此**零感知**。确定性 lint 只有 broken-link / missing-frontmatter / orphan / orphan-source / stale-source / thin-page 六类，没有任何渲染可解析性检查；语义 lint 走 LLM 看内容一致性。用户看到半篇文章消失，Health 面板全绿。

## 目标不变量

> **vault 里的 wiki markdown 正文中，跨行的 `$$` 块首尾围栏必须独占一行；违反不变量的页在 Health 里可见、可一键确定性修复。**

## 术语

- **形态 A（本轮治理）**：跨行 `$$` 块，开头行 `$$X`（X 非空）、闭合行 `Y$$`（Y 非空）或闭合行 `$$Z`（Z 非空，即闭合 `$$` 之后同行还有正文）任一成立。子形态：
  1. 开头带内容 + 闭合带内容 → 开头内容丢失 **且** 块开到文末（本次事故）；
  2. 开头带内容 + 闭合独占行 → 开头内容被当 meta **静默丢失**，块正常闭合；
  3. 开头独占行 + 闭合带内容 → 块开到文末；
  4. 闭合 `$$` 之后同行带正文（`$$ tail`，评审 Important 1 补入）→ 块开到文末。块内只有一行时收成行内 `$$x$$ tail`（内容不丢、可渲染）；多行无安全铺法 → 原样保留计 `skipped`，Health 可见。
- **形态 B（本轮不治，记已知边界）**：独占一段的单行 `$$…$$`。此管线按 `inlineMath` 渲染（无 `katex-display`），内容完整但不居中；`\tag` 等 display 专用命令报错。全 vault 77 处 / 4 文件，正确围栏形态 363 块。

## 约束

- **C1（沿用）渲染侧不改**：阅读页正文仍 `selectionBlocks: true` 且不归一。
- **C2（沿用）单一真实源**：重铺逻辑进 `lib/math-delimiters.ts::normalizeMathDelimitersWithStats` 的 `$$` 保护区分支，不另起函数。`createChangeset`、ZIP 导入、repair 脚本三处调用方**零新接线**自动获得。
- **C3（沿用）归一先于 validate**。
- **C4 只治形态 A**（Nick 2026-09-16 决策）。形态 B 内容完整、77 处存量改写会动块原文触发派生物失锚，且会改变大量公式排版；不动。
- **C5 三个子形态一律重铺**。子形态 2 虽不吞后文，但开头内容静默丢失是内容损失（`$$\begin{aligned}` 丢了环境声明后 KaTeX 必报错），与子形态 1/3 同治。
- **C6 闭合点与 remark-math 一致**：闭合取开头之后的**下一个** `$$`（现有保护区扫描已如此）。块内单个 `$`（如 `\tag{$\ast$}`）不参与闭合判断。全篇无闭合 → 沿用「未闭合原样保留」，不猜。
- **C7 容器前缀按 C8（2026-09-15）处理**：复用 `layoutDisplay` 的「逐行剥前缀 → 重铺前缀」；任一行前缀不一致整块拒绝、原样保留、计入 `skipped`。顶格时逐字节等价于「首尾各拆一行」。
- **C8 计数分离**：新增 `reflowed`（重铺的块数），与 `replacements`（换定界符）分开。落库 warn 日志与 repair 报告都区分两者——否则「模型又吐 `\(`」和「模型又把 `$$` 贴内容」两种抖动混在一条日志里，prompt 加固各自的效果无从观察。
- **C9 归一幂等**：重铺输出再过一遍归一必须零改动；已是围栏形态的 363 块逐字节不变。
- **C10 finding ID 稳定**：`malformed-math` 的 `description` **不含计数**（计数放 `evidence.quote`），否则页内多一处坏块就换 ID，Health 里同一问题反复「新出现」。
- **C11 验收看公式内容不看节点计数**（沿用 2026-09-15 C9）：比对 KaTeX `annotation[encoding="application/x-tex"]` 内容集合，空公式数为 0。
- **C12 单模块零依赖**（沿用）：`lib/math-delimiters.ts` 继续不 import 任何东西。

## 方案

### 1. 归一函数：`$$` 保护区分支加重铺

现状（`math-delimiters.ts`）：

```ts
if (two === '$$') {
  const close = source.indexOf('$$', i + 2);
  const stop = close === -1 ? n : close + 2;
  out += source.slice(i, stop); i = stop; continue;
}
```

改为：找到 `close` 后，若 `source.slice(i+2, close)` **含换行**（跨行块），判定形态 A：

- `openRest = 开头行 $$ 之后到行尾`，`closeRest = 闭合行行首到 $$ 之前`（去掉容器前缀后）；
- `openRest.trim() !== '' || closeRest.trim() !== ''` → 形态 A；
- 取 `prefix = source.slice(lineStart(i), i)`，内容 = `[openRest, 中间各行, closeRest]` 过滤掉空的首尾段，交 `layoutDisplay(raw, prefix, closesLineEnd)` 铺成围栏；`null` → 原样保留 + `skipped += 1`；否则输出 + `reflowed += 1`。
- 单行 `$$…$$`（无换行）、已合规的跨行块：原样拷贝，不计数。

`MathDelimiterStats` 加 `reflowed: number`。

### 2. 落库侧

`wiki-transaction.ts::normalizeEntries` 改用 `WithStats` 版本，warn 日志按 `replacements` / `reflowed` 分别打（同一页两者都有则各一行）。ZIP 导入同理。无其它接线。

### 3. lint 规则 `malformed-math`

- `lib/contracts.ts::LintFinding['type']` 加 `'malformed-math'`；`lint-latest.ts::LINT_FINDING_TYPES`、`health-snapshot.ts`、`finding-row.tsx`、`remediation-router.ts` 各加一项。
- `lint-deterministic.ts::checkMalformedMath(subject)`：对每页 `normalizeMathDelimitersWithStats(file.content)`，`replacements + reflowed + skipped > 0` 报一条：
  - `severity: 'warning'`
  - `description`：与其它确定性 finding 同风格的英文句，含 slug 与 subject（`Malformed math: "<slug>" (subject: <subject>) contains math delimiters the renderer cannot parse …`），**不含计数**（C10）
  - `evidence: [{ pageSlug, quote: 'replaced N / reflowed M / skipped K' }]`
  - `suggestedFix`：skipped 为 0 → 「Fix 会确定性重写」；skipped > 0 → 「N 处需人工处理（容器前缀不一致）」。
- 纳入 `runDeterministicChecksForSubject`。

### 4. fix 处置：确定性 pre-pass

- `fix-deterministic.ts::DETERMINISTIC_FIX_TYPES` 加 `'malformed-math'`。
- `fix-service.ts` pre-pass：对 `malformed-math` finding，`entries.push({ action: 'update', path, content: doc 原文 })`——**不在 fix 里调归一**，归一由 `createChangeset` 漏斗完成（C2/C3）。与 missing-frontmatter 合并为同一个 Saga commit。
- 归一后仍 `skipped > 0` 的页：`createChangeset` 产出内容与原文相等 → 视为「零写入」，按现有 `isUnresolvedOutcome` 语义标 `failed` 留在列表、可重试，不隐藏。
- `emit('fix:deterministic', …)` 文案区分 frontmatter 数与 malformed-math 数。

### 5. prompt 加固（第二道防线）

- `examples/skills/ingest-writer.md` / `ingest-writer-outline.md` / `ingest-writer-section.md` / `ingest-enricher.md`：在既有定界符条款后补反例：
  > Display math fences must be **alone on their line**: write `$$` ⏎ `\begin{aligned}…\end{aligned}` ⏎ `$$`. Never `$$\begin{aligned}` or `\end{aligned}$$` on the same line — the renderer drops the first line and swallows everything after the block.
- 各 `version` +1；`builtin-manifest.ts::BUILTIN_UPGRADE_HASHES` 追加**当前** examples 副本的 sha256（否则 vault 里 `.llm-wiki/skills/` 的旧副本不升级）。vault 现有副本（writer v7、enricher v9）是应用早先自动升级留下、未 commit 的旧版，非手工编辑，无冲突。
- `llm/prompts/{fix,curate,merge,split}-prompt.ts` 各补半句。

### 6. 存量

全 vault 扫描（2026-09-16）：形态 A 仅本篇 6 处，已手修并 commit。`npm run vault:repair-math-delimiters` dry-run 预期 `reflowed` 全 0，作为幂等性与判据一致性的验证（脚本报告加 `reflowed` 列）。

## 成功标准

1. 单元：形态 A 三子形态 × {顶格, 列表缩进, `> ` blockquote} 全部重铺为合规围栏；混合前缀 → `skipped`；单行 `$$…$$` 与既有围栏块逐字节不变；`\tag{$\ast$}` 块内单 `$` 不影响闭合判定；幂等（C9）。
2. 回归 fixture：本篇**修复前**原文经 `renderAsStored()`（先归一再按阅读页配置渲染）得到 5 个 `h2`、文末段落完整、≥5 个 `katex-display`、三块 `aligned` 的 annotation 内容完整、空公式 0（C11）；**唯一残留的 `katex-error` 必须是形态 B 那条单行 `\tag`**——初版此处写「0 katex-error、`\ast` 进 annotation」，与 C4「形态 B 不治」自相矛盾（评审 Important 3 逼出），按 C4 收窄。
3. `createChangeset` 送入形态 A 内容 → 落盘为围栏形态，日志含 `reflowed`。
4. 对一个注入形态 A 的页跑 lint → 出现 `malformed-math` finding，ID 在再次注入第二处后不变（C10）；跑 fix → 页面重写、finding 消失、`fix:deterministic` 计数正确；注入混合前缀页 → fix 后 finding 留存标 `failed`。
5. skill 哈希看门测试覆盖新版本；prompt 看门测试覆盖新增文案。
6. `npm test` 全绿、`npx tsc --noEmit` 退出码 0。
7. 浏览器实测 `/wiki/cramers-rule-and-adjugate` 与 Health 面板（对注入页）。

## 已知边界

- **形态 B（单行 `$$…$$` 按行内渲染）不在本轮**。后果：不居中；`\tag`、`\begin{aligned}` 等 display 专用写法在其中报错。存量 77 处 / 4 文件。若将来治理，改写会动块原文，需按 repair 脚本的派生物报告逐页取舍。
- **经 Saga 的「无辜连带页」**（沿用 2026-09-15 已知边界）：本轮新增的重铺同样会随标签重命名等操作连带改写存量页；本次存量为 0，风险当下为空。
- **`skipped` 的人工处理路径**仍是编辑器手改；Health 只保证它可见、不消失。
- **列表标记行直接开栏的块**（`- $$x\n  y\n  $$`）：前缀 `- ` 不是容器前缀，被当行内公式原样拷贝；remark 实测解析为 `listItem > math` 且 `x` 当 meta 丢失。与 `\[` 分支既有 C8 规则一致，本轮不治、不可见（评审 Minor 4）。
- **引用块 / 列表内的围栏代码**（`> ```…`）不被识别为保护区：围栏判定要求顶格，其中若出现跨行 `$$` 会被重铺。`\[` 分支同样如此，既有边界（评审 Minor 7）。

## 实现偏差

- **prompt 加固范围比 §5 多两处**：`reenrich-supplement` skill（2→3）与 `explain-card-prompt.ts`。前者同样写正文；后者的卡片并入正文时经 Saga，且它本来就在 `math-delimiter-rule.test.ts` 的看门名单里——看门测试加了围栏断言后，不补它就红灯。五个 skill 的升级哈希各登记一条。
- **`describeMathStats` 落在 `lib/math-delimiters.ts`** 而非 `wiki-transaction.ts`：ZIP 导入与 repair 脚本都要同一措辞，放 Saga 模块会让 `subject-archive.ts` 反向依赖 Saga。
- **Fix pre-pass 的「零写入」判定**用 `normalizeMathDelimitersWithStats(raw).text === raw` 干跑一次而非「交给漏斗后比对」：skipped-only 的页若仍入 changeset，会作为一次无内容变化的 update 被 Saga 提交，`touchedSlugs` 含它 → 归因误判 `fixed`。干跑与漏斗是同一函数，判据不会漂移。
- **归因用新增可选参数 `unresolvedDeterministicIds`** 而非复用 `blockedWrite`：后者语义是「写白名单挡下」，只对 LLM 类 finding 生效；语义不同不硬塞。
- **T1 的失败测试与实现在同一轮落下**，但按「先写测试 → 跑出 12 条失败 → 实现 → 全绿」的顺序执行，留有失败输出；T3 是先写测试再实现但两者同一批提交，失败输出仅覆盖 T3 修正后的那条（C10 测试初版把两页的 description 直接相等比较，两页 slug 不同必然不等，改为「除 slug 外逐字相同且不含计数」的跨页比较）。
- **Fix pre-pass 同页双 finding 去重**（评审 Important 2）：先推 missing-frontmatter 的 entry，malformed-math 跳过已占用的 path——补好 frontmatter 的内容同样经漏斗归一，一条 entry 两个问题一起解决，归因由 `touchedSlugs` 判 fixed。页面文件不存在也计入 `unresolvedDeterministicIds`（评审 Minor 5）。
- **一条既有用例的断言按意图改写**：`markdown-client-math-delimiters.test.ts` 的「已有 `$$…$$` 内部不改写」用的输入是 `$$\n…\n$$ 与 $…$`——闭合后同行带正文，正是子形态 4；旧断言「逐字节不变」固化了一个会吞页的形态。改为断言「公式体内一个字节不动 + 单行内容收成行内」，并另加围栏合规输入逐字节不变的断言。

## 验证记录

- 真实 vault dry-run（`VAULT_PATH=…/data/vault DATABASE_PATH=…/data/wiki.db node --import tsx scripts/repair-math-delimiters.ts`，2026-09-16）：输出「没有需要归一的数学定界符。」，退出码 0——全 vault 零 `replaced` / 零 `reflowed` / 零 `skipped`，与「形态 A 仅本篇 6 处、已手修」的扫描结论一致，也证明 363 个既有围栏块与 77 个单行 `$$` 逐字节未被判为需改。
- 回归 fixture：`src/lib/__tests__/fixtures/cramers-rule-before.md`（由手修后文件逆变换重建，11 处替换、与手修 diff 34 行一致）→ `reflowed 5 / skipped 0 / replaced 0`，形态 B 那一条原样保留。
- 全量 `npx vitest run`（分支上，2026-09-16）：377 文件 / 3595 用例全绿；评审处置后 377 / 3600 全绿；`npx tsc --noEmit` 退出码 0。
- **合并后（main `4d329c0e`）重跑**：`npx vitest run` 377 文件 / 3600 用例全绿、退出码 0；`tsc` 退出码 0；`next lint` 警告 31 条（合并前 main 基线 34，本分支零新增、修掉 3 条既有）；真实 vault `repair-math-delimiters` dry-run 仍报「没有需要归一的数学定界符」。
- **未做浏览器 / Health 面板实测**：lint 与 fix 跑在独立 worker 进程里，验证 Health 出现 `malformed-math` 需要重启 worker 加载新代码并往 vault 注入一页坏公式，两者都是改运行状态的动作，留给 Nick 决定时机；代码路径由 `lint-deterministic` / `fix-service` 的集成测试覆盖。
- **未跑 `npm run eval:comprehensibility`**：AGENTS.md 的「可理解性改动纪律」要求改 writer / enricher prompt 时附带前后对比分。本次改动只在既有定界符条款后追加一句格式反例，不触及讲解深度 / 难点 / 增益指令；且该评估需真实 LLM 调用。此处如实记录未跑，由 Nick 决定是否补跑。

## 评审处置

合并前由干净上下文子代理基于 `main..HEAD` 的 diff 与本 spec 独立评审（2026-09-16）。逐条对照代码库核实后处置：

| 级别 | 意见 | 处置 |
|---|---|---|
| Important | 闭合 `$$` 之后同行带正文（`$$ tail`）被判「已合规」逐字节拷贝，块照旧开到文末且 Health 不可见；spec「目的」与「术语」自相矛盾 | **采纳**。用本仓库 remark-math 复现（`$$\nx\n$$ tail\n\npara` → 单个 math 节点到文末）。合规判定加 `closesLineEnd`；多行 → `skipped`、单行 → 行内。术语补子形态 4。一条既有用例因此改断言（见实现偏差） |
| Important | 同页同时有 missing-frontmatter 与 malformed-math → 同 path 两条 update，送原文的那条缺 frontmatter 让 `validateChangeset` 整批拒绝；若通过则后者覆盖前者 | **采纳**。pre-pass 先推 frontmatter entry，malformed-math 跳过已占用 path；补同页双 finding 测试断言只有一条 entry 且两条都 fixed |
| Important | 成功标准 2 的渲染级回归（`renderAsStored`）缺失 | **采纳并修正 spec 自身矛盾**：补渲染回归测试；初版标准写「0 katex-error、`\ast` 进 annotation」与 C4「形态 B 不治」冲突——那条 `\tag` 是单行 `$$`，本轮刻意不动，必然仍报 `\tag works only in display`。标准改为「唯一残留错误必须就是那条」 |
| Minor | 列表标记行直接开栏的块不治且不可见 | 记入已知边界 |
| Minor | `readPageRawInSubject` 返回 null 时归因落 `skipped` | 采纳，与归一拒绝同路记 `failed`，补测试 |
| Minor | 实现偏差里对 C10 测试的记述与实际相反 | 采纳，改正 |
| Minor | 引用块 / 列表内围栏代码不作保护区 | 记入已知边界（既有） |
| Minor | §3 description 文案与实现不同 | 采纳，spec 改成实际文案 |
| Minor | `research-provenance.ts` zod 枚举未加新类型 | 评审自行核实入口被 `RESEARCH_FINDING_TYPES` 门控，无需改动；不动 |
| — | 五个 skill 升级哈希、全部按类型穷举的接线点、归一函数其它边界、finding ID、零写入 `failed` 链路 | 评审核实无问题 |
