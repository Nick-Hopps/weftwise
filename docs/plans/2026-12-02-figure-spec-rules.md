# 图位规格写法规则：实施计划

spec：`docs/specs/2026-12-02-figure-spec-rules.md`　分支：`fix/figure-spec-rules`（worktree `.worktrees/fix-figure-spec-rules`）

状态：执行中（T1、T1b、T2 完成；规则按 T1b 实测改为「实物画法」版）。

每个任务独立可测、独立提交。生产代码一律先写失败测试。

## T1　规则实测（不改生产代码，不提交代码）

目的：六条规则是归纳出的假设。先验证「按规则重写的规格」确实比原规格更容易画对，再写进 skill。

做法：scratchpad 脚本直接调 `generateCheckedFigure` 的底层两步（生成一张 → 核查一次，**不重画**），走生产路由（`ingest:image`、`ingest:image-check`）。

样本：6 个真实失败过的规格，各配一份按新规则手工重写的版本，每份跑 3 张。

| # | 原规格（来源） | 对应根因 | 重写要点 |
|---|---|---|---|
| a | 「五弦空弦到 3 品」（第一轮检查点） | 2、3 | 「一条横线、4 个格」+ 格内标记，去掉「只显示」 |
| b | 「八度形状」（第一轮检查点） | 2 | 「中间弦不标音点」换成「全图恰好两个圆点」 |
| c | 「六弦 7 品 B / 8 品 C」（错图那张） | 1、3 | 「恰好一条横线，左端标签」+ 两个格 |
| d | 「五弦、六弦 2–4 品」 | 4 | 刻度只在上边标一次 |
| e | 「六弦 0–3 品（琴头、琴桥）」 | 5 | 去掉方向词标签 |
| f | 「开放 C 和弦框图」 | 7 | 改成四边带标签的网格，看这类内容能否救回 |

共 36 张图 + 36 次核查（核查每次约 1.1k 输入 token；生图 medium 档）。每张图人工核对对错，与核查结论分开记。

记录：逐份写下「核查通过数 / 3」「人工判对数 / 3」「核查放行的错图数」。

判定：
- 某条规则对应的样本，重写版的人工判对数高于原版 → 保留该规则。
- 没有改善 → 改措辞再测一次；仍无改善 → 从 skill 改动里去掉这条，在 spec 记录原因。
- 任何一份出现「核查放行的错图」→ 停下，找 Nick 讨论（那是核查的问题，超出本次范围）。

产出：结果表写进 spec「实测与验收记录」；据此定稿 T3 的英文规则。样本量小，结论只当方向性证据。

## T2　两处 `ingest:figure` 事件带上逐项规格

1. 失败测试：
   - `src/server/agents/runtime/__tests__/figure-slot-resolver.test.ts`：图位通过、核查不过、退化三种事件的 data 都含 `items`，且等于规格原文数组。
   - enricher 工具路径：先找到覆盖 `tool-context.ts` 里 `emitFigure` 的现有测试文件，在其中加同样断言；没有就新建。
2. 实现：`figure-slot-resolver.ts` 的 `emit` 加 `items: slot.items`；`tool-context.ts` 的 `emitFigure` 加 `items: input.items`。
3. 验证：`npx vitest run src/server/agents`、`npx tsc --noEmit -p .`。
4. 提交：`feat: 图位事件带上逐项规格，便于事后复盘`。

## T3　skill 规格写法规则

1. 记下四个 skill 改动前的 SHA-256（`shasum -a 256 examples/skills/<id>.md`）。
2. 失败测试：
   - `skill-contracts.test.ts`：
     - `ingest-writer` 图位一节含八条规则的关键句（下方英文稿里加粗的小标题）与文本记法豁免句；
     - `ingest-writer-section` 从 "Writing the specification:" 到节末与 `ingest-writer` 逐字一致；
     - `reenrich-supplement` 第 3 条含 "established plain-text notation"；
     - `ingest-enricher` 的 `image.generate` 说明含精简版关键词；
     - 四个 skill 版本下限各 +1。
   - `builtin-manifest.test.ts`：新增一条「2026-12-02 规格写法规则：改动前原版哈希都在白名单」。
