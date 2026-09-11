# Spec：missing-crossref 写后复检改确定性判据 + contradiction 复检不再被截断

- 日期：2026-09-11
- 触发：Nick 报「当前"线性代数"主题下有一个缺少交叉引用的提示问题无法修复」
- 关联：`docs/specs/2026-07-30-contradiction-fix-write-scope.md`、`docs/specs/2026-07-29-curate-orphan-autofix.md`、`docs/specs/2026-09-08-agent-loop-schema-retries.md`

---

## 一、现状与根因（本轮实测）

用户反复点 Fix 清不掉 `linear-algebra` 的一条 info 级 `missing-crossref`
（`determinant-geometry` → `eigenvalues-and-eigenvectors`，finding ID `28fdf000…`）。

**修复其实成功了。** vault 里链接已落地并已入 `wiki_links` 索引：

```
data/vault/wiki/linear-algebra/determinant-geometry.md:147
…后续讨论逆矩阵公式（[[cramers-rule-and-adjugate]]）与[[eigenvalues-and-eigenvectors|特征值]]时…
```

但 job `63d65090` 的结果是 `perFindingOutcomes: { 28fdf000…: "failed" }`，
按 `remediation-status.ts` 的口径（只有 `fixed` 才移除）它留在 Health 列表里。

### 根因一：复检输入被截断，修好的那句根本没进 prompt

`fix-semantic-postcondition.ts:28` 的 `MAX_SEMANTIC_PAGE_CHARS = 8_000` 把页面正文
**按字符从头截断**（同文件 `:118`）。而 `determinant-geometry.md` 共 9718 字符，
新链接在 offset **9669**，正落在被砍掉的最后 1718 字里。复检的 system prompt
又明令「证据不足时返回 residual」（`:31`）→ residual → `fix-service.ts`
的 `buildPerFindingOutcomes` 判 `failed`。

本轮对照实测（临时改常量跑同一条 finding，已还原）：

| 每页上限 | 复检结果 | 模型理由 |
|---|---|---|
| 8_000（现状） | `residual` | 「当前提供的页面内容中未见"特征值"相关文字或指向其专题页的 wikilink，且**内容在文档中途截断**，无法确认缺失交叉引用已补充」 |
| 40_000（完整正文） | `clean` | — |

不是个案：该主题 8 页里 6 页超 8000 字符（`linear-algebra-overview` 截掉 17613 字、
`eigenvalues-and-eigenvectors` 截掉 12394 字）。而 `MAX_SEMANTIC_PROMPT_CHARS` 是
120_000、本次实际只用 12k token —— 预算大量闲置，纯粹是每页硬上限拍得太低。
missing-crossref 的修复点又常在结尾的收束段，正好是被砍的那一头。

### 根因二：复检 LLM 调用偶发失败，一失败全批记 failed

三次 linear-algebra Fix（09-10 09:27、09-11 11:33、09-11 14:21 UTC）全是
`semanticStatus: "failed"` + `verificationError: "Fix 语义后置复检未完成。"`，
且 `llm_usage` 对应时间窗内**无 lint 任务记录**——调用压根没成功返回（每次约 60s）。
对照 world-history 2026-07 底的 6 次 Fix 全是 `clean`/`residual`。本轮本地复现 3 次，
1 次抛错（错误带 `weftwise.llm.errorAnnotated` 标记）、2 次正常，属间歇性。

嫌疑点具体：`fix-semantic-postcondition.ts:227` 调 `generateStructuredOutput` 时
**没传 `schemaRetries`**（默认 0），而同一条 `lint` 路由的 `lint-semantic.ts:76`
传了 `schemaRetries: 1`、`query-intent.ts:68` 传 1、`research-brief-service.ts:49` 传 2。
commit `04b76a78`（修复 Lint 结构化输出偶发校验失败）当时没覆盖到这个调用点。

`fix-service.ts::buildPerFindingOutcomes` 里 `postcondition.verificationError !== null`
会把**本批所有 finding 无条件记 failed**，与实际是否写成功无关。

### 根因三：零写入路径让这条 finding 永远解不开

链接已经写进去了，再点 Fix：tool-loop 无事可做 → `scope.operationIds` 为空 →
`recheckFixSemanticPostconditions` 在 `:206` 直接返回 `clean`/`not-needed` →
但 `buildPerFindingOutcomes` 的 `touchedAnyWritablePage` 为 false → 记 `skipped` →
按 `isUnresolvedOutcome` 继续留在列表。**这条 finding 靠 Fix 永远清不掉**，
只能靠重跑 Health check（discovery）让它从新快照里消失。

