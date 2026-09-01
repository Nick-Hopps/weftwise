# P1 Plan：难点表 + writer v7（单发档）+ enricher 难点锚定 + verifier 缩放 + eval 基线

- 日期：2026-09-01
- 对应 spec：`docs/specs/2026-09-01-difficulty-anchored-comprehensibility.md`（P1 期）
- 分支：`feat/difficulty-anchored-ingest`（worktree 隔离）
- 纪律：每任务测试先行（铁律 1）；任务最小可独立测试、可独立评审；skill 改版走版本门 + hash 白名单三处同步的既有原子切换机制

## 范围内 / 范围外

- **范围内**：eval 基线、`concept_difficulties` 数据层与读时派生、planner v4（产难点先验）、writer v7（generateText 文本产出 + 服务端组装 + 难点定向 exposition）、enricher v9（难点锚定落点）、verifier 档位缩放、端到端验收与文档同步。
- **范围外**（后续期）：深入解释卡片（P2）、reshape 退役（P3）、writer 逐节 fanout 档（P4）、`deep-explain-request` 证据接入（随 P2）。

## 执行中敲定的子决策（Nick 复核点）

- **SD1 writer 文本产出路径**：writer v7 保留 `wiki.read`/`wiki.search` 工具，走 `generateTextWithTools`（正文 = 工具循环的最终文本），**不再有 outputSchema/finish 工具**。历史上的工具死循环（reviewer 事故）根因是「必须调工具才能结束循环」；文本路径自然以文本收尾，无此结构。备选（纯 generateText 去工具）损失链接目标确认能力。agent-loop 为此新增「有 tools + 无 outputSchema → 文本路径」分支。
- **SD2 后验聚合粒度**：P1 的难点后验（`selection-ask` / `quiz-wrong`）只到**页级**——按 `page_slug` 聚合抬升绑定该页的概念行（粗但零新增埋点）；概念级细化等 P2 卡片带概念锚点后再做。
- **SD3 深挖档判定**：页的有效难点中含 ≥1 个 `high` → 该页为深挖页（writer 篇幅指令加码、verifier 搜索上限 3→6）；判定纯函数化，阈值可调。

## 任务列表

### T0 可理解性 eval 基线（先行，给旧链路留底）

**产出**
- `scripts/eval-comprehensibility.ts` + `npm run eval:comprehensibility`：输入一组页面 markdown（`--dir` 或 `--slugs` + subject），逐页调强模型按 rubric 打分（`generateStructuredOutput`，task key `eval:rubric`，缺省继承 defaults），输出逐页分 + 汇总 JSON。
- Rubric 维度（1–5）：①难点展开度（难概念是否被真正解释而非断言）②案例可走通性（例子是否带具体输入/步骤/结果）③跳步密度（反向）④术语先定义后使用 ⑤结构完整性（对照维度，防倒退）。
- 聚合纯函数 `scripts/eval-comprehensibility-metrics.ts`（或并入 `src/server/search/eval-metrics.ts` 同级新文件）：均分/分维度/对比两份结果。

**测试先行**：聚合纯函数单测（空集、单页、对比 delta）。
**验证**：对当前 vault 选定 6–10 个样本页跑一次，基线 JSON 留底（`docs/eval-baselines/2026-09-01-comprehensibility-pre.json`），命令+输出记录。
**评审边界**：纯新增脚本，不触生产链路。

### T1 难点表数据层

**产出**
- Drizzle 新表 `concept_difficulties`：PK `(subject_id, concept_key)`；列 `label` / `page_slug`（nullable，绑定页）/ `prior`（`'low'|'medium'|'high'`）/ `explain_forms`（JSON：`'derivation'|'worked-example'|'diagram'|'analogy'` 数组）/ `note` / `source`（`'planner'`）/ `created_at` / `updated_at`；FK `subject_id` CASCADE。迁移 `npm run db:generate`。
- `db/repos/difficulty-repo.ts`：`upsertPriors(subjectId, rows)`（planner 覆盖 prior 字段，不动行外状态）/ `listBySubject` / `listByPageSlugs`。
- `profile/difficulty.ts::deriveConceptDifficulty(prior, evidenceRows)` 纯函数：页级证据（`selection-ask` strong、`quiz-wrong` strong）计数抬档（阈值常量），返回 `{ effective, rule, counts }`（证据即解释，仿 `explainMastery`）。
- `profile/difficulty-io.ts::buildPageDifficulty(subjectId, pageSlug)`：先验行 + evidence-repo 读取 → 派生结果（读时派生，无物化）。
- concept_key 归一化：复用 `normalizeSlug`；绑定页优先用页 slug，自由术语用归一化术语串。