3. 实现：
   - 三个 skill 的图位一节，在 "Draw only the range the explanation needs" 之后插入（T1 可能调整措辞或删条）：

     ```
     - **Start from the real thing, then count its parts.** Name the object and the view the way the field normally draws it, then give its parts as numbers: how many lines, dividers, rows or columns. Do not identify a line by an ordinal name alone — "the sixth line" can be drawn as six lines; write "exactly one horizontal line" and give it a quoted label placed outside the drawing.
     - **One position convention for the whole figure.** Say whether marks sit in the spaces between dividing lines or on the lines, and place the scale labels the same way — all under the spaces, or all under the lines. Never label a line and a space along the same edge.
     - **Point at a line or space twice.** Identify it by its label in the picture and by its count from an edge ("the vertical line labelled "2", the fifth from the left").
     - **One label per spot.** Scale labels go once along an edge; names go on the marks. Never ask for two labels at the same spot.
     - **Quote only text that must appear.** Directions and orientation (left to right, towards the top) are written without quotes and are not labels.
     - **Say what is there, and count one kind of mark.** Write "exactly two solid dots in the whole picture", not "no dots on the middle row" and not "show only the part from … to …". Never count something as broad as "numbers" or "labels": another label may contain one.
     - **Leave out incidental attributes.** Line thickness, exact centring, decoration: each is one more way for a correct picture to be rejected. State one only when the explanation depends on it.
     - **Keep the span short.** If the points to show are far apart, put them in a table or prose instead of one long figure.
     ```

   - "Never simulate spatial structure…" 段末追加：

     ```
     An established plain-text notation that people in the field already read as text — music tablature, a chess move list, a chemical formula, a directory tree — is not character art: keep it in a code block and do not slot it.
     ```

   - `reenrich-supplement` 第 3 条末尾加一句：这类成熟文本记法不是模拟空间结构的块，不替换。
   - `ingest-enricher` 的 `image.generate` 说明里 "Keep it sparse" 一条后加一条精简版（实物画法 + 数量、一种定位约定、指两遍、只数一种标记、不写否定项与无关属性）。
   - 四个 skill `version` 各 +1；`builtin-manifest.ts` 的 `BUILTIN_UPGRADE_HASHES` 各追加第 1 步记下的哈希，注释写明版本与日期。
4. 验证：`npx vitest run src/server/agents/skills`；确认「当前模板自身哈希不在白名单」那条仍通过。
5. 提交：`fix: 图位规格写法规则（数量与标签、格内定位、不写否定项），成熟文本记法不换图`。

## T4　文档

- `src/server/agents/CLAUDE.md` 变更记录加一行（规则、版本、哈希登记、事件字段）。
- `CHANGELOG.md` 加一行（触发数据、根因、改了什么、已知不解决）。
- `AGENTS.md` 的测试基线数字如有变化同步。
- 提交：`docs: 图位规格写法规则的模块文档与 CHANGELOG`（纯文档，豁免测试）。

## T5　全量验证

`npx tsc --noEmit -p .`、`npx vitest run`、`npx next lint`（改动文件）。记录命令、输出、退出码。

## T6　真实验收（克隆环境）

1. 建克隆：把 `data/vault` 整目录复制到 scratchpad（含未提交的工作区状态），在克隆里把两个吉他页恢复到 `0c617ae` 的版本并提交；数据库用 `sqlite3 .backup` 复制。复制后用 `cmp` 抽查。
2. 从 worktree 起一个只指向克隆的 worker（`DATABASE_PATH` / `VAULT_PATH` 指克隆），记下它的 PID。确认启动时克隆里的四个 skill 被升级到新版本（这一步同时验证哈希登记有效）。
3. 逐页入队 spec 列的 4 页，监控到全部结束。
4. 按 spec 的 5 条判定逐条核对：放行图逐张人工看；从事件 `items` 逐条对照规则。
5. 只杀第 2 步记下的 PID；删克隆目录。
6. 结果写进 spec「实测与验收记录」，提交 `docs:`。

未达硬条件：按事件里的规格归因，改 skill 措辞后重跑受影响的页；同一问题改 3 次仍不过就停下找 Nick。

## T7　收口

- 问 Nick 是否评审；评审由干净上下文的子代理按 spec + diff 做。
- 获准后 `--no-ff` 合入 main，在合并结果上重跑 T5。
- 合并后真实 vault 里的 skill 要重启 worker 才升级。
- 问 Nick 是否删 worktree 与分支。

## 不在本计划内

- 核查提问、生图包装语、重画次数。
- 「重画后通过的图再核查一次」这类降低漏判的代码改动（见 spec「已知不解决」，待 Nick 决定是否另开）。
- 真实 vault 上已跑完的 9 页不重跑。