---

## 二、目的

1. **判据验的是问题本身没了，而不是模型自由心证**：missing-crossref 的写后复检与
   lint discovery 用同一口径，两边不再可能给出相反结论。
2. **修好了就要能从 Health 列表消失**，不管是这一轮 Fix 写的、上一轮写的还是人工编辑的。
3. contradiction 的 LLM 复检不再因输入被截断而系统性误判 residual。
4. 复检真的失败时，用户与排障者能看见真实原因，而不是只有 worker 终端里一行 `console.warn`。

## 三、决策（2026-09-11 盘问，Nick 拍板）

| 编号 | 议题 | 结论 |
|------|------|------|
| D1 | missing-crossref 复检判据 | **改确定性判据**：重读 source 页全文跑 `extractWikiLinks`，存在指向 `targetSlug` 的同 subject 链接即 fixed，否则 residual。复用 `lint-semantic-validation.ts:71-91` 已有的同一口径，零 LLM、零截断、零漂移。与 2026-07-29 orphan 改用 `pageHasInboundLinks` 是同一套思路 |
| D2 | contradiction 的截断 | **按剩余预算分配 + 证据开窗**：去掉固定每页上限，在 `MAX_SEMANTIC_PROMPT_CHARS` 总预算内于入选页之间分配；真装不下时以 `finding.evidence[].quote` 位置为中心开窗，而非从头截 |
| D3 | 复检调用失败的归因 | **继续记 `failed`**（其语义已是「问题还在原地、可重试」）。配套：补 `schemaRetries: 1` 与 `lint-semantic` 对齐；真实报错脱敏后落进 job 事件与 result。不新增 `unverified` 态——那要改 `RemediationStatus` 联合类型、Health 行 UI、i18n 与一批映射测试，且 Research 侧的 `unverifiable` 目前也是折成 failed/skipped 进 UI 的，新增会分叉出两套口径 |
| D4 | 确定性判据与写入范围的关系 | **判据独立于本轮写入范围**：不管本轮有没有写，都重读页面查「现在还存不存在这个问题」。这是 D2/D3 之外让当前这条 finding 能自己解开的唯一途径，也与 curate 的 `pageHasInboundLinks`（同样不看 `touchedSlugs`）一致 |
| D5 | 开窗定位失败的降级 | **quote 定不到就不开窗**：退回按预算从头装，并在 prompt 里明说「本页已截断」，让模型按现有纪律返 residual 而不是瞎猜。开窗本就只是「页面装不进剩余预算」时的降级手段，当前页面 10–25k 字 / 预算 120k，常见情况根本不触发 |
| D6（实现判断） | 旧快照缺 `targetSlug` 的 missing-crossref | **判 residual**，不开第二条 LLM 回退路径。实测历史全部 lint 快照里 13 条 missing-crossref，缺 `targetSlug` 与缺 `evidence` 的各为 **0 条**；保守默认与「证据不足返回 residual」的既有纪律一致 |
| D7（实现判断） | 零写入时跑不跑 contradiction 的 LLM 复检 | **不跑**，维持现状记 `skipped`。contradiction 没有可用的确定性判据，零写入时它的真实语义就是「模型主动留着」；为此付一次 ~12k token 的复检费不划算。**明示边界：contradiction 仍可能卡在 skipped 循环里，只能靠重跑 Health check 清除**——这是本轮不解的问题，不假装解决 |

## 四、约束

- 不碰 lint discovery 的判定逻辑：`validateSemanticFindings` 是 discovery 侧的过滤器，
  本轮只抽取/复用它对 missing-crossref 的链接判据，不改其行为。
- 不改 `RemediationStatus` 联合类型与 Health 行 UI（D3）。
- 不改 `PostconditionReport` 已有字段语义；新增字段只能是可选的，旧 job result 必须仍可解析
  （`remediation-status.ts::readCompletedWriteOutcome` 对历史 job 有严格的形状校验）。
- 复检报错入库必须经既有脱敏路径（`stream-aggregate.ts` 的 `sanitizeHead` / `serializePayload`
  一系），不得把模型原始输出或凭证写进 `job_events`。
