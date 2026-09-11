# Plan：missing-crossref 写后复检改确定性判据 + contradiction 复检不再被截断

- 对应 spec：`docs/specs/2026-09-11-crossref-postcondition-determinism.md`
- 分支：`fix/crossref-postcondition-determinism`（worktree，基线 `93c154c1`）

机制替换按「并存加新 → 原子切换 → 删旧」推进：T1/T2 只加纯函数不接线，
T3 是唯一的切换点，contradiction 侧（T4）与可观测性（T5）互不阻塞、可独立评审。

---

## T1 — 抽出 wikilink 判据的单一真实源

**动机**：`lint-semantic-validation.ts:71-91` 里「source 页是否已有指向 targetSlug 的
同 subject 链接」这段判据要被复检复用。按编码规范（wikilink 规则不得在其他模块复刻），
先抽成一个导出纯函数，两边共用。

**改动**
- `src/server/wiki/wikilinks.ts`（或 `lint-semantic-validation.ts` 就近导出，取决于依赖方向；
  实现时以不引入 server→server 反向依赖为准）新增：
  `hasSameSubjectLinkTo(content, targetSlug, subjectSlug, resolveTitle?): boolean`
- `validateSemanticFindings` 的 missing-crossref 分支改调该函数，**行为逐字节不变**。

**测试**（先失败）
- 直链 `[[target]]`、别名链 `[[target|文字]]`、标题链（经 `resolveTitle`）均判 true。
- 跨主题链 `[[other:target]]` 判 false（不是同 subject）。
- 无链接、链到别的页判 false。
- 回归：`lint-semantic-validation.test.ts` 既有用例全绿，无行为变化。

**独立评审边界**：纯重构，无外部行为变化。

---

## T2 — 新增确定性 crossref 复检纯函数（并存，不接线）

**改动**
- 新建 `src/server/services/fix-crossref-postcondition.ts`：
  ```ts
  export interface CrossrefRecheckInput {
    findings: EnrichedLintFinding[];          // 只取 missing-crossref
    readPage: (slug: string) => string | null; // 注入，便于单测
    subjectSlug: string;
    resolveTitle?: (title: string) => string | undefined;
  }
  export interface CrossrefRecheckResult {
    resolvedFindingIds: string[];
    residualFindings: PostconditionFinding[];
  }
  export function recheckCrossrefFindings(input: CrossrefRecheckInput): CrossrefRecheckResult;
  ```
- 判定：`targetSlug` 缺失 → residual（spec D6）；页面读不到 → residual；
  `hasSameSubjectLinkTo` 为 true → resolved，否则 residual。
- **不读 scope、不看 touchedSlugs**（spec D4）。

**测试**（先失败）
- 页面已有指向 target 的链接 → resolved。
- 页面没有该链接 → residual。
- `targetSlug` 缺失 → residual，且不抛错。
- 页面不存在（被删）→ residual。
- 传入非 missing-crossref 的 finding 被忽略，不出现在任一输出里。
- **本轮的真实载荷做回归夹具**：`determinant-geometry` 正文（9718 字，
  `[[eigenvalues-and-eigenvectors|特征值]]` 在 offset 9669）+ finding `28fdf000…` → resolved。
  这条用例在旧实现（8000 字截断 + LLM）下必然判 residual，是本 bug 的锚点。

**独立评审边界**：新文件 + 新测试，零接线，不影响运行时。

---

## T3 — 原子切换：复检分流 + 逐 finding 归因消费

**改动**
1. `fix-semantic-postcondition.ts`
   - 入参类型 `LintFinding[]` → `EnrichedLintFinding[]`（需要稳定 `id` 做归因）。
   - 拆两条路：missing-crossref 走 T2 的确定性判据；contradiction 走既有 LLM 复检。
   - **确定性那条在 `operationIds` 为空时也跑**；LLM 那条维持「零 operation 不跑」
     （spec D7）。
   - 返回值加 `resolvedFindingIds: string[]`。
   - 删掉 LLM prompt 里 missing-crossref 相关的构造与 `toResidualFinding` 对它的使用（删旧）。
2. `src/lib/contracts.ts`：`PostconditionReport` 新增**可选** `resolvedFindingIds?: string[]`
   （约束：旧 job result 必须仍可解析）。
3. `postcondition-service.ts::verifyJobPostconditions`
   - `scope.operationIds.length === 0` 的早退分支不得再跳过确定性复检；
     确定性结论要进 report。
   - 透传 `resolvedFindingIds`。
4. `fix-service.ts::buildPerFindingOutcomes`
   - 在现有判定链**最前面**加一条：`resolvedFindingIds` 命中 → `fixed`。
     这必须先于 `verificationError`/`hasMatchingResidual`/`!touchedAnyWritablePage`
     三个分支，否则 D4（零写入也能解开）与 D3（复检失败只污染 contradiction）都落不了地。