**测试先行**：repo 真实 SQLite 单测（upsert 幂等、级联删除）；派生纯函数单测（零证据=prior、抬档阈值边界、归因字段）。
**验证**：vitest 对应文件全绿。
**评审边界**：纯新增，无消费者，不改现有行为。

### T2 planner v4：产难点先验

**产出**
- `examples/skills/ingest-planner.md` 升 v4：outputSchema 的每个 page 条目增可选 `difficulties: [{ concept, difficulty: low|medium|high, explainForms: [...], note }]`；prompt 增「按公认认知负担标注本页 2–4 个真难点及所需解释形态，简单页可为空」规则。
- `ingest-service`：plan 落地后调 `difficultyRepo.upsertPriors`（concept_key 归一化、page_slug=该 plan 条目 slug）。
- 三处同步：`MIN_SKILL_VERSIONS` planner 3→4、`BUILTIN_UPGRADE_HASHES` 追加 v3 原版 SHA-256、实跑 `upgradeBuiltinSkillFiles` 验证替换。

**测试先行**：plan→upsert 的 service 层单测（含空 difficulties、归一化、update 复用 slug 场景）；manifest 测试断言 v3 hash 入白名单。
**验证**：vitest + 单次真实 ingest 观察 `concept_difficulties` 落行。
**评审边界**：schema 可选字段 + 落库，旧 plan（无 difficulties）行为不变。

### T3 writer v7：generateText 文本产出 + 服务端组装 + 难点定向 exposition

**产出**
- `agent-loop.ts` 新增文本路径：skill 声明 tools 且**无** outputSchema 时走 `generateTextWithTools` 语义（复用现有 provider-registry 入口或 loop 内等价实现），产出最终文本；预算记账、`agentMaxSteps`、cancel 语义与组合路径一致。
- 新纯函数 `runtime/assemble-writer-page.ts::assembleWriterPage(planEntry, bodyText, subjectSlug, existing?)`：剥离模型误带的 frontmatter/围栏 → 组装 frontmatter（title/summary/tags 来自 plan）→ `serializeWikiDocument` → `parseWikiDocument` 往返校验；action/path 由 existingPages 判定与模板生成（模型不再负责文件格式）。
- `examples/skills/ingest-writer.md` 升 v7：去 outputSchema；输入增 `difficulties`（该页难点条目）与 `depthTier`（normal/deep）；exposition 指令从八项 checklist 改为**难点定向**——对每条难点按 `explainForms` 展开（derivation=完整推导、worked-example=带具体数值/代码走通、diagram=文字铺垫并留图示语境、analogy=类比），非难点概念从简；`off` 档保留纯忠实模式。orchestrator 的 writer fanout 输入注入难点条目（`difficultyRepo.listByPageSlugs` + 派生）。
- merge-update fidelity（`reconcileMergeUpdateFidelity`）与 checkpoint `writer-page` 对接文本路径产物（存组装后的完整 content，格式不变）。
- 预算：`ingest-prep` 的 per-page 估算对 deep 页乘系数（常量，随 SD3）。
- `renderExpositionDirective` 改写为难点定向渲染（保留 off 分支），`AGENTS.md`「LLM 输出必须 generateObject」条款修订为「模型不负责文件格式：结构化任务用 generateObject；长文任务允许文本产出 + 服务端确定性组装与往返校验」。

**测试先行**：`assembleWriterPage` 单测（裸正文/误带 frontmatter/围栏包裹/round-trip/update 语义）；agent-loop 文本路径单测（mock provider：文本收尾、预算记账、maxSteps）；难点注入的 prompt builder 单测。
**验证**：vitest + 单次真实 ingest 全链路跑通（writer 产物过 enricher/verifier/commit）。
**评审边界**：本任务是 P1 最大改动面，独立成 commit（agent-loop 分支 + 组装函数一个，skill v7 + 注入一个，可再拆）。

### T4 enricher v9：难点锚定落点

**产出**
- `examples/skills/ingest-enricher.md` 升 v9：输入增该页难点条目；规则改「quiz / diagram / pitfall 优先锚定标注难点」；`explainForms` 含 `diagram` 的难点若正文无对应图，视觉判定规则升级为必须补图（raster 或 mermaid 按既有 medium-decision）。
- `renderAugmentationDirective` 保留密度档语义，措辞与难点锚定对齐。
- 三处同步（版本门 8→9、v8 hash 白名单、实跑升级验证）。

**测试先行**：enricher 输入 builder 单测（难点注入、零难点时输出与现状等价）；manifest hash 测试。
**验证**：vitest + 真实 ingest 观察 callout 落点。
**评审边界**：prompt/输入改动为主，quiz 分隔符护栏等既有机制不动。

### T5 verifier 档位缩放