- 预算分配逻辑必须是可单测的纯函数，不得埋在 `buildPrompt` 的副作用里。

## 五、成功标准

1. **回归用例**（先失败后通过）：
   - 给定 `determinant-geometry` 正文（9718 字，链接在 offset 9669）与该条 finding，
     写后复检判 `fixed`——旧实现在同一输入下判 residual。
   - 同一条 finding 在「本轮零写入」（`operationIds` 为空）时同样判 `fixed`。
   - 页面里确实没有指向 `targetSlug` 的链接时判 residual。
   - 缺 `targetSlug` 的旧快照 finding 判 residual。
   - contradiction 的页面内容在总预算内不被截断；超预算时按 evidence quote 开窗，
     quote 定位失败则从头装并带截断标记。
   - 复检 LLM 抛错时只污染 contradiction 类 finding，missing-crossref 的确定性结论不受影响。
2. **真实验收**（铁律 3，须贴完整命令 + 输出 + 退出码）：
   - `npm test` 全量通过。
   - 在真实库上对 `linear-algebra` 的 `28fdf000…` 触发一次 Fix，
     `perFindingOutcomes` 为 `fixed`，该行从 Health 列表消失。
   - 复检失败路径：`job_events` / job result 里能读到脱敏后的真实报错文案。

## 六、不做

- 不新增 `unverified` 状态态（D3）。
- 不给 contradiction 造确定性判据（D7 已明示其边界）。
- 不动 `MAX_SEMANTIC_RECHECK_FINDINGS` / `MAX_SEMANTIC_RECHECK_PAGES` 两个条目数上限。
- 不追查 taluna/openai 网关那次偶发报错的上游成因——本轮只保证它可见、可重试、
  不污染确定性结论。

---

## 七、评审处置

干净上下文子代理基于 `dd4c304f..aa09eebd` 评审（只给 spec 与 diff）。逐条对照代码库验证后：

| 编号 | 结论 | 处置 |
|------|------|------|
| **C1**（Critical）| **属实，采纳**。`mapDecisions` 把模型判 resolved 的 contradiction 也推进了 `resolvedFindingIds`，而消费端对该数组无条件短路成 `fixed`——等于让模型的自由心证越过触达与 `blockedWrite` 两道判据，是 2026-07-30「被门控挡住不得渲染成『无需更改』」的静默回退，也与本轮「验的是问题本身没了而不是模型自由心证」的立论相反；`contracts.ts` 里我自己写的「当前只有 missing-crossref 会进来」当时是假话 | `mapDecisions` 恢复成只返回 residual，`resolvedFindingIds` 只收确定性结论。补用例锁住「模型判 resolved 的 contradiction 即便未被触达也不会越过归因链」，并把原先反向锁死该行为的断言改成 `toEqual([])` |
| **I1**（Important）| **属实，采纳**。判据 = 链接匹配 ∘ 标题解析，只共用了前一半。`getTitleToSlugMap`（`pages-repo.ts:260-268`）含 `page_aliases` 的 `oldSlug → newSlug`，lint 侧吃这份、复检侧没有。真实卡死形态：页面改名后源页留着 `[[old-slug]]`，discovery 经 alias 认为链接已在（不报），复检解析不出 → 永远 residual —— 正是本轮要根治的那一类 | `loadVaultSnapshot` 按 `buildPageResolver` 同样的顺序与守卫并入 `getTitleToSlugMap`。补两条用例：alias 命中判 resolved、alias 目标页已不存在时不算 |
| **I2**（Important）| **属实，部分采纳**。端到端真实 Fix job 与失败路径的事件可见性确实没有本轮跑出的输出 | 端到端需要 worker 跑新代码（重启用户的 `dev:all`），留到合并后与「合并结果上重跑完整验证」一并执行，见第八节「尚未验证」 |
| **M1**（Minor）| **属实，采纳**。`verificationError` 此前只到 job result JSON，UI 上仍是静态文案，二.4 承诺的「用户能看见」没兑现 | `buildPostconditionNotice` 的 failed 分支带出原因行。**初版用字面量 `split('原因：')` 实现，自查后重做**——那正是本轮在治的「两处各写一份必然漂移」：改了服务端文案，UI 会静默停止显示且两边测试都不红。改为共享常量 `VERIFICATION_ERROR_REASON_MARKER`（`lib/contracts.ts`），并补一条用同一常量拼串的接合用例 |
| **M2**（Minor）| **属实，采纳**。`includeRawText:false` 只挡 `err.text`；AI SDK 的 `JSONParseError` 会把模型原文内嵌在 `cause.message` 里，真正兜底只有 `sanitizeHead` 的 300 字截断。原用例断言打在已关闭的那条路上 | 补用例如实锁住当前行为（截断而非完全不写），并在原用例名里点明它覆盖的是 `err.text` 那条路 |
| **M3**（Minor）| **属实，采纳**。`loadVaultSnapshot` 无条件全量扫盘，而「只剩 contradiction 且零写入」是用户反复点 Fix 时的常态（D7 明示会持续发生），每次白扫一遍整个 subject 的 md | 加前置守卫，该形态直接短路返回 clean，不读盘 |
| **M4**（Minor）| **属实，采纳**。收敛循环只削/弹 `pages`，findings 段不受约束，测试名暗示了并不存在的结构性保证 | 测试名收窄到实际覆盖面，并注明这不是「prompt 永不超限」的保证。findings 段的收敛留作已知形状（改动前即如此，非本轮回归） |