**测试**（先失败）
- 零写入（`operationIds: []`）+ 页面已有链接 → 该 finding `fixed`（**当前实现为 `skipped`**）。
- 有写入 + 页面已有链接 → `fixed`。
- 页面没有链接 → `failed`（residual 路径）。
- LLM 复检抛错（`verificationError` 非空）时，missing-crossref 仍按确定性结论 `fixed`，
  只有 contradiction 记 `failed`。
- 旧 job result（无 `resolvedFindingIds` 字段）经 `remediation-status::readCompletedWriteOutcome`
  解析行为不变。
- 一次 Fix job 里只发生 contradiction 相关的 LLM 调用，missing-crossref 不触发任何 LLM。

**独立评审边界**：这是唯一的行为切换点，diff 应当自洽可读。

---

## T4 — contradiction：预算分配 + 证据开窗（可与 T3 并行评审）

**改动**
- `fix-semantic-postcondition.ts` 里抽出纯函数
  `allocatePageBudgets(pages, totalBudget)` 与 `windowAroundQuote(content, quote, budget)`。
- 删除 `MAX_SEMANTIC_PAGE_CHARS = 8_000` 这个固定上限（删旧）；改为在
  `MAX_SEMANTIC_PROMPT_CHARS` 总预算内于入选页之间分配。
- 装不下时以 `evidence[].quote` 位置为中心开窗；**quote 定位失败则从头装并在该页
  payload 上打 `truncated: true` 标记**，prompt 里明说本页已截断（spec D5）。

**测试**（先失败）
- 单页 9718 字 + 120k 预算 → 全文入 prompt，无截断标记。
- 多页合计超预算 → 逐页分配后总长不超 `MAX_SEMANTIC_PROMPT_CHARS`，且每页都非空。
- 页面超单页配额且 quote 能定位 → 窗口包含 quote，长度不超配额。
- quote 定位失败 → 从头截 + `truncated: true`。
- 边界：quote 在正文开头 / 结尾时窗口不越界。

**独立评审边界**：纯函数 + 一处调用点替换，不触碰归因逻辑。

---

## T5 — 复检失败的可重试性与可见性

**改动**
- `fix-semantic-postcondition.ts:227` 的 `generateStructuredOutput` 补
  `schemaRetries: 1`（与 `lint-semantic.ts:76` 对齐）。
- 复检失败时把脱敏后的真实原因带进 `FixSemanticPostconditionResult.error`
  （现在恒为固定文案「Fix 语义后置复检未完成。」），并经 `verifyJobPostconditions`
  的 `fix:verify:complete` 事件与 job result 落库。脱敏走既有
  `summarizeGenerationError` / `stream-aggregate` 一系，不得写模型原始输出。

**测试**（先失败）
- LLM 抛 `NoObjectGeneratedError` 时发生一次重试；第二次成功则整体成功。
- 两次都失败 → `status: 'failed'`，`error` 含脱敏后的原因片段而非固定文案。
- 错误文案里的 `Bearer xxx` / `sk-xxx` 被遮蔽。

**独立评审边界**：只碰失败分支。

---

## T6 — 文档同步与真实验收

**改动**
- `src/server/services/CLAUDE.md`：更新 fix-service 第 3 步「写后定向校验与逐 finding 归因」
  的描述（missing-crossref 已改确定性判据、独立于写入范围；contradiction 的截断口径），
  并在变更记录追加一行。
- `CHANGELOG.md` 追加一行（用户可感知：修好的交叉引用问题会真正从 Health 列表消失）。
- spec 的「评审处置」「实现偏差与验证记录」两节回填。

**真实验收**（铁律 3，贴完整命令 + 输出 + 退出码）
1. `npm test` 全量。
2. 真实库：对 `linear-algebra` 的 finding `28fdf000…` 触发一次 Fix →
   `perFindingOutcomes` 为 `fixed`，Health 列表该行消失。
3. 构造一次复检失败（临时指向不可用 provider 或注入错误）→ `job_events` 里能读到
   脱敏后的真实报错，且 missing-crossref 仍判 fixed。

---

## 风险与已知边界

- **contradiction 仍可能卡在 skipped 循环**（spec D7 明示，本轮不解）：它没有确定性判据，
  零写入时只能记 skipped，清除仍靠重跑 Health check。
- `buildPerFindingOutcomes` 新增的最前置分支会让「别的途径修好的」也记在本次 job 头上
  （spec D4 已接受）——结论本身是真的，只是归属不精确。
- T3 改了 `PostconditionReport`，`remediation-status.ts` 对历史 job result 有严格形状校验，
  必须确认新增可选字段不会让旧记录解析失败（T3 已列为用例）。