**产出**
- `verify-page.ts`：`MAX_SEARCHES_PER_PAGE` 改为按 `depthTier` 取值（normal=3 / deep=6）；orchestrator verify 分支从难点派生结果传入 tier（与 T3 同一判定纯函数，SD3）。
- 常量与判定集中一处，避免 writer/verifier 两份档位判定漂移。

**测试先行**：verify-page 单测（tier 传导、上限截断）；tier 判定纯函数单测（含边界）。
**验证**：vitest。
**评审边界**：小改动，独立 commit。

### T6 端到端验收 + eval 对比 + 文档同步

**产出**
- 真实验收：`npm run dev:all` + 样本源文档完整 ingest（覆盖 create 与 update 两路径），核对 S4（planner 落难点 → writer 按难点分配 → enricher 锚定 → verifier 按档核查 → 提交后难点表可查询）。
- eval 对比：同源文档新链路产页跑 `eval:comprehensibility`，与 T0 基线对比，数字记入 spec 验收节（`docs/eval-baselines/2026-09-01-comprehensibility-post.json`）。
- 文档同步：AGENTS.md（规则修订 + 「检索改动纪律」旁增「writer/enricher prompt 改动必附 rubric 前后分」条款）、`src/server/{agents,llm,services,db}/CLAUDE.md` changelog。
- 合并：`--no-ff` merge 回 main，合并后重跑完整验证（vitest 全量 + lint）；派干净上下文子代理按 commit 范围评审（只给 spec/plan 与 diff）。

**验证**：完整命令 + 输出 + 退出码留档；rubric 对比分显著提升（S1）方可宣称 P1 完成。

## 依赖与顺序

```
T0 ──(基线留底，独立)──────────────┐
T1 → T2 → T3 → T4 → T5 → T6（依赖全部）
         （T3 依赖 T1 的派生读接口；T2/T3 可部分并行但 skill 输入契约以 T2 的 plan 字段为准）
```

## 执行偏差记录（实现时确认）

- D-1（T3）：agent-loop **无需新增分支**——「tools + 无 outputSchema → generateText 文本路径」已存在（`generateTextResult`），writer 去 schema 即自动命中；实际新增的是 orchestrator 的 `assemblePageFromText` step flag 与组装纯函数。
- D-2（T3）：plan 中「per-page 估算对 deep 页乘系数」简化不做——`estimatePerPageTokens` 本就是 job 级粗均分，输出上限由 `maxTokens: 65536` 与预算预检 fail-fast 兜底，deep 页数量少时偏差可忽略；若实测预扣排队成为瓶颈再补。
- D-4（T3/T5，评审 I-2 处置）：难点在 ingest 流水线内经 **plan 条目 `...item` 透传（先验-only）**，未按 plan 原文接 `difficultyRepo.listByPageSlugs` + 证据派生——P1 阶段后验证据（深入解释点击）尚无生产来源，接线只会读到空集；`deriveConceptDifficulty` / `listByPageSlugs` / `buildPageDifficulty`（未建）作为 P2 卡片与 re-ingest 场景的就绪接口保留，P2 接线时 writer/verify 输入改从「先验 ⊕ 派生」取难点。另：writer 不消费页级 `depthTier`——它按**条目粒度**（每条难度/explainForms）分配篇幅，页级 tier 只作 verifier 搜索预算的聚合判定；plan 原文「writer 篇幅分配共用页级判定」属过度设计，AGENTS.md 条款已同步修正。
- D-3（T6）：e2e 验收期间 packyapi 的 anthropic 分组（claude-sale）整组 503（opus-4-8 / sonnet-5 均无可用渠道，probe 复现 `model_not_found`），与代码无关。机械验收（S4）改用 deepseek-v4-pro 直连跑通；S1 同模型质量对比待渠道恢复后补跑（基线页由 sonnet 系产出，跨模型对比会混淆模型差异与链路差异）。**Nick 于 2026-09-01 拍板接受 S1 延后补跑、先行合并**；deepseek 参考对比（4.50 vs 3.92）不作为 S1 达成证据。

## 风险与回退

- R1 文本路径在 packyapi/openai-compatible 上的行为：无 finish 强制，理论上无死循环结构；T3 验收必须包含 deepseek/anthropic 经 packyapi 的真实调用。回退：skill 版本门可退回 v6（generateObject 路径保留未删，本期不删旧分支——删旧归 P1 合并后的清理 commit 或后续期）。
- R2 planner 难点标注质量不稳：difficulties 为可选字段，空=全页 normal 档，链路等价现状；不阻塞。
- R3 深挖页 token 上涨击穿预算：per-page 估算乘系数进预扣（T3），预检 fail-fast 兜底。
- R4 rubric 评分噪音：固定样本集 + 同模型同温度 + 维度均分对比，只用于方向性判断（spec D8 已明确其定位）。