评审另确认无发现的项：契约兼容（新增可选字段不会让历史 job result fail-closed）、去掉零 operation 早退后 curate 与「fix 无语义 finding」路径逐字段不变、T1 重构等价性、预算分配无超发/死循环、`sanitizeHead` 导出合理、spec 第八节「已知边界」与代码实际行为一致。

## 八、实现偏差与验证记录

### 与 plan 的偏差

1. **T4 的纯函数落在独立文件**（`fix-semantic-prompt-budget.ts`）而非 plan 写的「在
   `fix-semantic-postcondition.ts` 里抽出」。原因：后者顶层 import 了 `pagesRepo` / `wiki-store` /
   `provider-registry`，单测它必须连带 mock 三个重 I/O 模块，与「预算分配必须是可单测纯函数」
   的约束相抵。独立文件零 I/O import，12 条单测直跑。
2. **`mapDecisions` 顺带改了返回形状**（`PostconditionFinding[]` → `{ resolvedFindingIds,
   residualFindings }`）。初版按 `pageSlug` 反推哪些 contradiction 算已解决，同页多条时会串；
   让它在遍历时直接产出两侧是精确的。
3. **`semanticFindings` 的类型从 `LintFinding[]` 收紧为 `EnrichedLintFinding[]`**（plan 只提到
   复检函数，没提 `verifyJobPostconditions` 的入参）。稳定 `id` 是归因的锚，没有它 T3 落不了地。

### 本轮验证输出

- `npx tsc --noEmit -p tsconfig.json` → exit 0。
- `npx vitest run` → **369 文件 / 3399 用例全过**（评审处置后；T5 完成时 3391，T3 完成时 368/3373）。
- **红-绿留痕**：T1 8 条（`hasSameSubjectLinkTo is not a function`）→ 绿；T2 10 条（模块不存在）
  → 绿；T3 recheck 13 条 + postcondition-service 5 条 + fix-service 2 条失败 → 绿；
  T4 纯函数 12 条（模块不存在）→ 绿；T5 3 条失败 → 绿。
  T4 的三条接线断言是实现后补的，另行把 `MAX_SEMANTIC_PROMPT_CHARS` 临时压回 `8_000` 复跑，
  其中 2 条如期失败（第 3 条锁的是开窗行为，其红-绿留痕在 `windowAroundQuote` 的单测里）。
- **真实数据验收**（指向生产 vault/DB 跑新的复检路径，非 mock）：
  - 卡住的那条 finding `28fdf000…`，在 `operationIds: []`（即用户反复点 Fix 的真实形态）下
    判 `status: clean`、`resolvedFindingIds` 命中该 ID，**零 LLM 调用**（`llm_usage` 无新增行）。
  - 反向对照：同一页换成当前确实没有出链的 `linear-algebra-overview` → `residual`，
    理由为「页面正文中仍没有指向 `linear-algebra-overview` 的同主题 wikilink」。

### 尚未验证

- 端到端真实 Fix job（需 worker 跑新代码）留到合并后，与「合并结果上重跑完整验证」一并执行。
- 根因二那次偶发网关报错的上游成因未追（spec 六已声明不做）；`schemaRetries` 的实际生效
  只由单测锁定「选项已传」，真实重试行为依赖 provider-registry 既有实现与其自身测试。
